import { test, before, after, beforeEach } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import { startMock, type Mock } from "./mock-rr.js"
import { Client, ApiError } from "../../src/core/api.js"
import { getCatalog, findExact, type Entry } from "../../src/core/catalog.js"
import { Session } from "../../src/session/session.js"
import { SessionStore, loadSession, listSessions } from "../../src/session/store.js"
import { runChatTurn, compactHistory, ensureFits, SYSTEM_PROMPT } from "../../src/agent/turn.js"
import { explain } from "../../src/tui/errors.js"
import { Repl } from "../../src/tui/repl.js"

let mock: Mock
let tmp: string
process.env.RAPIDCODE_NO_OPEN = "1"
const A: Entry = { id: "mock/a", kind: "chat", ctx: 100000 }
const B: Entry = { id: "mock/b", kind: "chat", ctx: 100000 }

before(async () => {
  mock = await startMock()
})
after(async () => {
  await mock.close()
})
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rapidcode-test-"))
  process.env.RAPIDCODE_HOME = tmp
  mock.requests.length = 0
})

const client = () => new Client("sk-rr-v1-testkey123456", { base: mock.url, retryBaseMs: 1 })

test("a streamed turn returns text, usage and provider, and records both messages", async () => {
  const s = new Session({ model: A, cwd: tmp })
  let streamed = ""
  const out = await runChatTurn({ client: client(), session: s }, "hello", { onText: (t) => (streamed += t) })
  assert.equal(out.aborted, false)
  assert.equal(streamed, "ok:mock/a:2")
  assert.equal(out.result?.provider, "mockprov")
  assert.equal(out.result?.usage?.prompt_tokens_details?.cached_tokens, 100)
  assert.equal(out.result?.requestId, "req_mocka_1")
  assert.deepEqual(s.history.map((m) => m.role), ["user", "assistant"])
  assert.equal(s.totalCost, 0.001)
  const body = mock.chatRequests()[0].body
  assert.equal(body.stream, true)
  assert.deepEqual(body.stream_options, { include_usage: true })
  assert.deepEqual(body.transforms, ["middle-out"])
  assert.equal(body.messages[0].role, "system")
  assert.ok(body.messages[0].content.startsWith(SYSTEM_PROMPT))
  assert.match(body.messages[0].content, /The model answering right now is mock\/a/)
  assert.equal(mock.chatRequests()[0].headers.authorization, "Bearer sk-rr-v1-testkey123456")
})

test("switching chat model mid-conversation keeps history and the next reply comes from the new model", async () => {
  const s = new Session({ model: A, cwd: tmp })
  const deps = { client: client(), session: s }
  await runChatTurn(deps, "first")
  s.switchModel(B)
  const out = await runChatTurn(deps, "second")
  assert.equal(out.result?.message.content, "ok:mock/b:4")
  const second = mock.chatRequests()[1].body
  assert.equal(second.model, "mock/b")
  assert.deepEqual(
    second.messages.map((m: any) => [m.role, m.role === "system" ? m.content.slice(0, SYSTEM_PROMPT.length) : m.content]),
    [
      ["system", SYSTEM_PROMPT],
      ["user", "first"],
      ["assistant", "ok:mock/a:2"],
      ["user", "second"],
    ],
  )
  assert.equal(s.ledger.get("mock/a")?.requests, 1)
  assert.equal(s.ledger.get("mock/b")?.requests, 1)
})

test("a detour through a media model keeps the chat history and /chat target", async () => {
  const s = new Session({ model: A, cwd: tmp })
  const deps = { client: client(), session: s }
  await runChatTurn(deps, "first")
  s.switchModel({ id: "mock/img", kind: "image" })
  assert.equal(s.lastChatModel, "mock/a")
  assert.equal(s.history.length, 2)
  s.switchModel({ id: s.lastChatModel, kind: "chat" })
  const out = await runChatTurn(deps, "again")
  assert.equal(out.result?.message.content, "ok:mock/a:4")
})

test("402 maps to ApiError with request id, history untouched, clear advice", async () => {
  const s = new Session({ model: { id: "mock/error-402", kind: "chat" }, cwd: tmp })
  await assert.rejects(runChatTurn({ client: client(), session: s }, "hi"), (e: unknown) => {
    assert.ok(e instanceof ApiError)
    assert.equal(e.status, 402)
    assert.equal(e.requestId, "req_402")
    const line = explain(e)
    assert.match(line, /^402 /)
    assert.match(line, /Nothing was billed/)
    assert.match(line, /\(req_402\)$/)
    return true
  })
  assert.equal(s.history.length, 0)
})

test("402 key cap gets key-specific advice", async () => {
  const s = new Session({ model: { id: "mock/key-cap", kind: "chat" }, cwd: tmp })
  await assert.rejects(runChatTurn({ client: client(), session: s }, "hi"), (e: unknown) => {
    assert.match(explain(e), /spending limit/)
    return true
  })
})

