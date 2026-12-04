import type { Writable } from "node:stream"
import { ApiError } from "./core/errors.js"
import type { Client } from "./core/api.js"
import type { BudgetGuard } from "./core/budget.js"
import type { RoutePrefs } from "./core/routing.js"
import { isAbort } from "./core/errors.js"
import type { Session } from "./session/session.js"
import type { Tool } from "./tools/registry.js"
import { runAgentTurn, type AgentDeps, type AgentUI } from "./agent/loop.js"
import { oneLine, sanitize, toolLabel } from "./tui/ui.js"
import { composeSystem } from "./project/instructions.js"
import { countHooks, HookRunner, mergeHooks, readProjectHooks, type HookConfig } from "./hooks/hooks.js"
import { connectAll, readProjectMcp, type McpClient, type McpServerConfig } from "./mcp/client.js"
import { contentTrusted, gateContext, loadPermissionState, type Mode } from "./permissions/permissions.js"

export type OutputFormat = "text" | "json" | "stream-json"
export const OUTPUT_FORMATS: OutputFormat[] = ["text", "json", "stream-json"]

/** Exit codes, stable from 1.0 (docs/guide/headless.md). */
export const EXIT = { ok: 0, error: 1, usage: 2, denied: 3, budget: 4, api: 5, interrupted: 130 } as const

export interface HeadlessOptions {
  client: Client
  session: Session
  cwd: string
  tools: Tool[]
  mode: Mode
  /** Extra allow rules for this run (--allow), since nobody can approve. */
  allow: string[]
  budget: BudgetGuard
  prefs: RoutePrefs
  maxSteps?: number
  compactModel?: string
  format: OutputFormat
  hooks?: HookConfig
  mcpServers?: Record<string, McpServerConfig>
  out: Writable
  err: Writable
  signal?: AbortSignal
}

export interface HeadlessResult {
  type: "result"
  ok: boolean
  /** done, aborted, step_limit, repeated_failure, malformed_args, budget, denied or error. */
  stop: string
  exit_code: number
  result: string
  session_id: string
  model: string
  steps: number
  tool_calls: number
  denied: { tool: string; summary: string; reason: string }[]
  usage: { input_tokens: number; output_tokens: number; cached_tokens: number }
  cost_usd: number
  duration_ms: number
  error?: string
}

const totals = (s: Session) => {
  const t = { inTok: 0, outTok: 0, cached: 0, cost: 0 }
  for (const r of s.ledger.values()) {
    t.inTok += r.inTok
    t.outTok += r.outTok
    t.cached += r.cached
    t.cost += r.cost
  }
  return t
}

/**
 * One prompt, no questions asked. Approvals are answered "no" (exit 3 when that happened): widen with
 * --allow rules or --permission-mode acceptEdits. Text goes to stdout; progress to stderr; json and
 * stream-json put machine-readable output on stdout only.
 */
