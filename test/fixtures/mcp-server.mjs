// A tiny stdio MCP server for tests: newline-delimited JSON-RPC 2.0.
// Tools: echo (text), boom (isError), slow (never answers), add (structuredContent only). tools/list is paged.
import readline from "node:readline"

const send = (m) => process.stdout.write(JSON.stringify(m) + "\n")
process.stdout.write("this server logs a non-JSON line to stdout\n")
process.stderr.write("fake server starting\n")
if (process.env.MCP_CRASH) process.exit(3)

const page1 = [
  { name: "echo", description: "Echo the text back", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
  { name: "boom", description: "Always fails" },
]
const page2 = [
  { name: "slow", description: "Never answers", inputSchema: { type: "object", properties: {} } },
  { name: "add", description: "Add two numbers", inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } } } },
]
let rootsSeen = null

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line)
  if (m.id !== undefined && !m.method) {
    if (m.id === "roots-1") rootsSeen = m.result?.roots?.[0]?.uri ?? null
    return
  }
  switch (m.method) {
    case "initialize":
      send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1.0" } } })
      break
    case "notifications/initialized":
      send({ jsonrpc: "2.0", id: "roots-1", method: "roots/list" })
      break
    case "tools/list":
      send({ jsonrpc: "2.0", id: m.id, result: m.params?.cursor === "p2" ? { tools: page2 } : { tools: page1, nextCursor: "p2" } })
      break
    case "tools/call": {
      const { name, arguments: args } = m.params
      if (name === "echo") send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: `echo: ${args.text} (roots ${rootsSeen ? "ok" : "missing"}, env ${process.env.FAKE_TOKEN ?? "-"})` }] } })
      else if (name === "boom") send({ jsonrpc: "2.0", id: m.id, result: { isError: true, content: [{ type: "text", text: "it broke" }] } })
      else if (name === "add") send({ jsonrpc: "2.0", id: m.id, result: { structuredContent: { sum: args.a + args.b } } })
      else if (name === "slow") break
      else send({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: `unknown tool ${name}` } })
      break
    }
    default:
      if (m.id !== undefined) send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "method not found" } })
  }
})