test("429 is retried and then succeeds", async () => {
  const s = new Session({ model: { id: "mock/rate-limit", kind: "chat" }, cwd: tmp })
  const out = await runChatTurn({ client: client(), session: s }, "hi")
  assert.equal(out.result?.message.content, "ok:mock/rate-limit:2")
  assert.equal(mock.chatRequests().length, 2)
})

test("malformed SSE lines and comments are skipped", async () => {
  const s = new Session({ model: { id: "mock/malformed-sse", kind: "chat" }, cwd: tmp })
  const out = await runChatTurn({ client: client(), session: s }, "hi")
  assert.equal(out.result?.message.content, "survived")
})

test("an error inside the stream fails the turn and leaves history valid", async () => {
  const s = new Session({ model: { id: "mock/mid-error", kind: "chat" }, cwd: tmp })
  await assert.rejects(runChatTurn({ client: client(), session: s }, "hi"), (e: unknown) => {
    assert.ok(e instanceof ApiError)
    assert.equal(e.code, "provider_error")
    assert.equal(e.status, 502)
    return true
  })
  assert.equal(s.history.length, 0)
})

test("aborting mid-stream keeps the partial reply as a valid pair", async () => {
  const s = new Session({ model: { id: "mock/slow", kind: "chat" }, cwd: tmp })
  const ctrl = new AbortController()
  const out = await runChatTurn({ client: client(), session: s }, "hi", { signal: ctrl.signal, onText: () => ctrl.abort() })
  assert.equal(out.aborted, true)
  assert.deepEqual(s.history.map((m) => m.role), ["user", "assistant"])
  assert.match(String(s.history[1].content), /^partial .*interrupted/s)
})

test("network failure becomes ApiError status 0", async () => {
  const s = new Session({ model: A, cwd: tmp })
  const dead = new Client("k", { base: "http://127.0.0.1:1/api/v1", retryBaseMs: 1 })
  await assert.rejects(runChatTurn({ client: dead, session: s }, "hi"), (e: unknown) => {
    assert.ok(e instanceof ApiError)
    assert.equal(e.status, 0)
    assert.match(explain(e), /Network error/)
    return true
  })
})

async function fill(s: Session, turns: number) {
  const deps = { client: client(), session: s }
  for (let i = 0; i < turns; i++) await runChatTurn(deps, `turn ${i} ` + "x".repeat(200))
}

