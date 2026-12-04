import fs from "node:fs"
import path from "node:path"
import { runShell } from "../tools/builtin.js"
import type { ToolResult } from "../tools/registry.js"

export const HOOK_EVENTS = ["SessionStart", "PreToolUse", "PostToolUse"] as const
export type HookEvent = (typeof HOOK_EVENTS)[number]

export interface HookSpec {
  command: string
  /** Tool-name pattern for the tool events, a regular expression matched against the whole name. Absent or "*" matches all. */
  matcher?: string
  /** Seconds, 1 to 600; default 30. */
  timeout?: number
  source: "user" | "project"
}

export type HookConfig = Partial<Record<HookEvent, HookSpec[]>>

export const projectHooksPath = (cwd: string) => path.join(cwd, ".rapidcode", "hooks.json")

/** Read `{ "hooks": { "PreToolUse": [{ "matcher": "bash", "command": "..." }] } }` (the outer object is optional). */
export function parseHooks(j: unknown, source: HookSpec["source"]): { hooks: HookConfig; errors: string[] } {
  const hooks: HookConfig = {}
  const errors: string[] = []
  const root = (j as any)?.hooks ?? j
  if (root === undefined || root === null) return { hooks, errors }
  if (typeof root !== "object" || Array.isArray(root)) return { hooks, errors: ["hooks must be an object of event names"] }
  for (const [event, list] of Object.entries(root)) {
    if (!(HOOK_EVENTS as readonly string[]).includes(event)) {
      errors.push(`unknown hook event ${event} (use ${HOOK_EVENTS.join(", ")})`)
      continue
    }
    if (!Array.isArray(list)) {
      errors.push(`${event} must be a list`)
      continue
    }
    for (const [i, h] of list.entries()) {
      const where = `${event}[${i}]`
      if (typeof h?.command !== "string" || !h.command.trim()) {
        errors.push(`${where}: "command" is required`)
        continue
      }
      if (h.matcher !== undefined && typeof h.matcher !== "string") {
        errors.push(`${where}: "matcher" must be a string`)
        continue
      }
      if (h.matcher && h.matcher !== "*") {
        try {
          new RegExp(`^(?:${h.matcher})$`)
        } catch {
          errors.push(`${where}: "matcher" is not a valid pattern`)
          continue
        }
      }
      const t = Number(h.timeout)
      const spec: HookSpec = { command: h.command, source, ...(h.matcher ? { matcher: h.matcher } : {}) }
      if (h.timeout !== undefined) {
        if (!Number.isFinite(t) || t < 1 || t > 600) {
          errors.push(`${where}: "timeout" must be 1 to 600 seconds`)
          continue
        }
        spec.timeout = t
      }
      ;(hooks[event as HookEvent] ??= []).push(spec)
    }
  }
  return { hooks, errors }
}

/** The project's hooks file as raw text (for trust hashing) and parsed. */
export function readProjectHooks(cwd: string): { raw?: string; hooks: HookConfig; errors: string[] } {
  let raw: string
  try {
    raw = fs.readFileSync(projectHooksPath(cwd), "utf8")
  } catch {
    return { hooks: {}, errors: [] }
  }
  try {
    return { raw, ...parseHooks(JSON.parse(raw), "project") }
  } catch {
    return { raw, hooks: {}, errors: [`${projectHooksPath(cwd)} is not valid JSON`] }
  }
}

export function mergeHooks(...configs: HookConfig[]): HookConfig {
  const out: HookConfig = {}
  for (const cfg of configs) for (const e of HOOK_EVENTS) if (cfg[e]?.length) (out[e] ??= []).push(...cfg[e]!)
  return out
}

export function countHooks(cfg: HookConfig): number {
  return HOOK_EVENTS.reduce((n, e) => n + (cfg[e]?.length ?? 0), 0)
}

const cap = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "\n…(cut)" : s)

