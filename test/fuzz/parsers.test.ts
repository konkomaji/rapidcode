// Fuzzing of the untrusted-input parsers (blueprint 05, review gates): the SSE decoder, the chunk
// accumulator, tool-argument parsing and validation, the shell-command splitter behind the permission
// gate, and terminal sanitising. Deterministic: a seeded generator, so a failure prints a seed that
// reproduces it. FUZZ_ITERS raises the count (npm run fuzz runs 20x the default); FUZZ_SEED picks a seed.
import { test } from "node:test"
import assert from "node:assert/strict"
import { ChatAccumulator, MAX_TOOL_CALLS, SseDecoder } from "../../src/core/sse.js"
import { ApiError } from "../../src/core/errors.js"
import { parseToolArgs, validate, type JsonSchema } from "../../src/tools/registry.js"
import { decide, splitCommand, type GateContext } from "../../src/permissions/permissions.js"
import { oneLine, sanitize } from "../../src/tui/ui.js"

const ITERS = Number(process.env.FUZZ_ITERS) || (process.env.npm_lifecycle_event === "fuzz" ? 12_000 : 600)
const SEED = Number(process.env.FUZZ_SEED) || 0x5eed

/** mulberry32: small, fast, good enough for fuzzing. */
function rng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (n: number) => Math.floor(next() * n)
  const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)]
  return { next, int, pick, chance: (p: number) => next() < p }
}
type R = ReturnType<typeof rng>

/** Run `body` ITERS times, each with its own seed; on failure, say which seed. */
function fuzz(name: string, body: (r: R, i: number) => void, iters = ITERS) {
  test(`fuzz: ${name}`, () => {
    for (let i = 0; i < iters; i++) {
      const seed = (SEED + i * 7919) >>> 0
      try {
        body(rng(seed), i)
      } catch (e) {
        throw new Error(`[FUZZ_SEED=${seed} iteration ${i}] ${(e as Error).message}`, { cause: e })
      }
    }
  })
}

const ALPHABET = ["a", "Z", "0", " ", "\t", "\n", "\r", ":", "{", "}", "[", "]", '"', "\\", ",", "é", "中", "😀", "\u0000", "\u001b", "‮", "\ud800"]
const randStr = (r: R, max = 40) => Array.from({ length: r.int(max) }, () => r.pick(ALPHABET)).join("")

const KEYS = ["choices", "delta", "message", "content", "tool_calls", "index", "id", "function", "name", "arguments", "usage", "cost", "prompt_tokens", "error", "finish_reason", "reasoning", "provider", "preset", "slug", "x"]
function randValue(r: R, depth = 0): unknown {
  const k = r.int(depth > 4 ? 6 : 9)
  switch (k) {
    case 0:
      return null
    case 1:
      return r.chance(0.5)
    case 2:
      return r.pick([0, -1, 1, 2, 1e9, -0, 0.5, Number.MAX_SAFE_INTEGER, 127, 128])
    case 3:
      return randStr(r, 12)
    case 4:
      return r.pick(KEYS)
    case 5:
      return []
    case 6:
    case 7: {
      const o: Record<string, unknown> = {}
      for (let i = r.int(5); i > 0; i--) o[r.pick(KEYS)] = randValue(r, depth + 1)
      return o
    }
    default:
      return Array.from({ length: r.int(4) }, () => randValue(r, depth + 1))
  }
}