test("compaction summarises older turns, keeps recent ones and bills a separate ledger line", async () => {
  const s = new Session({ model: A, cwd: tmp })
  await fill(s, 5)
  const r = await compactHistory({ client: client(), session: s }, { keepTurns: 2 })
  assert.equal(r.compacted, true)
  assert.ok(r.after < r.before)
  assert.match(String(s.history[0].content), /^\[Summary of earlier conversation\]\nSUMMARY\(/)
  assert.equal(s.history[1].role, "assistant")
  assert.deepEqual(s.history.slice(2).map((m) => m.role), ["user", "assistant", "user", "assistant"])
  assert.match(String(s.history[2].content), /^turn 3/)
  assert.ok(s.ledger.get("mock/a · compaction"))
  assert.equal(s.compactions, 1)
})

test("switching to a model with a smaller window triggers compaction before the next turn", async () => {
  const s = new Session({ model: A, cwd: tmp })
  await fill(s, 4)
  s.switchModel({ id: "mock/small", kind: "chat", ctx: 400 })
  const notes: string[] = []
  const r = await ensureFits({ client: client(), session: s }, "next", (n) => notes.push(n))
  assert.ok(r?.compacted)
  assert.match(notes[0], /over 80% of mock\/small/)
  const summaryReq = mock.chatRequests().at(-1)!.body
  assert.equal(summaryReq.model, "mock/small")
  const out = await runChatTurn({ client: client(), session: s }, "next")
  assert.match(String(out.result?.message.content), /^ok:mock\/small:/)
})

test("nothing to compact on a short history", async () => {
  const s = new Session({ model: A, cwd: tmp })
  await fill(s, 1)
  const r = await compactHistory({ client: client(), session: s }, { keepTurns: 2 })
  assert.equal(r.compacted, false)
})

test("session log round-trips history, model, last chat model, compaction and spend", async () => {
  const s = new Session({ model: A, cwd: tmp, store: SessionStore.create(tmp, "abc123") })
  await fill(s, 3)
  s.switchModel(B)
  await runChatTurn({ client: client(), session: s }, "on b")
  await compactHistory({ client: client(), session: s }, { keepTurns: 1 })
  s.switchModel({ id: "mock/img", kind: "image" })

  const files = listSessions({ cwd: tmp })
  assert.equal(files.length, 1)
  const loaded = loadSession(files[0].file)
  const r = Session.resume(loaded, (id) => (id === "mock/b" ? B : undefined), A)
  assert.deepEqual(r.history, s.history)
  assert.equal(r.model.id, "mock/img")
  assert.equal(r.model.kind, "image")
  assert.equal(r.lastChatModel, "mock/b")
  assert.equal(r.compactions, 1)
  assert.ok(Math.abs(r.totalCost - s.totalCost) < 1e-12)
  // the resumed session keeps appending to the same file
  r.switchModel(B)
  await runChatTurn({ client: client(), session: r }, "after resume")
  assert.equal(loadSession(files[0].file).history.length, r.history.length)
})

test("catalog: network once, then disk cache; stale cache refreshes in the background", async () => {
  const file = path.join(tmp, "catalog.json")
  const first = await getCatalog({ base: mock.url, file })
  assert.equal(first.fromCache, false)
  assert.ok(findExact(first.entries, "mock/a"))
  assert.ok(findExact(first.entries, "mock/img"))
  assert.equal(findExact(first.entries, "mock/gone"), undefined)
  const n = mock.requests.length
  const second = await getCatalog({ base: mock.url, file })
  assert.equal(second.fromCache, true)
  assert.equal(mock.requests.length, n)
  const stale = await getCatalog({ base: mock.url, file, now: Date.now() + 7 * 3600_000 })
  assert.ok(stale.refreshing)
  await stale.refreshing
  assert.ok(mock.requests.length > n)
})

test("catalog offline with no cache returns an empty list and the error", async () => {
  const st = await getCatalog({ base: "http://127.0.0.1:1/api/v1", file: path.join(tmp, "none.json") })
  assert.equal(st.entries.length, 0)
  assert.ok(st.error)
})

async function drive(lines: string[], session: Session, catalog: Entry[] = [A, B, { id: "mock/img", kind: "image" }]) {
  const input = new PassThrough()
  const output = new PassThrough()
  let text = ""
  output.on("data", (d) => (text += d))
  const repl = new Repl({ client: client(), session, catalog: { entries: catalog, fromCache: true }, cwd: tmp, base: mock.url, input, output, sessionLogs: true })
  const done = repl.loop()
  input.end(lines.join("\n") + "\n")
  const code = await done
  return { code, text, repl }
}

test("REPL: chat, switch model, chat again, context and cost; history survives the switch", async () => {
  const s = new Session({ model: A, cwd: tmp, store: SessionStore.create(tmp, "repl01") })
  const { code, text, repl } = await drive(["hello", "/model mock/b", "again", "/context", "/cost", "/exit"], s)
  assert.equal(code, 0)
  assert.match(text, /ok:mock\/a:2/)
  assert.match(text, /switched to mock\/b/)
  assert.match(text, /history kept: 2 messages/)
  assert.match(text, /ok:mock\/b:4/)
  assert.match(text, /4 messages, 2 user turns/)
  assert.match(text, /total \$/)
  assert.match(text, /rapidcode --continue/)
  assert.equal(repl.session.history.length, 4)
})

test("REPL: continuation lines, // escape, unknown command suggestion, /chat back", async () => {
  const s = new Session({ model: A, cwd: tmp })
  const { text } = await drive(["line one \\", "line two", "//literal", "/modle", "/model mock/img", "/chat", "/exit"], s)
  assert.equal(mock.chatRequests()[0].body.messages[1].content, "line one \nline two")
  assert.equal(mock.chatRequests()[1].body.messages.at(-1).content, "/literal")
  assert.match(text, /unknown command \/modle\. Did you mean \/model\?/)
  assert.match(text, /switched to mock\/img \[image\]/)
  assert.match(text, /switched to mock\/a \[chat\]/)
})

test("REPL: an image prompt is noted in history so the chat model knows about it", async () => {
  const cwd = tmp
  const prev = process.cwd()
  process.chdir(cwd)
  try {
    const s = new Session({ model: { id: "mock/img", kind: "image" }, cwd })
    const { text, repl } = await drive(["a red fox", "/chat", "what did you make?", "/exit"], s)
    assert.match(text, /image · \$0\.0200 /)
    const h = repl.session.history
    assert.match(String(h[0].content), /^\[image request to mock\/img\] a red fox/)
    assert.match(String(h[1].content), /saved: rapidcode-output/)
    const last = mock.chatRequests().at(-1)!.body
    assert.equal(last.messages.length, 4)
  } finally {
    process.chdir(prev)
  }
})

test("REPL: /clear starts a new conversation and /resume brings the old one back", async () => {
  const s = new Session({ model: A, cwd: tmp, store: SessionStore.create(tmp, "old001") })
  const { text, repl } = await drive(["remember 42", "/clear", "/resume 1", "/exit"], s)
  assert.match(text, /new conversation/)
  assert.match(text, /resumed 2 messages on mock\/a/)
  assert.equal(repl.session.history.length, 2)
  assert.equal(repl.session.history[0].content, "remember 42")
})
