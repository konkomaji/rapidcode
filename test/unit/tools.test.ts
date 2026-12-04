import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { bashTool, builtinTools, childEnv, globToRegex } from "../../src/tools/builtin.js"
import { parseToolArgs, validate, clip, toolDefinitions, type Tool } from "../../src/tools/registry.js"
import { lineDiff } from "../../src/tools/diff.js"
import { decide, splitCommand, suggestRule, isSensitive, realpathLoose, type GateContext, type Mode } from "../../src/permissions/permissions.js"

// native realpath expands Windows 8.3 short names (RUNNER~1), matching realpathLoose
const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rc-tools-")))
const T = Object.fromEntries(builtinTools({ bashTimeoutMs: 3000 }).map((t) => [t.name, t])) as Record<string, Tool>
const ctx = (cwd: string, signal = new AbortController().signal) => ({ cwd, signal })

test("argument parsing and schema validation give model-readable errors", () => {
  assert.deepEqual(parseToolArgs(""), { ok: true, args: {} })
  assert.equal(parseToolArgs("[1]").ok, false)
  assert.equal(parseToolArgs("{bad").ok, false)
  const s = T.edit_file.schema
  assert.deepEqual(validate(s, { path: "a", old_string: "x", new_string: "y" }), [])
  assert.deepEqual(validate(s, { path: 1, old_string: "x" }), ['missing required "new_string"', '"path" must be a string'])
  assert.deepEqual(validate(T.read_file.schema, { path: "a", offset: 1.5 }), ['"offset" must be an integer'])
  assert.match(validate(T.todo.schema, { items: [{ text: "a", status: "bogus" }] })[0], /must be one of/)
})