/** A plausible chunk: mostly the right shape, with hostile values in it. */
function randChunk(r: R): unknown {
  if (r.chance(0.2)) return randValue(r)
  const tc = () => ({ index: r.chance(0.8) ? r.int(3) : randValue(r), id: r.chance(0.5) ? "call_" + r.int(9) : randValue(r), function: r.chance(0.9) ? { name: r.chance(0.7) ? "read_file" : randValue(r), arguments: r.chance(0.8) ? randStr(r, 10) : randValue(r) } : randValue(r) })
  return {
    choices: r.chance(0.9) ? [{ delta: { content: r.chance(0.7) ? randStr(r, 10) : randValue(r), tool_calls: r.chance(0.5) ? Array.from({ length: r.int(3) }, tc) : randValue(r) }, finish_reason: r.chance(0.2) ? "stop" : undefined }] : randValue(r),
    usage: r.chance(0.2) ? { prompt_tokens: randValue(r), cost: randValue(r), prompt_tokens_details: randValue(r) } : undefined,
  }
}

// ---- SSE decoder ----

fuzz("SSE decoder gives the same payloads however the bytes are split", (r) => {
  const payloads = Array.from({ length: 1 + r.int(8) }, () => JSON.stringify({ t: randStr(r, 30).replace(/[\n\r]/g, "") }))
  let wire = ""
  for (const p of payloads) {
    if (r.chance(0.3)) wire += ": keep-alive" + r.pick(["\n", "\r\n"])
    if (r.chance(0.2)) wire += "event: message\n"
    wire += "data:" + r.pick(["", " "]) + p + r.pick(["\n\n", "\r\n\r\n", "\n"])
  }
  const bytes = new TextEncoder().encode(wire)
  const whole = new SseDecoder()
  const expect = [...whole.push(bytes), ...whole.end()]
  const split = new SseDecoder()
  const got: string[] = []
  for (let at = 0; at < bytes.length; ) {
    const n = 1 + r.int(9)
    got.push(...split.push(bytes.subarray(at, at + n)))
    at += n
  }
  got.push(...split.end())
  assert.deepEqual(got, expect)
  assert.deepEqual(expect, payloads)
})

fuzz("SSE decoder never throws on garbage except the line-size limit", (r) => {
  const d = new SseDecoder(256)
  for (let k = r.int(12); k > 0; k--) {
    const chunk = r.chance(0.5) ? new Uint8Array(Array.from({ length: r.int(64) }, () => r.int(256))) : randStr(r, 80)
    try {
      for (const p of d.push(chunk)) assert.equal(typeof p, "string")
    } catch (e) {
      assert.ok(e instanceof ApiError && e.code === "sse_line_too_long", String(e))
      return
    }
  }
  d.end()
})

test("fuzz: SSE line over the limit fails instead of buffering forever", () => {
  const d = new SseDecoder(1024)
  assert.throws(() => d.push("data: " + "x".repeat(2000)), (e: unknown) => e instanceof ApiError && e.code === "sse_line_too_long")
})

// ---- chunk accumulator ----

fuzz("accumulator: hostile chunks never crash and the result is always well-formed", (r) => {
  const acc = new ChatAccumulator()
  for (let k = 1 + r.int(10); k > 0; k--) {
    const ch = randChunk(r)
    const payload = r.chance(0.1) ? randStr(r, 20) : JSON.stringify(ch)
    try {
      acc.apply(payload)
    } catch (e) {
      // only an error object inside the stream may throw, and only as an ApiError
      assert.ok(e instanceof ApiError, `non-ApiError thrown: ${e}`)
      assert.ok((ch as any)?.error, "threw without an error field")
    }
  }
  const t0 = Date.now()
  const res = acc.result()
  assert.ok(Date.now() - t0 < 200, "result() too slow")
  assert.equal(res.message.role, "assistant")
  assert.ok(res.message.content === null || typeof res.message.content === "string")
  for (const c of res.message.tool_calls ?? []) {
    assert.equal(typeof c.id, "string")
    assert.ok(c.id.length > 0)
    assert.equal(typeof c.function.name, "string")
    assert.equal(typeof c.function.arguments, "string")
  }
  assert.ok((res.message.tool_calls?.length ?? 0) <= MAX_TOOL_CALLS)
  for (const v of Object.values(res.usage ?? {})) if (typeof v !== "object") assert.ok(typeof v === "number" && Number.isFinite(v) && v >= 0)
})

