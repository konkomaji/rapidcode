import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { addNote, instructionsBlock, loadInstructions } from "../../src/project/instructions.js"
import { expandTemplate, loadCustomCommands, parseFrontmatter, splitArgs } from "../../src/project/commands.js"
import { HookRunner, mergeHooks, parseHooks } from "../../src/hooks/hooks.js"
import { basePresetModel } from "../../src/commands/slash.js"

const tmp = (p: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p)))
const write = (f: string, s: string) => {
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, s)
}

test("instructions: user file first, then project root down to cwd; RAPIDCODE.md preferred over AGENTS.md; size caps", () => {
  const home = process.env.RAPIDCODE_HOME!
  const root = tmp("rc-instr-")
  fs.mkdirSync(path.join(root, ".git"))
  write(path.join(root, "RAPIDCODE.md"), "root rules")
  write(path.join(root, "AGENTS.md"), "ignored: RAPIDCODE.md wins")
  write(path.join(root, "pkg", "AGENTS.md"), "pkg rules")
  write(path.join(home, "RAPIDCODE.md"), "user rules")
  try {
    const files = loadInstructions(path.join(root, "pkg"))
    assert.deepEqual(files.map((f) => f.text), ["user rules", "root rules", "pkg rules"])
    const block = instructionsBlock(files, path.join(root, "pkg"))
    assert.match(block, /--- ~\/\.rapidcode\/RAPIDCODE\.md ---\nuser rules/)
    assert.match(block, /--- \.\.\/RAPIDCODE\.md ---\nroot rules/)
    assert.match(block, /--- AGENTS\.md ---\npkg rules/)
    assert.equal(instructionsBlock([], root), "")

    write(path.join(root, "RAPIDCODE.md"), "x".repeat(25_000))
    const big = loadInstructions(root).find((f) => f.scope === "project")!
    assert.equal(big.truncated, true)
    assert.equal(big.text.length, 20_000)
  } finally {
    fs.rmSync(path.join(home, "RAPIDCODE.md"), { force: true })
  }
})

test("addNote creates RAPIDCODE.md and appends one line per note", () => {
  const d = tmp("rc-note-")
  addNote(d, "use pnpm,\nnot npm")
  addNote(d, "tests live in test/")
  assert.equal(fs.readFileSync(path.join(d, "RAPIDCODE.md"), "utf8"), "# Project notes for RapidCode\n- use pnpm, not npm\n- tests live in test/\n")
})

test("custom commands: frontmatter, folders as namespaces, project wins over user, bad names skipped", () => {
  const home = process.env.RAPIDCODE_HOME!
  const d = tmp("rc-cmd-")
  write(path.join(home, "commands", "review.md"), "user review")
  write(path.join(home, "commands", "standup.md"), "# Write my standup\nfrom git log")
  write(path.join(d, ".rapidcode", "commands", "review.md"), "---\ndescription: Review the diff\n---\nReview $ARGUMENTS")
  write(path.join(d, ".rapidcode", "commands", "db", "migrate.md"), "Create migration $1")
  write(path.join(d, ".rapidcode", "commands", "Bad Name.md"), "skipped")
  write(path.join(d, ".rapidcode", "commands", "empty.md"), "---\ndescription: x\n---\n")
  try {
    const list = loadCustomCommands(d)
    assert.deepEqual(list.map((c) => `${c.name}:${c.scope}`), ["db:migrate:project", "review:project", "standup:user"])
    assert.equal(list.find((c) => c.name === "review")!.description, "Review the diff")
    assert.equal(list.find((c) => c.name === "standup")!.description, "Write my standup")
  } finally {
    fs.rmSync(path.join(home, "commands"), { recursive: true, force: true })
  }
  assert.deepEqual(parseFrontmatter("---\r\ndescription: 'hi'\r\n---\r\nbody").meta, { description: "hi" })
})

