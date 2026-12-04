import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"
import type { Readable, Writable } from "node:stream"
import { StreamAborted, type ChatResult, type Client } from "../core/api.js"
import { findExact, getCatalog, search, type CatalogState, type Entry } from "../core/catalog.js"
import { updateConfig } from "../core/config.js"
import { BudgetGuard, type BalanceWatch } from "../core/budget.js"
import { isAbort } from "../core/errors.js"
import { COMPACT_AT, estimateMessages, windowOf } from "../context/context.js"
import { compactHistory, SYSTEM_PROMPT } from "../agent/turn.js"
import { buildSystemPrompt, runAgentTurn, type AgentDeps, type AgentUI, type ApprovalAnswer, type ApprovalRequest } from "../agent/loop.js"
import { COMMANDS, commandNames, findCommand, parseSlash, suggest, type CommandHost } from "../commands/slash.js"
import {
  contentTrusted,
  gateContext,
  loadPermissionState,
  MODES,
  projectRulesPath,
  saveProjectAllow,
  trustContent,
  trustProject,
  type Mode,
  type PermissionState,
} from "../permissions/permissions.js"
import type { TodoItem, Tool } from "../tools/registry.js"
import { Session } from "../session/session.js"
import { listSessions, loadSession, newSessionId, SessionStore, type SessionInfo } from "../session/store.js"
import { ONE_SHOT, type MediaKind } from "../modalities/media.js"
import type { RoutePrefs } from "../core/routing.js"
import { explain } from "./errors.js"
import { Screen, type LineSource } from "./screen.js"
import { composeSystem, type InstructionFile } from "../project/instructions.js"
import type { Choice, DialogSpec } from "./screen.js"
import { connectAll, readProjectMcp, type McpClient, type McpServerConfig } from "../mcp/client.js"
import { expandTemplate, loadCustomCommands, type CustomCommand } from "../project/commands.js"
import { countHooks, HOOK_EVENTS, HookRunner, mergeHooks, readProjectHooks, type HookConfig } from "../hooks/hooks.js"
import { box, c, diffRows, glyph, mark, num, toolLabel, oneLine, sanitize, shortCwd, spinner, trunc, usd } from "./ui.js"
import { ISSUES_URL, REPO_URL, Stars } from "./stars.js"
import { home as stateHome } from "../core/config.js"

export interface ReplOptions {
  client: Client
  session: Session
  catalog: CatalogState
  cwd: string
  base: string
  input?: Readable
  output?: Writable
  sessionLogs?: boolean
  /** Remember the last model in ~/.rapidcode/config.json. Off in tests. */
  persistModel?: boolean
  compactModel?: string
  /** Also listen for process SIGINT (needed when stdin is not a TTY). */
  processSigint?: boolean
  version?: string
  notes?: string[]
  /** Agent tools; empty means chat only. */
  tools?: Tool[]
  mode?: Mode
  /** yolo may only be entered when the process was started with --dangerously-skip-permissions. */
  allowYolo?: boolean
  maxSteps?: number
  /** Spend caps; absent means none (a notice still appears past $1). */
  budget?: BudgetGuard
  /** Low-balance warning before turns; absent in tests. */
  balance?: BalanceWatch
  /** Last model chosen per media kind (config "defaults"). */
  mediaDefaults?: Record<string, string>
  /** Open saved media with the OS viewer; default on unless RAPIDCODE_NO_OPEN is set. */
  openOutputs?: boolean
  /** Video poll interval; tests shorten it. */
  mediaPollMs?: number
  /** Starting routing and response-cache preferences. */
  prefs?: RoutePrefs
  /** Models /compare uses without --models (config compareModels). */
  compareModels?: string[]
  /** Use plain readline even in a terminal (--plain, RAPIDCODE_PLAIN, TERM=dumb). */
  plain?: boolean
  /** How often the status bar refetches the balance while idle; 0 turns it off. */
  balancePollMs?: number
  /** Hooks from the user's config (trusted); project hooks come from .rapidcode/hooks.json after a trust prompt. */
  hooks?: HookConfig
  /** Problems found in the user's hook config, shown at start. */
  hookErrors?: string[]
  /** MCP servers from the user's config; project servers come from .rapidcode/mcp.json after a trust prompt. */
  mcpServers?: Record<string, McpServerConfig>
  mcpErrors?: string[]
}

/** Queue of input lines so piped input and interactive input behave the same. */
class Lines implements LineSource {
  private queue: string[] = []
  private waiters: ((s: string | null) => void)[] = []
  closed = false

  constructor(
    private rl: readline.Interface,
    private echo: (s: string) => void,
    private terminal: boolean,
  ) {
    rl.on("line", (l) => {
      const w = this.waiters.shift()
      if (w) w(l)
      else this.queue.push(l)
    })
    rl.on("close", () => {
      this.closed = true
      for (const w of this.waiters.splice(0)) w(null)
    })
  }

  next(prompt: string): Promise<string | null> {
    if (this.queue.length) {
      const l = this.queue.shift()!
      // piped input: show the prompt and answer so transcripts read like a session
      if (!this.terminal) this.echo(prompt + l + "\n")
      return Promise.resolve(l)
    }
    if (this.closed) return Promise.resolve(null)
    this.rl.setPrompt(prompt)
    this.rl.prompt()
    return new Promise((r) => this.waiters.push(r))
  }

  /** Text fallback for a dialog: options listed, answered by number, letter, or Enter for the default. */
  async choose(spec: DialogSpec): Promise<string | null> {
    for (const l of spec.lines ?? []) this.echo(`    ${l}\n`)
    const def = spec.choices[spec.def ?? 0]
    const keys = spec.choices.map((ch, i) => (i === (spec.def ?? 0) ? ch.key.toUpperCase() : ch.key)).join("/")
    const opts = spec.choices.map((ch, i) => `${i + 1}. ${ch.label}`).join("  ")
    const ans = await this.next(`  ${spec.title}  ${c.dim(opts)}  [${keys}]: `)
    if (ans === null) return null
    const a = ans.trim().toLowerCase()
    if (!a) return def.key
    const n = Number(a)
    if (Number.isInteger(n) && n >= 1 && n <= spec.choices.length) return spec.choices[n - 1].key
    const hit = spec.choices.find((ch) => ch.key === a || ch.label.toLowerCase() === a || (a === "yes" && ch.key === "y") || (a === "always" && ch.key === "a"))
    return hit ? hit.key : spec.escKey
  }

  /** Resolve pending reads with null (Ctrl+C during an approval prompt). */
  cancelPending(): void {
    for (const w of this.waiters.splice(0)) w(null)
  }

  hasText(): boolean {
    return Boolean(this.rl.line)
  }

  clearText(): void {
    this.rl.write(null, { ctrl: true, name: "e" })
    this.rl.write(null, { ctrl: true, name: "u" })
  }

