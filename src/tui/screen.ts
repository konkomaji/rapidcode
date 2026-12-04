import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { box, c, charWidth, frames, glyph, setSpinnerSink, stripAnsi, strWidth, truncWidth, wrapWidth } from "./ui.js"

/** Where the REPL reads lines from: the full interface, or plain readline for pipes and basic terminals. */
/** One option in a dialog. `key` is what choose() returns and the letter that picks it. */
export interface Choice {
  key: string
  label: string
  hint?: string
}

/** A question answered by picking an option: arrows and Enter, a number, the option's letter, or Esc. */
export interface DialogSpec {
  title: string
  /** Lines shown above the options (already sanitised by the caller). */
  lines?: string[]
  choices: Choice[]
  /** Index selected at first. */
  def?: number
  /** Key returned for Esc; the dialog also returns it on Ctrl+C. */
  escKey: string
}

export interface LineSource {
  /** Read one line. `main` marks the chat prompt; anything else is a question (approval, confirmation). */
  next(prompt: string, main?: boolean): Promise<string | null>
  /** Ask with a dialog; resolves to a choice key, or null when input closed. */
  choose(spec: DialogSpec): Promise<string | null>
  cancelPending(): void
  readonly closed: boolean
  hasText(): boolean
  clearText(): void
  close(): void
  reprompt(): void
}

export interface MenuItem {
  name: string
  hint: string
}

export interface ScreenOpts {
  input: NodeJS.ReadStream
  output: NodeJS.WriteStream
  /** The status bar: one line, may be coloured. */
  status: () => string
  /** Slash commands for the menu under the input box. */
  commands: () => MenuItem[]
  onInterrupt: () => void
  busy: () => boolean
  placeholder?: string
  /** Start on a clear window (the interactive app); scrollback above is kept. */
  clearOnStart?: boolean
}

