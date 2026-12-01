import { test } from "node:test"
import assert from "node:assert/strict"
import { SseDecoder, ChatAccumulator } from "../../src/core/sse.js"
import { ApiError } from "../../src/core/errors.js"

const enc = new TextEncoder()

test("decoder joins lines split across chunks and handles CRLF", () => {
  const d = new SseDecoder()
  assert.deepEqual(d.push("data: {\"a\""), [])
  assert.deepEqual(d.push(":1}\r\n\r\ndata: [DO"), ['{"a":1}'])
  assert.deepEqual(d.push("NE]\n"), ["[DONE]"])
})

test("decoder handles a UTF-8 sequence split between chunks", () => {
  const bytes = enc.encode('data: {"t":"नमस्ते ✓"}\n')
  const d = new SseDecoder()
  const out: string[] = []
  for (let i = 0; i < bytes.length; i += 3) out.push(...d.push(bytes.subarray(i, i + 3)))
  assert.deepEqual(out.map((p) => JSON.parse(p).t), ["नमस्ते ✓"])
})

test("decoder skips comments and non-data fields, flushes a trailing partial line", () => {
  const d = new SseDecoder()
  assert.deepEqual(d.push(": keep-alive\nevent: x\nid: 3\n"), [])
  assert.deepEqual(d.push("data: last"), [])
  assert.deepEqual(d.end(), ["last"])
})

test("decoder rejects an over-long line", () => {
  const d = new SseDecoder(10)
  assert.throws(() => d.push("data: 0123456789abc"), (e: unknown) => e instanceof ApiError && e.code === "sse_line_too_long")
})

test("accumulator builds text and takes usage from a final chunk with empty choices", () => {
  const seen: string[] = []
  const a = new ChatAccumulator({ onText: (s) => seen.push(s) })
  a.apply(JSON.stringify({ provider: "p1", model: "m", choices: [{ delta: { content: "Hel" } }] }))
  a.apply(JSON.stringify({ choices: [{ delta: { content: "lo" }, finish_reason: "stop" }] }))
  a.apply(JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, cost: 0.01 } }))
  a.apply("[DONE]")
  const r = a.result("req_1")
  assert.deepEqual(seen, ["Hel", "lo"])
  assert.equal(r.message.content, "Hello")
  assert.equal(r.usage?.cost, 0.01)
  assert.equal(r.finish, "stop")
  assert.equal(r.provider, "p1")
  assert.equal(r.requestId, "req_1")
  assert.equal(a.done, true)
})

test("accumulator merges interleaved tool-call deltas by index and keeps extra_content", () => {
  const a = new ChatAccumulator()
  const sig = { google: { thought_signature: "abc" } }
  a.apply(JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c0", function: { name: "read", arguments: '{"pa' } }] } }] }))
  a.apply(JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1, id: "c1", function: { name: "grep", arguments: "{}" }, extra_content: sig }] } }] }))
  a.apply(JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a"}' } }] } }] }))
  const r = a.result()
  assert.equal(r.message.content, null)
  assert.deepEqual(r.message.tool_calls?.map((t) => [t.id, t.function.name, t.function.arguments]), [
    ["c0", "read", '{"path":"a"}'],
    ["c1", "grep", "{}"],
  ])
  assert.deepEqual(r.message.tool_calls?.[1].extra_content, sig)
})

test("accumulator throws on an error object inside the stream", () => {
  const a = new ChatAccumulator()
  assert.throws(
    () => a.apply(JSON.stringify({ error: { code: "provider_error", message: "boom", status: 503 } })),
    (e: unknown) => e instanceof ApiError && e.status === 503 && e.code === "provider_error",
  )
})

test("accumulator ignores junk and reads auto-router, transforms and warning fields", () => {
  const a = new ChatAccumulator()
  a.apply("not json")
  a.apply("42")
  a.apply(JSON.stringify({ auto_router: { chosen: "x/y" }, transforms_applied: ["middle-out"], warning: { code: "reasoning_consumed_budget" }, choices: [] }))
  const r = a.result()
  assert.equal(r.autoChosen, "x/y")
  assert.deepEqual(r.transforms, ["middle-out"])
  assert.equal(r.warning, "reasoning_consumed_budget")
})

test("reasoning deltas go to onReasoning, not into the reply", () => {
  const thoughts: string[] = []
  const a = new ChatAccumulator({ onReasoning: (s) => thoughts.push(s) })
  a.apply(JSON.stringify({ choices: [{ delta: { reasoning: "hmm" } }] }))
  a.apply(JSON.stringify({ choices: [{ delta: { reasoning_content: "ok", content: "A" } }] }))
  assert.deepEqual(thoughts, ["hmm", "ok"])
  assert.equal(a.result().message.content, "A")
})