test("tool definitions are sorted by name and output is clipped with a note", () => {
  const names = (toolDefinitions(builtinTools()) as any[]).map((d) => d.function.name)
  assert.deepEqual(names, [...names].sort())
  const c = clip("x".repeat(40), 10)
  assert.match(c, /^x{10}\n\[truncated: 30 more characters/)
})

test("read_file windows lines and notes how to read more; binary files refused", async () => {
  const d = tmp()
  fs.writeFileSync(path.join(d, "f.txt"), Array.from({ length: 10 }, (_, i) => `l${i + 1}`).join("\r\n") + "\r\n")
  const r = await T.read_file.run({ path: "f.txt", offset: 3, limit: 2 }, ctx(d))
  assert.equal(r.content.split("\n")[0], "     3\tl3")
  assert.match(r.content, /showing lines 3-4 of 10/)
  fs.writeFileSync(path.join(d, "b.bin"), Buffer.from([1, 0, 2]))
  assert.equal((await T.read_file.run({ path: "b.bin" }, ctx(d))).isError, true)
})

test("edit_file: unique match, ambiguity error, replace_all, CRLF file with LF old_string", async () => {
  const d = tmp()
  const f = path.join(d, "e.txt")
  fs.writeFileSync(f, "a\nx\nx\n")
  assert.match((await T.edit_file.run({ path: "e.txt", old_string: "x", new_string: "y" }, ctx(d))).content, /matches 2 times/)
  await T.edit_file.run({ path: "e.txt", old_string: "x", new_string: "y", replace_all: true }, ctx(d))
  assert.equal(fs.readFileSync(f, "utf8"), "a\ny\ny\n")
  assert.match((await T.edit_file.run({ path: "e.txt", old_string: "zzz", new_string: "y" }, ctx(d))).content, /not found/)
  fs.writeFileSync(f, "one\r\ntwo\r\nthree")
  await T.edit_file.run({ path: "e.txt", old_string: "one\ntwo", new_string: "1\n2" }, ctx(d))
  assert.equal(fs.readFileSync(f, "utf8"), "1\r\n2\r\nthree")
  await T.edit_file.run({ path: "e.txt", old_string: "three", new_string: "$& $1" }, ctx(d))
  assert.equal(fs.readFileSync(f, "utf8"), "1\r\n2\r\n$& $1", "replacement text is literal")
})

test("grep skips binary files and reports bad regex; list_files honours globs and skips node_modules", async () => {
  const d = tmp()
  fs.mkdirSync(path.join(d, "src", "deep"), { recursive: true })
  fs.mkdirSync(path.join(d, "node_modules"))
  fs.writeFileSync(path.join(d, "src", "a.ts"), "const needle = 1\n")
  fs.writeFileSync(path.join(d, "src", "deep", "b.ts"), "needle\n")
  fs.writeFileSync(path.join(d, "node_modules", "c.ts"), "needle\n")
  fs.writeFileSync(path.join(d, "bin.dat"), Buffer.concat([Buffer.from("needle"), Buffer.from([0])]))
  const g = await T.grep.run({ pattern: "needle" }, ctx(d))
  assert.deepEqual(g.content.split("\n").map((l) => l.split(":")[0]), ["src/a.ts", "src/deep/b.ts"])
  assert.equal((await T.grep.run({ pattern: "(" }, ctx(d))).isError, true)
  const l = await T.list_files.run({ pattern: "src/**/*.ts" }, ctx(d))
  assert.deepEqual(l.content.split("\n"), ["src/a.ts", "src/deep/b.ts"])
  assert.ok(globToRegex("src/**/*.ts").test("src/a.ts"))
})

test("bash: output, exit code, timeout kills the process, keys stripped from env", async () => {
  const d = tmp()
  // a cold PowerShell start on CI runners can take over 3 s, so only the timeout check uses the short limit
  const roomy = bashTool(60_000)
  const echo = await roomy.run({ command: "echo hello" }, ctx(d))
  assert.match(echo.content, /hello/)
  const fail = await roomy.run({ command: "exit 3" }, ctx(d))
  assert.match(fail.content, /exit code 3/)
  const slow = await T.bash.run({ command: process.platform === "win32" ? "Start-Sleep -Seconds 30" : "sleep 30" }, ctx(d))
  assert.match(slow.content, /killed after 3 s timeout/)
  const env = childEnv({ PATH: "x", RAPIDROUTER_API_KEY: "sk-rr-v1-abc", OTHER: "sk-rr-v1-zzz", RAPIDROUTER_MANAGEMENT_KEY: "m" })
  assert.deepEqual(env, { PATH: "x" })
})

test("diff shows only the changed lines with context", () => {
  assert.equal(lineDiff("a\nb\nc\n", "a\nB\nc\n"), "  a\n- b\n+ B\n  c")
  assert.equal(lineDiff("", "new"), "+ new")
  assert.equal(lineDiff("x", "x"), "  (no change)")
  assert.match(lineDiff("", Array.from({ length: 60 }, (_, i) => String(i)).join("\n")), /… 20 more lines$/)
})

// ---- permissions ----

test("compound commands are split; substitutions detected; redirects are not separators", () => {
  assert.deepEqual(splitCommand("git status && rm -rf /").parts, ["git status", "rm -rf /"])
  assert.deepEqual(splitCommand("a; b | c\nd || e").parts, ["a", "b", "c", "d", "e"])
  assert.deepEqual(splitCommand('echo "a && b"').parts, ['echo "a && b"'])
  assert.deepEqual(splitCommand("npm test 2>&1").parts, ["npm test 2>&1"])
  const s = splitCommand("echo $(rm -rf ~)")
  assert.equal(s.needsReview, true)
  assert.ok(s.parts.includes("rm -rf ~"))
  assert.equal(splitCommand("echo `whoami`").needsReview, true)
})

function gc(root: string, mode: Mode, allow: string[] = [], deny: string[] = [], extraDirs: string[] = []): GateContext {
  return { mode, root, allow, deny, extraDirs }
}

test("mode x risk table", () => {
  const root = tmp()
  const inP = path.join(root, "f.txt")
  const outP = path.join(path.dirname(root), "elsewhere.txt")
  const R = (risk: "read" | "write" | "exec", p?: string) => ({ tool: risk === "read" ? "read_file" : risk === "write" ? "write_file" : "bash", risk, args: { command: "ls" }, paths: p ? [p] : [] })
  const table: [Mode, ReturnType<typeof R>, string][] = [
    ["default", R("read", inP), "allow"],
    ["default", R("read", outP), "ask"],
    ["default", R("write", inP), "ask"],
    ["default", R("exec"), "ask"],
    ["acceptEdits", R("write", inP), "allow"],
    ["acceptEdits", R("write", outP), "ask"],
    ["acceptEdits", R("exec"), "ask"],
    ["plan", R("read", inP), "allow"],
    ["plan", R("write", inP), "deny"],
    ["plan", R("exec"), "deny"],
    ["yolo", R("write", outP), "allow"],
    ["yolo", R("exec"), "allow"],
  ]
  for (const [mode, input, want] of table) assert.equal(decide(input, gc(root, mode)).action, want, `${mode} ${input.risk} ${input.paths[0] ?? ""}`)
})

test("bash allow rules match on word boundaries and every part of a compound command", () => {
  const root = tmp()
  const b = (command: string) => ({ tool: "bash", risk: "exec" as const, args: { command }, paths: [] })
  const ctxA = gc(root, "default", ["bash(npm test)", "bash(git status)", "bash(echo *)"])
  assert.equal(decide(b("npm test"), ctxA).action, "allow")
  assert.equal(decide(b("npm test -- --watch"), ctxA).action, "allow")
  assert.equal(decide(b("npm testing"), ctxA).action, "ask")
  assert.equal(decide(b("git status && npm test"), ctxA).action, "allow")
  assert.equal(decide(b("git status && rm -rf /"), ctxA).action, "ask")
  assert.equal(decide(b("echo $(rm -rf ~)"), ctxA).action, "ask")
})

test("deny beats allow and beats yolo, including inside compound commands", () => {
  const root = tmp()
  const ctxD = gc(root, "yolo", ["bash(*)", "write(**)"], ["bash(rm -rf *)", "write(.git/**)"])
  assert.equal(decide({ tool: "bash", risk: "exec", args: { command: "ls; rm -rf build" }, paths: [] }, ctxD).action, "deny")
  assert.equal(decide({ tool: "edit_file", risk: "write", args: {}, paths: [path.join(root, ".git", "config")] }, ctxD).action, "deny")
  assert.equal(decide({ tool: "write_file", risk: "write", args: {}, paths: [path.join(root, "ok.txt")] }, ctxD).action, "allow")
})

test("path rules: .. traversal is outside, extra directories count as inside, sensitive files ask", () => {
  const root = tmp()
  const read = (p: string) => ({ tool: "read_file", risk: "read" as const, args: {}, paths: [p] })
  assert.equal(decide(read(path.join(root, "..", "x")), gc(root, "default")).action, "ask")
  const extra = path.join(path.dirname(root), "shared")
  assert.equal(decide(read(path.join(extra, "x")), gc(root, "default", [], [], [extra])).action, "allow")
  assert.equal(decide(read(path.join(root, ".env")), gc(root, "default")).action, "ask")
  assert.equal(decide(read(path.join(root, ".env")), gc(root, "default", ["read(.env)"])).action, "allow")
  assert.equal(isSensitive("/x/.env.example"), false)
  assert.equal(isSensitive("/x/id_rsa"), true)
  assert.equal(isSensitive("/x/server.pem"), true)
})

test("a symlink pointing outside the workspace is treated as outside", (t) => {
  const root = tmp()
  const outside = tmp()
  fs.writeFileSync(path.join(outside, "secret.txt"), "s")
  try {
    fs.symlinkSync(outside, path.join(root, "link"), "junction")
  } catch {
    t.skip("cannot create symlinks here")
    return
  }
  assert.equal(realpathLoose(path.join(root, "link", "secret.txt")), path.join(fs.realpathSync.native(outside), "secret.txt"))
  const r = decide({ tool: "read_file", risk: "read", args: {}, paths: [path.join(root, "link", "secret.txt")] }, gc(root, "default"))
  assert.equal(r.action, "ask")
  const w = decide({ tool: "write_file", risk: "write", args: {}, paths: [path.join(root, "link", "new.txt")] }, gc(root, "acceptEdits"))
  assert.equal(w.action, "ask")
})

test("Windows paths compare case-insensitively", { skip: process.platform !== "win32" }, () => {
  const root = tmp()
  const r = decide({ tool: "read_file", risk: "read", args: {}, paths: [path.join(root.toUpperCase(), "A.TXT")] }, gc(root, "default"))
  assert.equal(r.action, "allow")
})

test("suggestRule offers the narrowest rule, none for compound commands", () => {
  const root = tmp()
  assert.equal(suggestRule({ tool: "bash", risk: "exec", args: { command: "npm  test" }, paths: [] }, root), "bash(npm test)")
  assert.equal(suggestRule({ tool: "bash", risk: "exec", args: { command: "a && b" }, paths: [] }, root), undefined)
  assert.equal(suggestRule({ tool: "edit_file", risk: "write", args: {}, paths: [path.join(root, "src", "x.ts")] }, root), "edit(src/x.ts)")
})

test("edit and write results carry a diff for the terminal and a Claude-Code-style summary; the model gets plain text", async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "rc-diff-"))
  fs.writeFileSync(path.join(d, "f.txt"), "a\nb\nc\n")
  const r = await T.edit_file.run({ path: "f.txt", old_string: "b", new_string: "B\nB2" }, ctx(d))
  assert.equal(r.display, "Updated f.txt with 2 additions and 1 removal")
  assert.match(r.diff ?? "", /^- b$/m)
  assert.match(r.diff ?? "", /^\+ B2$/m)
  assert.doesNotMatch(r.content, /B2/)
  const w = await T.write_file.run({ path: "new.txt", content: "x\ny" }, ctx(d))
  assert.equal(w.display, "Created new.txt (2 lines)")
  const o = await T.write_file.run({ path: "new.txt", content: "x\nz" }, ctx(d))
  assert.equal(o.display, "Updated new.txt with 1 addition and 1 removal")
})
