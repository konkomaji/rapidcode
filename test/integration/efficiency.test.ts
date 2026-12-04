import { test, before, after, beforeEach } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import { startMock, type Mock } from "./mock-rr.js"
import { Client } from "../../src/core/api.js"
import type { Entry } from "../../src/core/catalog.js"
import type { RoutePrefs } from "../../src/core/routing.js"
import { Session } from "../../src/session/session.js"
import { Repl } from "../../src/tui/repl.js"
import { builtinTools } from "../../src/tools/builtin.js"
import { batchCommand } from "../../src/commands/batch.js"
import { UsageError, type CliIO } from "../../src/commands/keys.js"

let mock: Mock
let cwd: string
before(async () => {
  mock = await startMock()
})
after(async () => {
  await mock.close()
})
beforeEach(() => {
  cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rc-eff-")))
  mock.requests.length = 0
})

const client = () => new Client("sk-rr-v1-testkey123456", { base: mock.url, retryBaseMs: 1, maxRetries: 0 })
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "")
const A: Entry = { id: "mock/a", kind: "chat", ctx: 100000, tools: true }
const B: Entry = { id: "mock/b", kind: "chat", ctx: 100000 }
const AUTO: Entry = { id: "rapidrouter/auto", kind: "chat", tools: true }
const CATALOG = [A, B, AUTO, { id: "mock/error-402", kind: "chat" as const }]

async function drive(lines: string[], o: { model?: Entry; prefs?: RoutePrefs; tools?: boolean; compareModels?: string[] } = {}) {
  const input = new PassThrough()
  const output = new PassThrough()
  let text = ""
  output.on("data", (d) => (text += d))
  const session = new Session({ model: o.model ?? A, cwd })
  const repl = new Repl({ client: client(), session, catalog: { entries: CATALOG, fromCache: true }, cwd, base: mock.url, input, output, prefs: o.prefs, tools: o.tools ? builtinTools() : [], compareModels: o.compareModels })
  const done = repl.loop()
  input.end(lines.join("\n") + "\n")
  const code = await done
  return { code, text: strip(text), session, repl }
}

const chats = () => mock.requests.filter((r) => r.path === "/chat/completions")

test("prompt-cache friendly: every request starts with the previous request's exact messages, tools and system prompt", async () => {
  fs.writeFileSync(path.join(cwd, "a.txt"), "hello")
  await drive(["first", 'TOOLS:[{"name":"list_files","args":{"path":"."}}]', "third", "/model mock/b", "fourth", "/exit"], { tools: true })
  const reqs = chats()
  assert.ok(reqs.length >= 5, `expected at least 5 chat requests, got ${reqs.length}`)
  for (let i = 1; i < reqs.length; i++) {
    const prev = reqs[i - 1].body
    const cur = reqs[i].body
    // provider caches are per model: within one model the whole request is a prefix; across a switch the history is
    const same = prev.model === cur.model
    const prefix = JSON.stringify(same ? prev.messages : prev.messages.slice(1)).slice(0, -1)
    assert.ok(JSON.stringify(same ? cur.messages : cur.messages.slice(1)).startsWith(prefix), `request ${i + 1} does not extend request ${i}'s messages`)
    if (same) assert.equal(JSON.stringify(cur.messages[0]), JSON.stringify(prev.messages[0]), "system prompt changed")
    if (prev.tools && cur.tools) assert.equal(JSON.stringify(cur.tools), JSON.stringify(prev.tools), "tool definitions changed")
  }
})

test("cost tier goes to the auto router only; the bucket and choice show in the footer; /route sets provider.sort", async () => {
  const { text } = await drive(["/tier low", "hi", "/route throughput", "/model mock/a", "again", "/route default", "/tier", "/exit"], { model: AUTO })
  const [first, second, third] = chats().map((r) => r.body)
  assert.deepEqual(first.auto, { cost_tier: "low" })
  assert.equal(first.provider?.sort, undefined)
  assert.match(text, /auto \(light, low\) -> mock\/a/)
  assert.equal(second.auto, undefined, "not sent for a fixed model")
  assert.equal(second.provider.sort, "throughput")
  assert.equal(third, undefined)
  assert.match(text, /routing: account default/)
  assert.match(text, /cost tier {3}low/)

  const bad = await drive(["/tier cheap", "/route fast", "/exit"])
  assert.match(bad.text, /use \/tier low/)
  assert.match(bad.text, /use \/route price/)
})

test("response cache: replies requested whole with X-RR-Cache; an identical request replays at $0", async () => {
  const cl = client()
  const req = { model: "mock/a", messages: [{ role: "user" as const, content: "same" }], stream: false, headers: { "X-RR-Cache": "true", "X-RR-Cache-TTL": "300" } }
  const a = await cl.chatStream(req)
  const b = await cl.chatStream(req)
  assert.equal(a.cacheStatus, "miss")
  assert.equal(b.cacheStatus, "hit")
  assert.equal(b.usage?.cost, 0)
  assert.equal(b.message.content, "whole:mock/a:1")
  assert.equal(mock.requests.at(-1)!.headers["x-rr-cache-ttl"], "300")

  mock.requests.length = 0
  const { text } = await drive(["/cache on 10m", "hello", "/cache", "/cache off", "again", "/cache on 3d", "/exit"])
  const [cached, streamed] = chats()
  assert.notEqual(cached.body.stream, true)
  assert.equal(cached.headers["x-rr-cache"], "true")
  assert.equal(cached.headers["x-rr-cache-ttl"], "600")
  assert.match(text, /whole:mock\/a:2/)
  assert.match(text, /response cache miss, stored/)
  assert.match(text, /resp cache {2}on, 600s/)
  assert.equal(streamed.body.stream, true)
  assert.equal(streamed.headers["x-rr-cache"], undefined)
  assert.match(text, /ttl is 1s to 1d/)
})

