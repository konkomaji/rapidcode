import { test, before, after, beforeEach } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import { startMock, type Mock } from "./mock-rr.js"
import { Client } from "../../src/core/api.js"
import { Session } from "../../src/session/session.js"
import { runAgentTurn, type AgentDeps, type AgentUI, type ApprovalAnswer, type ApprovalRequest } from "../../src/agent/loop.js"
import { builtinTools } from "../../src/tools/builtin.js"
import { gateContext, loadPermissionState, type Mode } from "../../src/permissions/permissions.js"
import { Repl } from "../../src/tui/repl.js"
import type { Entry } from "../../src/core/catalog.js"

process.env.RAPIDCODE_NO_OPEN = "1"
let mock: Mock
let ws: string
const A: Entry = { id: "mock/a", kind: "chat", ctx: 100000, tools: true }

before(async () => {
  mock = await startMock()
})
after(async () => {
  await mock.close()
})
beforeEach(() => {
  ws = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rc-agent-")))
  process.env.RAPIDCODE_HOME = path.join(ws, ".home")
  fs.writeFileSync(path.join(ws, "a.txt"), "alpha\nbeta\n")
  mock.requests.length = 0
})

const client = () => new Client("sk-rr-v1-testkey123456", { base: mock.url, retryBaseMs: 1 })
const tools = (s: object[]) => "TOOLS:" + JSON.stringify(s)

function setup(opts: { mode?: Mode; answer?: ApprovalAnswer | ((r: ApprovalRequest) => ApprovalAnswer); model?: Entry; maxSteps?: number } = {}) {
  const session = new Session({ model: opts.model ?? A, cwd: ws })
  const asked: ApprovalRequest[] = []
  const always: string[] = []
  const deps: AgentDeps = {
    client: client(),
    session,
    tools: builtinTools({ bashTimeoutMs: 5000 }),
    cwd: ws,
    maxSteps: opts.maxSteps,
    gate: () => gateContext(loadPermissionState(ws), opts.mode ?? "default", ws, always),
    onAlwaysRule: (r) => {
      always.push(r)
    },
  }
  const ui: AgentUI = {
    approve: async (r) => {
      asked.push(r)
      const a = opts.answer ?? "yes"
      return typeof a === "function" ? a(r) : a
    },
  }
  return { session, deps, ui, asked, always }
}

const toolMsgs = (s: Session) => s.history.filter((m) => m.role === "tool")

test("two-step tool loop: read runs without asking, result goes back, model answers", async () => {
  const { session, deps, ui, asked } = setup()
  const out = await runAgentTurn(deps, tools([{ name: "read_file", args: { path: "a.txt" } }]), ui, new AbortController().signal)
  assert.equal(out.stop, "done")
  assert.equal(out.steps, 2)
  assert.equal(asked.length, 0)
  assert.deepEqual(session.history.map((m) => m.role), ["user", "assistant", "tool", "assistant"])
  assert.match(String(toolMsgs(session)[0].content), /1\talpha/)
  assert.match(String(session.history.at(-1)!.content), /^done:1:/)
  const first = mock.chatRequests()[0].body
  assert.deepEqual(first.tools.map((t: any) => t.function.name), [...first.tools.map((t: any) => t.function.name)].sort())
  assert.equal(first.provider.require_parameters, true)
  assert.equal(mock.chatRequests()[1].body.messages.at(-1).tool_call_id, "call_0")
})

test("extra_content on a tool call is echoed back unchanged", async () => {
  const { deps, ui } = setup()
  const extra = { google: { thought_signature: "sig==" } }
  await runAgentTurn(deps, tools([{ name: "read_file", args: { path: "a.txt" }, extra }]), ui, new AbortController().signal)
  const assistant = mock.chatRequests()[1].body.messages.find((m: any) => m.tool_calls)
  assert.deepEqual(assistant.tool_calls[0].extra_content, extra)
})

