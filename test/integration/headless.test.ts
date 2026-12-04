import { test, before, after, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { PassThrough } from "node:stream"
import { startMock, type Mock } from "./mock-rr.js"
import { Client } from "../../src/core/api.js"
import { BudgetGuard } from "../../src/core/budget.js"
import type { Entry } from "../../src/core/catalog.js"
import { Session } from "../../src/session/session.js"
import { builtinTools } from "../../src/tools/builtin.js"
import { runHeadless, type HeadlessOptions } from "../../src/headless.js"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const FAKE = path.join(ROOT, "test", "fixtures", "mcp-server.mjs")

let mock: Mock
let cwd: string
before(async () => {
  mock = await startMock()
})
after(async () => {
  await mock.close()
})
beforeEach(() => {
  cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rc-headless-")))
  mock.requests.length = 0
})

const A: Entry = { id: "mock/a", kind: "chat", ctx: 100000, tools: true }

async function run(prompt: string, o: Partial<HeadlessOptions> & { model?: Entry } = {}) {
  const out = new PassThrough()
  const err = new PassThrough()
  let stdout = ""
  let stderr = ""
  out.on("data", (d) => (stdout += d))
  err.on("data", (d) => (stderr += d))
  const code = await runHeadless(prompt, {
    client: new Client("sk-rr-v1-testkey123456", { base: mock.url, retryBaseMs: 1, maxRetries: 0 }),
    session: new Session({ model: o.model ?? A, cwd }),
    cwd,
    tools: builtinTools(),
    mode: "default",
    allow: [],
    budget: new BudgetGuard(),
    prefs: {},
    format: "text",
    out,
    err,
    ...o,
  })
  return { code, stdout, stderr }
}

test("text: the reply on stdout, progress and totals on stderr, exit 0", async () => {
  const r = await run("hello")
  assert.equal(r.code, 0)
  assert.equal(r.stdout, "ok:mock/a:2\n")
  assert.match(r.stderr, /120 in \(100 cached\) · 8 out · \$0\.00100 · done/)
})

test("json: one result object; a call nobody can approve is denied and the exit code is 3; --allow lets it run", async () => {
  const prompt = 'TOOLS:[{"name":"write_file","args":{"path":"x.txt","content":"hi"}}]'
  let r = await run(prompt, { format: "json" })
  assert.equal(r.code, 3)
  const res = JSON.parse(r.stdout)
  assert.equal(res.type, "result")
  assert.equal(res.ok, false)
  assert.equal(res.stop, "denied")
  assert.equal(res.exit_code, 3)
  assert.deepEqual(res.denied, [{ tool: "write_file", summary: res.denied[0].summary, reason: "file change" }])
  assert.equal(res.tool_calls, 1)
  assert.equal(res.usage.input_tokens, 240)
  assert.ok(res.cost_usd > 0)
  assert.ok(!fs.existsSync(path.join(cwd, "x.txt")))
  assert.match(r.stderr, /nobody can approve in -p mode; allow it with --allow write\(x\.txt\)/, "the hint goes to stderr; stdout stays JSON")

  r = await run(prompt, { format: "json", allow: ["write(x.txt)"] })
  assert.equal(r.code, 0)
  assert.equal(JSON.parse(r.stdout).ok, true)
  assert.equal(fs.readFileSync(path.join(cwd, "x.txt"), "utf8"), "hi")

  r = await run(prompt.replace("x.txt", "y.txt"), { format: "json", mode: "acceptEdits" })
  assert.equal(r.code, 0)
})

test("stream-json: start, step, tool and text events, then the result", async () => {
  fs.writeFileSync(path.join(cwd, "a.txt"), "hello")
  const r = await run('TOOLS:[{"name":"read_file","args":{"path":"a.txt"}}]', { format: "stream-json" })
  assert.equal(r.code, 0)
  const events = r.stdout.trim().split("\n").map((l) => JSON.parse(l))
  const types = events.map((e) => e.type)
  assert.equal(types[0], "start")
  assert.equal(types.at(-1), "result")
  assert.ok(types.includes("tool_start") && types.includes("tool_end") && types.includes("text"))
  const end = events.find((e) => e.type === "tool_end")
  assert.equal(end.name, "read_file")
  assert.match(end.output, /hello/)
  assert.equal(events[0].permission_mode, "default")
})

test("exit codes: API failure 5, spend cap 4, media model 2, empty prompt 2", async () => {
  let r = await run("hi", { model: { id: "mock/error-402", kind: "chat" }, format: "json" })
  assert.equal(r.code, 5)
  assert.match(JSON.parse(r.stdout).error, /^402 Balance too low \(req_402\)/)

  const budget = new BudgetGuard({ maxCost: 0.0001 })
  r = await run('TOOLS:[{"name":"list_files","args":{"path":"."}}]', { budget, format: "json" })
  assert.equal(r.code, 4)
  assert.equal(JSON.parse(r.stdout).stop, "budget")

  r = await run("hi", { model: { id: "mock/img", kind: "image" } })
  assert.equal(r.code, 2)
  assert.match(r.stderr, /-p needs a chat model/)
  assert.equal((await run("  ")).code, 2)
})

test("MCP tools in -p: allowed by server rule, denied without; RAPIDCODE.md and hooks apply", async () => {
  fs.writeFileSync(path.join(cwd, "RAPIDCODE.md"), "Headless rules here.")
  const servers = { fake: { command: process.execPath, args: [FAKE], source: "user" as const } }
  const prompt = 'TOOLS:[{"name":"mcp__fake__echo","args":{"text":"yo"}}]'
  let r = await run(prompt, { format: "json", mcpServers: servers, tools: builtinTools() })
  assert.equal(r.code, 3)
  r = await run(prompt, { format: "stream-json", mcpServers: servers, allow: ["mcp__fake"], tools: builtinTools() })
  assert.equal(r.code, 0)
  const end = r.stdout.trim().split("\n").map((l) => JSON.parse(l)).find((e) => e.type === "tool_end")
  assert.match(end.output, /echo: yo/)
  const req = mock.requests.filter((x) => x.path === "/chat/completions").at(-1)!.body
  assert.match(req.messages[0].content, /Headless rules here\./)
  assert.ok(req.tools.some((t: any) => t.function.name === "mcp__fake__echo"))

  // an untrusted project hook file is skipped with a notice
  fs.mkdirSync(path.join(cwd, ".rapidcode"))
  fs.writeFileSync(path.join(cwd, ".rapidcode", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ command: "node -e process.exit(2)" }] } }))
  r = await run("hi")
  assert.match(r.stderr, /project hooks .* not trusted yet; skipped/)
  assert.equal(r.code, 0)
})

