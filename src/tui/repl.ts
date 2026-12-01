import readline from "node:readline"
import type { Readable, Writable } from "node:stream"
import { StreamAborted, type ChatResult, type Client } from "../core/api.js"
import { findExact, getCatalog, type CatalogState, type Entry } from "../core/catalog.js"
import { updateConfig } from "../core/config.js"
import { isAbort } from "../core/errors.js"
import { COMPACT_AT, estimateMessages, windowOf } from "../context/context.js"
import { compactHistory, ensureFits, runChatTurn, SYSTEM_PROMPT, type TurnDeps } from "../agent/turn.js"
import { commandNames, findCommand, parseSlash, suggest, type CommandHost } from "../commands/slash.js"
import { Session } from "../session/session.js"
import { listSessions, loadSession, newSessionId, SessionStore, type SessionInfo } from "../session/store.js"
import type { MediaResult } from "../modalities/media.js"
import { explain } from "./errors.js"
import { c, num, sanitize, shortCwd, spinner, usd } from "./ui.js"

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
}

/** Queue of input lines so piped input and interactive input behave the same. */
class Lines {
  private queue: string[] = []
  private waiters: ((s: string | null) => void)[] = []
  closed = false

  constructor(private rl: readline.Interface) {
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
    if (this.queue.length) return Promise.resolve(this.queue.shift()!)
    if (this.closed) return Promise.resolve(null)
    this.rl.setPrompt(prompt)
    this.rl.prompt()
    return new Promise((r) => this.waiters.push(r))
  }
}

export class Repl implements CommandHost {
  session: Session
  client: Client
  catalog: Entry[]
  private rl: readline.Interface
  private lines: Lines
  private out: Writable
  private busy?: AbortController
  private lastInterrupt = 0

