import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { home } from "../core/config.js"
import type { Risk } from "../tools/registry.js"
import { globToRegex } from "../tools/builtin.js"

/**
 * Permission gate (docs/blueprint/03 permission model, 05 threats T1, T2, T6, T13).
 * It never consults the model: a prompt-injected request still needs a rule or the user's yes.
 */
export type Mode = "default" | "acceptEdits" | "plan" | "yolo"
export const MODES: Mode[] = ["default", "acceptEdits", "plan", "yolo"]

export interface Rules {
  allow: string[]
  deny: string[]
  additionalDirectories: string[]
}

export const emptyRules = (): Rules => ({ allow: [], deny: [], additionalDirectories: [] })

export interface GateInput {
  tool: string
  risk: Risk
  args: Record<string, unknown>
  /** Absolute paths the call touches. */
  paths: string[]
}

export interface GateContext {
  mode: Mode
  root: string
  allow: string[]
  deny: string[]
  /** Absolute extra directories treated like the workspace. */
  extraDirs: string[]
}

export interface Decision {
  action: "allow" | "ask" | "deny"
  reason: string
}

const win = process.platform === "win32"

/** Rule kinds a tool answers to, besides its own name. */
function kindsOf(tool: string): string[] {
  switch (tool) {
    case "read_file":
    case "list_files":
    case "grep":
      return [tool, "read"]
    case "write_file":
      return [tool, "write"]
    case "edit_file":
      return [tool, "edit", "write"]
    default: {
      // MCP tools also answer to their server's name: mcp__github allows every tool of that server
      const m = /^(mcp__[A-Za-z0-9_-]+?)__/.exec(tool)
      return m ? [tool, m[1]] : [tool]
    }
  }
}

export function parseRule(rule: string): { kind: string; pattern?: string } | undefined {
  const m = rule.trim().match(/^([A-Za-z0-9_.:-]+)(?:\(([\s\S]*)\))?$/)
  if (!m) return undefined
  return { kind: m[1], pattern: m[2]?.trim() }
}

// ---- shell commands ----

/**
 * Split a shell command into simple commands on &&, ||, ;, |, & and newlines, outside quotes.
 * Command substitutions ($(...) and backticks) are reported so they can never be auto-allowed;
 * their contents are split too, so deny rules still see them.
 */
/** Characters either shell may treat as a line break: sh ends a command at \n, PowerShell also at \r. */
const VERTICAL = /[\n\r\v\f\x85\u2028\u2029]/
const SEPARATORS = new Set([";", "|", "&"])

/**
 * Split a shell command into the simple commands it runs, for rule matching. RapidCode runs `bash` with
 * /bin/sh or PowerShell, whose quoting differs, so the split is conservative for both:
 * - every separator (; | & and any line break) outside quotes starts a new part;
 * - `needsReview` is set when the parts may not be the whole story: command substitution ($(), backticks),
 *   a backslash before a quote or separator (sh escapes it, PowerShell does not), unquoted parentheses
 *   (PowerShell evaluates `echo (cmd)`), or output redirected to a file (writes outside the edit tools).
 * A command with `needsReview` is never allowed by an allow rule; it asks.
 */