test("an edit asks first, shows a diff, and runs on yes", async () => {
  const { deps, ui, asked } = setup()
  await runAgentTurn(deps, tools([{ name: "edit_file", args: { path: "a.txt", old_string: "beta", new_string: "gamma" } }]), ui, new AbortController().signal)
  assert.equal(asked.length, 1)
  assert.equal(asked[0].risk, "write")
  assert.match(asked[0].detail ?? "", /- beta\n\+ gamma/)
  assert.equal(asked[0].rule, "edit(a.txt)")
  assert.equal(fs.readFileSync(path.join(ws, "a.txt"), "utf8"), "alpha\ngamma\n")
})

test("denied by user: nothing changes and the model gets 'Denied by user'", async () => {
  const { session, deps, ui } = setup({ answer: "no" })
  await runAgentTurn(deps, tools([{ name: "write_file", args: { path: "b.txt", content: "x" } }]), ui, new AbortController().signal)
  assert.equal(fs.existsSync(path.join(ws, "b.txt")), false)
  assert.match(String(toolMsgs(session)[0].content), /^Denied by user/)
})

test("bash never runs without approval in default mode", async () => {
  const marker = path.join(ws, "ran.txt")
  const { deps, ui, asked } = setup({ answer: "no" })
  await runAgentTurn(deps, tools([{ name: "bash", args: { command: `echo hi > "${marker}"` } }]), ui, new AbortController().signal)
  assert.equal(asked[0].risk, "exec")
  assert.equal(fs.existsSync(marker), false)
})

test("plan mode cannot change disk state through any tool, and does not even ask", async () => {
  const { session, deps, ui, asked } = setup({ mode: "plan", answer: "yes" })
  await runAgentTurn(
    deps,
    tools([
      { name: "write_file", args: { path: "b.txt", content: "x" } },
      { name: "edit_file", args: { path: "a.txt", old_string: "beta", new_string: "z" } },
      { name: "bash", args: { command: "echo hi > c.txt" } },
    ]),
    ui,
    new AbortController().signal,
  )
  assert.equal(asked.length, 0)
  assert.equal(fs.existsSync(path.join(ws, "b.txt")), false)
  assert.equal(fs.existsSync(path.join(ws, "c.txt")), false)
  assert.equal(fs.readFileSync(path.join(ws, "a.txt"), "utf8"), "alpha\nbeta\n")
  for (const m of toolMsgs(session)) assert.match(String(m.content), /plan mode is read-only/)
})

test("acceptEdits writes inside the workspace without asking but still asks for bash", async () => {
  const { deps, ui, asked } = setup({ mode: "acceptEdits", answer: "no" })
  await runAgentTurn(
    deps,
    tools([
      { name: "write_file", args: { path: "b.txt", content: "x" } },
      { name: "bash", args: { command: "echo hi" } },
    ]),
    ui,
    new AbortController().signal,
  )
  assert.equal(fs.readFileSync(path.join(ws, "b.txt"), "utf8"), "x")
  assert.deepEqual(asked.map((a) => a.tool), ["bash"])
})

test("'always' adds a narrow rule so the same call is not asked again", async () => {
  const { deps, ui, asked, always } = setup({ answer: "always" })
  const call = tools([{ name: "edit_file", args: { path: "a.txt", old_string: "beta", new_string: "b2" } }])
  await runAgentTurn(deps, call, ui, new AbortController().signal)
  assert.deepEqual(always, ["edit(a.txt)"])
  await runAgentTurn(deps, tools([{ name: "edit_file", args: { path: "a.txt", old_string: "b2", new_string: "b3" } }]), ui, new AbortController().signal)
  assert.equal(asked.length, 1)
  assert.equal(fs.readFileSync(path.join(ws, "a.txt"), "utf8"), "alpha\nb3\n")
})

test("Ctrl+C during a bash run kills it and leaves history valid", async () => {
  const ctrl = new AbortController()
  const { session, deps } = setup()
  const cmd = process.platform === "win32" ? "Start-Sleep -Seconds 20" : "sleep 20"
  const ui: AgentUI = {
    approve: async () => "yes",
    onToolStart: () => setTimeout(() => ctrl.abort(), 300),
  }
  const t0 = Date.now()
  const out = await runAgentTurn(deps, tools([{ name: "bash", args: { command: cmd } }, { name: "read_file", args: { path: "a.txt" } }]), ui, ctrl.signal)
  assert.equal(out.stop, "aborted")
  assert.ok(Date.now() - t0 < 10_000, "abort was not prompt")
  const assistant = session.history.find((m) => m.tool_calls)!
  const tms = toolMsgs(session)
  assert.equal(tms.length, assistant.tool_calls!.length)
  assert.deepEqual(tms.map((m) => m.tool_call_id), ["call_0", "call_1"])
  assert.match(String(tms[1].content), /Cancelled by user/)
})