const CSI = "\x1b["
/** Cursor movement and screen control a printed string must not carry; colours (SGR) pass. */
const CONTROL = /\x1b\[[0-9;?]*[A-Za-ln-z]|\x1b[^[]|\r(?!\n)/g

/**
 * Inline full interface. Finished output scrolls into the terminal's normal history; a live region at the
 * bottom holds the line being streamed, an activity line, the input box, the command menu and a status
 * bar. Everything written to stdout or stderr while it runs goes through it, so no printer can tear the
 * box. No alternate screen: scrollback, selection and copy stay native.
 */
export class Screen implements LineSource {
  closed = false
  private buf = ""
  private cur = 0
  private label = ""
  private waiters: ((s: string | null) => void)[] = []
  private queue: string[] = []
  private hist: string[] = []
  private histPos = -1
  private draft = ""
  private menuSel = 0
  private menuHidden = false
  private pending = ""
  private partial = ""
  private activity?: { label: string; started: number }
  private frame = 0
  private ticker?: NodeJS.Timeout
  private cursorRow = 0
  private timer?: NodeJS.Timeout
  private pasting = false
  private origOut?: NodeJS.WriteStream["write"]
  private origErr?: NodeJS.WriteStream["write"]
  private dialog?: { spec: DialogSpec; sel: number; resolve: (k: string | null) => void }
  private readonly onKey = (s: string | undefined, k: readline.Key | undefined) => {
    this.keylog("key", { str: s, name: k?.name, ctrl: k?.ctrl, meta: k?.meta, shift: k?.shift, seq: k?.sequence })
    this.key(s, k)
  }
  private readonly onData = (d: Buffer | string) => this.keylog("data", { hex: Buffer.from(d).toString("hex") })
  /** RAPIDCODE_KEYLOG=1 (or a file path): every raw input chunk and decoded key, for terminal debugging. Records what you type. */
  private readonly keylogFile = (() => {
    const v = process.env.RAPIDCODE_KEYLOG
    if (!v) return undefined
    const home = process.env.RAPIDCODE_HOME || path.join(os.homedir(), ".rapidcode")
    return v === "1" || v.toLowerCase() === "true" ? path.join(home, "keylog.jsonl") : v
  })()
  private keylog(kind: string, data: Record<string, unknown>): void {
    if (!this.keylogFile) return
    try {
      fs.appendFileSync(this.keylogFile, JSON.stringify({ t: Date.now(), kind, ...data }) + "\n")
    } catch {
      /* debugging aid only */
    }
  }
  private readonly onResize = () => this.render()

  constructor(private o: ScreenOpts) {}

  start(): void {
    const { input, output } = this.o
    if (this.keylogFile) {
      input.on("data", this.onData)
      this.keylog("start", {
        platform: process.platform,
        node: process.version,
        term: process.env.TERM ?? null,
        wt: Boolean(process.env.WT_SESSION),
        cols: output.columns,
        rows: output.rows,
      })
    }
    // a lone Esc is reported after 50 ms instead of readline's default 500 ms
    readline.emitKeypressEvents(input, { escapeCodeTimeout: 50 } as unknown as readline.Interface)
    input.setRawMode(true)
    input.on("keypress", this.onKey)
    input.resume()
    output.on("resize", this.onResize)
    this.origOut = output.write.bind(output) as NodeJS.WriteStream["write"]
    const route = (chunk: unknown, enc?: unknown, cb?: unknown) => {
      this.write(typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8"))
      const done = typeof enc === "function" ? enc : cb
      if (typeof done === "function") done()
      return true
    }
    output.write = route as NodeJS.WriteStream["write"]
    if (process.stderr !== (output as unknown)) {
      this.origErr = process.stderr.write.bind(process.stderr) as NodeJS.WriteStream["write"]
      process.stderr.write = route as NodeJS.WriteStream["write"]
    }
    setSpinnerSink((label) => this.startActivity(label))
    this.raw(`${CSI}?2004h`)
    if (this.o.clearOnStart) {
      // push what is on screen into scrollback, then start at the top: the session gets the whole window
      this.raw("\r\n".repeat(Math.max(0, (output.rows || 24) - 1)) + `${CSI}H${CSI}2J`)
      this.cursorRow = 0
    }
    this.render()
  }

  // ---- output ----

  /** Add printed text. Whole lines go to scrollback on the next frame; an unfinished line stays live. */
  write(text: string): void {
    if (this.closed) return void this.origOut?.(text)
    const all = this.partial + text.replace(CONTROL, "")
    const nl = all.lastIndexOf("\n")
    if (nl >= 0) {
      this.pending += all.slice(0, nl + 1)
      this.partial = all.slice(nl + 1)
    } else this.partial = all
    // a very long unfinished line moves to scrollback a few rows at a time
    const width = this.cols()
    if (strWidth(this.partial) > width * 6) {
      const rows = wrapWidth(this.partial, width)
      this.pending += rows.slice(0, -1).join("\n") + "\n"
      this.partial = rows.at(-1) ?? ""
    }
    this.schedule()
  }

  startActivity(label: string): () => void {
    const mine = { label, started: Date.now() }
    this.activity = mine
    this.ticker ??= setInterval(() => {
      this.frame++
      this.render()
    }, 90)
    this.schedule()
    return () => {
      if (this.activity !== mine) return
      this.activity = undefined
      clearInterval(this.ticker)
      this.ticker = undefined
      this.schedule()
    }
  }

  /** Redraw soon (status changed, balance arrived). */
  refresh(): void {
    this.schedule()
  }

  // ---- LineSource ----

  next(prompt: string, main = false): Promise<string | null> {
    this.label = main ? "" : prompt.replace(/\s+$/, "")
    if (this.queue.length) {
      const l = this.queue.shift()!
      this.echo(l)
      return Promise.resolve(l)
    }
    if (this.closed) return Promise.resolve(null)
    this.schedule()
    return new Promise((r) => this.waiters.push(r))
  }

  choose(spec: DialogSpec): Promise<string | null> {
    if (this.closed) return Promise.resolve(null)
    if (this.dialog) this.dialog.resolve(this.dialog.spec.escKey)
    return new Promise((resolve) => {
      this.dialog = { spec, sel: Math.max(0, Math.min(spec.def ?? 0, spec.choices.length - 1)), resolve }
      this.schedule()
    })
  }

  private answer(i: number | "esc"): void {
    const d = this.dialog
    if (!d) return
    this.dialog = undefined
    const ch = i === "esc" ? d.spec.choices.find((x) => x.key === d.spec.escKey) : d.spec.choices[i]
    const key = ch?.key ?? d.spec.escKey
    const yes = key !== d.spec.escKey
    this.pending += `  ${yes ? c.green(glyph.ok) : c.red(glyph.no)} ${c.dim(stripAnsi(d.spec.title))} ${yes ? "" : ""}${ch ? ch.label : "No"}\n`
    this.schedule()
    d.resolve(key)
  }

  private dialogKey(str: string | undefined, k: readline.Key | undefined): void {
    const d = this.dialog!
    const n = d.spec.choices.length
    const name = k?.name
    if (k?.ctrl && name === "c") {
      this.answer("esc")
      return this.o.onInterrupt()
    }
    if (name === "escape") return this.answer("esc")
    if (name === "up" || (k?.ctrl && name === "p") || (name === "tab" && k?.shift)) {
      d.sel = (d.sel - 1 + n) % n
      return this.schedule()
    }
    if (name === "down" || (k?.ctrl && name === "n") || name === "tab") {
      d.sel = (d.sel + 1) % n
      return this.schedule()
    }
    if (name === "return" || name === "enter") return this.answer(d.sel)
    if (str && /^[1-9]$/.test(str) && Number(str) <= n) return this.answer(Number(str) - 1)
    if (str && !k?.ctrl && !k?.meta) {
      const i = d.spec.choices.findIndex((x) => x.key.toLowerCase() === str.toLowerCase())
      if (i >= 0) return this.answer(i)
    }
  }

  cancelPending(): void {
    if (this.dialog) this.answer("esc")
    for (const w of this.waiters.splice(0)) w(null)
    this.label = ""
    this.schedule()
  }

  hasText(): boolean {
    return this.buf.length > 0
  }

  clearText(): void {
    this.setBuf("")
  }

  reprompt(): void {
    this.schedule()
  }

  close(): void {
    if (this.closed) return
    clearTimeout(this.timer)
    clearInterval(this.ticker)
    const { input, output } = this.o
    const tail = this.partial ? this.partial + "\n" : ""
    this.raw(this.clearSeq() + (this.pending + tail).replace(/\r?\n/g, "\r\n") + `${CSI}0m${CSI}?2004l`)
    this.pending = this.partial = ""
    this.closed = true
    if (this.dialog) {
      const d = this.dialog
      this.dialog = undefined
      d.resolve(null)
    }
    if (this.origOut) output.write = this.origOut
    if (this.origErr) process.stderr.write = this.origErr
    setSpinnerSink(undefined)
    input.off("keypress", this.onKey)
    input.off("data", this.onData)
    output.off("resize", this.onResize)
    if (input.isTTY) input.setRawMode(false)
    input.pause()
    for (const w of this.waiters.splice(0)) w(null)
  }

  // ---- input ----

  private key(str: string | undefined, k: readline.Key | undefined): void {
    if (this.closed) return
    const name = k?.name
    if (name === "paste-start") return void (this.pasting = true)
    if (name === "paste-end") {
      this.pasting = false
      return this.schedule()
    }
    if (this.pasting) {
      if (this.dialog) return
      if (name === "return" || name === "enter") return this.insert("\n")
      if (str && !k?.ctrl) return this.insert(str.replace(/\r\n?/g, "\n"))
      return
    }
    if (this.dialog) return this.dialogKey(str, k)
    if (k?.ctrl && name === "c") return this.o.onInterrupt()
    if (name === "escape") {
      if (this.o.busy()) return this.o.onInterrupt()
      if (this.menu().length) this.menuHidden = true
      else this.setBuf("")
      return this.schedule()
    }
    if (k?.ctrl && name === "d") {
      if (!this.buf) return this.close()
      return this.edit(this.buf.slice(0, this.cur) + this.buf.slice(this.next1()), this.cur)
    }
    if (name === "return") return this.submit(k?.meta === true)
    if (name === "enter") return this.insert("\n")
    const menu = this.menu()
    if (name === "tab") {
      if (menu.length) this.setBuf("/" + menu[Math.min(this.menuSel, menu.length - 1)].name + " ")
      return
    }
    if (name === "up" || name === "down") {
      if (menu.length) {
        this.menuSel = (this.menuSel + (name === "up" ? -1 : 1) + menu.length) % menu.length
        return this.schedule()
      }
      return this.history(name === "up" ? 1 : -1)
    }
    const word = k?.ctrl || k?.meta
    switch (name) {
      case "left":
        return this.move(word ? this.wordLeft() : this.prev1())
      case "right":
        return this.move(word ? this.wordRight() : this.next1())
      case "home":
        return this.move(this.lineStart())
      case "end":
        return this.move(this.lineEnd())
      case "backspace":
        if (word) return this.edit(this.buf.slice(0, this.wordLeft()) + this.buf.slice(this.cur), this.wordLeft())
        return this.edit(this.buf.slice(0, this.prev1()) + this.buf.slice(this.cur), this.prev1())
      case "delete":
        return this.edit(this.buf.slice(0, this.cur) + this.buf.slice(this.next1()), this.cur)
    }
    if (k?.ctrl) {
      switch (name) {
        case "a":
          return this.move(this.lineStart())
        case "e":
          return this.move(this.lineEnd())
        case "b":
          return this.move(this.prev1())
        case "f":
          return this.move(this.next1())
        case "u":
          return this.edit(this.buf.slice(this.lineStart()), 0)
        case "k":
          return this.edit(this.buf.slice(0, this.cur) + this.buf.slice(this.lineEnd()), this.cur)
        case "w":
          return this.edit(this.buf.slice(0, this.wordLeft()) + this.buf.slice(this.cur), this.wordLeft())
        case "l":
          this.raw(`${CSI}2J${CSI}H`)
          this.cursorRow = 0
          return this.render()
      }
      return
    }
    if (str && !k?.meta && str >= " ") this.insert(str)
  }

  private submit(newline: boolean): void {
    if (newline) return this.insert("\n")
    // a trailing backslash continues on the next line
    if (this.cur === this.buf.length && this.buf.endsWith("\\")) return this.edit(this.buf.slice(0, -1) + "\n", this.buf.length)
    const menu = this.menu()
    let line = this.buf
    if (menu.length && !line.includes(" ")) {
      const pick = "/" + menu[Math.min(this.menuSel, menu.length - 1)].name
      if (pick !== line) line = pick
    }
    if (line.trim() && this.hist[0] !== line) this.hist.unshift(line)
    if (this.hist.length > 500) this.hist.length = 500
    this.histPos = -1
    this.setBuf("")
    const w = this.waiters.shift()
    if (w) {
      this.echo(line)
      w(line)
    } else this.queue.push(line)
    this.schedule()
  }

  /** Put the submitted line into the transcript, under the question it answers. */
  private echo(line: string): void {
    if (this.label) this.pending += `${this.label} ${line}\n`
    else {
      const lines = line.split("\n")
      this.pending += "\n" + lines.map((l, i) => (i ? "  " : c.dim("› ")) + l).join("\n") + "\n"
    }
    this.label = ""
  }

  private history(dir: 1 | -1): void {
    if (!this.hist.length) return
    if (this.histPos === -1) this.draft = this.buf
    const pos = Math.max(-1, Math.min(this.hist.length - 1, this.histPos + dir))
    if (pos === this.histPos) return
    this.histPos = pos
    const text = pos === -1 ? this.draft : this.hist[pos]
    this.buf = text
    this.cur = text.length
    this.schedule()
  }

  private insert(s: string): void {
    this.edit(this.buf.slice(0, this.cur) + s + this.buf.slice(this.cur), this.cur + s.length)
  }

  private edit(buf: string, cur: number): void {
    this.buf = buf
    this.cur = Math.max(0, Math.min(cur, buf.length))
    this.menuSel = 0
    this.menuHidden = false
    this.schedule()
  }

  private setBuf(s: string): void {
    this.edit(s, s.length)
  }

  private move(cur: number): void {
    this.cur = Math.max(0, Math.min(cur, this.buf.length))
    this.schedule()
  }

  private prev1(): number {
    if (this.cur === 0) return 0
    const lo = this.buf.charCodeAt(this.cur - 1)
    return lo >= 0xdc00 && lo <= 0xdfff && this.cur > 1 ? this.cur - 2 : this.cur - 1
  }

  private next1(): number {
    if (this.cur >= this.buf.length) return this.buf.length
    const hi = this.buf.charCodeAt(this.cur)
    return hi >= 0xd800 && hi <= 0xdbff ? this.cur + 2 : this.cur + 1
  }

  private wordLeft(): number {
    let i = this.cur
    while (i > 0 && /\s/.test(this.buf[i - 1])) i--
    while (i > 0 && !/\s/.test(this.buf[i - 1])) i--
    return i
  }

  private wordRight(): number {
    let i = this.cur
    while (i < this.buf.length && /\s/.test(this.buf[i])) i++
    while (i < this.buf.length && !/\s/.test(this.buf[i])) i++
    return i
  }

  private lineStart(): number {
    return this.buf.lastIndexOf("\n", this.cur - 1) + 1
  }

  private lineEnd(): number {
    const i = this.buf.indexOf("\n", this.cur)
    return i === -1 ? this.buf.length : i
  }

  private menu(): MenuItem[] {
    if (this.menuHidden || this.label || !this.buf.startsWith("/") || /\s/.test(this.buf)) return []
    const q = this.buf.slice(1).toLowerCase()
    return this.o.commands().filter((m) => m.name.startsWith(q))
  }

  // ---- drawing ----

  private cols(): number {
    return Math.max(20, (this.o.output.columns || 80) - 1)
  }

  private schedule(): void {
    if (this.closed || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.render()
    }, 16)
  }

  private raw(s: string): void {
    ;(this.origOut ?? this.o.output.write.bind(this.o.output))(s)
  }

  private clearSeq(): string {
    return (this.cursorRow > 0 ? `${CSI}${this.cursorRow}A` : "") + `\r${CSI}J`
  }

  private render(): void {
    if (this.closed) return
    clearTimeout(this.timer)
    this.timer = undefined
    const width = this.cols()
    const live: string[] = []

    // the line being streamed
    if (this.partial) live.push(...wrapWidth(this.partial, width))

    // activity
    if (this.activity) {
      const secs = Math.floor((Date.now() - this.activity.started) / 1000)
      const f = c.accent(frames[this.frame % frames.length])
      live.push(truncWidth(`${f} ${c.accent(this.activity.label + "…")}${c.dim(` (${secs}s · esc to interrupt)`)}`, width))
    } else if (this.queue.length) {
      live.push(c.dim(truncWidth(`queued: ${this.queue[0].replace(/\s+/g, " ")}${this.queue.length > 1 ? ` (+${this.queue.length - 1})` : ""}`, width)))
    }

    let boxTop = 0
    let crow = 0
    let ccol = 0
    let showCursor = true
    const d = this.dialog
    if (d) {
      // dialog in place of the input box
      showCursor = false
      const body = [...(d.spec.lines ?? [])]
      if (body.length) body.push("")
      d.spec.choices.forEach((ch, i) => {
        const on = i === d.sel
        const text = `${i + 1}. ${ch.label}${ch.hint ? c.dim("  " + ch.hint) : ""}`
        body.push(on ? c.accent(`${glyph.sel} `) + c.bold(text) : "  " + text)
      })
      const bw = Math.min(width, Math.max(40, Math.min(100, width)))
      boxTop = live.length
      live.push(...box(body, bw, { title: d.spec.title, colour: c.accent }))
      live.push(truncWidth(c.dim(`  ↑↓ select · enter confirm · 1-${d.spec.choices.length} pick · esc ${d.spec.choices.find((x) => x.key === d.spec.escKey)?.label.toLowerCase() ?? "cancel"}`), width))
    } else {
      // input box
      if (this.label) live.push(...wrapWidth(c.yellow(this.label.trim()), width))
      const inner = width - 6
      const ir = this.inputRows(inner)
      crow = ir.crow
      ccol = ir.ccol
      const border = this.o.busy() ? c.dim : (s: string) => c.dim(s)
      live.push(border(glyph.tl + glyph.h.repeat(width - 2) + glyph.tr))
      boxTop = live.length
      ir.rows.forEach((r, i) => {
        const lead = i === 0 ? c.accent(glyph.sel) + " " : "  "
        live.push(border(glyph.v) + " " + lead + r + " ".repeat(Math.max(0, inner - strWidth(r))) + " " + border(glyph.v))
      })
      if (!this.buf && !this.label && this.o.placeholder && !this.o.busy()) {
        const ph = truncWidth(this.o.placeholder, inner)
        live[boxTop] = border(glyph.v) + " " + c.accent(glyph.sel) + " " + c.dim(ph) + " ".repeat(Math.max(0, inner - strWidth(ph))) + " " + border(glyph.v)
      }
      live.push(border(glyph.bl + glyph.h.repeat(width - 2) + glyph.br))
    }

    // command menu
    const menu = d ? [] : this.menu()
    if (menu.length) {
      const sel = Math.min(this.menuSel, menu.length - 1)
      const start = Math.max(0, Math.min(sel - 3, menu.length - 7))
      const pad = Math.min(18, Math.max(...menu.map((m) => m.name.length)) + 2)
      for (let i = start; i < Math.min(menu.length, start + 7); i++) {
        const m = menu[i]
        const name = ("/" + m.name).padEnd(pad)
        live.push(truncWidth(i === sel ? `${c.accent("› " + name)} ${m.hint}` : `  ${name} ${c.dim(m.hint)}`, width))
      }
    }

    // hint line and status bar
    if (!d) {
      const hint = menu.length
        ? "↑↓ select · tab complete · enter run · esc close"
        : this.o.busy()
          ? "esc to interrupt · type ahead to queue a message"
          : this.label
            ? "enter answer · esc clear"
            : "enter send · alt+enter new line · / commands · ↑ history · esc clear · ctrl+c twice exit"
      live.push(truncWidth(c.dim("  " + hint), width))
    }
    live.push(truncWidth("  " + this.o.status(), width))

    // keep the region on screen: drop the oldest streamed rows first
    const maxRows = Math.max(6, (this.o.output.rows || 24) - 1)
    let cursorLine = d ? live.length - 1 : boxTop + crow
    if (live.length > maxRows) {
      const cut = live.length - maxRows
      live.splice(0, cut)
      cursorLine = Math.max(0, cursorLine - cut)
    }

    // CR LF: some terminals do not return the carriage on a bare LF in raw mode
    let s = `${CSI}?25l` + this.clearSeq() + (this.pending + `${CSI}0m` + live.join("\n")).replace(/\r?\n/g, "\r\n")
    this.pending = ""
    const up = live.length - 1 - cursorLine
    if (up > 0) s += `${CSI}${up}A`
    s += "\r" + (d ? "" : `${CSI}${4 + ccol}C`) + (showCursor ? `${CSI}?25h` : "")
    this.cursorRow = cursorLine
    this.raw(s)
  }

  /** The input split into rows of `avail` columns, with the cursor's row and column. */
  private inputRows(avail: number): { rows: string[]; crow: number; ccol: number } {
    const rows: string[] = []
    let crow = 0
    let ccol = 0
    let off = 0
    for (const line of this.buf.split("\n")) {
      let row = ""
      let w = 0
      let idx = off
      for (const ch of line) {
        const cw = charWidth(ch)
        if (w + cw > avail && w > 0) {
          rows.push(row)
          row = ""
          w = 0
        }
        if (idx === this.cur) {
          crow = rows.length
          ccol = w
        }
        row += ch
        w += cw
        idx += ch.length
      }
      if (idx === this.cur) {
        if (w >= avail) {
          rows.push(row)
          row = ""
          w = 0
        }
        crow = rows.length
        ccol = w
      }
      rows.push(row)
      off = idx + 1
    }
    return { rows, crow, ccol }
  }
}
