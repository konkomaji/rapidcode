import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { ApiError, redact } from "../../src/core/errors.js"
import { validateBase, resolveKey, resolveStartModel, loadProjectSettings, updateConfig, loadConfig } from "../../src/core/config.js"
import { explain } from "../../src/tui/errors.js"
import { sanitize, shortCwd } from "../../src/tui/ui.js"
import { parseSlash, suggest, editDistance } from "../../src/commands/slash.js"
import { parseArgs } from "../../src/args.js"
import { Session } from "../../src/session/session.js"
import { SessionStore, listSessions, loadSession } from "../../src/session/store.js"

test("redact removes runtime keys, management keys and bearer tokens", () => {
  const s = redact("key sk-rr-v1-abcDEF123456 mgmt sk-rr-mgmt-zzzzzzzz99 hdr Authorization: Bearer abc.def.ghi123")
  assert.doesNotMatch(s, /abcDEF123456|zzzzzzzz99|abc\.def\.ghi123/)
  assert.match(s, /\[redacted-key\].*\[redacted-key\].*Bearer \[redacted\]/)
})

test("explain maps statuses and codes to one-line advice with the request id", () => {
  const cases: [ApiError, RegExp][] = [
    [new ApiError(401, "unauthorized", "x"), /^401 .*\/key/],
    [new ApiError(402, "key_limit_reached", "x"), /spending limit/],
    [new ApiError(402, "insufficient", "x"), /\/topup/],
    [new ApiError(403, "budget_exceeded", "x"), /budget/],
    [new ApiError(403, "guardrail_blocked", "x"), /guardrail/],
    [new ApiError(404, "model_not_found", "x"), /\/models/],
    [new ApiError(429, "free_tier_exhausted", "x"), /midnight IST/],
    [new ApiError(429, "rate_limited", "x"), /Rate limited/],
    [new ApiError(503, "upstream", "x"), /^503 .*failover/],
    [new ApiError(0, "network", "x"), /Network error/],
  ]
  for (const [e, re] of cases) assert.match(explain(e), re, e.code)
  assert.match(explain(new ApiError(500, "x", "y", "req_9")), /\(req_9\)$/)
  assert.doesNotMatch(explain(new ApiError(400, "bad", "echo sk-rr-v1-secret12345")), /secret12345/)
})

test("base URL must be https, except loopback", () => {
  assert.equal(validateBase("https://rapidrouter.ai/api/v1/"), "https://rapidrouter.ai/api/v1")
  assert.ok(validateBase("http://localhost:8787/api/v1"))
  assert.ok(validateBase("http://127.0.0.1:1/x"))
  assert.throws(() => validateBase("http://evil.example/api"), /https/)
  assert.throws(() => validateBase("not a url"), /valid URL/)
})

test("key and model precedence; project settings cannot supply a key", () => {
  assert.equal(resolveKey({ apiKey: "cfg" }, { RAPIDROUTER_API_KEY: "env" }), "env")
  assert.equal(resolveKey({ apiKey: "cfg" }, {}), "cfg")
  assert.equal(resolveKey({}, { RAPIDROUTER_API_KEY: "  " }), undefined)
  const cfg = { model: "cfg/m" }
  assert.equal(resolveStartModel({ flag: "f/m", cfg, project: { model: "p/m" } }, { RAPIDCODE_MODEL: "e/m" }), "f/m")
  assert.equal(resolveStartModel({ cfg, project: { model: "p/m" } }, { RAPIDCODE_MODEL: "e/m" }), "e/m")
  assert.equal(resolveStartModel({ cfg, project: { model: "p/m" } }, {}), "p/m")
  assert.equal(resolveStartModel({ cfg, project: {} }, {}), "cfg/m")
  assert.equal(resolveStartModel({ cfg: {}, project: {} }, {}), "rapidrouter/auto")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-proj-"))
  fs.mkdirSync(path.join(dir, ".rapidcode"))
  fs.writeFileSync(path.join(dir, ".rapidcode", "settings.json"), JSON.stringify({ model: "p/m", apiKey: "stolen", baseUrl: "http://x" }))
  assert.deepEqual(loadProjectSettings(dir), { model: "p/m" })
})