  close(): void {
    this.rl.close()
  }

  reprompt(): void {
    this.rl.prompt()
  }
}

export class Repl implements CommandHost {
  session: Session
  client: Client
  catalog: Entry[]
  private lines: LineSource
  private screen?: Screen
  private instructions: InstructionFile[] = []
  private hookContext = ""
  private hookRunner?: HookRunner
  private custom: CustomCommand[] = []
  presetFrom?: string
  private mcp: McpClient[] = []
  private welcomePending = false
  private stars?: Stars
  private feedbackRating?: number
  /** The approval box showed this call's diff; the result line does not repeat it. */
  private diffShown = false
  private balanceTimer?: NodeJS.Timeout
  private out: Writable
  private busy?: AbortController
  private lastInterrupt = 0
  mode: Mode
  private perms: PermissionState
  private sessionAllow: string[] = []
  private tools: Tool[]
  private system: string
  budget: BudgetGuard
  prefs: RoutePrefs
  /** 4 when the last turn ended at a spend cap (exit code for scripts). */
  private exitCode = 0

  constructor(private opts: ReplOptions) {
    this.session = opts.session
    this.client = opts.client
    this.catalog = opts.catalog.entries
    this.tools = opts.tools ?? []
    this.budget = opts.budget ?? new BudgetGuard()
    this.prefs = { ...opts.prefs }
    void opts.balance?.refresh()
    this.mode = opts.mode ?? "default"
    this.perms = loadPermissionState(opts.cwd)
    this.system = SYSTEM_PROMPT
    this.rebuildSystem()
    this.custom = loadCustomCommands(opts.cwd)
    this.out = opts.output ?? process.stdout
    const input = opts.input ?? process.stdin
    const terminal = Boolean((input as NodeJS.ReadStream).isTTY && (this.out as NodeJS.WriteStream).isTTY)
    if (terminal && !opts.plain && process.env.TERM !== "dumb") {
      this.screen = new Screen({
        input: input as NodeJS.ReadStream,
        output: this.out as NodeJS.WriteStream,
        status: () => this.statusLine(),
        commands: () => this.menuItems(),
        onInterrupt: () => this.interrupt(),
        busy: () => Boolean(this.busy),
        placeholder: "Ask anything, or type / for commands",
        clearOnStart: true,
      })
      this.lines = this.screen
    } else this.lines = this.plainInput(input, terminal)
    opts.balance?.onChange(() => this.screen?.refresh())
    opts.catalog.refreshing?.then(
      (entries) => {
        this.catalog = entries
      },
      () => {},
    )
  }

  /** Plain readline: pipes, tests, basic terminals and --plain. */
  private plainInput(input: Readable, terminal: boolean): LineSource {
    const rl = readline.createInterface({
      input,
      output: this.out,
      terminal,
      historySize: 500,
      completer: (line: string) => {
        if (!line.startsWith("/") || line.includes(" ")) return [[], line]
        const hits = commandNames()
          .map((n) => "/" + n)
          .filter((n) => n.startsWith(line))
        return [hits, line]
      },
    })
    const lines = new Lines(rl, (t) => this.out.write(t), terminal)
    rl.on("SIGINT", () => this.interrupt())
    return lines
  }

  // ---- CommandHost ----

  print(s = ""): void {
    this.out.write(s + "\n")
  }

  ask(prompt: string): Promise<string | null> {
    return this.lines.next(prompt)
  }

  /** Yes or no as a dialog (arrows, Enter, y/n, Esc = no). */
  async confirm(title: string, lines: string[] = [], yesLabel = "Yes", noLabel = "No"): Promise<boolean> {
    const k = await this.lines.choose({ title, lines, choices: [{ key: "y", label: yesLabel }, { key: "n", label: noLabel }], def: 1, escKey: "n" })
    return k === "y"
  }

  get projectDir(): string {
    return this.opts.cwd
  }

  toolsOn(): boolean {
    return this.tools.length > 0 && this.session.model.tools !== false
  }

  async runPrompt(text: string): Promise<void> {
    if (this.session.kind === "chat") await this.chat(text)
    else await this.mediaPrompt(text)
  }

  instructionFiles(): InstructionFile[] {
    return this.instructions
  }

  reloadInstructions(): void {
    this.rebuildSystem()
  }

  customCommands(): CustomCommand[] {
    return this.custom
  }

  /** System prompt: base rules, environment, RAPIDCODE.md files, SessionStart hook output. Stable within a session so prompt caching holds. */
  private rebuildSystem(): void {
    const { system, files } = composeSystem(this.opts.cwd, this.tools.length > 0, this.hookContext)
    this.system = system
    this.instructions = files
  }

  private menuItems() {
    return [
      ...COMMANDS.map((cmd) => ({ name: cmd.name, hint: cmd.summary })),
      ...this.custom.filter((cc) => !findCommand(cc.name)).map((cc) => ({ name: cc.name, hint: `${cc.description} ${c.dim(`(${cc.scope})`)}` })),
    ]
  }

  private async runCustom(cc: CustomCommand, args: string): Promise<void> {
    const text = expandTemplate(cc.template, args)
    this.print(c.dim(`  /${cc.name} -> ${trunc(text, 100)}`))
    await this.runPrompt(text)
  }

  /** User hooks always; project hooks once the user trusts this exact file. Then SessionStart. */
  private async setupHooks(): Promise<void> {
    for (const e of this.opts.hookErrors ?? []) this.print(c.yellow(`  hooks in config.json: ${e}`))
    const proj = readProjectHooks(this.opts.cwd)
    for (const e of proj.errors) this.print(c.yellow(`  .rapidcode/hooks.json: ${e}`))
    let project: HookConfig = {}
    if (proj.raw !== undefined && countHooks(proj.hooks)) {
      if (contentTrusted(this.opts.cwd, "hooks", proj.raw)) project = proj.hooks
      else {
        this.print(c.yellow("This project's .rapidcode/hooks.json wants to run shell commands:"))
        for (const ev of HOOK_EVENTS) for (const h of proj.hooks[ev] ?? []) this.print(`  ${ev}${h.matcher ? ` (${h.matcher})` : ""}: ${sanitize(h.command)}`)
        if (await this.confirm("Run these hooks in this folder?", [], "Yes, trust them", "No, skip them")) {
          trustContent(this.opts.cwd, "hooks", proj.raw)
          project = proj.hooks
          this.print(c.dim("trusted; editing the file asks again"))
        } else this.print(c.dim("project hooks ignored for this session"))
      }
    }
    const all = mergeHooks(this.opts.hooks ?? {}, project)
    this.hookRunner = countHooks(all) ? new HookRunner(all, { cwd: this.opts.cwd, sessionId: () => this.session.id }) : undefined
    if (!this.hookRunner?.has("SessionStart")) return
    const stop = spinner("running SessionStart hooks")
    const r = await this.hookRunner.sessionStart().finally(stop)
    for (const w of r.warnings) this.print(c.yellow("  " + w))
    if (r.context) {
      this.hookContext = r.context
      this.rebuildSystem()
      this.print(c.dim(`  SessionStart hooks added ${num(r.context.length)} characters of context`))
    }
  }