test("CLI: rapidcode -p with stdin, --output-format json, exit code and usage errors", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "rc-cli-home-"))
  const cli = (args: string[], input = "") =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const p = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), path.join(ROOT, "src", "index.ts"), ...args], {
        cwd,
        env: { ...process.env, RAPIDROUTER_API_KEY: "sk-rr-v1-testkey123456", RAPIDCODE_BASE_URL: mock.url, RAPIDCODE_HOME: home, RAPIDCODE_MODEL: "mock/a", NO_COLOR: "1" },
      })
      let stdout = ""
      let stderr = ""
      p.stdout.on("data", (d) => (stdout += d))
      p.stderr.on("data", (d) => (stderr += d))
      p.on("close", (code) => resolve({ code, stdout, stderr }))
      p.stdin.end(input)
    })
  let r = await cli(["-p", "summarise this", "--output-format", "json"], "piped text")
  assert.equal(r.code, 0, r.stderr)
  const res = JSON.parse(r.stdout)
  assert.equal(res.ok, true)
  const last = mock.requests.filter((x) => x.path === "/chat/completions").at(-1)!.body.messages.at(-1)
  assert.equal(last.content, "summarise this\n\npiped text")

  r = await cli(["-p", "--output-format", "text"], "only stdin")
  assert.equal(r.code, 0)
  assert.equal(r.stdout, "ok:mock/a:2\n")

  r = await cli(["--output-format", "json"])
  assert.equal(r.code, 2)
  assert.match(r.stderr, /apply to -p runs only/)
  r = await cli(["-p", "x", "--output-format", "yaml"])
  assert.equal(r.code, 2)
})

test("REPL: project .rapidcode/mcp.json needs trust; /mcp lists servers; MCP calls go through the approval prompt", async () => {
  const { Repl } = await import("../../src/tui/repl.js")
  fs.mkdirSync(path.join(cwd, ".rapidcode"))
  fs.writeFileSync(path.join(cwd, ".rapidcode", "mcp.json"), JSON.stringify({ mcpServers: { fake: { command: process.execPath, args: [FAKE] } } }))
  const drive = async (lines: string[]) => {
    const input = new PassThrough()
    const output = new PassThrough()
    let text = ""
    output.on("data", (d) => (text += d))
    const client = new Client("sk-rr-v1-testkey123456", { base: mock.url, retryBaseMs: 1, maxRetries: 0 })
    const repl = new Repl({ client, session: new Session({ model: A, cwd }), catalog: { entries: [A], fromCache: true }, cwd, base: mock.url, input, output, tools: builtinTools() })
    const done = repl.loop()
    input.end(lines.join("\n") + "\n")
    await done
    return text.replace(/\x1b\[[0-9;]*m/g, "")
  }
  let t = await drive(["n", "/mcp", "/exit"])
  assert.match(t, /wants to start MCP servers:\n {2}fake: .*mcp-server\.mjs/)
  assert.match(t, /no MCP servers running/)

  t = await drive(["y", "/mcp", 'TOOLS:[{"name":"mcp__fake__echo","args":{"text":"hey"}}]', "y", "/exit"])
  assert.match(t, /MCP fake \(4 tools\)/)
  assert.match(t, /fake +running +4 tools +project/)
  assert.match(t, /\? fake: echo \{"text":"hey"\} {2}\(MCP server tool\)/)
  const tool = mock.requests.filter((x) => x.path === "/chat/completions").at(-1)!.body.messages.find((m: any) => m.role === "tool")
  assert.match(tool.content, /echo: hey/)

  t = await drive(["/exit"])
  assert.doesNotMatch(t, /wants to start MCP servers/, "trust is remembered for the same file")
})
