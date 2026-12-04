import { browserLogin } from "../auth/login.js"
import { siteOf } from "./login.js"
import fs from "node:fs"
import path from "node:path"
import type { Client } from "../core/api.js"
import { ApiError } from "../core/errors.js"
import { loadConfig, saveConfig, SITE, updateConfig } from "../core/config.js"
import { addNote, INIT_PROMPT, INIT_TEMPLATE, type InstructionFile } from "../project/instructions.js"
import type { CustomCommand } from "../project/commands.js"
import { describe, findExact, KINDS, search, type Entry, type Kind } from "../core/catalog.js"
import { COMPACT_AT, estimateMessages, windowOf } from "../context/context.js"
import { SYSTEM_PROMPT } from "../agent/turn.js"
import type { Session } from "../session/session.js"
import type { SessionInfo } from "../session/store.js"
import { MODES, type Mode } from "../permissions/permissions.js"
import { parseUsd, type BudgetGuard } from "../core/budget.js"
import { c, num, trunc, usd } from "../tui/ui.js"
import { openUrl, type MediaKind } from "../modalities/media.js"
import { CACHE_TTL_DEFAULT, describePrefs, isAutoModel, parseSort, parseTier, parseTtl, type RoutePrefs } from "../core/routing.js"

/** What a slash command may use. Implemented by the REPL. */
export interface CommandHost {
  session: Session
  client: Client
  catalog: Entry[]
  print(s?: string): void
  ask(prompt: string): Promise<string | null>
  switchModel(e: Entry): void
  refreshCatalog(): Promise<string | undefined>
  compact(focus?: string): Promise<void>
  resetSession(purge: boolean): void
  resumeFrom(file: string): void
  recentSessions(): SessionInfo[]
  mode: Mode
  setMode(m: Mode): void
  permissionLines(): string[]
  /** Run an abortable network action with a spinner; errors are printed, not thrown. */
  run<T>(label: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T | undefined>
  budget: BudgetGuard
  /** /compare: one prompt on several models via /chat/fanout. */
  compare(args: string): Promise<void>
  /** Routing and response-cache preferences for chat requests. */
  prefs: RoutePrefs
  /** Run one media request (image, speech, ...) without changing the current model. */
  oneShot(kind: MediaKind, args: string): Promise<void>
  /** Folder the session works in. */
  projectDir: string
  /** Whether the agent has tools this session (and the model supports them). */
  toolsOn(): boolean
  /** Send a message as if the user typed it. */
  runPrompt(text: string): Promise<void>
  instructionFiles(): InstructionFile[]
  /** Reread RAPIDCODE.md files and rebuild the system prompt. */
  reloadInstructions(): void
  customCommands(): CustomCommand[]
  /** Model in use before /preset switched to a preset, for /preset off. */
  presetFrom?: string
  /** MCP servers and their tools. */
  mcpLines(): string[]
}

const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`)
const PRESET_SLUG = /^[a-z0-9][a-z0-9_.-]*$/i

/** Model id without a preset part: "a/b@preset/x" -> "a/b", "@preset/x" -> undefined. */
export function basePresetModel(id: string): string | undefined {
  if (id.startsWith("@preset/")) return undefined
  const i = id.indexOf("@preset/")
  return i === -1 ? id : id.slice(0, i)
}

export type CommandResult = "exit" | void

export interface Command {
  name: string
  aliases?: string[]
  usage: string
  summary: string
  run(host: CommandHost, args: string): Promise<CommandResult> | CommandResult
}

export function parseSlash(line: string): { name: string; args: string } {
  const m = line.trim().match(/^\/(\S*)\s*([\s\S]*)$/)
  return { name: (m?.[1] ?? "").toLowerCase(), args: (m?.[2] ?? "").trim() }
}

export function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) dp[0][j] = j
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return dp[a.length][b.length]
}

export function suggest(name: string, names: string[]): string | undefined {
  let best: { n: string; d: number } | undefined
  for (const n of names) {
    const d = n.startsWith(name) && name.length >= 2 ? 0 : editDistance(name, n)
    if (!best || d < best.d) best = { n, d }
  }
  return best && best.d <= Math.max(2, Math.floor(name.length / 3)) ? best.n : undefined
}

/** Resolve a model query: exact id, unique search hit, or an interactive numbered pick. */
export async function pickModel(host: CommandHost, query: string, kind?: Kind): Promise<Entry | undefined> {
  const q = query.trim()
  const pool = kind ? host.catalog.filter((e) => e.kind === kind) : host.catalog
  const exact = findExact(pool, q)
  if (exact) return exact
  if (!host.catalog.length && q.includes("/")) {
    host.print(c.yellow("catalog unavailable; using the id as typed (unverified)"))
    return { id: q, kind: kind ?? "chat" }
  }
  const hits = search(pool, q)
  if (!hits.length) {
    host.print(`no model matches "${q}". Try /models.`)
    return undefined
  }
  if (hits.length === 1) return hits[0]
  const shown = hits.slice(0, 15)
  shown.forEach((e, i) => host.print(`  ${String(i + 1).padStart(2)}. ${e.id.padEnd(44)} ${c.dim(e.kind === "chat" ? describe(e) : `[${e.kind}] ${describe(e)}`)}`))
  if (hits.length > shown.length) host.print(c.dim(`  … ${hits.length - shown.length} more; refine the search`))
  const ans = await host.ask(`pick 1-${shown.length} (Enter to cancel): `)
  const n = Number(ans?.trim())
  return Number.isInteger(n) && n >= 1 && n <= shown.length ? shown[n - 1] : undefined
}

function costTable(s: Session): string[] {
  const rows = [...s.ledger.values()]
  if (!rows.length) return [c.dim("no spend yet in this session")]
  const out = [c.dim(`  ${"model / item".padEnd(48)} ${"req".padStart(4)} ${"in".padStart(9)} ${"cached".padStart(9)} ${"out".padStart(8)} ${"cost".padStart(10)}`)]
  for (const r of rows.sort((a, b) => b.cost - a.cost)) {
    out.push(`  ${trunc(r.label + (r.kind !== "chat" ? ` [${r.kind}]` : ""), 48).padEnd(48)} ${String(r.requests).padStart(4)} ${num(r.inTok).padStart(9)} ${num(r.cached).padStart(9)} ${num(r.outTok).padStart(8)} ${usd(r.cost).padStart(10)}`)
  }
  const saved = rows.reduce((t, r) => t + r.saved, 0)
  const chat = rows.filter((r) => r.kind === "chat")
  const inTok = chat.reduce((t, r) => t + r.inTok, 0)
  const cached = chat.reduce((t, r) => t + r.cached, 0)
  const ratio = inTok ? c.dim(`  · prompt cache hit ${Math.round((cached / inTok) * 100)}%`) : ""
  out.push(`  ${c.bold("total " + usd(s.totalCost))}${saved > 0 ? c.dim(`  · cache saved ${usd(saved)}`) : ""}${ratio}`)
  return out
}

export function contextReport(s: Session): string[] {
  const tokens = estimateMessages(s.messagesFor(SYSTEM_PROMPT))
  const win = windowOf(s.model)
  const turns = s.history.filter((m) => m.role === "user").length
  const lines = [`  history   ${s.history.length} messages, ${turns} user turns${s.compactions ? `, compacted ${s.compactions}x` : ""}`]
  if (win) {
    const pct = tokens / win
    const bar = "█".repeat(Math.min(20, Math.round(pct * 20))).padEnd(20, "░")
    lines.push(`  tokens    ~${num(tokens)} of ${num(win)}  ${bar} ${Math.round(pct * 100)}%`)
    lines.push(c.dim(`  auto-compaction at ${Math.round(COMPACT_AT * 100)}% of the current model's window; /compact to do it now`))
  } else {
    lines.push(`  tokens    ~${num(tokens)} (window of ${s.model.id} unknown)`)
  }
  lines.push(c.dim(`  history belongs to the session: switching model keeps all of it`))
  return lines
}