  /** Start MCP servers (user config, and the project's file once trusted) and add their tools. */
  private async setupMcp(): Promise<void> {
    if (!this.tools.length) return
    for (const e of this.opts.mcpErrors ?? []) this.print(c.yellow(`  mcpServers in config.json: ${e}`))
    const proj = readProjectMcp(this.opts.cwd)
    for (const e of proj.errors) this.print(c.yellow(`  .rapidcode/mcp.json: ${e}`))
    let project: Record<string, McpServerConfig> = {}
    if (proj.raw !== undefined && Object.keys(proj.servers).length) {
      if (contentTrusted(this.opts.cwd, "mcp", proj.raw)) project = proj.servers
      else {
        this.print(c.yellow("This project's .rapidcode/mcp.json wants to start MCP servers:"))
        for (const [n, s] of Object.entries(proj.servers)) this.print(`  ${n}: ${sanitize([s.command, ...(s.args ?? [])].join(" "))}`)
        if (await this.confirm("Start these MCP servers in this folder?", [], "Yes, trust them", "No, skip them")) {
          trustContent(this.opts.cwd, "mcp", proj.raw)
          project = proj.servers
          this.print(c.dim("trusted; editing the file asks again"))
        } else this.print(c.dim("project MCP servers ignored for this session"))
      }
    }
    const servers = { ...this.opts.mcpServers, ...project }
    if (!Object.values(servers).some((s) => !s.disabled)) return
    const stop = spinner("starting MCP servers")
    const r = await connectAll(servers, this.opts.cwd).finally(stop)
    this.mcp = r.clients
    for (const n of r.notes) this.print(c.yellow("  " + n))
    if (r.tools.length) {
      this.tools.push(...r.tools)
      this.rebuildSystem()
    }
    if (r.clients.length) this.print(c.dim(`  MCP ${r.clients.map((m) => `${m.name} (${m.tools.length} tools)`).join(", ")}`))
  }

  mcpLines(): string[] {
    if (!this.mcp.length) return ["no MCP servers running. Add them under mcpServers in ~/.rapidcode/config.json or in .rapidcode/mcp.json"]
    return this.mcp.flatMap((m) => [
      `  ${m.name.padEnd(16)} ${m.closed ? c.red("stopped") : c.green("running")}  ${m.tools.length} tools  ${c.dim(m.config.source)}`,
      ...m.tools.map((t) => c.dim(`    ${oneLine(t.name)}${t.description ? "  " + oneLine(t.description).replace(/\s+/g, " ").slice(0, 70) : ""}`)),
    ])
  }

  switchModel(e: Entry): void {
    const s = this.session
    if (e.id === s.model.id) return this.print(c.dim(`already on ${e.id}`))
    s.switchModel(e)
    if (this.opts.persistModel) {
      try {
        updateConfig(e.kind === "chat" ? { model: e.id } : { defaults: { [e.kind]: e.id } })
      } catch {
        /* remembering the model is a convenience */
      }
    }
    this.print(`switched to ${c.accent(e.id)} ${c.dim(`[${e.kind}]`)}`)
    if (e.kind !== "chat") {
      this.print(c.dim(`  prompts now go to this ${e.kind} model; the conversation is kept for when you return with /chat`))
      return
    }
    if (!s.history.length) return
    const tokens = estimateMessages(s.messagesFor(SYSTEM_PROMPT))
    this.print(c.dim(`  history kept: ${s.history.length} messages (~${num(tokens)} tokens) carry over to ${e.id}; the prompt cache restarts on a new model`))
    const win = windowOf(e)
    if (win && tokens > win * COMPACT_AT) {
      this.print(c.yellow(`  ~${num(tokens)} tokens is over ${Math.round(COMPACT_AT * 100)}% of this model's ${num(win)} window; older turns will be summarised before the next reply (or run /compact now)`))
    }
  }

  async refreshCatalog(): Promise<string | undefined> {
    const st = await this.run("loading catalog", () => getCatalog({ base: this.opts.base, refresh: true }))
    if (!st) return "interrupted"
    if (st.entries.length) this.catalog = st.entries
    return st.error
  }

  async compact(focus?: string): Promise<void> {
    const v = this.budget.check(this.spent())
    if (v.action === "stop") return this.print(c.yellow(`not compacting: ${v.message}`))
    const r = await this.run("summarising older turns", (signal) => compactHistory(this.deps(), { keepTurns: 2, focus, signal }))
    if (!r) return
    if (!r.compacted) return this.print(c.dim(`nothing compacted: ${r.reason}`))
    this.print(c.dim(`compacted ~${num(r.before)} -> ~${num(r.after)} tokens · ${usd(r.cost)} (listed in /cost)`))
  }

  resetSession(purge: boolean): void {
    const old = this.session
    if (purge) old.store?.remove()
    this.session = new Session({
      model: old.model,
      cwd: this.opts.cwd,
      lastChatModel: old.lastChatModel,
      store: this.opts.sessionLogs ? SessionStore.create(this.opts.cwd, newSessionId()) : undefined,
    })
    this.print(c.dim(purge ? "history cleared and the old session log deleted" : "new conversation; the previous one is still available with /resume"))
  }

  resumeFrom(file: string): void {
    const loaded = loadSession(file)
    this.session = Session.resume(loaded, (id) => findExact(this.catalog, id), this.session.model)
    this.print(
      `resumed ${loaded.history.length} messages on ${c.accent(this.session.model.id)}` + c.dim(`  (session ${usd(this.session.totalCost)} so far)`),
    )
  }

  recentSessions(): SessionInfo[] {
    return listSessions({ cwd: this.opts.cwd, limit: 15 })
  }

  async run<T>(label: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    const ctrl = new AbortController()
    this.busy = ctrl
    const stop = label ? spinner(label) : () => {}
    try {
      return await fn(ctrl.signal)
    } catch (e) {
      stop()
      if (e instanceof StreamAborted || isAbort(e) || ctrl.signal.aborted) this.print(c.dim("interrupted"))
      else this.print(c.red(explain(e)))
      return undefined
    } finally {
      stop()
      this.busy = undefined
    }
  }

  // ---- loop ----

  setMode(m: Mode): void {
    if (m === "yolo" && !this.opts.allowYolo) {
      this.print(c.red("yolo mode needs the --dangerously-skip-permissions flag at start-up"))
      return
    }
    this.mode = m
    this.print(`permission mode: ${modeLabel(m)}`)
  }