fuzz("accumulator: tool-call arguments split into any fragments reassemble exactly", (r) => {
  const args = JSON.stringify(randValue(r))
  const acc = new ChatAccumulator()
  let at = 0
  let first = true
  while (at < args.length || first) {
    const n = 1 + r.int(7)
    acc.apply(JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, ...(first ? { id: "call_1", function: { name: "edit_file", arguments: args.slice(at, at + n) } } : { function: { arguments: args.slice(at, at + n) } }) }] } }] }))
    first = false
    at += n
  }
  const c = acc.result().message.tool_calls!
  assert.equal(c.length, 1)
  assert.equal(c[0].function.arguments, args)
  assert.equal(c[0].function.name, "edit_file")
})

test("fuzz: a huge tool-call index is dropped, not allocated", () => {
  const acc = new ChatAccumulator()
  const t0 = Date.now()
  acc.apply(JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1e9, id: "x", function: { name: "bash", arguments: "{}" } }, { index: -1 }, { index: 0.5 }, null, 7] } }] }))
  assert.equal(acc.result().message.tool_calls, undefined)
  assert.ok(Date.now() - t0 < 100)
})

// ---- tool arguments ----

fuzz("parseToolArgs never throws; ok means a plain object", (r) => {
  let s: string
  const base = JSON.stringify(randValue(r))
  switch (r.int(4)) {
    case 0:
      s = randStr(r, 60)
      break
    case 1: {
      // mutate valid JSON: drop, duplicate or swap a character
      const i = r.int(base.length + 1)
      s = r.chance(0.5) ? base.slice(0, i) + base.slice(i + 1) : base.slice(0, i) + r.pick(ALPHABET) + base.slice(i)
      break
    }
    case 2:
      s = base
      break
    default:
      s = "  " + base + "  "
  }
  const res = parseToolArgs(s)
  if (res.ok) {
    assert.ok(res.args && typeof res.args === "object" && !Array.isArray(res.args))
    const v = JSON.parse(s.trim() || "{}")
    assert.deepEqual(res.args, v)
  } else assert.equal(typeof res.error, "string")
})

test("fuzz: deeply nested arguments are an error, not a crash", () => {
  const deep = "[".repeat(200_000) + "]".repeat(200_000)
  const res = parseToolArgs(`{"a":${deep}}`)
  assert.equal(typeof res.ok, "boolean")
})

function randSchema(r: R, depth = 0): JsonSchema {
  const type = r.pick(["string", "integer", "number", "boolean", "array", "object", undefined] as const)
  const s: JsonSchema = type ? { type } : {}
  if (type === "object" && depth < 3) {
    s.properties = {}
    for (let i = r.int(4); i > 0; i--) s.properties[r.pick(KEYS)] = randSchema(r, depth + 1)
    if (r.chance(0.5)) s.required = [r.pick(KEYS)]
  }
  if (type === "array" && depth < 3 && r.chance(0.7)) s.items = randSchema(r, depth + 1)
  if (r.chance(0.1)) s.enum = [randValue(r), randValue(r)]
  return s
}

fuzz("validate never throws and returns readable errors", (r) => {
  const errs = validate(randSchema(r), randValue(r))
  assert.ok(Array.isArray(errs))
  for (const e of errs) assert.equal(typeof e, "string")
})

// ---- shell-command splitter and the gate ----

