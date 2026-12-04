import { test, before, after, beforeEach } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import { startMock, type Mock } from "./mock-rr.js"
import { Client } from "../../src/core/api.js"
import type { Entry } from "../../src/core/catalog.js"
import { Session } from "../../src/session/session.js"
import { Repl } from "../../src/tui/repl.js"
import { builtinTools } from "../../src/tools/builtin.js"
import type { HookConfig } from "../../src/hooks/hooks.js"

let mock: Mock
let cwd: string
before(async () => {
  mock = await startMock()
})
after(async () => {
  await mock.close()
})
beforeEach(() => {
  cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rc-proj-")))
  mock.requests.length = 0
})

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "")
const A: Entry = { id: "mock/a", kind: "chat", ctx: 100000, tools: true }
const write = (f: string, s: string) => {
  fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true })
  fs.writeFileSync(path.join(cwd, f), s)
}

async function drive(lines: string[], o: { tools?: boolean; hooks?: HookConfig } = {}) {
  const input = new PassThrough()
  const output = new PassThrough()
  let text = ""
  output.on("data", (d) => (text += d))
  const session = new Session({ model: A, cwd })
  const client = new Client("sk-rr-v1-testkey123456", { base: mock.url, retryBaseMs: 1, maxRetries: 0 })
  const repl = new Repl({ client, session, catalog: { entries: [A], fromCache: true }, cwd, base: mock.url, input, output, tools: o.tools ? builtinTools() : [], hooks: o.hooks })
  repl.banner()
  const done = repl.loop()
  input.end(lines.join("\n") + "\n")
  const code = await done
  return { code, text: strip(text), session }
}

const chats = () => mock.requests.filter((r) => r.path === "/chat/completions").map((r) => r.body)
const system = (b: any) => String(b.messages[0].content)

test("RAPIDCODE.md goes into the system prompt; /memory lists and adds; the banner names the file", async () => {
  write("RAPIDCODE.md", "Always run npm test before saying done.")
  const { text } = await drive(["hello", "/memory", "/memory add tests live in test/", "again", "/exit"])
  const [first, second] = chats()
  assert.match(system(first), /Instructions from the user and this project[\s\S]*--- RAPIDCODE\.md ---\nAlways run npm test/)
  assert.match(text, /instructions RAPIDCODE\.md/)
  assert.match(text, /project +RAPIDCODE\.md/)
  assert.match(text, /added to RAPIDCODE\.md/)
  assert.match(system(second), /- tests live in test\//)
  assert.doesNotMatch(system(first), /tests live in test/)
})

test("custom commands run as prompts, show in /help and in suggestions", async () => {
  write(".rapidcode/commands/fix.md", "---\ndescription: Fix a GitHub issue\n---\nFix issue $1 carefully. Context: $ARGUMENTS")
  write(".rapidcode/commands/git/log.md", "Summarise recent commits")
  const { text } = await drive(["/fix 42 login fails", "/git:log", "/help", "/fiz", "/exit"])
  const [a, b] = chats()
  assert.equal(a.messages.at(-1).content, "Fix issue 42 carefully. Context: 42 login fails")
  assert.equal(b.messages.at(-1).content, "Summarise recent commits")
  assert.match(text, /\/fix 42 login fails[\s\S]*\/fix -> Fix issue 42/)
  assert.match(text, /Custom commands[\s\S]*\/fix +Fix a GitHub issue/)
  assert.match(text, /\/git:log +Summarise recent commits/)
  assert.match(text, /unknown command \/fiz\. Did you mean \/fix\?/)
})

test("/init with tools sends the exploring prompt; --template and tools-off write an outline; existing file is kept", async () => {
  await drive(["/init", "/exit"], { tools: true })
  assert.match(chats()[0].messages.at(-1).content, /^Create RAPIDCODE\.md in the project root/)
  mock.requests.length = 0

  const { text } = await drive(["/init --template", "/init --template", "/exit"], { tools: true })
  assert.match(fs.readFileSync(path.join(cwd, "RAPIDCODE.md"), "utf8"), /^# Project notes for RapidCode[\s\S]*## Commands/)
  assert.match(text, /created RAPIDCODE\.md \(outline\)/)
  assert.match(text, /RAPIDCODE\.md already exists/)
  assert.equal(chats().length, 0, "nothing billed")

  fs.rmSync(path.join(cwd, "RAPIDCODE.md"))
  const off = await drive(["/init", "/exit"])
  assert.match(off.text, /tools are off/)
  assert.ok(fs.existsSync(path.join(cwd, "RAPIDCODE.md")))
})

test("/preset: preset model forms, version in the footer, off returns, listing needs the dashboard", async () => {
  const { text, session } = await drive(["/preset triage", "hi", "/preset", "/preset off", "/preset triage --keep-model", "yo", "/preset bad/slug", "/exit"])
  const [a, b] = chats()
  assert.equal(a.model, "@preset/triage")
  assert.match(text, /preset triage v3/)
  assert.match(text, /listing presets needs the dashboard/)
  assert.equal(b.model, "mock/a@preset/triage")
  assert.match(text, /is not a preset slug/)
  assert.equal(session.model.id, "mock/a@preset/triage")
})

test("hooks: project hooks need trust; PreToolUse blocks a tool; PostToolUse feedback reaches the model; SessionStart adds context", async () => {
  write("ctx.js", `console.log("on branch feature-x")`)
  write("block.js", `process.stderr.write("listing is not allowed here");process.exit(2)`)
  write("note.js", `process.stderr.write("remember to run the linter");process.exit(2)`)
  write(".rapidcode/hooks.json", JSON.stringify({ hooks: { PreToolUse: [{ matcher: "list_files", command: "node block.js" }] } }))
  write("a.txt", "hello")
  const user: HookConfig = {
    SessionStart: [{ command: "node ctx.js", source: "user" }],
    PostToolUse: [{ matcher: "read_file", command: "node note.js", source: "user" }],
  }

  // refused trust: project hook ignored, the tool runs
  let r = await drive(["n", 'TOOLS:[{"name":"list_files","args":{"path":"."}}]', "/exit"], { tools: true, hooks: user })
  assert.match(r.text, /wants to run shell commands:\n {2}PreToolUse \(list_files\): node block\.js/)
  assert.match(r.text, /project hooks ignored/)
  let tool = chats()[1].messages.find((m: any) => m.role === "tool")
  assert.doesNotMatch(tool.content, /Blocked/)
  assert.match(system(chats()[0]), /Notes from the user's SessionStart hooks:\non branch feature-x/)
  mock.requests.length = 0

  // trusted: blocked, and trust is remembered for the same file
  r = await drive(["y", 'TOOLS:[{"name":"list_files","args":{"path":"."}}]', 'TOOLS:[{"name":"read_file","args":{"path":"a.txt"}}]', "/exit"], { tools: true, hooks: user })
  tool = chats()[1].messages.find((m: any) => m.role === "tool")
  assert.match(tool.content, /Blocked by the user's PreToolUse hook: listing is not allowed here/)
  assert.match(r.text, /hook blocked .*listing is not allowed here/)
  const read = chats().at(-1).messages.filter((m: any) => m.role === "tool").at(-1)
  assert.match(read.content, /hello[\s\S]*\[PostToolUse hook feedback\]\nremember to run the linter/)
  mock.requests.length = 0

  r = await drive(['TOOLS:[{"name":"list_files","args":{"path":"."}}]', "/exit"], { tools: true })
  assert.doesNotMatch(r.text, /wants to run shell commands/)
  assert.match(chats()[1].messages.find((m: any) => m.role === "tool").content, /Blocked/)
})
