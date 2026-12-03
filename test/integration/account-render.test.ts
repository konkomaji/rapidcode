import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { startMock, type Mock } from "./mock-rr.js"
import { Client } from "../../src/core/api.js"
import { balance, exportCommand, exportQuery, istToday, keyInfo, logs, usage } from "../../src/commands/account.js"
import { UsageError, type CliIO } from "../../src/commands/keys.js"

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "account")
const fixture = (name: string) => JSON.parse(fs.readFileSync(path.join(FIX, name + ".json"), "utf8"))
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "")

/** A Client that answers each path from a recorded body, through the real envelope unwrapping. */
function fixtureClient(map: Record<string, string>): { cl: Client; paths: string[] } {
  const paths: string[] = []
  const fake = (async (url: string) => {
    const u = new URL(url)
    const p = u.pathname.replace(/^\/api\/v1/, "")
    paths.push(p + u.search)
    const name = map[p]
    if (!name) return new Response(JSON.stringify({ ok: false, error: { code: "not_found", message: p } }), { status: 404 })
    return new Response(JSON.stringify(fixture(name)), { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  return { cl: new Client("sk-rr-v1-test", { base: "https://rapidrouter.ai/api/v1", fetch: fake }), paths }
}

async function captured(fn: () => Promise<void>): Promise<string> {
  const lines: string[] = []
  const orig = console.log
  console.log = (...a: unknown[]) => void lines.push(strip(a.map(String).join(" ")))
  try {
    await fn()
  } finally {
    console.log = orig
  }
  return lines.join("\n")
}

test("balance renders rupees and the ledger from a recorded /credits body", async () => {
  const { cl } = fixtureClient({ "/credits": "credits" })
  const out = await captured(() => balance(cl))
  assert.match(out, /Balance: ₹1234\.50/)
  assert.match(out, /2026-12-03 14:05 {2}usage {8}-₹2\.40/)
  assert.match(out, /topup {8}\+₹1000\.00/)
})

test("usage renders totals, previous window, month projection and breakdowns", async () => {
  const { cl, paths } = fixtureClient({ "/usage/summary": "usage-summary" })
  const out = await captured(() => usage(cl, 7))
  assert.deepEqual(paths, ["/usage/summary?days=7"])
  assert.match(out, /spend {5}₹182\.75 {3}previous ₹150\.10/)
  assert.match(out, /requests {2}412 {3}3 errors/)
  assert.match(out, /month {5}₹310\.40 so far {3}projected ₹2405\.60 \(day 4 of 31\)/)
  assert.match(out, /anthropic\/claude-sonnet-5-5 +₹160\.20 {2}300/)
  assert.match(out, /laptop +₹182\.75/)
  assert.doesNotMatch(out, /n\/a/)
  assert.doesNotMatch(out, /2026-12-03/, "the daily series is not listed")
})

test("logs render status and cost from a recorded /usage/logs body", async () => {
  const { cl, paths } = fixtureClient({ "/usage/logs": "usage-logs" })
  const out = await captured(() => logs(cl, 500))
  assert.deepEqual(paths, ["/usage/logs?limit=50"])
  assert.match(out, /12-03 14:05 {2}200 {2}anthropic\/claude-sonnet-5-5 +\$0\.00123/)
  assert.match(out, /12-03 14:01 {2}429 {2}openai\/gpt-mini/)
})

test("key renders name, used, limit and remaining from a recorded /auth/key body", async () => {
  const { cl } = fixtureClient({ "/auth/key": "auth-key" })
  const out = await captured(() => keyInfo(cl))
  assert.match(out, /name {7}laptop/)
  assert.match(out, /used {7}₹182\.75/)
  assert.match(out, /limit {6}₹500\.00/)
  assert.match(out, /remaining {2}₹317\.25/)
})

test("export window: days, from/to, IST today and the API's limits", () => {
  assert.equal(istToday(Date.parse("2026-12-03T19:00:00Z")), "2026-12-04", "after 18:30 UTC it is already tomorrow in India")
  assert.deepEqual(exportQuery({}, "2026-12-04"), { from: "2026-11-05", to: "2026-12-04", query: "from=2026-11-05&to=2026-12-04" })
  assert.equal(exportQuery({ days: "1" }, "2026-12-04").from, "2026-12-04")
  assert.equal(exportQuery({ days: "93" }, "2026-12-04").from, "2026-09-03")
  const q = exportQuery({ from: "2026-11-01", to: "2026-11-30", "key-id": "key_1", model: "a/b", status: "err", q: "open" })
  assert.equal(q.query, "from=2026-11-01&to=2026-11-30&key_id=key_1&model=a%2Fb&status=err&q=open")
  assert.throws(() => exportQuery({ days: "94" }), /1 to 93/)
  assert.throws(() => exportQuery({ from: "2026-11-01" }), /go together/)
  assert.throws(() => exportQuery({ from: "2026-11-02", to: "2026-11-01" }), /after --to/)
  assert.throws(() => exportQuery({ from: "2026-01-01", to: "2026-04-04" }), /92 days/)
  assert.doesNotThrow(() => exportQuery({ from: "2026-01-01", to: "2026-04-03" }))
  assert.throws(() => exportQuery({ from: "2026-02-30", to: "2026-03-01" }), /--from must be a date/)
  assert.throws(() => exportQuery({ status: "4xx" }), /ok or err/)
  assert.throws(() => exportQuery({ dayz: "3" }), UsageError)
})

let mock: Mock
before(async () => {
  mock = await startMock()
})
after(async () => {
  await mock.close()
})

function io() {
  const out: string[] = []
  const x: CliIO = { out: (s = "") => out.push(strip(s)), err: (s) => out.push(strip(s)), confirm: async () => null }
  return { x, text: () => out.join("\n") }
}

test("export writes the CSV under rapidcode-output/ with the API's filename", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "rc-export-"))
  try {
    const cl = new Client("sk-rr-v1-test", { base: mock.url, retryBaseMs: 1 })
    const a = io()
    assert.equal(await exportCommand(cl, ["--days", "7", "--model", "mock/a"], a.x, { today: "2026-12-04", cwd }), 0)
    const req = mock.requests.at(-1)!
    assert.equal(req.path, "/usage/export?from=2026-11-28&to=2026-12-04&model=mock%2Fa")
    assert.equal(req.headers.authorization, "Bearer sk-rr-v1-test")
    const file = path.join(cwd, "rapidcode-output", "rapidrouter-usage-2026-11-28-2026-12-04.csv")
    const csv = fs.readFileSync(file, "utf8")
    assert.match(csv, /^date,key_id,model,provider,status,requests,tokens_in,tokens_out,tokens_cached,cost_usd\n/)
    assert.match(a.text(), /Wrote 2 rows \(2026-11-28 to 2026-12-04\) to rapidcode-output[\\/]rapidrouter-usage-2026-11-28-2026-12-04\.csv/)

    const b = io()
    assert.equal(await exportCommand(cl, ["--from", "2020-01-01", "--to", "2020-01-31", "--out", "x/u.csv"], b.x, { cwd }), 0)
    assert.equal(fs.readFileSync(path.join(cwd, "x", "u.csv"), "utf8").split("\n")[0], "date,key_id,model,provider,status,requests,tokens_in,tokens_out,tokens_cached,cost_usd")
    assert.match(b.text(), /Wrote 0 rows/)
    assert.match(b.text(), /No usage in that range/)

    await assert.rejects(exportCommand(cl, ["--days", "3", "--key-id", "key_missing"], io().x, { cwd }), /not a key on this account/)
    await assert.rejects(exportCommand(cl, ["oops"], io().x, { cwd }), UsageError)
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true })
  }
})
