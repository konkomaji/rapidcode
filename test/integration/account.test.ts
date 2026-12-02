import { test, before, after, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import path from "node:path"
import { startMock, type Mock } from "./mock-rr.js"
import { Client } from "../../src/core/api.js"
import { analyticsCommand, keysCommand, keySettings, parseFlags, requestLines, settingsOf, UsageError, type CliIO } from "../../src/commands/keys.js"
import { resolveManagementKey } from "../../src/core/config.js"

let mock: Mock
before(async () => {
  mock = await startMock()
})
after(async () => {
  await mock.close()
})
beforeEach(() => {
  mock.keys.length = 0
  mock.requests.length = 0
})

const mgmt = () => new Client("sk-rr-mgmt-test", { base: mock.url, retryBaseMs: 1 })
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "")

function io(answer: boolean | null = true) {
  const out: string[] = []
  const err: string[] = []
  const asked: string[] = []
  const x: CliIO = {
    out: (s = "") => out.push(strip(s)),
    err: (s) => err.push(strip(s)),
    confirm: async (q) => (asked.push(q), answer),
  }
  return { x, text: () => out.join("\n"), err, asked }
}

test("flag parsing and key settings: units, lists, periods, typos refused", () => {
  assert.deepEqual(parseFlags(["a", "--limit", "5", "--yes", "--note=hi"], ["yes"]), { pos: ["a"], flags: { limit: "5", yes: true, note: "hi" } })
  assert.throws(() => parseFlags(["--limit"]), UsageError)
  const s = keySettings({ limit: "$5", reset: "monthly", models: "openai/*, anthropic/claude-haiku-5-5", rpm: "30", "monthly-cap": "off", expires: "never" }, ["limit", "reset", "models", "rpm", "monthly-cap", "expires"])
  assert.deepEqual(s, { limit_usd: 5, limit_reset: "monthly", allowed_models: ["openai/*", "anthropic/claude-haiku-5-5"], rpm: 30, monthly_cap_usd: null, expires_at: null })
  assert.equal(keySettings({ models: "all" }, ["models"]).allowed_models, null)
  assert.match(String(keySettings({ expires: "30d" }, ["expires"]).expires_at), /^\d{4}-\d\d-\d\dT/)
  assert.throws(() => keySettings({ limt: "5" }, ["limit"]), /unknown option --limt/)
  assert.throws(() => keySettings({ reset: "hourly" }, ["reset"]), /--reset must be/)
  assert.throws(() => keySettings({ rpm: "500" }, ["rpm"]), /1 to 60/)
  assert.deepEqual(resolveManagementKey({}, { RAPIDROUTER_MANAGEMENT_KEY: "sk-rr-mgmt-x" }), { key: "sk-rr-mgmt-x" })
  assert.match(resolveManagementKey({}, { RAPIDROUTER_MANAGEMENT_KEY: "sk-rr-v1-x" }).error ?? "", /must be a management key/)
  assert.match(resolveManagementKey({}, {}).error ?? "", /No management key/)
})

test("keys: create prints the secret once, list, show, limit, disable, enable, edit", async () => {
  const a = io()
  assert.equal(await keysCommand(mgmt(), ["create", "ci", "bot", "--limit", "5", "--reset", "monthly", "--models", "openai/*"], a.x), 0)
  assert.match(a.text(), /created key key_1/)
  assert.match(a.text(), /secret {7}sk-rr-v1-secret-key_1/)
  assert.match(a.text(), /Shown once and not stored/)
  assert.deepEqual(mock.requests.at(-1)!.body, { name: "ci bot", limit_usd: 5, limit_reset: "monthly", allowed_models: ["openai/*"] })

  const l = io()
  await keysCommand(mgmt(), ["list"], l.x)
  assert.match(l.text(), /key_1 +ci bot +sk-rr-v1-key_1 +active +\$0\.00 +\$5\.00 monthly, \$5\.00 left/)
  assert.doesNotMatch(l.text(), /secret/)

  const s = io()
  await keysCommand(mgmt(), ["show", "key_1"], s.x)
  assert.match(s.text(), /models +openai\/\*/)

  await keysCommand(mgmt(), ["limit", "key_1", "off"], io().x)
  assert.equal(mock.keys[0].limit_usd, null)
  await keysCommand(mgmt(), ["disable", "key_1"], io().x)
  assert.equal(mock.keys[0].disabled, true)
  const st = io()
  await keysCommand(mgmt(), ["list"], st.x)
  assert.match(st.text(), /disabled/)
  await keysCommand(mgmt(), ["enable", "key_1"], io().x)
  assert.equal(mock.keys[0].disabled, false)
  await keysCommand(mgmt(), ["edit", "key_1", "--name", "renamed", "--rpm", "default"], io().x)
  assert.equal(mock.keys[0].name, "renamed")
  assert.equal(mock.keys[0].rpm, null)
  await assert.rejects(keysCommand(mgmt(), ["edit", "key_1"], io().x), /nothing to change/)
})

test("keys delete asks first, refuses without a terminal, --yes skips the question", async () => {
  await keysCommand(mgmt(), ["create", "x"], io().x)
  const id = mock.keys[0].id
  const no = io(false)
  await keysCommand(mgmt(), ["delete", id], no.x)
  assert.match(no.asked[0], /cannot be undone/)
  assert.equal(mock.keys.length, 1)
  await assert.rejects(keysCommand(mgmt(), ["delete", id], io(null).x), /add --yes/)
  assert.equal(mock.keys.length, 1)
  const y = io(null)
  await keysCommand(mgmt(), ["delete", id, "--yes"], y.x)
  assert.equal(y.asked.length, 0)
  assert.equal(mock.keys.length, 0)
})

