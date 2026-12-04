import { test } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { connectAll, McpClient, mcpTools, parseMcpServers, renderContent } from "../../src/mcp/client.js"
import { decide, gateContext, suggestRule } from "../../src/permissions/permissions.js"
import { toolDefinitions } from "../../src/tools/registry.js"

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "mcp-server.mjs")
const server = (env: Record<string, string> = {}) => ({ command: process.execPath, args: [FAKE], env, source: "user" as const })

test("mcpServers config: names, command, args, env and timeout are checked", () => {
  const { servers, errors } = parseMcpServers(
    {
      mcpServers: {
        github: { command: "npx", args: ["-y", "srv"], env: { TOKEN: "x" }, timeout: 60 },
        "bad name": { command: "x" },
        nocmd: { args: [] },
        badargs: { command: "x", args: [1] },
        off: { command: "x", disabled: true },
      },
    },
    "user",
  )
  assert.deepEqual(Object.keys(servers), ["github", "off"])
  assert.deepEqual(servers.github, { command: "npx", args: ["-y", "srv"], env: { TOKEN: "x" }, timeout: 60, source: "user" })
  assert.equal(errors.length, 3)
})

test("client: handshake, paged tools/list, calls, errors, structured content, roots, env, timeouts", async () => {
  const cl = new McpClient("fake", { ...server({ FAKE_TOKEN: "t1" }), timeout: 1 }, process.cwd())
  await cl.connect(10_000)
  try {
    assert.equal(cl.serverInfo?.name, "fake")
    assert.deepEqual(cl.tools.map((t) => t.name), ["echo", "boom", "slow", "add"])
    assert.deepEqual(await cl.callTool("echo", { text: "hi" }), { content: "echo: hi (roots ok, env t1)", isError: false })
    assert.deepEqual(await cl.callTool("boom", {}), { content: "it broke", isError: true })
    assert.match((await cl.callTool("add", { a: 2, b: 3 })).content, /"sum": 5/)
    const unknown = await cl.callTool("nope", {})
    assert.equal(unknown.isError, true)
    assert.match(unknown.content, /unknown tool nope/)
    const slow = await cl.callTool("slow", {})
    assert.match(slow.content, /timed out after 1s/)
    const ctrl = new AbortController()
    const p = cl.callTool("slow", {}, ctrl.signal)
    ctrl.abort()
    assert.deepEqual(await p, { content: "cancelled", isError: true })
  } finally {
    cl.close()
  }
  assert.match((await cl.callTool("echo", { text: "x" })).content, /not running|closed/)
})

test("connectAll: a crashing server becomes a note; tools get mcp__ names and the raw schema", async () => {
  const r = await connectAll({ fake: server(), broken: server({ MCP_CRASH: "1" }), off: { ...server(), disabled: true } }, process.cwd(), 10_000)
  try {
    assert.deepEqual(r.clients.map((c) => c.name), ["fake"])
    assert.equal(r.notes.length, 1)
    assert.match(r.notes[0], /MCP server broken not available: MCP server broken exited with code 3: fake server starting/)
    assert.deepEqual(r.tools.map((t) => t.name), ["mcp__fake__echo", "mcp__fake__boom", "mcp__fake__slow", "mcp__fake__add"])
    const def = toolDefinitions([r.tools[0]])[0] as any
    assert.deepEqual(def.function.parameters, { type: "object", properties: { text: { type: "string" } }, required: ["text"] })
    assert.match(def.function.description, /Echo the text back \(MCP server "fake"\)/)
    assert.deepEqual(toolDefinitions([r.tools[1]])[0], { type: "function", function: { name: "mcp__fake__boom", description: 'Always fails (MCP server "fake")', parameters: { type: "object", properties: {} } } })
    const res = await r.tools[0].run({ text: "via tool" }, { cwd: process.cwd(), signal: new AbortController().signal } as any)
    assert.match(res.content, /echo: via tool/)
  } finally {
    for (const c of r.clients) c.close()
  }
})

test("names stay unique and within 64 characters", () => {
  const fake = { name: "a-very-long-server-name-for-testing", tools: [{ name: "x".repeat(80) }, { name: "x".repeat(80) }, { name: "has space" }] } as unknown as McpClient
  const names = mcpTools(fake).map((t) => t.name)
  assert.ok(names.every((n) => n.length <= 64 && /^[A-Za-z0-9_-]+$/.test(n)))
  assert.equal(new Set(names).size, 3)
  assert.ok(names.includes("mcp__a-very-long-server-name-for-testing__has_space"))
})

test("permission gate: MCP tools ask by default; allow and deny by tool or by server; always-rule is the tool", () => {
  const perms = { user: { allow: [], deny: [], additionalDirectories: [] }, project: { allow: [], deny: [], additionalDirectories: [] }, projectTrusted: false, projectNeedsTrust: false }
  const input = { tool: "mcp__github__create_issue", risk: "exec" as const, args: {}, paths: [] }
  const ctx = (allow: string[], deny: string[] = [], mode: any = "default") => ({ ...gateContext(perms, mode, process.cwd(), allow), deny })
  assert.deepEqual(decide(input, ctx([])), { action: "ask", reason: "MCP server tool" })
  assert.equal(decide(input, ctx(["mcp__github"])).action, "allow")
  assert.equal(decide(input, ctx(["mcp__github__create_issue"])).action, "allow")
  assert.equal(decide(input, ctx(["mcp__gitlab"])).action, "ask")
  assert.equal(decide(input, ctx(["mcp__github"], ["mcp__github__create_issue"])).action, "deny")
  assert.equal(decide(input, ctx([], [], "plan")).action, "deny")
  assert.equal(suggestRule(input, process.cwd()), "mcp__github__create_issue")
})

test("content rendering covers every block type and caps size", () => {
  assert.equal(
    renderContent({ content: [{ type: "text", text: "a" }, { type: "image", mimeType: "image/png", data: "AAAA" }, { type: "resource", resource: { uri: "file:///x", text: "body" } }, { type: "resource_link", uri: "https://x", name: "X" }] }),
    "a\n[image image/png, 3 bytes, not shown]\nbody\n[resource https://x (X)]",
  )
  assert.equal(renderContent({}), "(no content)")
  assert.match(renderContent({ content: [{ type: "text", text: "y".repeat(40_000) }] }), /…\(cut; 40000 characters in all\)$/)
})
