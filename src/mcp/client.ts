import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { childEnv } from "../tools/builtin.js"
import { MAX_TOOL_OUTPUT, type Tool, type ToolResult } from "../tools/registry.js"

export const MCP_PROTOCOL = "2025-06-18"

export interface McpServerConfig {
  command: string
  args?: string[]
  env?: Record<string, string>
  /** Seconds a tool call may take; default 120. */
  timeout?: number
  disabled?: boolean
  source: "user" | "project"
}

export const projectMcpPath = (cwd: string) => path.join(cwd, ".rapidcode", "mcp.json")
const NAME = /^[A-Za-z0-9_-]{1,40}$/

/** `{ "mcpServers": { "github": { "command": "npx", "args": [...], "env": {...} } } }`; the outer object is optional. */
export function parseMcpServers(j: unknown, source: McpServerConfig["source"]): { servers: Record<string, McpServerConfig>; errors: string[] } {
  const servers: Record<string, McpServerConfig> = {}
  const errors: string[] = []
  const root = (j as any)?.mcpServers ?? j
  if (root === undefined || root === null) return { servers, errors }
  if (typeof root !== "object" || Array.isArray(root)) return { servers, errors: ["mcpServers must be an object of server names"] }
  for (const [name, v] of Object.entries(root as Record<string, any>)) {
    if (!NAME.test(name)) {
      errors.push(`server name "${name}": use letters, digits, - and _ (up to 40)`)
      continue
    }
    if (typeof v?.command !== "string" || !v.command.trim()) {
      errors.push(`${name}: "command" is required (stdio servers only)`)
      continue
    }
    if (v.args !== undefined && (!Array.isArray(v.args) || v.args.some((a: unknown) => typeof a !== "string"))) {
      errors.push(`${name}: "args" must be a list of strings`)
      continue
    }
    if (v.env !== undefined && (typeof v.env !== "object" || Object.values(v.env).some((x) => typeof x !== "string"))) {
      errors.push(`${name}: "env" must map names to strings`)
      continue
    }
    const t = Number(v.timeout)
    if (v.timeout !== undefined && (!Number.isFinite(t) || t < 1 || t > 3600)) {
      errors.push(`${name}: "timeout" must be 1 to 3600 seconds`)
      continue
    }
    servers[name] = {
      command: v.command,
      ...(v.args ? { args: v.args } : {}),
      ...(v.env ? { env: v.env } : {}),
      ...(v.timeout !== undefined ? { timeout: t } : {}),
      ...(v.disabled === true ? { disabled: true } : {}),
      source,
    }
  }
  return { servers, errors }
}

export function readProjectMcp(cwd: string): { raw?: string; servers: Record<string, McpServerConfig>; errors: string[] } {
  let raw: string
  try {
    raw = fs.readFileSync(projectMcpPath(cwd), "utf8")
  } catch {
    return { servers: {}, errors: [] }
  }
  try {
    return { raw, ...parseMcpServers(JSON.parse(raw), "project") }
  } catch {
    return { raw, servers: {}, errors: [`${projectMcpPath(cwd)} is not valid JSON`] }
  }
}