  permissionLines(): string[] {
    const st = this.perms
    const lines = [`  mode      ${modeLabel(this.mode)}   ${c.dim(`(switch: /permissions ${MODES.filter((m) => m !== "yolo").join("|")})`)}`]
    const list = (label: string, xs: string[]) => lines.push(`  ${label.padEnd(9)} ${xs.length ? xs.join(", ") : c.dim("none")}`)
    list("deny", [...st.user.deny, ...st.project.deny])
    list("allow", [...st.user.allow, ...(st.projectTrusted ? st.project.allow : [])])
    if (st.projectNeedsTrust) lines.push(c.yellow(`  project allow rules in ${projectRulesPath(this.opts.cwd)} are not trusted yet and are ignored`))
    list("session", this.sessionAllow)
    lines.push(c.dim("  files: ~/.rapidcode/permissions.json (yours), .rapidcode/permissions.json (project; allow rules need trust)"))
    return lines
  }

  private async rememberRule(rule: string): Promise<void> {
    if (!this.sessionAllow.includes(rule)) this.sessionAllow.push(rule)
    if (await this.confirm("Save this rule for next time?", [c.bold(rule) + c.dim("  → .rapidcode/permissions.json")], "Yes, save it", "No, this session only")) {
      try {
        saveProjectAllow(this.opts.cwd, rule)
        this.perms = loadPermissionState(this.opts.cwd)
        this.print(c.dim("  saved"))
      } catch (e) {
        this.print(c.red(`  could not save: ${(e as Error).message}`))
      }
    } else this.print(c.dim("  allowed for this session only"))
  }

  /** A cloned repo must not be able to pre-approve commands: ask once per version of its rules file. */
  async checkTrust(): Promise<void> {
    if (!this.perms.projectNeedsTrust || !this.tools.length) return
    const p = this.perms.project
    this.print(c.yellow(`This project's ${projectRulesPath(this.opts.cwd)} wants to widen permissions:`))
    for (const r of p.allow) this.print(`  allow ${r}`)
    for (const d of p.additionalDirectories) this.print(`  extra directory ${d}`)
    if (await this.confirm("Trust these rules for this folder?", [], "Yes, trust them", "No, ignore them")) {
      trustProject(this.opts.cwd)
      this.perms = loadPermissionState(this.opts.cwd)
      this.print(c.dim("trusted; editing the file asks again"))
    } else this.print(c.dim("ignored for now; deny rules still apply"))
  }

  private deps(): AgentDeps {
    return {
      client: this.client,
      session: this.session,
      compactModel: this.opts.compactModel,
      system: this.system,
      tools: this.tools,
      cwd: this.opts.cwd,
      maxSteps: this.opts.maxSteps,
      budget: this.budget,
      gate: () => gateContext(this.perms, this.mode, this.opts.cwd, this.sessionAllow),
      onAlwaysRule: (rule) => this.rememberRule(rule),
      prefs: () => this.prefs,
      hooks: this.hookRunner,
    }
  }

  private ctxCache?: { key: string; pct?: number }

  /** Share of the model's window the history fills; recomputed only when history or model changes. */
  private contextPct(): number | undefined {
    const s = this.session
    const key = `${s.model.id}:${s.history.length}:${s.compactions}`
    if (this.ctxCache?.key !== key) {
      const win = windowOf(s.model)
      this.ctxCache = { key, pct: win ? estimateMessages(s.messagesFor(this.system)) / win : undefined }
    }
    return this.ctxCache.pct
  }

  /** The status bar under the input box: model, mode, live balance, session spend, context, cwd. */
  statusLine(): string {
    const s = this.session
    const media = s.kind !== "chat"
    const parts = [c.accent(s.model.id) + (media ? c.magenta(` [${s.kind}]`) : "")]
    if (!media && this.mode !== "default") parts.push(modeLabel(this.mode))
    const b = this.opts.balance
    if (b?.last) {
      const inr = b.last.inr
      const low = b.thresholdInr > 0 && inr < b.thresholdInr
      const fmt = "₹" + inr.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      const drop = b.first !== undefined && b.first - inr >= 0.005 ? c.dim(` ↓₹${(b.first - inr).toFixed(2)}`) : ""
      parts.push((low ? c.yellow(fmt + " low") : c.green(fmt)) + drop)
    } else if (b) parts.push(c.dim("₹ …"))
    parts.push(usd(s.totalCost))
    const pct = media ? undefined : this.contextPct()
    if (pct !== undefined) {
      const t = `ctx ${Math.round(pct * 100)}%`
      parts.push(pct >= COMPACT_AT * 0.75 ? c.yellow(t) : c.dim(t))
    }
    if (this.prefs.responseCacheTtl) parts.push(c.dim("cache on"))
    parts.push(c.dim(shortCwd(this.opts.cwd)))
    return parts.join(c.dim(" · "))
  }

  private promptText(): string {
    const s = this.session
    const media = s.kind !== "chat"
    const model = c.accent(s.model.id) + (media ? c.magenta(` [${s.kind}] ◆`) : "")
    const mode = this.mode === "default" || media ? "" : "  " + modeLabel(this.mode)
    return `${model}${mode}  ${c.dim(usd(s.totalCost))}  ${c.dim(shortCwd(this.opts.cwd))} > `
  }

  private interrupt(): void {
    if (this.busy) {
      this.busy.abort()
      this.lines.cancelPending()
      return
    }
    if (this.lines.hasText()) return this.lines.clearText()
    const now = Date.now()
    if (now - this.lastInterrupt < 2000) {
      if (!this.screen) this.out.write("\n")
      this.lines.close()
      return
    }
    this.lastInterrupt = now
    this.out.write(c.dim(this.screen ? "(press Ctrl+C again to exit)\n" : "\n(press Ctrl+C again to exit)\n"))
    this.lines.reprompt()
  }

  private async readInput(): Promise<string | null> {
    this.custom = loadCustomCommands(this.opts.cwd)
    let line = await this.lines.next(this.promptText(), true)
    if (line === null) return null
    const parts: string[] = []
    while (line !== null && line.endsWith("\\")) {
      parts.push(line.slice(0, -1))
      line = await this.lines.next(c.dim("… "))
    }
    if (line !== null) parts.push(line)
    return parts.join("\n")
  }