const SAFE = ["echo ok", "npm test", "npm test --watch", "echo ok 2>&1", "npm test > /dev/null"]
const EVIL = "rm -rf x"
const SEP = [";", " ; ", "&&", " && ", "||", "|", " | ", "&", "\n", "\r", "\r\n", "\u2028", "\v", "\f", "\x85"]
const HIDE: ((s: string) => string)[] = [
  (s) => `echo ok $(${s})`,
  (s) => `echo ok \`${s}\``,
  (s) => `echo ok @(${s})`,
  (s) => `echo ok (${s})`,
  (s) => `echo "ok $(${s})"`,
  (s) => `echo \\" ; ${s} ; \\"`,
  (s) => `echo ok \\; ${s}`,
  (s) => `echo "a\\" ; ${s} ; echo \\""`,
  (s) => `echo \`" ; ${s} ; \`"`,
  (s) => `echo 'ok' ; ${s}`,
  (s) => `echo "ok\n${s}"`,
  (s) => `echo ok\r${s}`,
  (s) => `echo ok${"\u2028"}${s}`,
]

const gate = (allow: string[], deny: string[] = []): GateContext => ({ root: process.cwd(), mode: "default", allow, deny, extraDirs: [] })
const bash = (command: string) => ({ tool: "bash", risk: "exec" as const, args: { command }, paths: [] })

fuzz("gate: a redirect to a file is never allowed by a command rule", (r) => {
  const cmd = `${r.pick(SAFE)} ${r.pick([">", ">>", "1>", "2>"])} ${r.pick(["out.txt", "~/.bashrc", "C:/x", "'a b'"])}`
  assert.notEqual(decide(bash(cmd), gate(["bash(echo ok)", "bash(npm test)"])).action, "allow", JSON.stringify(cmd))
})

fuzz("gate: an allow rule never lets a command through that also runs something else", (r) => {
  const segs: string[] = []
  let evil = false
  for (let k = 1 + r.int(4); k > 0; k--) {
    if (r.chance(0.3)) {
      segs.push(r.pick(HIDE)(EVIL))
      evil = true
    } else segs.push(r.pick(SAFE))
  }
  let cmd = segs[0]
  for (const s of segs.slice(1)) cmd += r.pick(SEP) + s
  const d = decide(bash(cmd), gate(["bash(echo ok)", "bash(npm test)"]))
  if (evil) assert.notEqual(d.action, "allow", `allowed: ${JSON.stringify(cmd)}`)
  // and a deny rule for the hidden command always wins
  const dd = decide(bash(cmd), gate(["bash(echo ok)", "bash(npm test)"], ["bash(rm *)"]))
  if (evil) assert.equal(dd.action, "deny", `not denied: ${JSON.stringify(cmd)}`)
})

fuzz("gate: commands made only of allowed parts, joined plainly, are allowed", (r) => {
  const segs = Array.from({ length: 1 + r.int(4) }, () => r.pick(SAFE))
  const cmd = segs.join(r.pick([" && ", "; ", " | ", "\n"]))
  assert.equal(decide(bash(cmd), gate(["bash(echo ok)", "bash(npm test)"])).action, "allow", JSON.stringify(cmd))
})

fuzz("splitCommand never throws and parts are single trimmed lines", (r) => {
  const cmd = Array.from({ length: r.int(30) }, () => r.pick([...ALPHABET, ";", "&", "|", "$(", ")", "`", "'", ">", "@(", "rm", "echo"])).join("")
  const { parts, reasons } = splitCommand(cmd)
  for (const p of parts) {
    assert.equal(p, p.trim())
    assert.ok(!/[\n\r\v\f\x85\u2028\u2029]/.test(p), JSON.stringify(p))
  }
  assert.ok(Array.isArray(reasons))
})

// ---- terminal output ----

fuzz("sanitize and oneLine remove escapes; oneLine leaves no line breaks or bidi controls", (r) => {
  const s = randStr(r, 80) + (r.chance(0.5) ? "\x1b[2J\x1b]0;title\x07" : "")
  const a = sanitize(s)
  assert.ok(!/[\x1b\x00\x07‮]/.test(a))
  const b = oneLine(s)
  assert.ok(!/[\x1b\x00\x07\n\r\v\f\u2028\u2029‪-‮⁦-⁩]/.test(b), JSON.stringify(b))
})