export const COMMANDS: Command[] = [
  {
    name: "help",
    aliases: ["?"],
    usage: "/help",
    summary: "list commands",
    run(h) {
      for (const cmd of COMMANDS) h.print(`  ${cmd.usage.padEnd(30)} ${c.dim(cmd.summary)}`)
      const custom = h.customCommands()
      if (custom.length) {
        h.print(c.bold("  Custom commands") + c.dim("  (.rapidcode/commands, ~/.rapidcode/commands)"))
        for (const cc of custom) h.print(`  ${("/" + cc.name).padEnd(30)} ${c.dim(`${cc.description}${cc.scope === "user" ? " (user)" : ""}`)}`)
      }
      h.print(c.dim("  End a line with \\ to continue it. Start a message with // to send a literal leading /."))
      h.print(c.dim("  Ctrl+C aborts a reply; Ctrl+C twice or Ctrl+D at an empty prompt exits."))
    },
  },
  {
    name: "model",
    aliases: ["m"],
    usage: "/model [query]",
    summary: "search and switch model (any kind); history is kept",
    async run(h, args) {
      let q = args
      if (!q) {
        h.print(`current: ${c.accent(h.session.model.id)} ${c.dim(`[${h.session.kind}]`)}`)
        q = (await h.ask("search models: "))?.trim() ?? ""
        if (!q) return
      }
      const e = await pickModel(h, q)
      if (e) h.switchModel(e)
    },
  },
  {
    name: "models",
    usage: "/models [kind|query] [--refresh]",
    summary: "list the catalog",
    async run(h, args) {
      const refresh = /(^|\s)--refresh(\s|$)/.test(args)
      const q = args.replace(/(^|\s)--refresh(\s|$)/, " ").trim()
      if (refresh || !h.catalog.length) {
        const err = await h.refreshCatalog()
        if (err) return h.print(c.red(`catalog fetch failed: ${err}`))
      }
      const list = (KINDS as string[]).includes(q) ? h.catalog.filter((e) => e.kind === q) : q ? search(h.catalog, q) : h.catalog
      for (const e of list.slice(0, 60)) h.print(`  ${e.id.padEnd(46)} ${c.dim(e.kind === "chat" ? describe(e) : `[${e.kind}] ${describe(e)}`)}`)
      h.print(c.dim(`  ${list.length} model${list.length === 1 ? "" : "s"}${list.length > 60 ? " (first 60 shown; add a query)" : ""}`))
    },
  },
  {
    name: "chat",
    usage: "/chat",
    summary: "return to the last chat model",
    run(h) {
      const id = h.session.lastChatModel
      h.switchModel(findExact(h.catalog, id) ?? { id, kind: "chat" })
    },
  },
  {
    name: "context",
    usage: "/context [--exact]",
    summary: "token meter for the current history; --exact asks /tokenize (free)",
    async run(h, args) {
      for (const l of contextReport(h.session)) h.print(l)
      if (args.trim() !== "--exact") return
      if (h.session.kind !== "chat") return h.print(c.dim("  --exact counts for chat models; /chat first"))
      const d = await h.run("counting tokens", (signal) =>
        h.client.data("/tokenize", { model: h.session.model.id, messages: h.session.messagesFor(SYSTEM_PROMPT) }, "POST", signal),
      )
      if (d && typeof d.tokens === "number")
        h.print(`  ${d.exact ? "exact" : "estimate"}   ${num(d.tokens)} tokens${d.encoding ? c.dim(` (${d.encoding})`) : ""}${d.exact ? "" : c.dim(" (exact counts exist only for OpenAI-family models)")}`)
    },
  },
  {
    name: "compact",
    usage: "/compact [focus]",
    summary: "summarise older turns to free context",
    async run(h, args) {
      await h.compact(args || undefined)
    },
  },
  {
    name: "permissions",
    aliases: ["perm"],
    usage: "/permissions [mode]",
    summary: "show rules; switch default | acceptEdits | plan",
    run(h, args) {
      const want = args.trim()
      if (want) {
        const m = MODES.find((x) => x.toLowerCase() === want.toLowerCase())
        if (!m) return h.print(`unknown mode "${want}". Modes: ${MODES.join(", ")}`)
        h.setMode(m)
        return
      }
      for (const l of h.permissionLines()) h.print(l)
    },
  },
  {
    name: "login",
    usage: "/login",
    summary: "sign in with Rapid Router in the browser; the new key is used right away",
    async run(h) {
      const key = await h.run("waiting for the browser sign-in", (signal) =>
        browserLogin({ site: siteOf(h.client.base), base: h.client.base, open: openUrl, say: (l) => h.print(l), signal }),
      )
      if (!key) return
      updateConfig({ apiKey: key })
      h.client.key = key
      h.print(`Login successful. Key ${key.slice(0, 12)}… saved and in use.`)
    },
  },
  {
    name: "logout",
    usage: "/logout",
    summary: "remove the saved key from this computer",
    run(h) {
      const cfg = loadConfig()
      if (!cfg.apiKey) return h.print("No saved key on this computer.")
      delete cfg.apiKey
      saveConfig(cfg)
      h.print("Removed the saved key. This session keeps working until you exit; revoke the key in the Rapid Router dashboard to stop it everywhere.")
    },
  },
  {
    name: "cost",
    usage: "/cost",
    summary: "session spend by model and kind",
    run(h) {
      for (const l of costTable(h.session)) h.print(l)
    },
  },
  {
    name: "compare",
    usage: "/compare [--models a,b,c] [--history] <prompt>",
    summary: "one prompt on 2 to 4 models side by side, each answer with its cost",
    run: (h, args) => h.compare(args),
  },
  {
    name: "batch",
    usage: "/batch submit|list|status|results|cancel ...",
    summary: "bulk chat completions via the Batch API (see rapidcode batch --help)",
    async run(h, args) {
      const b = await import("./batch.js")
      const { cliError, UsageError } = await import("./keys.js")
      const { isAbort } = await import("../core/errors.js")
      const argv = args.trim() ? args.trim().split(/\s+/) : []
      if (!argv.length || argv[0] === "help") return void b.BATCH_HELP.split("\n").forEach((l) => h.print(l.replace("rapidcode batch", "/batch")))
      const io = {
        out: (s = "") => h.print(s),
        err: (s: string) => h.print(c.red(s)),
        confirm: async (q: string) => /^y(es)?$/i.test((await h.ask(q))?.trim() ?? ""),
      }
      await h.run("", async (signal) => {
        try {
          await b.batchCommand(h.client, argv, io, { signal })
        } catch (e) {
          if (isAbort(e)) throw e
          h.print(c.red(e instanceof UsageError ? e.message.replace("rapidcode batch", "/batch") : cliError(e, false)))
        }
      })
    },
  },
  {
    name: "tier",
    usage: "/tier [low|medium|high]",
    summary: "how cheap or strong rapidrouter/auto's picks are",
    run(h, args) {
      const a = args.trim()
      if (a) {
        const t = parseTier(a)
        if (!t) return h.print(c.red("use /tier low, /tier medium or /tier high"))
        h.prefs.costTier = t
        h.print(`cost tier ${c.accent(t)}`)
        if (!isAutoModel(h.session.model.id)) h.print(c.dim("  takes effect while rapidrouter/auto is the model (/model rapidrouter/auto)"))
        return
      }
      h.print(describePrefs(h.prefs)[0])
    },
  },
  {
    name: "route",
    usage: "/route [price|throughput|latency|default]",
    summary: "which provider serves first: cheapest, fastest output or lowest latency",
    run(h, args) {
      const a = args.trim().toLowerCase()
      if (!a) return h.print(describePrefs(h.prefs)[1])
      if (a === "default" || a === "off") {
        h.prefs.sort = undefined
        return h.print("routing: account default")
      }
      const s = parseSort(a)
      if (!s) return h.print(c.red("use /route price, throughput, latency or default"))
      h.prefs.sort = s
      h.print(`routing ${c.accent(s)}`)
    },
  },
  {
    name: "cache",
    usage: "/cache [on [ttl]|off]",
    summary: "replay identical requests free (response cache); replies then arrive whole, not streamed",
    run(h, args) {
      const [a, ttl] = args.trim().split(/\s+/)
      if (!a) {
        for (const l of describePrefs(h.prefs).slice(2)) h.print(l)
        return
      }
      if (a === "off") {
        h.prefs.responseCacheTtl = undefined
        return h.print("response cache off; replies stream again")
      }
      if (a !== "on") return h.print(c.red("use /cache on [ttl], for example /cache on 10m, or /cache off"))
      const s = ttl ? parseTtl(ttl) : CACHE_TTL_DEFAULT
      if (!s) return h.print(c.red("ttl is 1s to 1d, for example 300, 10m, 1h"))
      h.prefs.responseCacheTtl = s
      h.print(`response cache on for ${s}s: an identical request (same history and prompt) replays free`)
      h.print(c.dim("  replies arrive whole instead of streaming; turn it off with /cache off"))
    },
  },
  {
    name: "cap",
    usage: "/cap [usd|off] | /cap turn [usd|off]",
    summary: "show or set spend caps for this session",
    run(h, args) {
      const parts = args.split(/\s+/).filter(Boolean)
      const turn = parts[0]?.toLowerCase() === "turn"
      const val = turn ? parts[1] : parts[0]
      if (val === undefined) {
        for (const l of h.budget.describe()) h.print(l)
        h.print(c.dim(`  spent so far ${usd(h.session.totalCost)} · warning at 80%, stop at 100% · set a default with "maxCost" in ~/.rapidcode/config.json`))
        return
      }
      const lim = { ...h.budget.limits }
      if (val.toLowerCase() === "off") {
        if (turn) delete lim.maxTurnCost
        else delete lim.maxCost
      } else {
        const n = parseUsd(val)
        if (n === undefined || n === "invalid") return h.print(`not a USD amount: ${val}. Example: /cap 2 or /cap turn 0.5`)
        if (turn) lim.maxTurnCost = n
        else lim.maxCost = n
      }
      h.budget.set(lim)
      for (const l of h.budget.describe()) h.print(l)
    },
  },
  {
    name: "clear",
    usage: "/clear [--purge]",
    summary: "start a fresh conversation (--purge deletes the log)",
    run(h, args) {
      h.resetSession(args.includes("--purge"))
    },
  },
  {
    name: "init",
    usage: "/init [--template]",
    summary: "create RAPIDCODE.md: the model reads the project and writes it (--template: blank outline)",
    async run(h, args) {
      const file = path.join(h.projectDir, "RAPIDCODE.md")
      if (args.includes("--template") || !h.toolsOn()) {
        if (fs.existsSync(file)) return h.print(`RAPIDCODE.md already exists. Edit it, or ${h.toolsOn() ? "run /init without --template to have the model improve it" : "turn tools on to have the model improve it"}.`)
        fs.writeFileSync(file, INIT_TEMPLATE)
        h.reloadInstructions()
        h.print(`created RAPIDCODE.md (outline). Fill it in; it goes into every request in this folder.`)
        if (!h.toolsOn()) h.print(c.dim("  tools are off, so the model cannot read the project to write it for you"))
        return
      }
      if (h.session.kind !== "chat") return h.print("switch to a chat model first (/chat)")
      await h.runPrompt(INIT_PROMPT)
      h.reloadInstructions()
      const f = h.instructionFiles().find((x) => path.resolve(x.path) === path.resolve(file))
      if (f) h.print(c.dim(`RAPIDCODE.md loaded (${kb(f.bytes)}); every request from now on includes it`))
    },
  },
  {
    name: "memory",
    usage: "/memory [add <note> | reload]",
    summary: "instruction files in use (RAPIDCODE.md); add a note to ./RAPIDCODE.md",
    run(h, args) {
      const [sub, ...rest] = args.split(/\s+/)
      if (sub === "add") {
        const note = rest.join(" ").trim()
        if (!note) return h.print("usage: /memory add <note>")
        const file = addNote(h.projectDir, note)
        h.reloadInstructions()
        return h.print(`added to ${path.relative(h.projectDir, file) || file}; included from the next request (the prompt cache restarts once)`)
      }
      if (sub === "reload") h.reloadInstructions()
      else if (sub) return h.print("usage: /memory [add <note> | reload]")
      const files = h.instructionFiles()
      if (!files.length) {
        h.print("no instruction files. /init creates RAPIDCODE.md for this project; ~/.rapidcode/RAPIDCODE.md applies to every project.")
        return
      }
      for (const f of files) {
        const where = f.scope === "user" ? "~/.rapidcode/RAPIDCODE.md" : path.relative(h.projectDir, f.path) || f.path
        h.print(`  ${f.scope.padEnd(8)} ${where.replace(/\\/g, "/").padEnd(32)} ${c.dim(kb(f.bytes) + (f.truncated ? ", cut at 20 KB" : ""))}`)
      }
      if (sub === "reload") h.print(c.dim("  reloaded"))
    },
  },
  {
    name: "preset",
    usage: "/preset [slug [--keep-model] | off]",
    summary: "use a Rapid Router preset (model, sampling, routing set in the dashboard)",
    async run(h, args) {
      const words = args.split(/\s+/).filter(Boolean)
      const keep = words.includes("--keep-model")
      const slug = words.find((w) => !w.startsWith("--"))
      if (!slug) {
        try {
          const d = await h.client.data<any>("/presets", undefined, "GET")
          const list: any[] = Array.isArray(d) ? d : Array.isArray(d?.data) ? d.data : Array.isArray(d?.presets) ? d.presets : []
          const slugs = list.map((p) => (typeof p === "string" ? p : p?.slug)).filter((x): x is string => typeof x === "string")
          if (!slugs.length) h.print("no presets on this account. Create one in the dashboard: " + `${SITE}/dashboard/presets`)
          for (const x of slugs) h.print(`  ${x}`)
        } catch (e) {
          if (e instanceof ApiError && (e.status === 401 || e.status === 403 || e.status === 404))
            h.print(`listing presets needs the dashboard (${SITE}/dashboard/presets); an API key cannot list them. Use /preset <slug>.`)
          else h.print(c.red(`could not list presets: ${(e as Error).message}`))
        }
        if (h.presetFrom) h.print(c.dim(`  in use: ${h.session.model.id}; /preset off returns to ${h.presetFrom}`))
        return
      }
      if (slug === "off") {
        if (!h.presetFrom) return h.print("no preset in use")
        const back = findExact(h.catalog, h.presetFrom) ?? { id: h.presetFrom, kind: "chat" as const }
        h.presetFrom = undefined
        return h.switchModel(back)
      }
      if (!PRESET_SLUG.test(slug)) return h.print(`"${slug}" is not a preset slug (letters, digits, - _ .)`)
      const cur = h.session.kind === "chat" ? h.session.model : (findExact(h.catalog, h.session.lastChatModel) ?? { id: h.session.lastChatModel, kind: "chat" as const })
      const base = basePresetModel(cur.id)
      if (keep && !base) return h.print("--keep-model needs a fixed model first (/model <id>), not a preset")
      const id = keep ? `${base}@preset/${slug}` : `@preset/${slug}`
      if (!cur.id.includes("@preset/")) h.presetFrom = cur.id
      h.switchModel(keep ? { ...cur, id } : { id, kind: "chat" })
      h.print(
        c.dim(
          keep
            ? `  ${base} with preset ${slug}: sampling and routing from the preset; RapidCode's system prompt still applies`
            : `  preset ${slug} picks the model, sampling and routing; RapidCode's system prompt still applies. /preset off goes back`,
        ),
      )
    },
  },
  {
    name: "mcp",
    usage: "/mcp",
    summary: "MCP servers in this session and their tools",
    run(h) {
      for (const l of h.mcpLines()) h.print(l)
    },
  },
  {
    name: "resume",
    usage: "/resume [n]",
    summary: "continue an earlier session from this folder",
    async run(h, args) {
      const list = h.recentSessions().filter((s) => s.id !== h.session.id && s.messages > 0)
      if (!list.length) return h.print(c.dim("no earlier sessions for this folder"))
      let pick = args
      if (!pick) {
        list.forEach((s, i) =>
          h.print(`  ${String(i + 1).padStart(2)}. ${new Date(s.mtimeMs).toLocaleString()}  ${String(s.messages).padStart(4)} msgs  ${c.dim(s.preview || "(no text)")}`),
        )
        pick = (await h.ask(`resume 1-${list.length} (Enter to cancel): `))?.trim() ?? ""
      }
      const n = Number(pick)
      const s = Number.isInteger(n) && n >= 1 && n <= list.length ? list[n - 1] : list.find((x) => x.id === pick)
      if (s) h.resumeFrom(s.file)
    },
  },
  {
    name: "image",
    usage: "/image [--model m] [--edit file] [--n 1-4] <prompt>",
    summary: "generate an image, or edit one with --edit (and --mask)",
    run: (h, args) => h.oneShot("image", args),
  },
  {
    name: "say",
    usage: "/say [--model m] [--voice v] [--lang hi-IN] <text>",
    summary: "text to speech, saved and played",
    run: (h, args) => h.oneShot("tts", args),
  },
  {
    name: "transcribe",
    usage: "/transcribe [--model m] [--lang l] <audio file>",
    summary: "speech to text from a wav or mp3 file",
    run: (h, args) => h.oneShot("stt", args),
  },
  {
    name: "translate",
    usage: "/translate [--to ta-IN] [--from en-IN] <text>",
    summary: "translate text (default to hi-IN, source detected)",
    run: (h, args) => h.oneShot("translate", args),
  },
  {
    name: "video",
    usage: "/video [--model m] <prompt> | /video --resume <id>",
    summary: "render a video (billed when the render starts); --resume fetches a running one",
    run: (h, args) => h.oneShot("video", args),
  },
  {
    name: "voice",
    usage: "/voice [--model chat-model] [--voice v] <audio file>",
    summary: "ask by voice: transcript, reply text and a spoken reply",
    run: (h, args) => h.oneShot("voice", args),
  },
  {
    name: "balance",
    usage: "/balance",
    summary: "rupee balance and recent ledger rows",
    async run(h) {
      const { balance } = await import("./account.js")
      await h.run("fetching balance", () => balance(h.client))
    },
  },
  {
    name: "usage",
    usage: "/usage [7|30]",
    summary: "spend, requests and tokens for this key",
    async run(h, args) {
      const { usage } = await import("./account.js")
      await h.run("fetching usage", () => usage(h.client, args.trim() === "30" ? 30 : 7))
    },
  },
  {
    name: "logs",
    usage: "/logs [n]",
    summary: "recent requests with status and cost",
    async run(h, args) {
      const { logs } = await import("./account.js")
      await h.run("fetching logs", () => logs(h.client, Number(args) || 10))
    },
  },
  {
    name: "export",
    usage: "/export [--days n | --from d --to d] [--out file]",
    summary: "usage CSV for accounting, saved under rapidcode-output/",
    async run(h, args) {
      const { exportCommand } = await import("./account.js")
      const { cliError } = await import("./keys.js")
      const { isAbort } = await import("../core/errors.js")
      const io = { out: (s = "") => h.print(s), err: (s: string) => h.print(c.red(s)), confirm: async () => null }
      await h.run("exporting usage", async (signal) => {
        try {
          await exportCommand(h.client, args.split(/\s+/).filter(Boolean), io, { signal })
        } catch (e) {
          if (isAbort(e)) throw e
          h.print(c.red(cliError(e, false)))
        }
      })
    },
  },
  {
    name: "key",
    usage: "/key",
    summary: "this key's limit, usage and remaining",
    async run(h) {
      const { keyInfo } = await import("./account.js")
      await h.run("fetching key", () => keyInfo(h.client))
    },
  },
  {
    name: "request",
    aliases: ["req"],
    usage: "/request <id>",
    summary: "cost and tokens of one request (id from an error line or /logs)",
    async run(h, args) {
      const id = args.trim()
      if (!id) return h.print("usage: /request <id>  (the request id shown at the end of an error, or from /logs)")
      const { requestLines } = await import("./keys.js")
      const lines = await h.run("fetching request", (signal) => requestLines(h.client, id, signal))
      for (const l of lines ?? []) h.print(l)
    },
  },
  {
    name: "topup",
    usage: "/topup [--wait]",
    summary: "open the dashboard to add credit; --wait confirms when it lands",
    async run(h, args) {
      const { topup, currentInr, waitForCredit } = await import("./account.js")
      if (!/(^|\s)--wait(\s|$)/.test(args)) return topup()
      const start = await h.run("fetching balance", (signal) => currentInr(h.client, signal))
      if (start === undefined) return
      topup()
      h.print(`balance now ₹${start.toFixed(2)}; checking every 5 s for up to 15 minutes (Ctrl+C stops waiting)`)
      const r = await h.run("waiting for the payment", (signal) => waitForCredit(h.client, start, signal))
      if (!r) return
      if (r.landed) h.print(c.green(`credit landed: ₹${start.toFixed(2)} -> ₹${r.inr.toFixed(2)} (+₹${(r.inr - start).toFixed(2)})`))
      else h.print(c.yellow("no change after 15 minutes; run /balance later"))
    },
  },
  {
    name: "exit",
    aliases: ["quit", "q"],
    usage: "/exit",
    summary: "leave (the session is saved; resume with --continue)",
    run: () => "exit",
  },
]

export function findCommand(name: string): Command | undefined {
  return COMMANDS.find((cmd) => cmd.name === name || cmd.aliases?.includes(name))
}

export function commandNames(): string[] {
  return COMMANDS.flatMap((cmd) => [cmd.name, ...(cmd.aliases ?? [])])
}