test("keys rotate: new key with the same settings, then the old one is revoked", async () => {
  await keysCommand(mgmt(), ["create", "prod", "--limit", "20", "--reset", "weekly", "--block", "x/y", "--note", "server"], io().x)
  mock.keys[0].capture = false
  const oldId = mock.keys[0].id
  const r = io()
  assert.equal(await keysCommand(mgmt(), ["rotate", oldId, "--yes"], r.x), 0)
  const newId = mock.keys[0].id
  assert.notEqual(newId, oldId)
  assert.match(r.text(), new RegExp(`created replacement ${newId}`))
  assert.match(r.text(), new RegExp(`sk-rr-v1-secret-${newId}`))
  assert.match(r.text(), new RegExp(`revoked the old key ${oldId}`))
  assert.equal(mock.keys.length, 1)
  const k = mock.keys[0]
  assert.equal(k.name, "prod")
  assert.equal(k.limit_usd, 20)
  assert.equal(k.limit_reset, "weekly")
  assert.deepEqual(k.blocked_models, ["x/y"])
  assert.equal(k.note, "server")
  // an expired or soon-expiring date is not copied (the API requires one at least a minute ahead)
  assert.equal(settingsOf({ name: "n", expires_at: new Date(Date.now() + 1000).toISOString() }).expires_at, undefined)
})

test("analytics query and meta; a runtime key on management routes gets a clear 401 hint", async () => {
  const a = io()
  await analyticsCommand(mgmt(), ["--metric", "spend", "--by", "model", "--days", "7", "--limit", "5"], a.x)
  assert.deepEqual(mock.requests.at(-1)!.body, { metric: "spend", group: "model", days: 7, limit: 5 })
  assert.match(a.text(), /Spend by model +total \$1\.50/)
  assert.match(a.text(), /mock\/a +\$1\.25 +40 req/)
  const m = io()
  await analyticsCommand(mgmt(), ["meta"], m.x)
  assert.match(m.text(), /metrics +spend, requests/)
  await assert.rejects(analyticsCommand(mgmt(), ["--dayz", "7"], io().x), /unknown option --dayz/)
  const runtime = new Client("sk-rr-v1-abc", { base: mock.url, retryBaseMs: 1 })
  await assert.rejects(keysCommand(runtime, ["list"], io().x), (e: any) => e.status === 401)
})

test("request detail by id", async () => {
  const cl = new Client("sk-rr-v1-abc", { base: mock.url, retryBaseMs: 1 })
  const lines = (await requestLines(cl, "req_known")).map(strip).join("\n")
  assert.match(lines, /model +mock\/a via mockprov/)
  assert.match(lines, /cost +\$0\.001230/)
  assert.match(lines, /1,200 in · 80 out · 1,000 cached/)
  await assert.rejects(requestLines(cl, "nope"), (e: any) => e.status === 404)
})

function cli(args: string[], env: Record<string, string>): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ["--import", "tsx", path.join("src", "index.ts"), ...args], {
      env: { ...process.env, RAPIDCODE_BASE_URL: mock.url, RAPIDROUTER_MANAGEMENT_KEY: "", RAPIDCODE_HOME: path.join(process.cwd(), ".no-such-home"), NO_COLOR: "1", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    })
    let out = ""
    let err = ""
    p.stdout.on("data", (d) => (out += d))
    p.stderr.on("data", (d) => (err += d))
    p.on("close", (code) => resolve({ code, out, err }))
  })
}

test("CLI: rapidcode keys / analytics / request route before the session and use the right key", async () => {
  const none = await cli(["keys", "list"], {})
  assert.equal(none.code, 2)
  assert.match(none.err, /No management key/)
  const wrong = await cli(["keys", "list"], { RAPIDROUTER_MANAGEMENT_KEY: "sk-rr-v1-runtime" })
  assert.equal(wrong.code, 2)
  assert.match(wrong.err, /must be a management key/)
  const ok = await cli(["keys", "create", "cli-made"], { RAPIDROUTER_MANAGEMENT_KEY: "sk-rr-mgmt-test" })
  assert.equal(ok.code, 0, ok.err)
  assert.match(ok.out, /sk-rr-v1-secret-key_/)
  const del = await cli(["keys", "delete", mock.keys[0].id], { RAPIDROUTER_MANAGEMENT_KEY: "sk-rr-mgmt-test" })
  assert.equal(del.code, 2) // no terminal and no --yes
  assert.match(del.err, /add --yes/)
  const help = await cli(["keys"], {})
  assert.equal(help.code, 0)
  assert.match(help.out, /rotate <id>/)
  const req = await cli(["request", "req_known"], { RAPIDROUTER_API_KEY: "sk-rr-v1-abc" })
  assert.equal(req.code, 0, req.err)
  assert.match(req.out, /\$0\.001230/)
  const missing = await cli(["request", "nope"], { RAPIDROUTER_API_KEY: "sk-rr-v1-abc" })
  assert.equal(missing.code, 1)
  assert.match(missing.err, /404 No generation/)
})