/** Windows: find a bare command on PATH; .cmd and .bat files need cmd.exe (Node refuses to spawn them directly). */
function spawnSpec(command: string, args: string[]): { file: string; args: string[]; verbatim?: boolean } {
  if (process.platform !== "win32") return { file: command, args }
  let target = command
  if (!/[\\/]/.test(command) && !path.extname(command)) {
    const exts = (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
    outer: for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
      for (const ext of exts) {
        const f = path.join(dir, command + ext)
        if (fs.existsSync(f)) {
          target = f
          break outer
        }
      }
    }
  }
  if (/\.(cmd|bat)$/i.test(target)) {
    const q = (s: string) => (s === "" || /[\s"&|<>^()%!,;=]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
    return { file: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `"${[target, ...args].map(q).join(" ")}"`], verbatim: true }
  }
  return { file: target, args }
}

interface Pending {
  resolve(v: any): void
  reject(e: Error): void
  timer: NodeJS.Timeout
}

export interface McpToolInfo {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

export class McpError extends Error {}

/** One stdio MCP server: newline-delimited JSON-RPC 2.0 on stdin and stdout. */
export class McpClient {
  private proc?: ChildProcess
  private nextId = 1
  private pending = new Map<number, Pending>()
  private buf = ""
  private stderrTail = ""
  closed = false
  serverInfo?: { name?: string; version?: string }
  tools: McpToolInfo[] = []

  constructor(
    readonly name: string,
    readonly config: McpServerConfig,
    private cwd: string,
  ) {}

  async connect(timeoutMs = 30_000): Promise<void> {
    const spec = spawnSpec(this.config.command, this.config.args ?? [])
    const proc = spawn(spec.file, spec.args, {
      cwd: this.cwd,
      env: { ...childEnv(), ...this.config.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: spec.verbatim,
    })
    this.proc = proc
    proc.stdout!.setEncoding("utf8")
    proc.stdout!.on("data", (d: string) => this.onData(d))
    proc.stderr!.on("data", (d: Buffer) => {
      this.stderrTail = (this.stderrTail + d.toString()).slice(-2000)
    })
    proc.stdin!.on("error", () => {})
    proc.on("error", (e) => this.fail(`could not start: ${e.message}`))
    proc.on("exit", (code) => this.fail(`exited${code !== null ? ` with code ${code}` : ""}`))
    const init = await this.request(
      "initialize",
      { protocolVersion: MCP_PROTOCOL, capabilities: { roots: { listChanged: false } }, clientInfo: { name: "rapidcode", version: "0" } },
      timeoutMs,
    )
    this.serverInfo = init?.serverInfo
    this.notify("notifications/initialized")
    this.tools = await this.listTools(timeoutMs)
  }

  private fail(why: string): void {
    if (this.closed) return
    this.closed = true
    const tail = this.stderrTail.trim().split("\n").slice(-3).join(" | ")
    const err = new McpError(`MCP server ${this.name} ${why}${tail ? `: ${tail}` : ""}`)
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }

  private send(msg: unknown): void {
    if (this.closed || !this.proc?.stdin?.writable) throw new McpError(`MCP server ${this.name} is not running`)
    this.proc.stdin.write(JSON.stringify(msg) + "\n")
  }

  private onData(chunk: string): void {
    this.buf += chunk
    let nl: number
    while ((nl = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, nl).trim()
      this.buf = this.buf.slice(nl + 1)
      if (!line) continue
      let msg: any
      try {
        msg = JSON.parse(line)
      } catch {
        continue // servers sometimes log to stdout; ignore non-JSON lines
      }
      if (msg && typeof msg.method === "string" && msg.id !== undefined) this.onServerRequest(msg)
      else if (msg && msg.id !== undefined && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!
        this.pending.delete(msg.id)
        clearTimeout(p.timer)
        if (msg.error) p.reject(new McpError(`${this.name}: ${msg.error.message ?? "error"} (${msg.error.code ?? "?"})`))
        else p.resolve(msg.result)
      }
    }
    if (this.buf.length > 20_000_000) this.fail("sent a message over 20 MB")
  }

  private onServerRequest(msg: { id: unknown; method: string }): void {
    const reply = (result?: unknown, error?: { code: number; message: string }) => {
      try {
        this.send(error ? { jsonrpc: "2.0", id: msg.id, error } : { jsonrpc: "2.0", id: msg.id, result })
      } catch {
        /* gone */
      }
    }
    if (msg.method === "ping") return reply({})
    if (msg.method === "roots/list") return reply({ roots: [{ uri: pathToFileURL(this.cwd).href, name: path.basename(this.cwd) }] })
    reply(undefined, { code: -32601, message: `rapidcode does not support ${msg.method}` })
  }

  request(method: string, params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<any> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.notify("notifications/cancelled", { requestId: id, reason: "timeout" })
        reject(new McpError(`${this.name}: ${method} timed out after ${Math.round(timeoutMs / 1000)}s`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      signal?.addEventListener(
        "abort",
        () => {
          if (!this.pending.delete(id)) return
          clearTimeout(timer)
          this.notify("notifications/cancelled", { requestId: id, reason: "cancelled by user" })
          reject(new McpError("cancelled"))
        },
        { once: true },
      )
      try {
        this.send({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) })
      } catch (e) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(e)
      }
    })
  }

  notify(method: string, params?: unknown): void {
    try {
      this.send({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) })
    } catch {
      /* gone */
    }
  }

  private async listTools(timeoutMs: number): Promise<McpToolInfo[]> {
    const out: McpToolInfo[] = []
    let cursor: string | undefined
    for (let page = 0; page < 20; page++) {
      const r = await this.request("tools/list", cursor ? { cursor } : {}, timeoutMs)
      for (const t of Array.isArray(r?.tools) ? r.tools : []) if (typeof t?.name === "string") out.push(t)
      cursor = typeof r?.nextCursor === "string" && r.nextCursor ? r.nextCursor : undefined
      if (!cursor) break
    }
    return out
  }

  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    try {
      const r = await this.request("tools/call", { name, arguments: args }, (this.config.timeout ?? 120) * 1000, signal)
      return { content: renderContent(r), isError: r?.isError === true }
    } catch (e) {
      return { content: (e as Error).message, isError: true }
    }
  }

  close(): void {
    this.fail("closed")
    try {
      this.proc?.stdin?.end()
      this.proc?.kill()
    } catch {
      /* already gone */
    }
  }
}

