import { test } from "node:test"
import assert from "node:assert/strict"
import { findExact, search, describe, type Entry } from "../../src/core/catalog.js"

const cat: Entry[] = [
  { id: "anthropic/claude-sonnet-5", kind: "chat", provider: "anthropic", inPerM: 2, outPerM: 10, ctx: 200000, tools: true },
  { id: "anthropic/claude-haiku-5-5", kind: "chat", provider: "anthropic", inPerM: 0.1, outPerM: 0.5, tools: true },
  { id: "google/gemma-4-31b-it", kind: "chat", provider: "google", free: true },
  { id: "google/gemini-2.5-flash-image", kind: "image", provider: "google" },
  { id: "openai/tts-1", kind: "tts", provider: "openai" },
]

test("findExact matches ids case-insensitively", () => {
  assert.equal(findExact(cat, "Anthropic/Claude-Sonnet-5")?.id, "anthropic/claude-sonnet-5")
  assert.equal(findExact(cat, "nope/nothing"), undefined)
})

test("findExact resolves the :free variant only for models that have one", () => {
  const e = findExact(cat, "google/gemma-4-31b-it:free")
  assert.equal(e?.id, "google/gemma-4-31b-it:free")
  assert.equal(e?.inPerM, 0)
  assert.equal(findExact(cat, "anthropic/claude-sonnet-5:free"), undefined)
})

test("search needs every token to match id, kind or provider", () => {
  assert.deepEqual(search(cat, "claude sonnet").map((e) => e.id), ["anthropic/claude-sonnet-5"])
  assert.deepEqual(search(cat, "image").map((e) => e.id), ["google/gemini-2.5-flash-image"])
  assert.equal(search(cat, "google chat").length, 1)
  assert.equal(search(cat, "zzz").length, 0)
})

test("search sorts shorter ids first", () => {
  const ids = search(cat, "anthropic").map((e) => e.id)
  assert.deepEqual(ids, [...ids].sort((a, b) => a.length - b.length || a.localeCompare(b)))
})

test("describe summarises chat price and capabilities, media shows provider", () => {
  assert.match(describe(cat[0]), /\$2\/\$10 per M/)
  assert.match(describe(cat[0]), /tools/)
  assert.equal(describe(cat[3]), "google")
})