/**
 * Runs configured shell commands on events. Each gets a JSON description on stdin and RAPIDCODE_* variables.
 * Exit 0 is success. Exit 2 is a decision: PreToolUse blocks the call, PostToolUse sends stderr back to the
 * model. Any other failure is reported as a warning and does not stop the work.
 */
export class HookRunner {
  constructor(
    readonly config: HookConfig,
    private ctx: { cwd: string; sessionId: () => string | undefined },
  ) {}

  has(event: HookEvent): boolean {
    return Boolean(this.config[event]?.length)
  }

  private matching(event: HookEvent, tool?: string): HookSpec[] {
    return (this.config[event] ?? []).filter((h) => !h.matcher || h.matcher === "*" || !tool || new RegExp(`^(?:${h.matcher})$`).test(tool))
  }

  private async exec(event: HookEvent, h: HookSpec, data: Record<string, unknown>, signal?: AbortSignal) {
    const tool = typeof data.tool === "string" ? data.tool : ""
    const file = typeof (data.args as any)?.path === "string" ? path.resolve(this.ctx.cwd, (data.args as any).path) : ""
    const r = await runShell(h.command, {
      cwd: this.ctx.cwd,
      signal,
      timeoutMs: (h.timeout ?? 30) * 1000,
      input: JSON.stringify({ event, cwd: this.ctx.cwd, session_id: this.ctx.sessionId() ?? null, ...data }),
      env: {
        RAPIDCODE_EVENT: event,
        RAPIDCODE_TOOL: tool,
        RAPIDCODE_FILE: file,
        RAPIDCODE_PROJECT_DIR: this.ctx.cwd,
        RAPIDCODE_SESSION_ID: this.ctx.sessionId() ?? "",
      },
    })
    const label = `${event} hook "${cap(h.command, 60)}"`
    let warning: string | undefined
    if (r.timedOut) warning = `${label} timed out after ${h.timeout ?? 30}s`
    else if (r.code !== 0 && r.code !== 2 && !r.aborted) warning = `${label} failed (exit ${r.code ?? "?"})${r.stderr.trim() ? ": " + cap(r.stderr.trim(), 300) : ""}`
    return { r, warning }
  }

  async sessionStart(signal?: AbortSignal): Promise<{ context: string; warnings: string[] }> {
    const ctx: string[] = []
    const warnings: string[] = []
    for (const h of this.matching("SessionStart")) {
      const { r, warning } = await this.exec("SessionStart", h, {}, signal)
      if (warning) warnings.push(warning)
      else if (r.stdout.trim()) ctx.push(cap(r.stdout.trim(), 8000))
    }
    return { context: ctx.join("\n\n"), warnings }
  }

  async pre(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ block?: string; warnings: string[] }> {
    const warnings: string[] = []
    for (const h of this.matching("PreToolUse", tool)) {
      const { r, warning } = await this.exec("PreToolUse", h, { tool, args }, signal)
      if (warning) warnings.push(warning)
      if (r.code === 2 && !r.timedOut) return { block: cap(r.stderr.trim() || r.stdout.trim() || "blocked by a PreToolUse hook", 2000), warnings }
    }
    return { warnings }
  }

  async post(tool: string, args: Record<string, unknown>, result: ToolResult, signal?: AbortSignal): Promise<{ feedback?: string; warnings: string[] }> {
    const warnings: string[] = []
    const feedback: string[] = []
    for (const h of this.matching("PostToolUse", tool)) {
      const { r, warning } = await this.exec("PostToolUse", h, { tool, args, result: { content: cap(result.content, 20_000), is_error: Boolean(result.isError) } }, signal)
      if (warning) warnings.push(warning)
      if (r.code === 2 && !r.timedOut && (r.stderr.trim() || r.stdout.trim())) feedback.push(cap(r.stderr.trim() || r.stdout.trim(), 2000))
    }
    return { feedback: feedback.join("\n\n") || undefined, warnings }
  }
}