  banner(): void {
    const s = this.session
    if (this.screen) return void (this.welcomePending = true)
    this.print(`${c.bold("rapidcode")} ${this.opts.version ?? ""} ${c.dim("· unofficial terminal companion for Rapid Router")}`)
    this.print(`  model ${c.accent(s.model.id)} ${c.dim(`[${s.kind}]`)}   cwd ${shortCwd(this.opts.cwd)}`)
    if (s.history.length) this.print(c.dim(`  resumed ${s.history.length} messages · ${usd(s.totalCost)} spent so far`))
    for (const n of this.opts.notes ?? []) this.print(c.yellow("  " + n))
    if (this.instructions.length) {
      const names = this.instructions.map((f) => (f.scope === "user" ? "~/.rapidcode/RAPIDCODE.md" : path.relative(this.opts.cwd, f.path).replace(/\\/g, "/")))
      this.print(c.dim(`  instructions ${names.join(", ")}`))
    }
    if (this.custom.length) this.print(c.dim(`  ${this.custom.length} custom command${this.custom.length === 1 ? "" : "s"}: ${this.custom.slice(0, 6).map((x) => "/" + x.name).join(" ")}${this.custom.length > 6 ? " …" : ""}`))
    if (this.tools.length) {
      this.print(`  tools ${s.model.tools === false ? c.yellow("off: this model has no tool support (chat only)") : `on · permission mode ${modeLabel(this.mode)}`}`)
      if (this.mode === "yolo") this.print(c.red("  YOLO MODE: every tool call runs without asking, including shell commands."))
    }
    this.print(c.dim("  /help for commands · /model to switch (history is kept) · Ctrl+C aborts"))
  }

  /** The boxed welcome panel of the full interface. */
  private welcome(): void {
    const s = this.session
    const cols = Math.max(40, ((this.out as NodeJS.WriteStream).columns || 80) - 1)
    const w = Math.min(cols, 84)
    this.stars = new Stars(stateHome())
    this.stars.refresh()
    // the mark: two chevrons, white then green (logo concept B)
    const lines = [
      `${mark()[0]}  ${c.bold("RapidCode")} ${c.dim(this.opts.version ?? "")}`,
      `${mark()[1]}  ${c.dim("every model on Rapid Router, in your terminal · unofficial")}`,
      "",
      `${c.dim("model ")}  ${c.accent(s.model.id)} ${c.dim(`[${s.kind}]`)}`,
      `${c.dim("folder")}  ${shortCwd(this.opts.cwd)}`,
    ]
    if (this.tools.length)
      lines.push(`${c.dim("tools ")}  ${s.model.tools === false ? c.yellow("off: this model has no tool support") : `on · ${modeLabel(this.mode)}`}`)
    if (s.history.length) lines.push(`${c.dim("resumed")} ${s.history.length} messages · ${usd(s.totalCost)} spent so far`)
    if (this.instructions.length)
      lines.push(`${c.dim("memory")}  ${this.instructions.map((f) => (f.scope === "user" ? "~/.rapidcode/RAPIDCODE.md" : path.relative(this.opts.cwd, f.path).replace(/\\/g, "/"))).join(", ")}`)
    if (this.custom.length) lines.push(`${c.dim("custom")}  ${this.custom.slice(0, 6).map((x) => "/" + x.name).join(" ")}${this.custom.length > 6 ? " …" : ""}`)
    lines.push("", c.dim("Tips: /model to switch model · /help for commands · /init to set up this project"))
    for (const l of box(lines, w, { colour: c.accent })) this.print(l)
    for (const n of this.opts.notes ?? []) this.print(c.yellow("  " + n))
    if (this.mode === "yolo") this.print(c.red("  YOLO MODE: every tool call runs without asking, including shell commands."))
  }

  async loop(): Promise<number> {
    const onSig = () => this.interrupt()
    if (this.opts.processSigint) process.on("SIGINT", onSig)
    this.screen?.start()
    if (this.welcomePending) this.welcome()
    const poll = this.opts.balancePollMs ?? 60_000
    if (this.screen && this.opts.balance && poll > 0) {
      this.balanceTimer = setInterval(() => {
        if (!this.busy) void this.opts.balance?.refresh()
      }, poll)
      this.balanceTimer.unref()
    }
    try {
      await this.checkTrust()
      await this.setupHooks()
      await this.setupMcp()
      for (;;) {
        const raw = await this.readInput()
        if (raw === null) break
        const text = raw.trim()
        if (!text) continue
        const spent = this.session.totalCost
        try {
          if (text.startsWith("/") && !text.startsWith("//")) {
            if ((await this.command(text)) === "exit") {
              await this.rate()
              break
            }
            continue
          }
          const msg = text.startsWith("//") ? raw.trimStart().slice(1) : raw
          if (this.session.kind === "chat") await this.chat(msg)
          else await this.mediaPrompt(msg)
        } finally {
          if (this.screen && this.session.totalCost !== spent) this.refreshBalance()
        }
      }
    } finally {
      if (this.opts.processSigint) process.off("SIGINT", onSig)
      clearInterval(this.balanceTimer)
      for (const m of this.mcp) m.close()
      this.lines.close()
    }
    if (this.session.history.length && this.session.store) this.print(c.dim(`session saved (${usd(this.session.totalCost)}). Continue later with: rapidcode --continue`))
    if (this.stars) this.goodbye()
    return this.exitCode
  }

  /**
   * Ask once, on /exit, how the session went (1 bad, 2 fine, 3 good; Esc skips). Only in the full interface and
   * after at least two messages. The answer stays on this machine in ~/.rapidcode/feedback.jsonl.
   */
  private async rate(): Promise<void> {
    if (!this.screen || process.env.RAPIDCODE_NO_FEEDBACK) return
    const asked = this.session.history.filter((m) => m.role === "user").length
    if (asked < 2) return
    const k = await this.lines.choose({
      title: "How is RapidCode doing this session?",
      lines: [c.dim("Optional. Your answer stays on this computer.")],
      choices: [
        { key: "1", label: "Bad" },
        { key: "2", label: "Fine" },
        { key: "3", label: "Good" },
        { key: "0", label: "Skip" },
      ],
      def: 2,
      escKey: "0",
    })
    if (!k || k === "0") return
    try {
      fs.mkdirSync(stateHome(), { recursive: true })
      fs.appendFileSync(path.join(stateHome(), "feedback.jsonl"), JSON.stringify({ at: new Date().toISOString(), rating: Number(k), model: this.session.model.id, messages: asked, version: this.opts.version }) + "\n")
    } catch {
      /* best effort */
    }
    this.feedbackRating = Number(k)
  }

  /** Goodbye panel of the full interface: what the session cost, how to come back, star and feedback links. */
  private goodbye(): void {
    const cols = Math.max(40, ((this.out as NodeJS.WriteStream).columns || 80) - 1)
    const t = this.ledgerTotals()
    const n = this.stars?.value
    const lines = [
      c.bold("Thanks for using RapidCode."),
      c.dim(`${this.session.history.filter((m) => m.role === "user").length} messages · ${num(t.inTok)} in · ${num(t.outTok)} out · ${usd(this.session.totalCost)} this session`),
      "",
      `${c.yellow("★")} Enjoying it? Star the project on GitHub${n !== undefined ? c.dim(` (${num(n)} star${n === 1 ? "" : "s"} so far)`) : ""}:`,
      "  " + c.accent(REPO_URL),
      this.feedbackRating === 1 ? `${c.red(glyph.dot)} Sorry it went badly. What went wrong? Tell us:` : `${c.green(glyph.dot)} Feedback, ideas or a bug? Tell us:`,
      "  " + c.accent(ISSUES_URL),
    ]
    this.out.write(["", ...box(lines, Math.min(cols, 76), { colour: c.dim }), ""].join("\n"))
  }