test("updateConfig merges and keeps unknown keys", () => {
  process.env.RAPIDCODE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "rc-home-"))
  updateConfig({ apiKey: "k", defaults: { image: "a" }, custom: 1 })
  updateConfig({ model: "m", defaults: { tts: "b" } })
  assert.deepEqual(loadConfig(), { apiKey: "k", defaults: { image: "a", tts: "b" }, custom: 1, model: "m" })
})

test("sanitize strips terminal control sequences but keeps text, newlines and tabs", () => {
  assert.equal(sanitize("a\x1b[31mred\x1b]0;title\x07\tb\nc\r\n\x9bX"), "a[31mred]0;title\tb\nc\r\nX")
  assert.equal(sanitize("नमस्ते ✓"), "नमस्ते ✓")
  assert.equal(shortCwd("/home/u/proj", "/home/u"), "~/proj")
})

test("slash parsing and suggestions", () => {
  assert.deepEqual(parseSlash("/Model  claude sonnet "), { name: "model", args: "claude sonnet" })
  assert.deepEqual(parseSlash("/"), { name: "", args: "" })
  assert.equal(editDistance("kitten", "sitting"), 3)
  assert.equal(suggest("modle", ["model", "models", "cost"]), "model")
  assert.equal(suggest("co", ["model", "cost", "compact"]), "cost")
  assert.equal(suggest("zzzzzz", ["model", "cost"]), undefined)
})

test("argument parsing", () => {
  assert.deepEqual(parseArgs(["-m", "a/b", "-c"]), { model: "a/b", cont: true })
  assert.deepEqual(parseArgs(["--model=x/y"]), { model: "x/y" })
  assert.equal(parseArgs(["--model"]).error, "--model needs a value")
  assert.equal(parseArgs(["--wat"]).error, "unknown option: --wat")
  assert.equal(parseArgs(["-p", "hi"]).print, "hi")
})

test("session store writes nothing until there is a message, and redacts secrets", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-sess-"))
  const store = SessionStore.create(dir, "s1", dir)
  const s = new Session({ model: { id: "x/y", kind: "chat" }, cwd: dir, store })
  s.switchModel({ id: "x/z", kind: "chat" })
  assert.equal(fs.readdirSync(dir).length, 0)
  s.append([{ role: "user", content: "my key is sk-rr-v1-abcdefgh1234" }])
  const files = listSessions({ dir, cwd: dir })
  assert.equal(files.length, 1)
  const raw = fs.readFileSync(files[0].file, "utf8")
  assert.doesNotMatch(raw, /abcdefgh1234/)
  const loaded = loadSession(files[0].file)
  assert.equal(loaded.modelId, "x/z")
  assert.equal(loaded.history.length, 1)
  assert.equal(listSessions({ dir, cwd: path.join(dir, "other") }).length, 0)
})

test("a torn last line in a session file is skipped", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-torn-"))
  const f = path.join(dir, "x.jsonl")
  fs.writeFileSync(f, JSON.stringify({ t: "meta", v: 1, id: "x", cwd: dir, startedAt: "" }) + "\n" + JSON.stringify({ t: "msg", at: "", msg: { role: "user", content: "hi" } }) + '\n{"t":"msg","at":"","msg":{"ro')
  assert.equal(loadSession(f).history.length, 1)
})

test("ledger adds usage per label, computes cache savings and total", () => {
  const s = new Session({ model: { id: "a", kind: "chat" }, cwd: "." })
  s.addUsage("a", "chat", { prompt_tokens: 10, completion_tokens: 2, cost: 0.002, cost_without_cache: 0.005, prompt_tokens_details: { cached_tokens: 8 } })
  s.addUsage("a", "chat", { prompt_tokens: 10, completion_tokens: 2, cost: 0.001 })
  s.addUsage("img", "image", undefined, 0.02)
  const row = s.ledger.get("a")!
  assert.equal(row.requests, 2)
  assert.equal(row.cached, 8)
  assert.ok(Math.abs(row.saved - 0.003) < 1e-12)
  assert.ok(Math.abs(s.totalCost - 0.023) < 1e-12)
})