test("/compare: answers side by side with costs, failures bill nothing, list remembered, noted in history", async () => {
  const { text, session } = await drive(["/compare --models mock/a,mock/b,mock/error-402 Which is faster?", "/compare and now?", "/compare --models mock/a only one", "/exit"])
  const fan = mock.requests.filter((r) => r.path === "/chat/fanout")
  assert.equal(fan.length, 2)
  assert.deepEqual(fan[0].body.models, ["mock/a", "mock/b", "mock/error-402"])
  assert.deepEqual(fan[0].body.messages, [{ role: "user", content: "Which is faster?" }], "without --history only the prompt is sent")
  assert.deepEqual(fan[1].body.models, ["mock/a", "mock/b", "mock/error-402"], "the list is remembered")
  assert.match(text, /── 1 {2}mock\/a {2}50 in · 5 out · \$0\.00200 · via mockprov\nfan:mock\/a:1/)
  assert.match(text, /── 3 {2}mock\/error-402 {2}402 Balance too low · nothing billed/)
  assert.match(text, /compare · \$0\.00400/)
  assert.match(text, /pass 2 to 4 models/)
  assert.ok(session.ledger.has("mock/a · compare"))
  assert.match(String(session.history[1].content), /^\[compare results\]\n1\. mock\/a:\nfan:mock\/a:1/)

  mock.requests.length = 0
  await drive(["hello", "/compare --models mock/a,mock/b --history and you?", "/exit"])
  const withHistory = mock.requests.find((r) => r.path === "/chat/fanout")!
  assert.equal(withHistory.body.messages.at(-1).content, "and you?")
  assert.ok(withHistory.body.messages.length >= 4, "system, earlier turn and the prompt")
})

test("/context --exact asks /tokenize", async () => {
  const { text } = await drive(["hello", "/context --exact", "/exit"])
  const t = mock.requests.find((r) => r.path === "/tokenize")!
  assert.equal(t.body.model, "mock/a")
  assert.match(text, /estimate {3}4\d tokens/)
})

test("batch: submit (confirmed), list, status, results while running, results, cancel", async () => {
  const out: string[] = []
  const io = (answer: boolean | null): CliIO => ({ out: (s = "") => out.push(strip(s)), err: (s) => out.push(strip(s)), confirm: async () => answer })
  fs.writeFileSync(path.join(cwd, "jobs.jsonl"), "Summarise A\nSummarise B\n" + JSON.stringify({ prompt: "C", model: "mock/error-402", custom_id: "c" }) + "\n")
  const cl = client()
  assert.equal(await batchCommand(cl, ["submit", "jobs.jsonl", "--model", "mock/a"], io(false), { cwd }), 0)
  assert.match(out.join("\n"), /3 requests for mock\/a, mock\/error-402/)
  assert.match(out.join("\n"), /cancelled; nothing queued/)
  assert.equal(mock.batches.size, 0)
  await assert.rejects(batchCommand(cl, ["submit", "jobs.jsonl", "--model", "mock/a"], io(null), { cwd }), /pass --yes/)

  assert.equal(await batchCommand(cl, ["submit", "jobs.jsonl", "--model", "mock/a", "--yes"], io(null), { cwd }), 0)
  const id = [...mock.batches.keys()].at(-1)!
  assert.match(out.join("\n"), new RegExp(`queued ${id}`))
  assert.deepEqual(mock.batches.get(id).items[0], { custom_id: "item-1", body: { messages: [{ role: "user", content: "Summarise A" }], model: "mock/a" } })

  out.length = 0
  await batchCommand(cl, ["list"], io(null), { cwd })
  assert.match(out[0], new RegExp(`${id}\\s+queued\\s+0/3 done`))
  await assert.rejects(batchCommand(cl, ["results", id], io(null), { cwd }), (e) => e instanceof UsageError && /still running \(0\/3 done\)/.test(e.message))
  out.length = 0
  await batchCommand(cl, ["status", id], io(null), { cwd })
  assert.match(out[0], /completed\s+2\/3 done, 1 failed/)

  out.length = 0
  assert.equal(await batchCommand(cl, ["results", id], io(null), { cwd }), 0)
  const file = path.join(cwd, "rapidcode-output", `batch-${id}.jsonl`)
  assert.equal(fs.readFileSync(file, "utf8").trim().split("\n").length, 3)
  assert.match(out[0], /2 ok, 1 failed, cost \$0\.00400 -> rapidcode-output[\\/]batch-batch_\d+\.jsonl/)
  assert.match(out.join("\n"), /✓ item-1 {2}batch:mock\/a:1/)
  assert.match(out.join("\n"), /✗ c {2}Balance too low/)
  await assert.rejects(batchCommand(cl, ["cancel", id], io(null), { cwd }), /already finished/)

  await batchCommand(cl, ["submit", "jobs.jsonl", "--model", "mock/a", "--yes"], io(null), { cwd })
  out.length = 0
  await batchCommand(cl, ["cancel", [...mock.batches.keys()].at(-1)!], io(null), { cwd })
  assert.match(out[0], /cancelled/)
  await assert.rejects(batchCommand(cl, ["status", "batch_nope"], io(null), { cwd }), /No such batch/)
  await assert.rejects(batchCommand(cl, ["frobnicate"], io(null), { cwd }), /unknown batch command/)
})