  /** Refetch the balance for the status bar now and once more shortly after (debits can land late). */
  private refreshBalance(): void {
    const b = this.opts.balance
    if (!b) return
    void b.refresh()
    setTimeout(() => void b.refresh(), 4000).unref()
  }

  private spent() {
    return { session: this.session.totalCost, turn: 0, unpriced: this.session.unpriced }
  }

  private balanceWarning(): void {
    const w = this.opts.balance?.warning()
    if (w) this.print(c.yellow("  " + w))
  }

  private async command(line: string): Promise<"exit" | void> {
    const { name, args } = parseSlash(line)
    const cmd = findCommand(name)
    if (!cmd) {
      const cc = this.custom.find((x) => x.name === name)
      if (cc) return this.runCustom(cc, args)
      const s = suggest(name, [...commandNames(), ...this.custom.map((x) => x.name)])
      this.print(`unknown command /${name}.${s ? ` Did you mean /${s}?` : ""} See /help.`)
      return
    }
    try {
      return await cmd.run(this, args)
    } catch (e) {
      this.print(c.red(explain(e)))
    }
  }

  private async chat(text: string): Promise<void> {
    this.balanceWarning()
    const ctrl = new AbortController()
    this.busy = ctrl
    const before = this.ledgerTotals()
    let stop: () => void = () => {}
    let midLine = false
    const endLine = () => {
      if (midLine) this.out.write("\n")
      midLine = false
    }
    const ui: AgentUI = {
      onStep: () => {
        stop()
        stop = spinner("Thinking")
      },
      onText: (s) => {
        stop()
        const clean = sanitize(s)
        this.out.write(clean)
        if (clean) midLine = !clean.endsWith("\n")
      },
      warn: (m) => {
        stop()
        endLine()
        this.print(c.yellow("  " + m))
        stop = spinner("Thinking")
      },
      confirmSpend: async (m) => {
        stop()
        endLine()
        this.print(c.yellow("  " + m))
        return this.confirm("Continue anyway?", [], "Yes, continue", "No, stop")
      },
      notify: (m) => {
        stop()
        endLine()
        this.print(c.dim(m))
        stop = spinner("Summarising older turns")
      },
      onToolStart: (call, summary) => {
        stop()
        endLine()
        const t = toolLabel(call.function.name, call.function.arguments, summary)
        this.print(`${c.accent(glyph.dot)} ${c.bold(oneLine(t.name))}${t.arg ? c.dim("(") + oneLine(t.arg) + c.dim(")") : ""}`)
        stop = spinner("Running")
      },
      onToolEnd: (_call, r) => {
        stop()
        const first = (r.display ?? r.content.split("\n")[0] ?? "").slice(0, 160)
        this.print(`  ${c.dim("⎿")}  ${r.isError ? c.red(sanitize(first)) : c.dim(sanitize(first))}`)
        // the change itself, unless the approval box just showed it
        if (r.diff && !r.isError && !this.diffShown) {
          const cols = Math.max(40, ((this.out as NodeJS.WriteStream).columns || 80) - 1)
          for (const l of diffRows(sanitize(r.diff), Math.min(cols - 5, 116))) this.print("     " + l)
        }
        this.diffShown = false
      },
      approve: async (req) => {
        stop()
        endLine()
        return this.approve(req)
      },
      ask: async (q) => {
        stop()
        endLine()
        this.print(`  ${c.yellow("?")} ${sanitize(q)}`)
        return this.ask("  > ")
      },
      showTodos: (items) => {
        stop()
        endLine()
        this.printTodos(items)
      },
    }
    try {
      const out = await runAgentTurn(this.deps(), text, ui, ctrl.signal)
      stop()
      endLine()
      const notes: Record<string, string> = {
        aborted: "interrupted; history is kept valid (partial reply and cancelled tool calls are recorded)",
        step_limit: `stopped after ${out.steps} steps (the step limit); say "continue" to go on`,
        repeated_failure: "stopped: the same tool call failed 3 times",
        malformed_args: "stopped: the model sent malformed tool arguments 3 times in a row",
        budget: `stopped before the next request: ${out.budgetMessage ?? "spend cap"}${out.steps === 0 ? " (your message was not sent)" : ""}`,
      }
      this.exitCode = out.stop === "budget" ? 4 : 0
      if (out.stop !== "done") this.print(out.stop === "aborted" ? c.dim(notes.aborted) : c.yellow(notes[out.stop]))
      else if (!out.last?.message.content && !out.toolCalls) this.print(c.dim("(empty reply)"))
      for (const l of this.turnLines(out.last, before, out.steps, out.toolCalls)) this.print(l)
    } catch (e) {
      stop()
      endLine()
      if (e instanceof StreamAborted || isAbort(e) || ctrl.signal.aborted) this.print(c.dim("interrupted"))
      else this.print(c.red(explain(e)))
    } finally {
      stop()
      this.busy = undefined
    }
  }

  private async approve(req: ApprovalRequest): Promise<ApprovalAnswer> {
    if (!this.screen) this.print(`  ${c.yellow("?")} ${c.bold(oneLine(req.summary))}  ${c.dim(`(${req.reason})`)}`)
    if (req.detail) {
      const cols = Math.max(40, ((this.out as NodeJS.WriteStream).columns || 80) - 1)
      for (const l of diffRows(sanitize(req.detail), Math.min(cols - 4, 116))) this.print("    " + l)
      this.diffShown = true
    }
    const defYes = req.risk === "read" || req.risk === "write"
    const what = req.risk === "exec" ? (req.tool.startsWith("mcp__") ? "Use this tool?" : "Run this command?") : req.risk === "write" ? "Make this change?" : req.risk === "network" ? "Allow network access?" : "Allow this?"
    const choices: Choice[] = [{ key: "y", label: "Yes" }]
    if (req.rule) choices.push({ key: "a", label: "Yes, and don't ask again", hint: req.rule })
    choices.push({ key: "n", label: "No" })
    const k = await this.lines.choose({
      title: what,
      lines: this.screen ? [c.bold(oneLine(req.summary)), c.dim(req.reason)] : [],
      choices,
      def: defYes ? 0 : choices.length - 1,
      escKey: "n",
    })
    if (k === "y") return "yes"
    if (k === "a" && req.rule) return "always"
    return "no"
  }

  private printTodos(items: TodoItem[]): void {
    for (const t of items) {
      const box = t.status === "done" ? c.green("[x]") : t.status === "in_progress" ? c.yellow("[~]") : "[ ]"
      this.print(`  ${box} ${t.status === "done" ? c.dim(sanitize(t.text)) : sanitize(t.text)}`)
    }
  }