export function splitCommand(cmd: string): { parts: string[]; needsReview: boolean; reasons: string[] } {
  const parts: string[] = []
  const reasons = new Set<string>()
  let cur = ""
  let q: '"' | "'" | null = null
  const push = () => {
    const t = cur.trim().replace(/\s+/g, " ")
    if (t) parts.push(t)
    cur = ""
  }
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]
    const next = cmd[i + 1] ?? ""
    if (VERTICAL.test(ch)) {
      // a line break ends the command even inside quotes for PowerShell's parser in some contexts; never merge across it
      if (q) reasons.add("line break inside quotes")
      q = null
      push()
      continue
    }
    if (q) {
      if (q === '"' && (ch === "`" || (ch === "$" && next === "("))) reasons.add("command substitution")
      if (q === '"' && ch === "\\" && next) {
        cur += ch + next
        i++
        if (next === '"' || next === "`" || next === "$") reasons.add("escaped character inside quotes")
        continue
      }
      if (ch === q) q = null
      cur += ch
      continue
    }
    if (ch === "\\" && next) {
      if (next === '"' || next === "'" || SEPARATORS.has(next) || next === "`" || next === "$" || next === "(" || next === ")" || VERTICAL.test(next))
        reasons.add("backslash escape")
      cur += ch + next
      i++
      continue
    }
    if (ch === '"' || ch === "'") {
      q = ch
      cur += ch
      continue
    }
    if (ch === "`" || (ch === "$" && next === "(")) reasons.add("command substitution")
    if (ch === "@" && next === "(") reasons.add("command substitution")
    if (ch === "(" || ch === ")") reasons.add("parentheses")
    if (ch === ">") {
      // 2>&1, >&2 and > /dev/null are fine; anything else writes a file
      const after = cmd.slice(i + 1).replace(/^>/, "")
      if (!/^\s*&\d/.test(after) && !/^\s*(\/dev\/null|\$null|NUL)(\s|$|[;&|])/i.test(after)) reasons.add("output redirected to a file")
    }
    const redirect = ch === "&" && (cmd[i - 1] === ">" || cmd[i - 1] === "<" || next === ">")
    if (!redirect && SEPARATORS.has(ch)) {
      push()
      continue
    }
    cur += ch
  }
  if (q) reasons.add("unclosed quote")
  push()
  if (reasons.has("command substitution")) {
    for (const m of cmd.matchAll(/\$\(([^()]*)\)|@\(([^()]*)\)|`([^`]*)`/g)) parts.push(...splitCommand(m[1] ?? m[2] ?? m[3] ?? "").parts)
  }
  return { parts, needsReview: reasons.size > 0, reasons: [...reasons] }
}

/** Every piece between separators, ignoring quotes: used only so deny rules also catch commands hidden in quotes. */
function naiveParts(cmd: string): string[] {
  return cmd
    .split(/[;|&\n\r\v\f\x85\u2028\u2029`]|\$\(|@\(|\(|\)/)
    .map((t) => t.replace(/["'\\]/g, "").trim().replace(/\s+/g, " "))
    .filter(Boolean)
}

function bashMatch(pattern: string, part: string): boolean {
  let p = pattern.trim().replace(/\s+/g, " ")
  if (p === "*" || p === "") return true
  if (p.endsWith("*")) {
    p = p.slice(0, -1)
    return part.startsWith(p)
  }
  return part === p || part.startsWith(p + " ")
}

// ---- paths ----

const norm = (p: string) => p.split(path.sep).join("/")

/** realpath of the deepest existing ancestor, plus the not-yet-existing rest. Defeats symlink escapes. */
export function realpathLoose(p: string): string {
  let cur = path.resolve(p)
  const rest: string[] = []
  for (;;) {
    try {
      const real = fs.realpathSync.native(cur)
      return rest.length ? path.join(real, ...rest.reverse()) : real
    } catch {
      const parent = path.dirname(cur)
      if (parent === cur) return path.resolve(p)
      rest.push(path.basename(cur))
      cur = parent
    }
  }
}

export function isInside(p: string, dir: string): boolean {
  const r = path.relative(dir, p)
  return r === "" || (!r.startsWith("..") && !path.isAbsolute(r))
}

function pathMatch(pattern: string, abs: string, root: string): boolean {
  const re = globToRegex(norm(pattern), win)
  if (path.isAbsolute(pattern) || /^[A-Za-z]:[\\/]/.test(pattern)) return re.test(norm(abs))
  const relp = norm(path.relative(root, abs)) || "."
  if (re.test(relp)) return true
  // a pattern without a slash matches a file name at any depth, like .gitignore
  return !pattern.includes("/") && re.test(path.basename(abs))
}

const SENSITIVE = [".env", ".env.*", "*.pem", "*.key", "id_rsa*", "id_ed25519*", "credentials", ".npmrc", ".netrc"]

export function isSensitive(abs: string): boolean {
  const base = path.basename(abs)
  if (base === ".env.example" || base === ".env.sample") return false
  return SENSITIVE.some((g) => globToRegex(g, win).test(base))
}

function ruleHits(rules: string[], input: GateInput, root: string): string | undefined {
  const kinds = kindsOf(input.tool)
  for (const r of rules) {
    const pr = parseRule(r)
    if (!pr || !kinds.includes(pr.kind)) continue
    if (pr.pattern === undefined || pr.pattern === "*") return r
    if (input.tool === "bash") continue // handled per part
    if (input.paths.length && input.paths.every((p) => pathMatch(pr.pattern!, p, root))) return r
  }
  return undefined
}

/** The gate. Order: deny rules, yolo, plan, allow rules, sensitive files, mode default. */
export function decide(input: GateInput, ctx: GateContext): Decision {
  const root = realpathLoose(ctx.root)
  const paths = input.paths.map(realpathLoose)
  const inp = { ...input, paths }

  // 1. deny rules always win
  if (input.tool === "bash") {
    const cmd = String(input.args.command ?? "")
    const { parts } = splitCommand(cmd)
    const all = [...parts, ...naiveParts(cmd)]
    for (const r of ctx.deny) {
      const pr = parseRule(r)
      if (!pr || pr.kind !== "bash") continue
      const hit = pr.pattern === undefined ? all[0] : all.find((p) => bashMatch(pr.pattern!, p))
      if (hit !== undefined) return { action: "deny", reason: `denied by rule ${r}` }
    }
  } else {
    // deny if ANY touched path matches
    for (const r of ctx.deny) {
      const pr = parseRule(r)
      if (!pr || !kindsOf(input.tool).includes(pr.kind)) continue
      if (pr.pattern === undefined || paths.some((p) => pathMatch(pr.pattern!, p, root))) return { action: "deny", reason: `denied by rule ${r}` }
    }
  }

  // 2. yolo
  if (ctx.mode === "yolo") return { action: "allow", reason: "yolo mode" }

  // 3. plan mode is read-only
  if (ctx.mode === "plan" && input.risk !== "read") return { action: "deny", reason: "plan mode is read-only" }

  // 4. allow rules
  if (input.tool === "bash") {
    const { parts, needsReview } = splitCommand(String(input.args.command ?? ""))
    const allowed = parts.length > 0 && parts.every((p) => ctx.allow.some((r) => {
      const pr = parseRule(r)
      return pr?.kind === "bash" && (pr.pattern === undefined || bashMatch(pr.pattern, p))
    }))
    if (allowed && !needsReview) return { action: "allow", reason: "allowed by rule" }
  } else {
    const r = ruleHits(ctx.allow, inp, root)
    if (r) return { action: "allow", reason: `allowed by rule ${r}` }
  }

  // 5. sensitive files are never read or written silently
  const sensitive = paths.find(isSensitive)
  if (sensitive) return { action: "ask", reason: `${path.basename(sensitive)} may hold secrets` }

  // 6. mode defaults
  const dirs = [root, ...ctx.extraDirs.map(realpathLoose)]
  const inside = paths.every((p) => dirs.some((d) => isInside(p, d)))
  switch (input.risk) {
    case "read":
      return inside ? { action: "allow", reason: "read in workspace" } : { action: "ask", reason: "outside the workspace" }
    case "write":
      if (!inside) return { action: "ask", reason: "outside the workspace" }
      return ctx.mode === "acceptEdits" ? { action: "allow", reason: "acceptEdits mode" } : { action: "ask", reason: "file change" }
    default:
      if (input.tool.startsWith("mcp__")) return { action: "ask", reason: "MCP server tool" }
      return { action: "ask", reason: input.risk === "exec" ? "runs a command" : "network access" }
  }
}

/** The narrowest rule that would allow this call again, for "always". */
export function suggestRule(input: GateInput, root: string): string | undefined {
  if (input.tool === "bash") {
    const { parts, needsReview } = splitCommand(String(input.args.command ?? ""))
    return parts.length === 1 && !needsReview ? `bash(${parts[0]})` : undefined
  }
  if (input.tool.startsWith("mcp__")) return input.tool
  if (!input.paths.length) return undefined
  const kind = input.tool === "edit_file" ? "edit" : input.tool === "write_file" ? "write" : input.risk === "read" ? "read" : input.tool
  const p = input.paths[0]
  const r = norm(path.relative(root, p))
  return `${kind}(${r.startsWith("..") || path.isAbsolute(r) ? norm(p) : r})`
}

// ---- rule files and trust ----

function readRules(file: string): { rules: Rules; raw?: string } {
  try {
    const raw = fs.readFileSync(file, "utf8")
    const j = JSON.parse(raw)
    const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [])
    return { rules: { allow: arr(j?.allow), deny: arr(j?.deny), additionalDirectories: arr(j?.additionalDirectories) }, raw }
  } catch {
    return { rules: emptyRules() }
  }
}

export const projectRulesPath = (cwd: string) => path.join(cwd, ".rapidcode", "permissions.json")
const userRulesPath = () => path.join(home(), "permissions.json")
const trustPath = () => path.join(home(), "trust.json")
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex")

function readTrust(): Record<string, string> {
  try {
    const j = JSON.parse(fs.readFileSync(trustPath(), "utf8"))
    return j && typeof j === "object" ? j : {}
  } catch {
    return {}
  }
}

export interface PermissionState {
  user: Rules
  project: Rules
  /** Project allow rules and extra directories apply only once the user trusts this exact file. */
  projectTrusted: boolean
  projectNeedsTrust: boolean
}

export function loadPermissionState(cwd: string): PermissionState {
  const user = readRules(userRulesPath()).rules
  const { rules: project, raw } = readRules(projectRulesPath(cwd))
  const widens = project.allow.length > 0 || project.additionalDirectories.length > 0
  const trusted = raw !== undefined && readTrust()[sha(path.resolve(cwd).toLowerCase())] === sha(raw)
  return { user, project, projectTrusted: trusted, projectNeedsTrust: widens && !trusted }
}

/** Whether the user approved exactly this content of a project file of the given kind (hooks, for example). */
export function contentTrusted(cwd: string, kind: string, raw: string): boolean {
  return readTrust()[sha(path.resolve(cwd).toLowerCase() + "#" + kind)] === sha(raw)
}

export function trustContent(cwd: string, kind: string, raw: string): void {
  const t = readTrust()
  t[sha(path.resolve(cwd).toLowerCase() + "#" + kind)] = sha(raw)
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 })
  fs.writeFileSync(trustPath(), JSON.stringify(t, null, 2), { mode: 0o600 })
}