/** MCP content blocks as text for the model. */
export function renderContent(r: any): string {
  const parts: string[] = []
  for (const c of Array.isArray(r?.content) ? r.content : []) {
    if (c?.type === "text" && typeof c.text === "string") parts.push(c.text)
    else if (c?.type === "image" || c?.type === "audio") parts.push(`[${c.type} ${c.mimeType ?? ""}, ${Math.round(((c.data?.length ?? 0) * 3) / 4)} bytes, not shown]`)
    else if (c?.type === "resource") parts.push(typeof c.resource?.text === "string" ? c.resource.text : `[resource ${c.resource?.uri ?? ""}]`)
    else if (c?.type === "resource_link") parts.push(`[resource ${c.uri ?? ""}${c.name ? ` (${c.name})` : ""}]`)
  }
  if (!parts.length && r?.structuredContent !== undefined) parts.push(JSON.stringify(r.structuredContent, null, 2))
  const text = parts.join("\n") || "(no content)"
  return text.length > MAX_TOOL_OUTPUT ? text.slice(0, MAX_TOOL_OUTPUT) + `\n…(cut; ${text.length} characters in all)` : text
}

const clean = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_")

/** Tool names the model sees: mcp__<server>__<tool>, at most 64 characters, unique. */
export function mcpTools(client: McpClient, taken = new Set<string>()): Tool[] {
  const out: Tool[] = []
  for (const t of client.tools) {
    const prefix = `mcp__${clean(client.name)}__`
    let name = (prefix + clean(t.name)).slice(0, 64)
    for (let i = 2; taken.has(name); i++) name = (prefix + clean(t.name)).slice(0, 60) + "_" + i
    taken.add(name)
    const schema = t.inputSchema && typeof t.inputSchema === "object" ? { ...t.inputSchema, type: "object" } : { type: "object", properties: {} }
    out.push({
      name,
      description: `${(t.description ?? "").slice(0, 2000)} (MCP server "${client.name}")`.trim(),
      schema: { type: "object" },
      rawSchema: schema,
      risk: "exec",
      describe: (args) => {
        const a = JSON.stringify(args)
        return { summary: `${client.name}: ${t.name} ${a.length > 120 ? a.slice(0, 119) + "…" : a}` }
      },
      run: (args, ctx) => client.callTool(t.name, args, ctx.signal),
    })
  }
  return out
}

/** Start every enabled server in parallel. Failures become notes; the session goes on without them. */
export async function connectAll(
  servers: Record<string, McpServerConfig>,
  cwd: string,
  timeoutMs = 30_000,
): Promise<{ clients: McpClient[]; tools: Tool[]; notes: string[] }> {
  const notes: string[] = []
  const clients: McpClient[] = []
  const entries = Object.entries(servers).filter(([, s]) => !s.disabled)
  const results = await Promise.allSettled(
    entries.map(async ([name, cfg]) => {
      const cl = new McpClient(name, cfg, cwd)
      try {
        await cl.connect(timeoutMs)
      } catch (e) {
        cl.close()
        throw e
      }
      return cl
    }),
  )
  results.forEach((r, i) => {
    if (r.status === "fulfilled") clients.push(r.value)
    else notes.push(`MCP server ${entries[i][0]} not available: ${(r.reason as Error)?.message ?? r.reason}`)
  })
  const taken = new Set<string>()
  const tools = clients.flatMap((cl) => mcpTools(cl, taken))
  return { clients, tools, notes }
}