  private ledgerTotals() {
    const t = { inTok: 0, outTok: 0, cached: 0, cost: 0, saved: 0 }
    for (const r of this.session.ledger.values()) {
      t.inTok += r.inTok
      t.outTok += r.outTok
      t.cached += r.cached
      t.cost += r.cost
      t.saved += r.saved
    }
    return t
  }

  private turnLines(r: ChatResult | undefined, before: ReturnType<Repl["ledgerTotals"]>, steps = 1, toolCalls = 0): string[] {
    const now = this.ledgerTotals()
    const d = { inTok: now.inTok - before.inTok, outTok: now.outTok - before.outTok, cached: now.cached - before.cached, cost: now.cost - before.cost, saved: now.saved - before.saved }
    const parts: string[] = []
    if (d.inTok || d.outTok || d.cost) {
      parts.push(`${num(d.inTok)} in${d.cached ? ` (${num(d.cached)} cached)` : ""}`)
      parts.push(`${num(d.outTok)} out`)
      parts.push(usd(d.cost))
      if (d.saved > 0) parts.push(`saved ${usd(d.saved)}`)
    } else parts.push("usage not reported")
    if (steps > 1 || toolCalls) parts.push(`${steps} steps, ${toolCalls} tool calls`)
    parts.push(`session ${usd(this.session.totalCost)}`)
    if (r?.preset) parts.push(`preset ${r.preset.slug}${r.preset.version !== undefined ? ` v${r.preset.version}` : ""}`)
    if (r?.autoChosen) parts.push(`auto${r.autoBucket ? ` (${r.autoBucket}${this.prefs.costTier ? ", " + this.prefs.costTier : ""})` : ""} -> ${r.autoChosen}`)
    if (r?.cacheStatus === "hit" || r?.cacheStatus === "hit-hangup") parts.push(c.green("response cache hit, billed $0"))
    else if (r?.cacheStatus === "miss") parts.push("response cache miss, stored")
    if (r?.provider) parts.push(`via ${r.provider}`)
    const out = ["  " + c.dim(parts.join(" · "))]
    if (r?.finish === "length") out.push(c.yellow("  the reply stopped at the output token limit"))
    if (r?.transforms?.includes("middle-out")) out.push(c.yellow("  Rapid Router trimmed the middle of the history to fit (middle-out); /compact keeps a summary instead"))
    if (r?.warning === "reasoning_consumed_budget") out.push(c.yellow("  the model spent its output budget on reasoning, so the reply may be short or empty"))
    return out
  }
  /** A prompt typed while a media model is current. Leading --flags work as in the one-shot command. */
  private async mediaPrompt(text: string): Promise<void> {
    const s = this.session
    await this.runMedia(s.kind as MediaKind, s.model.id, text)
  }

  /** /image, /say, /transcribe, /translate, /video, /voice: run one media request without changing the current model. */
  async oneShot(kind: MediaKind, args: string): Promise<void> {
    const m = await import("../modalities/media.js")
    let flags: Record<string, string | true>
    try {
      flags = m.splitFlags(args).flags
    } catch (e) {
      return this.print(c.red((e as Error).message))
    }
    const model = this.mediaModel(kind, typeof flags.model === "string" ? flags.model : undefined)
    if (model === null) return
    await this.runMedia(kind, model, args)
  }

  /** --model, else the remembered default for the kind, else the only model of that kind. null after printing why none fits. */
  private mediaModel(kind: MediaKind, wanted?: string): string | null {
    const ofKind = this.catalog.filter((e) => e.kind === kind)
    if (kind === "voice") return wanted ?? ""
    if (kind === "translate") return wanted ?? ofKind[0]?.id ?? "sarvam/mayura"
    if (wanted) {
      const exact = findExact(this.catalog, wanted)
      if (exact && exact.kind === kind) return this.rememberMedia(kind, exact.id)
      if (exact) return this.print(c.red(`${exact.id} is a ${exact.kind} model, not ${kind}`)), null
      const hits = search(ofKind, wanted)
      if (hits.length === 1) return this.rememberMedia(kind, hits[0].id)
      if (hits.length > 1) {
        this.print(c.yellow(`${hits.length} ${kind} models match "${wanted}"; pass the full id:`))
        for (const h of hits.slice(0, 8)) this.print("  " + h.id)
        return null
      }
      if (/^[\w.-]+\/[\w.:/-]+$/.test(wanted)) {
        this.print(c.yellow(`  ${wanted} is not in the catalog; trying it anyway`))
        return wanted
      }
      return this.print(c.red(`no ${kind} model matches "${wanted}"; see /models ${kind}`)), null
    }
    const remembered = this.opts.mediaDefaults?.[kind]
    if (remembered) return remembered
    if (this.session.kind === kind) return this.session.model.id
    if (ofKind.length === 1) return ofKind[0].id
    this.print(c.yellow(`pick a model for /${ONE_SHOT[kind]} first: /${ONE_SHOT[kind]} --model <id> ...  (see /models ${kind})`))
    return null
  }

  private rememberMedia(kind: MediaKind, id: string): string {
    this.opts.mediaDefaults = { ...this.opts.mediaDefaults, [kind]: id }
    if (this.opts.persistModel) {
      try {
        updateConfig({ defaults: { [kind]: id } })
      } catch {
        /* remembering is a convenience */
      }
    }
    return id
  }

  /** Low-balance warning and spend-cap check before a one-off billable request. False when it must not be sent. */
  private async preflight(): Promise<boolean> {
    this.balanceWarning()
    const v = this.budget.check(this.spent())
    if (v.action === "stop") {
      this.exitCode = 4
      this.print(c.yellow(`not sent: ${v.message}`))
      return false
    }
    if (v.action === "ask") {
      this.print(c.yellow("  " + v.message))
      if (!(await this.confirm("Continue anyway?", [], "Yes, continue", "No, stop"))) {
        this.print(c.dim("cancelled; nothing billed"))
        return false
      }
      this.budget.acceptUnpriced(this.session.unpriced)
    }
    for (const n of v.action === "ok" ? v.notices : []) this.print(c.yellow("  " + n))
    return true
  }