export function trustProject(cwd: string): void {
  let raw: string
  try {
    raw = fs.readFileSync(projectRulesPath(cwd), "utf8")
  } catch {
    return
  }
  const t = readTrust()
  t[sha(path.resolve(cwd).toLowerCase())] = sha(raw)
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 })
  fs.writeFileSync(trustPath(), JSON.stringify(t, null, 2), { mode: 0o600 })
}

/** Append an allow rule to the project file and keep it trusted (the user just approved it). */
export function saveProjectAllow(cwd: string, rule: string): void {
  const file = projectRulesPath(cwd)
  let j: Record<string, unknown> = {}
  try {
    j = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch {
    /* new file */
  }
  const allow = Array.isArray(j.allow) ? (j.allow as unknown[]).filter((x) => typeof x === "string") : []
  if (!allow.includes(rule)) allow.push(rule)
  j.allow = allow
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(j, null, 2) + "\n")
  trustProject(cwd)
}

export function gateContext(state: PermissionState, mode: Mode, cwd: string, sessionAllow: string[] = []): GateContext {
  const proj = state.projectTrusted ? state.project : { ...emptyRules(), deny: state.project.deny }
  return {
    mode,
    root: cwd,
    deny: [...state.user.deny, ...proj.deny],
    allow: [...state.user.allow, ...proj.allow, ...sessionAllow],
    extraDirs: [...state.user.additionalDirectories, ...proj.additionalDirectories].map((d) => path.resolve(cwd, d)),
  }
}
