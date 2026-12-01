import { test } from "node:test"
import assert from "node:assert/strict"
import type { Msg } from "../../src/core/sse.js"
import { estimateMessages, estimateText, needsCompaction, renderTranscript, splitForCompaction, summaryMessages, windowOf } from "../../src/context/context.js"

const u = (s: string): Msg => ({ role: "user", content: s })
const a = (s: string): Msg => ({ role: "assistant", content: s })

test("estimate uses chars / 3.6 plus a small per-message overhead", () => {
  assert.equal(estimateText(""), 0)
  assert.equal(estimateText("x".repeat(36)), 10)
  assert.equal(estimateMessages([u("x".repeat(36)), a("x".repeat(36))]), 28)
  const withTool: Msg = { role: "assistant", content: null, tool_calls: [{ id: "1", type: "function", function: { name: "read", arguments: "x".repeat(36) } }] }
  assert.ok(estimateMessages([withTool]) > 10)
})

test("needsCompaction triggers past 80 percent of a known window only", () => {
  assert.equal(needsCompaction(801, 1000), true)
  assert.equal(needsCompaction(800, 1000), false)
  assert.equal(needsCompaction(1e9, undefined), false)
  assert.equal(windowOf({ id: "a", kind: "chat", ctx: 0 }), undefined)
  assert.equal(windowOf({ id: "a", kind: "chat", ctx: 5000 }), 5000)
})

test("split keeps the last N user turns and cuts only at user messages", () => {
  const tool: Msg[] = [
    { role: "assistant", content: null, tool_calls: [{ id: "t", type: "function", function: { name: "read", arguments: "{}" } }] },
    { role: "tool", content: "file body", tool_call_id: "t" },
    a("done"),
  ]
  const h = [u("1"), a("r1"), u("2"), ...tool, u("3"), a("r3")]
  const s = splitForCompaction(h, 2)!
  assert.deepEqual(s.head, [u("1"), a("r1")])
  assert.equal(s.tail[0].content, "2")
  assert.equal(s.tail.length, 6)
  assert.equal(splitForCompaction(h, 3), undefined)
  assert.deepEqual(splitForCompaction(h, 0)!.tail, [])
})

test("summary enters history as an alternating user/assistant pair", () => {
  const m = summaryMessages("  - fact  ")
  assert.deepEqual(m.map((x) => x.role), ["user", "assistant"])
  assert.equal(m[0].content, "[Summary of earlier conversation]\n- fact")
})

test("transcript labels roles and includes tool calls", () => {
  const t = renderTranscript([u("hi"), { role: "assistant", content: "", tool_calls: [{ id: "1", type: "function", function: { name: "grep", arguments: '{"q":1}' } }] }])
  assert.match(t, /USER:\nhi/)
  assert.match(t, /\[tool call grep\(\{"q":1\}\)\]/)
})
