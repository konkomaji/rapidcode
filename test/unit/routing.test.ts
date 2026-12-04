import { test } from "node:test"
import assert from "node:assert/strict"
import { parseSort, parseTier, parseTtl, routeExtra, routeHeaders } from "../../src/core/routing.js"
import { ChatAccumulator } from "../../src/core/sse.js"
import { parseBatchFile, summariseResults } from "../../src/commands/batch.js"
import { UsageError } from "../../src/commands/keys.js"

test("routeExtra: cost tier only for the auto router, sort merged with existing provider fields", () => {
  assert.equal(routeExtra("mock/a", {}), undefined)
  assert.deepEqual(routeExtra("mock/a", { costTier: "low" }), undefined, "tier is meaningless for a fixed model")
  assert.deepEqual(routeExtra("rapidrouter/auto", { costTier: "low" }), { auto: { cost_tier: "low" } })
  assert.deepEqual(routeExtra("openrouter/auto", { costTier: "high" }), { auto: { cost_tier: "high" } })
  assert.deepEqual(routeExtra("mock/a", { sort: "throughput" }, { provider: { require_parameters: true } }), { provider: { require_parameters: true, sort: "throughput" } })
  assert.deepEqual(routeExtra("mock/a", {}, { provider: { require_parameters: true } }), { provider: { require_parameters: true } })
  assert.equal(routeHeaders({}), undefined)
  assert.deepEqual(routeHeaders({ responseCacheTtl: 600 }), { "X-RR-Cache": "true", "X-RR-Cache-TTL": "600" })
})

test("parse tier, sort and ttl", () => {
  assert.equal(parseTier("LOW"), "low")
  assert.equal(parseTier("cheap"), undefined)
  assert.equal(parseSort("latency"), "latency")
  assert.equal(parseSort("fast"), undefined)
  assert.equal(parseTtl("300"), 300)
  assert.equal(parseTtl("10m"), 600)
  assert.equal(parseTtl("1h"), 3600)
  assert.equal(parseTtl("1d"), 86400)
  assert.equal(parseTtl("2d"), undefined, "over the 24 h maximum")
  assert.equal(parseTtl("0"), undefined)
  assert.equal(parseTtl("ten"), undefined)
})

test("accumulator: a whole (non-streamed) reply with several tool calls keeps each call", () => {
  const acc = new ChatAccumulator()
  acc.apply(
    JSON.stringify({
      model: "mock/a",
      auto_router: { bucket: "code", chosen: "mock/a" },
      choices: [{ message: { role: "assistant", content: null, tool_calls: [
        { id: "c1", type: "function", function: { name: "read_file", arguments: '{"path":"a"}' } },
        { id: "c2", type: "function", function: { name: "grep", arguments: '{"pattern":"x"}' } },
      ] }, finish_reason: "tool_calls" }],
    }),
  )
  const r = acc.result()
  assert.equal(r.message.tool_calls?.length, 2)
  assert.deepEqual(r.message.tool_calls!.map((t) => t.function.name), ["read_file", "grep"])
  assert.equal(r.autoBucket, "code")
  assert.equal(r.autoChosen, "mock/a")
})

test("batch file: prompts, messages, bodies, ids, model fill-in and limits", () => {
  const items = parseBatchFile(
    ["# comment", "Summarise A", '{"prompt":"B","custom_id":"b"}', '{"messages":[{"role":"user","content":"C"}],"model":"x/y"}', '{"body":{"model":"z/w","messages":[]}}', ""].join("\n"),
    { model: "mock/a", system: "Be brief.", maxTokens: 100 },
  )
  assert.deepEqual(items.map((i) => i.custom_id), ["item-1", "b", "item-3", "item-4"])
  assert.deepEqual(items[0].body, { messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "Summarise A" }], model: "mock/a", max_tokens: 100 })
  assert.equal(items[2].body.model, "x/y")
  assert.equal(items[3].body.model, "z/w")
  assert.throws(() => parseBatchFile("just text"), /no model/)
  assert.throws(() => parseBatchFile("{bad", { model: "m" }), /line 1: not valid JSON/)
  assert.throws(() => parseBatchFile('{"x":1}', { model: "m" }), /needs "prompt"/)
  assert.throws(() => parseBatchFile('{"prompt":"a","custom_id":"k"}\n{"prompt":"b","custom_id":"k"}', { model: "m" }), /used twice/)
  assert.throws(() => parseBatchFile('{"body":{"model":"m","stream":true}}'), /streaming/)
  assert.throws(() => parseBatchFile("", { model: "m" }), UsageError)
  assert.throws(() => parseBatchFile(Array.from({ length: 501 }, (_, i) => `p${i}`).join("\n"), { model: "m" }), /at most 500/)
})

test("batch results summary counts, costs and previews", () => {
  const s = summariseResults(
    [
      JSON.stringify({ custom_id: "a", response: { choices: [{ message: { content: "hello" } }], usage: { cost: 0.002 } } }),
      JSON.stringify({ custom_id: "b", error: { message: "Balance too low" } }),
      "not json",
      "",
    ].join("\n"),
  )
  assert.equal(s.ok, 1)
  assert.equal(s.failed, 1)
  assert.equal(s.cost, 0.002)
  assert.equal(s.preview.length, 2)
})