  constructor(private opts: ReplOptions) {
    this.session = opts.session
    this.client = opts.client
    this.catalog = opts.catalog.entries
    this.out = opts.output ?? process.stdout
    const input = opts.input ?? process.stdin
    const terminal = Boolean((input as NodeJS.ReadStream).isTTY && (this.out as NodeJS.WriteStream).isTTY)
    this.rl = readline.createInterface({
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
    this.lines = new Lines(this.rl)
    this.rl.on("SIGINT", () => this.interrupt())
    opts.catalog.refreshing?.then(
      (entries) => {
        this.catalog = entries
      },
      () => {},
    )
  }

  // ---- CommandHost ----

  print(s = ""): void {
    this.out.write(s + "\n")
  }

  ask(prompt: string): Promise<string | null> {
    return this.lines.next(prompt)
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
    this.print(`switched to ${c.cyan(e.id)} ${c.dim(`[${e.kind}]`)}`)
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
      `resumed ${loaded.history.length} messages on ${c.cyan(this.session.model.id)}` + c.dim(`  (session ${usd(this.session.totalCost)} so far)`),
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

  private deps(): TurnDeps {
    return { client: this.client, session: this.session, compactModel: this.opts.compactModel }
  }

  private promptText(): string {
    const s = this.session
    const media = s.kind !== "chat"
    const model = c.cyan(s.model.id) + (media ? c.magenta(` [${s.kind}] ◆`) : "")
    return `${model}  ${c.dim(usd(s.totalCost))}  ${c.dim(shortCwd(this.opts.cwd))} > `
  }

  private interrupt(): void {
    if (this.busy) {
      this.busy.abort()
      return
    }
    if (this.rl.line) {
      this.rl.write(null, { ctrl: true, name: "e" })
      this.rl.write(null, { ctrl: true, name: "u" })
      return
    }
    const now = Date.now()
    if (now - this.lastInterrupt < 2000) {
      this.out.write("\n")
      this.rl.close()
      return
    }
    this.lastInterrupt = now
    this.out.write(c.dim("\n(press Ctrl+C again to exit)\n"))
    this.rl.prompt()
  }

  private async readInput(): Promise<string | null> {
    let line = await this.lines.next(this.promptText())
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
    this.print(`${c.bold("rapidcode")} ${this.opts.version ?? ""} ${c.dim("· unofficial terminal companion for Rapid Router")}`)
    this.print(`  model ${c.cyan(s.model.id)} ${c.dim(`[${s.kind}]`)}   cwd ${shortCwd(this.opts.cwd)}`)
    if (s.history.length) this.print(c.dim(`  resumed ${s.history.length} messages · ${usd(s.totalCost)} spent so far`))
    for (const n of this.opts.notes ?? []) this.print(c.yellow("  " + n))
    this.print(c.dim("  /help for commands · /model to switch (history is kept) · Ctrl+C aborts"))
  }

  async loop(): Promise<number> {
    const onSig = () => this.interrupt()
    if (this.opts.processSigint) process.on("SIGINT", onSig)
    try {
      for (;;) {
        const raw = await this.readInput()
        if (raw === null) break
        const text = raw.trim()
        if (!text) continue
        if (text.startsWith("/") && !text.startsWith("//")) {
          if ((await this.command(text)) === "exit") break
          continue
        }
        const msg = text.startsWith("//") ? raw.trimStart().slice(1) : raw
        if (this.session.kind === "chat") await this.chat(msg)
        else await this.media(msg)
      }
    } finally {
      if (this.opts.processSigint) process.off("SIGINT", onSig)
      this.rl.close()
    }
    if (this.session.history.length && this.session.store) this.print(c.dim(`session saved (${usd(this.session.totalCost)}). Continue later with: rapidcode --continue`))
    return 0
  }

  private async command(line: string): Promise<"exit" | void> {
    const { name, args } = parseSlash(line)
    const cmd = findCommand(name)
    if (!cmd) {
      const s = suggest(name, commandNames())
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
    const ctrl = new AbortController()
    this.busy = ctrl
    let stop = spinner("thinking")
    let started = false
    try {
      await ensureFits(
        this.deps(),
        text,
        (note) => {
          stop()
          this.print(c.dim(note))
          stop = spinner("summarising older turns")
        },
        ctrl.signal,
      )
      stop()
      stop = spinner("thinking")
      const outcome = await runChatTurn(this.deps(), text, {
        signal: ctrl.signal,
        onText: (s) => {
          if (!started) {
            stop()
            started = true
          }
          this.out.write(sanitize(s))
        },
      })
      stop()
      if (started) this.out.write("\n")
      if (outcome.aborted) {
        this.print(c.dim(started ? "interrupted; the partial reply is kept in history" : "interrupted; nothing was added to history"))
      } else if (outcome.result) {
        if (!started) this.print(c.dim("(empty reply)"))
        for (const l of this.turnLines(outcome.result)) this.print(l)
      }
    } catch (e) {
      stop()
      if (started) this.out.write("\n")
      if (e instanceof StreamAborted || isAbort(e) || ctrl.signal.aborted) this.print(c.dim("interrupted"))
      else this.print(c.red(explain(e)))
    } finally {
      this.busy = undefined
    }
  }

  private turnLines(r: ChatResult): string[] {
    const u = r.usage
    const parts: string[] = []
    if (u) {
      const cached = u.prompt_tokens_details?.cached_tokens ?? 0
      parts.push(`${num(u.prompt_tokens ?? 0)} in${cached ? ` (${num(cached)} cached)` : ""}`)
      parts.push(`${num(u.completion_tokens ?? 0)} out`)
      if (typeof u.cost === "number") parts.push(usd(u.cost))
      if (typeof u.cost_without_cache === "number" && typeof u.cost === "number" && u.cost_without_cache > u.cost) parts.push(`saved ${usd(u.cost_without_cache - u.cost)}`)
    } else parts.push("usage not reported")
    parts.push(`session ${usd(this.session.totalCost)}`)
    if (r.autoChosen) parts.push(`auto -> ${r.autoChosen}`)
    if (r.provider) parts.push(`via ${r.provider}`)
    const out = ["  " + c.dim(parts.join(" · "))]
    if (r.finish === "length") out.push(c.yellow("  the reply stopped at the output token limit"))
    if (r.transforms?.includes("middle-out")) out.push(c.yellow("  Rapid Router trimmed the middle of the history to fit (middle-out); /compact keeps a summary instead"))
    if (r.warning === "reasoning_consumed_budget") out.push(c.yellow("  the model spent its output budget on reasoning, so the reply may be short or empty"))
    return out
  }

  /** Media prompt: generate, then record a short note in the shared history so chat models know what was made. */
  private async media(text: string): Promise<void> {
    const s = this.session
    const kind = s.kind
    const model = s.model.id
    const m = await import("../modalities/media.js")
    const handlers: Record<string, (cl: Client, model: string, input: string) => Promise<MediaResult>> = {
      image: m.genImage,
      tts: m.genSpeech,
      stt: m.transcribe,
      translate: m.translate,
      video: m.genVideo,
    }
    const fn = handlers[kind]
    if (!fn) return this.print(c.red(`no handler for ${kind} models`))
    if (kind === "video") {
      const ok = await this.ask(c.yellow("Video bills a flat price when the render starts. Continue? [y/N] "))
      if (!/^y(es)?$/i.test(ok?.trim() ?? "")) return this.print(c.dim("cancelled; nothing billed"))
    }
    const r = await this.run("", () => fn(this.client, model, text))
    if (!r) return
    s.addUsage(model, kind, undefined, r.cost)
    const note = [`[${kind} result from ${model}]`, r.files.length ? `saved: ${r.files.join(", ")}` : "", r.text ? `output:\n${r.text.length > 4000 ? r.text.slice(0, 4000) + " [...]" : r.text}` : ""]
      .filter(Boolean)
      .join("\n")
    s.append([{ role: "user", content: `[${kind} request to ${model}] ${text}` }, { role: "assistant", content: note }], model)
    this.print("  " + c.dim(`${kind} · ${usd(r.cost)} · session ${usd(s.totalCost)} · noted in history`))
  }
}
