import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { parseArgs } from "../../src/args.js"
import { FLAG_OPTIONS, SHELLS, SHORT, SUBCOMMANDS, VALUE_OPTIONS, completionCommand } from "../../src/commands/completion.js"
import { sessionsCommand } from "../../src/commands/sessions.js"
import { sessionsDir } from "../../src/session/store.js"
import type { CliIO } from "../../src/commands/keys.js"
import { redact } from "../../src/core/errors.js"

test("completion lists only options the parser accepts, and every option it accepts", () => {
  for (const o of Object.keys(VALUE_OPTIONS)) {
    const v = VALUE_OPTIONS[o][0] ?? (o.includes("cost") ? "1" : o === "--max-steps" ? "3" : "x")
    assert.equal(parseArgs([o, v]).error, undefined, o)
  }
  for (const o of [...FLAG_OPTIONS, ...SHORT.filter((s) => !["-m", "-p"].includes(s))]) assert.equal(parseArgs([o]).error, undefined, o)
  const src = fs.readFileSync(path.join(import.meta.dirname, "..", "..", "src", "args.ts"), "utf8")
  const parsed = new Set([...src.matchAll(/"(--[a-z-]+)"/g)].map((m) => m[1]))
  for (const o of parsed) assert.ok(o in VALUE_OPTIONS || FLAG_OPTIONS.includes(o), `completion is missing ${o}`)
  const index = fs.readFileSync(path.join(import.meta.dirname, "..", "..", "src", "index.ts"), "utf8")
  for (const s of SUBCOMMANDS) assert.ok(index.includes(`"${s}"`), `index.ts does not dispatch ${s}`)
})

test("completion scripts name every subcommand and option, and bad shells are usage errors", () => {
  for (const [name, gen] of Object.entries(SHELLS)) {
    const s = gen()
    for (const w of [...SUBCOMMANDS, "--output-format", "stream-json", "--dangerously-skip-permissions"]) assert.ok(s.includes(w.replace(/^--/, name === "fish" ? "" : "--")), `${name} lacks ${w}`)
    assert.ok(s.includes("rcode"), `${name} skips the rcode alias`)
  }
  let out = ""
  let err = ""
  assert.equal(completionCommand(["bash"], (x) => (out += x), (x) => (err += x)), 0)
  assert.match(out, /complete -F _rapidcode rapidcode rcode/)
  assert.equal(completionCommand(["tcsh"], () => {}, (x) => (err += x)), 2)
  assert.equal(completionCommand(["constructor"], () => {}, () => {}), 2)
  assert.match(err, /usage: rapidcode completion/)
})

function io(answer: boolean | null = true) {
  const lines: string[] = []
  const errs: string[] = []
  const v: CliIO = { out: (s = "") => lines.push(s), err: (s) => errs.push(s), confirm: async () => answer }
  return { io: v, lines, errs }
}

function writeSession(cwd: string, id: string, ageDays = 0) {
  fs.mkdirSync(sessionsDir(), { recursive: true })
  const f = path.join(sessionsDir(), `${id}.jsonl`)
  fs.writeFileSync(f, JSON.stringify({ t: "meta", v: 1, id, cwd, startedAt: new Date().toISOString() }) + "\n" + JSON.stringify({ t: "msg", at: "", msg: { role: "user", content: `hello from ${id}` } }) + "\n")
  const t = new Date(Date.now() - ageDays * 86_400_000)
  fs.utimesSync(f, t, t)
  return f
}

test("rapidcode sessions list and purge: this folder by default, --all, --older-than, confirmation", async () => {
  const a = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rc-sess-a-")))
  const b = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rc-sess-b-")))
  const fa1 = writeSession(a, "aaaa1111", 10)
  const fa2 = writeSession(a, "aaaa2222", 0)
  const fb = writeSession(b, "bbbb1111", 0)

  let t = io()
  assert.equal(await sessionsCommand(["list"], t.io, a), 0)
  const listed = t.lines.join("\n")
  assert.match(listed, /aaaa1111/)
  assert.match(listed, /hello from aaaa2222/)
  assert.doesNotMatch(listed, /bbbb1111/)

  t = io(null)
  assert.equal(await sessionsCommand(["purge"], t.io, a), 2, "no terminal and no --yes")
  assert.ok(fs.existsSync(fa1))
  t = io(false)
  assert.equal(await sessionsCommand(["purge"], t.io, a), 0)
  assert.ok(fs.existsSync(fa1))

  t = io()
  assert.equal(await sessionsCommand(["purge", "--older-than", "5", "--yes"], t.io, a), 0)
  assert.ok(!fs.existsSync(fa1))
  assert.ok(fs.existsSync(fa2))

  t = io()
  assert.equal(await sessionsCommand(["purge", "--all"], t.io, a), 0)
  assert.ok(!fs.existsSync(fa2) && !fs.existsSync(fb))
  assert.match(t.lines.join("\n"), /deleted 2 session files/)

  assert.equal(await sessionsCommand(["purge", "--older-than", "x"], io().io, a), 2)
  assert.equal(await sessionsCommand(["list", "--bogus"], io().io, a), 2)
  assert.equal(await sessionsCommand([], io().io, a), 2)
})

test("redact catches keys the agent might read from files before they reach the model", () => {
  assert.equal(redact("KEY=sk-rr-v1-abcdef123456 and Authorization: Bearer abc.def-123456"), "KEY=[redacted-key] and Authorization: Bearer [redacted]")
})