export async function runHeadless(prompt: string, o: HeadlessOptions): Promise<number> {
  const t0 = Date.now()
  const { session, cwd, format } = o
  const emit = (ev: Record<string, unknown>) => {
    if (format === "stream-json") o.out.write(JSON.stringify(ev) + "\n")
  }
  const note = (msg: string) => {
    if (format === "stream-json") emit({ type: "notice", message: msg })
    else o.err.write(msg + "\n")
  }
  const before = totals(session)
  const denied: HeadlessResult["denied"] = []
  let clients: McpClient[] = []

  const finish = (r: Omit<HeadlessResult, "type" | "session_id" | "model" | "usage" | "cost_usd" | "duration_ms" | "denied">): number => {
    const after = totals(session)
    const res: HeadlessResult = {
      type: "result",
      ...r,
      session_id: session.id,
      model: session.model.id,
      denied,
      usage: { input_tokens: after.inTok - before.inTok, output_tokens: after.outTok - before.outTok, cached_tokens: after.cached - before.cached },
      cost_usd: Number((after.cost - before.cost).toFixed(6)),
      duration_ms: Date.now() - t0,
    }
    if (format === "json" || format === "stream-json") o.out.write(JSON.stringify(res) + "\n")
    else {
      if (r.error) o.err.write(`rapidcode: ${r.error}\n`)
      o.err.write(
        `${res.usage.input_tokens} in${res.usage.cached_tokens ? ` (${res.usage.cached_tokens} cached)` : ""} · ${res.usage.output_tokens} out · $${res.cost_usd.toFixed(5)} · ${r.stop}\n`,
      )
    }
    for (const c of clients) c.close()
    return r.exit_code
  }

  if (session.kind !== "chat")
    return finish({ ok: false, stop: "error", exit_code: EXIT.usage, result: "", steps: 0, tool_calls: 0, error: `-p needs a chat model; ${session.model.id} is a ${session.kind} model (use rapidcode image|say|transcribe|translate|video for media)` })
  if (!prompt.trim()) return finish({ ok: false, stop: "error", exit_code: EXIT.usage, result: "", steps: 0, tool_calls: 0, error: "empty prompt: pass -p \"...\" or pipe text on stdin" })

  // hooks: the user's always; the project's only if already trusted (no one to ask)
  const proj = readProjectHooks(cwd)
  let projectHooks: HookConfig = {}
  if (proj.raw !== undefined && countHooks(proj.hooks)) {
    if (contentTrusted(cwd, "hooks", proj.raw)) projectHooks = proj.hooks
    else note("project hooks in .rapidcode/hooks.json are not trusted yet; skipped (approve them once in an interactive session)")
  }
  const allHooks = mergeHooks(o.hooks ?? {}, projectHooks)
  const hooks = countHooks(allHooks) ? new HookRunner(allHooks, { cwd, sessionId: () => session.id }) : undefined
  let hookContext = ""
  if (hooks?.has("SessionStart")) {
    const r = await hooks.sessionStart(o.signal)
    for (const w of r.warnings) note(w)
    hookContext = r.context
  }

  // MCP servers, same trust rule
  if (o.tools.length) {
    const pm = readProjectMcp(cwd)
    let projectServers: Record<string, McpServerConfig> = {}
    if (pm.raw !== undefined && Object.keys(pm.servers).length) {
      if (contentTrusted(cwd, "mcp", pm.raw)) projectServers = pm.servers
      else note("MCP servers in .rapidcode/mcp.json are not trusted yet; skipped (approve them once in an interactive session)")
    }
    const servers = { ...o.mcpServers, ...projectServers }
    if (Object.keys(servers).length) {
      const r = await connectAll(servers, cwd)
      clients = r.clients
      for (const n of r.notes) note(n)
      o.tools.push(...r.tools)
    }
  }

  const { system } = composeSystem(cwd, o.tools.length > 0, hookContext)
  const perms = loadPermissionState(cwd)
  const deps: AgentDeps = {
    client: o.client,
    session,
    compactModel: o.compactModel,
    system,
    tools: o.tools,
    cwd,
    maxSteps: o.maxSteps,
    budget: o.budget,
    gate: () => gateContext(perms, o.mode, cwd, o.allow),
    prefs: () => o.prefs,
    hooks,
  }
  emit({ type: "start", session_id: session.id, model: session.model.id, cwd, tools: o.tools.map((t) => t.name), permission_mode: o.mode })

  let midLine = false
  const ui: AgentUI = {
    onText: (s) => {
      if (format === "text") {
        // raw when piped (scripts get the exact text); escape sequences removed on a terminal
        o.out.write((o.out as NodeJS.WriteStream).isTTY ? sanitize(s) : s)
        if (s) midLine = !s.endsWith("\n")
      } else emit({ type: "text", text: s })
    },
    onReasoning: (s) => emit({ type: "reasoning", text: s }),
    onStep: (step) => emit({ type: "step", step }),
    onToolStart: (call, summary) => {
      if (format === "text") {
        const t = toolLabel(call.function.name, call.function.arguments, summary)
        o.err.write(`● ${oneLine(t.name)}${t.arg ? `(${oneLine(t.arg)})` : ""}\n`)
      }
      emit({ type: "tool_start", id: call.id, name: call.function.name, summary, arguments: call.function.arguments })
    },
    onToolEnd: (call, r) => {
      const first = (r.display ?? r.content.split("\n")[0] ?? "").slice(0, 200)
      if (format === "text") o.err.write(`  ⎿  ${r.isError ? "error: " : ""}${oneLine(first)}\n`)
      emit({ type: "tool_end", id: call.id, name: call.function.name, is_error: Boolean(r.isError), output: r.content.slice(0, 4000) })
    },
    approve: async (req) => {
      denied.push({ tool: req.tool, summary: req.summary, reason: req.reason })
      const msg = `denied ${oneLine(req.summary)} (${req.reason}): nobody can approve in -p mode; allow it with --allow ${req.rule ?? req.tool} or --permission-mode acceptEdits`
      if (format === "stream-json") emit({ type: "denied", tool: req.tool, summary: req.summary, reason: req.reason, rule: req.rule ?? null })
      else o.err.write(msg + "\n")
      return "no"
    },
    ask: async () => null,
    warn: (m) => note(m),
    notify: (m) => note(m),
    confirmSpend: async (m) => {
      note(`${m}; stopping (-p cannot confirm extra spend)`)
      return false
    },
  }

  try {
    const out = await runAgentTurn(deps, prompt, ui, o.signal ?? new AbortController().signal)
    if (format === "text" && midLine) o.out.write("\n")
    const text = typeof out.last?.message.content === "string" ? out.last.message.content : ""
    const code = out.stop === "done" ? (denied.length ? EXIT.denied : EXIT.ok) : out.stop === "budget" ? EXIT.budget : out.stop === "aborted" ? EXIT.interrupted : EXIT.error
    const stop = out.stop === "done" && denied.length ? "denied" : out.stop
    return finish({
      ok: code === EXIT.ok,
      stop,
      exit_code: code,
      result: text,
      steps: out.steps,
      tool_calls: out.toolCalls,
      ...(out.stop === "budget" ? { error: out.budgetMessage ?? "spend cap reached" } : {}),
    })
  } catch (e) {
    if (format === "text" && midLine) o.out.write("\n")
    const aborted = isAbort(e) || o.signal?.aborted || (e as Error)?.name === "StreamAborted"
    const api = e instanceof ApiError || /fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|network/i.test((e as Error)?.message ?? "")
    return finish({
      ok: false,
      stop: aborted ? "aborted" : "error",
      exit_code: aborted ? EXIT.interrupted : api ? EXIT.api : EXIT.error,
      result: "",
      steps: 0,
      tool_calls: 0,
      error: e instanceof ApiError ? `${e.status} ${e.message}${e.requestId ? ` (${e.requestId})` : ""}` : (e as Error)?.message ?? String(e),
    })
  }
}