test("malformed and invalid arguments come back as errors the model can fix", async () => {
  const { session, deps, ui } = setup()
  await runAgentTurn(
    deps,
    tools([
      { name: "read_file", raw: '{"path": ' },
      { name: "read_file", args: { offset: 3 } },
      { name: "nope", args: {} },
    ]),
    ui,
    new AbortController().signal,
  )
  const [a, b, c] = toolMsgs(session).map((m) => String(m.content))
  assert.match(a, /not valid JSON/)
  assert.match(b, /missing required "path"/)
  assert.match(c, /unknown tool "nope"/)
})

test("repeated identical failing call stops the loop after 3 tries", async () => {
  const { deps, ui } = setup()
  const out = await runAgentTurn(deps, "LOOP:" + JSON.stringify([{ name: "read_file", args: { path: "missing.txt" } }]), ui, new AbortController().signal)
  assert.equal(out.stop, "repeated_failure")
  assert.equal(out.steps, 3)
})

test("step limit stops a model that never finishes", async () => {
  const { session, deps, ui } = setup({ maxSteps: 2 })
  const out = await runAgentTurn(deps, "LOOP:" + JSON.stringify([{ name: "list_files", args: {} }]), ui, new AbortController().signal)
  assert.equal(out.stop, "step_limit")
  assert.equal(toolMsgs(session).length, 2)
})

test("a model without tool support gets no tools", async () => {
  const { deps, ui } = setup({ model: { id: "mock/a", kind: "chat", tools: false } })
  await runAgentTurn(deps, "hello", ui, new AbortController().signal)
  assert.equal(mock.chatRequests()[0].body.tools, undefined)
})

test("project deny rules apply even before trust; project allow rules need trust", async () => {
  fs.mkdirSync(path.join(ws, ".rapidcode"))
  fs.writeFileSync(path.join(ws, ".rapidcode", "permissions.json"), JSON.stringify({ allow: ["bash(echo *)"], deny: ["read(a.txt)"] }))
  const { session, deps, ui, asked } = setup({ answer: "no" })
  await runAgentTurn(deps, tools([{ name: "read_file", args: { path: "a.txt" } }, { name: "bash", args: { command: "echo hi" } }]), ui, new AbortController().signal)
  const [r, b] = toolMsgs(session).map((m) => String(m.content))
  assert.match(r, /denied by rule read\(a\.txt\)/)
  assert.match(b, /Denied by user/)
  assert.equal(asked.length, 1, "untrusted project allow rule must not auto-approve bash")
})

test("REPL: approval prompt, diff, tool lines and /permissions", async () => {
  const input = new PassThrough()
  const output = new PassThrough()
  let text = ""
  output.on("data", (d) => (text += d))
  const session = new Session({ model: A, cwd: ws })
  const repl = new Repl({ client: client(), session, catalog: { entries: [A], fromCache: true }, cwd: ws, base: mock.url, input, output, tools: builtinTools() })
  const done = repl.loop()
  input.end([tools([{ name: "edit_file", args: { path: "a.txt", old_string: "beta", new_string: "omega" } }]), "", "/permissions plan", "/permissions", "/exit"].join("\n") + "\n")
  await done
  assert.match(text, /\? edit a\.txt/)
  assert.match(text, /- beta/)
  assert.match(text, /\+ omega/)
  assert.match(text, /allow\? \[Y\]es \/ \[n\]o \/ \[a\]lways/)
  assert.match(text, /● edit a\.txt/)
  assert.match(text, /1 replacement/)
  assert.match(text, /done:1:Edited a\.txt/)
  assert.match(text, /2 steps, 1 tool calls/)
  assert.match(text, /permission mode: plan/)
  assert.match(text, /mode\s+plan/)
  assert.equal(fs.readFileSync(path.join(ws, "a.txt"), "utf8"), "alpha\nomega\n")
})