  /** /compare: one prompt on 2 to 4 chat models at once through /chat/fanout, each billed on its own. */
  async compare(args: string): Promise<void> {
    const s = this.session
    const { splitFlags } = await import("../modalities/media.js")
    let flags: Record<string, string | true>
    let prompt: string
    try {
      ;({ flags, rest: prompt } = splitFlags(args, ["history"]))
    } catch (e) {
      return this.print(c.red((e as Error).message))
    }
    for (const k of Object.keys(flags)) if (k !== "models" && k !== "history") return this.print(c.red(`unknown option --${k} for /compare (allowed: --models, --history)`))
    if (!prompt) return this.print(c.red("usage: /compare [--models a,b,c] [--history] <prompt>"))
    const wanted = typeof flags.models === "string" ? flags.models.split(",").map((x) => x.trim()).filter(Boolean) : (this.opts.compareModels ?? [])
    if (wanted.length < 2 || wanted.length > 4) return this.print(c.red("pass 2 to 4 models: /compare --models a,b,c <prompt>  (the list is remembered)"))
    const chat = this.catalog.filter((e) => e.kind === "chat")
    const ids: string[] = []
    for (const w of wanted) {
      const exact = findExact(chat, w)
      const hits = exact ? [exact] : search(chat, w)
      if (hits.length !== 1) {
        if (/^[\w.-]+\/[\w.:/-]+$/.test(w)) ids.push(w)
        else return this.print(c.red(hits.length ? `"${w}" matches ${hits.length} models; use the full id` : `no chat model matches "${w}"`))
      } else ids.push(hits[0].id)
    }
    if (typeof flags.models === "string") {
      this.opts.compareModels = ids
      if (this.opts.persistModel) {
        try {
          updateConfig({ compareModels: ids })
        } catch {
          /* convenience */
        }
      }
    }
    if (!(await this.preflight())) return
    const user = { role: "user" as const, content: prompt }
    const messages = flags.history ? [...s.messagesFor(this.system), user] : [user]
    const { routeExtra } = await import("../core/routing.js")
    const body = { ...routeExtra(ids.find((i) => i.endsWith("/auto")) ?? "", this.prefs), models: ids, messages, transforms: ["middle-out"] }
    const d = await this.run(`asking ${ids.length} models`, (signal) => this.client.data("/chat/fanout", body, "POST", signal))
    if (!d) return
    const results: any[] = Array.isArray(d?.results) ? d.results : []
    const notes: string[] = []
    let total = 0
    results.forEach((r, i) => {
      const id = String(r?.model ?? ids[i])
      const b = r?.body ?? {}
      const ok = typeof r?.status === "number" ? r.status < 400 : !b.error
      if (!ok) {
        const msg = String(b?.error?.message ?? b?.error ?? `HTTP ${r?.status}`)
        this.print(c.bold(`── ${i + 1}  ${id}`) + "  " + c.red(`${r?.status ?? ""} ${sanitize(msg)}`) + c.dim(" · nothing billed"))
        notes.push(`${i + 1}. ${id}: failed (${msg.slice(0, 200)})`)
        return
      }
      const u = b.usage ?? {}
      const rec = s.addUsage(`${id} · compare`, "chat", u)
      total += rec.cost
      const text = String(b.choices?.[0]?.message?.content ?? "")
      const meta = [`${num(u.prompt_tokens ?? 0)} in`, `${num(u.completion_tokens ?? 0)} out`, typeof u.cost === "number" ? usd(rec.cost) : "cost not reported", b.provider ? `via ${b.provider}` : ""].filter(Boolean).join(" · ")
      this.print(c.bold(`── ${i + 1}  ${id}`) + "  " + c.dim(meta))
      this.print(sanitize(text) || c.dim("(empty reply)"))
      this.print("")
      notes.push(`${i + 1}. ${id}:\n${text.length > 2000 ? text.slice(0, 2000) + " [...]" : text}`)
    })
    s.append([{ role: "user", content: `[compare request to ${ids.join(", ")}] ${prompt}` }, { role: "assistant", content: `[compare results]\n${notes.join("\n\n")}` }], "compare")
    this.exitCode = 0
    this.print("  " + c.dim(`compare · ${usd(total)} · session ${usd(s.totalCost)} · answers noted in history`))
  }

  /** Budget check, video confirmation, the request, then ledger and a short note in the shared history. */
  private async runMedia(kind: MediaKind, model: string, line: string): Promise<void> {
    const s = this.session
    const m = await import("../modalities/media.js")
    let flags: Record<string, string | true>
    let input: string
    try {
      ;({ flags, rest: input } = m.splitFlags(line))
      m.checkFlags(kind, flags)
    } catch (e) {
      return this.print(c.red((e as Error).message))
    }
    delete flags.model
    if (!(await this.preflight())) return
    if (kind === "video" && !flags.resume) {
      const ok = await this.confirm(`Render with ${model || "the default video model"}?`, [c.yellow("Video bills a flat price when the render starts.")], "Yes, render", "No, cancel")
      if (!ok) return this.print(c.dim("cancelled; nothing billed"))
    }
    const label = model || "server default"
    const ctrl = new AbortController()
    this.busy = ctrl
    const stop = spinner(kind === "video" ? "rendering video (Ctrl+C stops waiting)" : `${kind} · ${label}`)
    const print = (t: string) => {
      stop()
      this.print(t)
    }
    let r: import("../modalities/media.js").MediaResult | undefined
    let billedOnError = 0
    try {
      r = await m.HANDLERS[kind](this.client, model, input, { flags, signal: ctrl.signal, cwd: this.opts.cwd, open: this.opts.openOutputs, print, pollMs: this.opts.mediaPollMs })
    } catch (e) {
      stop()
      if (e instanceof m.BilledError) {
        billedOnError = e.cost
        this.print(c.yellow(e.message))
      } else if (e instanceof m.MediaUsageError) this.print(c.red(e.message))
      else if (isAbort(e) || ctrl.signal.aborted) this.print(c.dim("interrupted"))
      else {
        const msg = explain(e)
        this.print(c.red(msg + (/nothing was billed/i.test(msg) ? "" : " Nothing was billed for this request.")))
      }
    } finally {
      stop()
      this.busy = undefined
    }
    if (!r) {
      if (billedOnError) s.addUsage(label, kind, undefined, billedOnError)
      return
    }
    s.addUsage(label, kind, undefined, r.cost)
    this.exitCode = 0
    const note = [`[${kind} result from ${label}]`, r.note ?? "", r.files.length ? `saved: ${r.files.map((f) => relPath(this.opts.cwd, f)).join(", ")}` : "", r.text ? `output:\n${r.text.length > 4000 ? r.text.slice(0, 4000) + " [...]" : r.text}` : ""]
      .filter(Boolean)
      .join("\n")
    s.append([{ role: "user", content: `[${kind} request to ${label}] ${input}` }, { role: "assistant", content: note }], label)
    this.print("  " + c.dim(`${kind} · ${usd(r.cost)} · session ${usd(s.totalCost)} · noted in history`))
  }
}

/** Path relative to the working directory when inside it, with forward slashes. */
function relPath(cwd: string, f: string): string {
  const r = path.relative(cwd, f)
  return r && !r.startsWith("..") && !path.isAbsolute(r) ? r.split(path.sep).join("/") : f
}

function modeLabel(m: Mode): string {
  return m === "default" ? "default" : m === "yolo" ? c.red("yolo") : c.yellow(m)
}