test("templates: $ARGUMENTS, $1..$9 with quotes, arguments appended when unused", () => {
  assert.deepEqual(splitArgs(`42 "two words" 'x y' z`), ["42", "two words", "x y", "z"])
  assert.equal(expandTemplate("Fix issue $1 ($2): $ARGUMENTS", `42 "login page"`), `Fix issue 42 (login page): 42 "login page"`)
  assert.equal(expandTemplate("Summarise the diff", "briefly"), "Summarise the diff\n\nbriefly")
  assert.equal(expandTemplate("Summarise the diff", ""), "Summarise the diff")
  assert.equal(expandTemplate("Check $3", "a b"), "Check ")
})

test("hook config: events, matcher, timeout validated", () => {
  const { hooks, errors } = parseHooks(
    {
      hooks: {
        PreToolUse: [{ matcher: "bash|edit_file", command: "check" }, { command: "" }, { command: "x", matcher: "(" }, { command: "y", timeout: 900 }],
        PostToolUse: [{ command: "fmt", timeout: 5 }],
        Stop: [{ command: "z" }],
      },
    },
    "user",
  )
  assert.equal(hooks.PreToolUse?.length, 1)
  assert.deepEqual(hooks.PostToolUse, [{ command: "fmt", source: "user", timeout: 5 }])
  assert.equal(errors.length, 4)
  assert.match(errors.join("\n"), /unknown hook event Stop/)
  assert.equal(mergeHooks(hooks, { PreToolUse: [{ command: "p", source: "project" }] }).PreToolUse?.length, 2)
  assert.deepEqual(parseHooks(undefined, "user"), { hooks: {}, errors: [] })
})

test("hook runner: stdin JSON and env, exit 2 blocks or feeds back, other failures warn, matcher filters", async () => {
  const d = tmp("rc-hook-")
  write(
    path.join(d, "rec.js"),
    `let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{require("fs").appendFileSync("seen.jsonl",JSON.stringify({in:JSON.parse(s),tool:process.env.RAPIDCODE_TOOL,file:process.env.RAPIDCODE_FILE,ev:process.env.RAPIDCODE_EVENT})+"\\n")})`,
  )
  write(path.join(d, "block.js"), `process.stderr.write("no edits to generated files");process.exit(2)`)
  write(path.join(d, "fail.js"), `process.stderr.write("boom");process.exit(1)`)
  write(path.join(d, "ctx.js"), `console.log("branch: main")`)
  const runner = new HookRunner(
    {
      SessionStart: [{ command: "node ctx.js", source: "user" }],
      PreToolUse: [
        { command: "node rec.js", source: "user" },
        { command: "node block.js", matcher: "edit_file", source: "project" },
      ],
      PostToolUse: [
        { command: "node fail.js", source: "user" },
        { command: "node block.js", matcher: "write_.*", source: "user" },
      ],
    },
    { cwd: d, sessionId: () => "sess1" },
  )
  assert.deepEqual(await runner.sessionStart(), { context: "branch: main", warnings: [] })

  const ok = await runner.pre("read_file", { path: "a.txt" })
  assert.deepEqual(ok, { warnings: [] })
  const blocked = await runner.pre("edit_file", { path: "gen.ts" })
  assert.equal(blocked.block, "no edits to generated files")

  const seen = fs.readFileSync(path.join(d, "seen.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
  assert.equal(seen.length, 2)
  assert.deepEqual(seen[0].in, { event: "PreToolUse", cwd: d, session_id: "sess1", tool: "read_file", args: { path: "a.txt" } })
  assert.equal(seen[0].tool, "read_file")
  assert.equal(seen[0].file, path.join(d, "a.txt"))
  assert.equal(seen[0].ev, "PreToolUse")

  const post = await runner.post("write_file", { path: "b" }, { content: "wrote b" })
  assert.equal(post.feedback, "no edits to generated files")
  assert.equal(post.warnings.length, 1)
  assert.match(post.warnings[0], /PostToolUse hook "node fail\.js" failed \(exit 1\): boom/)
  const other = await runner.post("read_file", {}, { content: "x" })
  assert.equal(other.feedback, undefined, "matcher write_.* skips read_file")
})

test("preset model ids", () => {
  assert.equal(basePresetModel("openai/gpt-x"), "openai/gpt-x")
  assert.equal(basePresetModel("openai/gpt-x@preset/triage"), "openai/gpt-x")
  assert.equal(basePresetModel("@preset/triage"), undefined)
})
