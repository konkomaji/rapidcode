import os from "node:os"

const on = process.stdout.isTTY && !process.env.NO_COLOR
const w = (a: number, b: number) => (s: string) => (on ? `\x1b[${a}m${s}\x1b[${b}m` : s)
export const c = {
  bold: w(1, 22),
  dim: w(2, 22),
  red: w(31, 39),
  green: w(32, 39),
  yellow: w(33, 39),
  cyan: w(36, 39),
  magenta: w(35, 39),
}

/**
 * The legacy Windows console (cmd, PowerShell outside Windows Terminal) uses fonts such as Consolas or raster
 * fonts that lack rounded corners and braille; there we draw with characters every console font has.
 */
export const legacyConsole =
  process.platform === "win32" && !process.env.WT_SESSION && !process.env.TERM_PROGRAM && !process.env.ConEmuANSI && !/xterm|vt100/i.test(process.env.TERM ?? "")

export const glyph = legacyConsole
  ? { tl: "┌", tr: "┐", bl: "└", br: "┘", h: "─", v: "│", sel: ">", ok: "√", no: "x", dot: "*" }
  : { tl: "╭", tr: "╮", bl: "╰", br: "╯", h: "─", v: "│", sel: "›", ok: "✓", no: "✗", dot: "●" }

export const frames = legacyConsole ? ["|", "/", "-", "\\"] : ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]

/** A box around lines (which may hold colour codes), `width` columns wide including the border. */
export function box(lines: string[], width: number, opts: { title?: string; colour?: (s: string) => string } = {}): string[] {
  const col = opts.colour ?? ((s: string) => s)
  const inner = Math.max(4, width - 4)
  const title = opts.title ? ` ${truncWidth(opts.title, inner - 2)} ` : ""
  const top = col(glyph.tl + glyph.h) + (title ? c.bold(title) : "") + col(glyph.h.repeat(Math.max(0, width - 3 - strWidth(title))) + glyph.tr)
  const out = [top]
  for (const l of lines) {
    for (const row of l === "" ? [""] : wrapWidth(l, inner)) {
      const pad = Math.max(0, inner - strWidth(stripAnsi(row)))
      out.push(col(glyph.v) + " " + row + " ".repeat(pad) + " " + col(glyph.v))
    }
  }
  out.push(col(glyph.bl + glyph.h.repeat(width - 2) + glyph.br))
  return out
}
let sink: ((label: string) => () => void) | undefined
/** Route spinners into the full interface (its activity line) instead of stderr. */
export function setSpinnerSink(f: ((label: string) => () => void) | undefined): void {
  sink = f
}
export function spinner(label: string): () => void {
  if (sink) return sink(label)
  if (!process.stderr.isTTY) return () => {}
  let i = 0
  const t = setInterval(() => process.stderr.write(`\r${c.dim(frames[i++ % frames.length] + " " + label)}`), 90)
  return () => {
    clearInterval(t)
    process.stderr.write("\r\x1b[2K")
  }
}

export function trunc(s: string, n: number): string {
  const one = s.replace(/\s+/g, " ").trim()
  return one.length > n ? one.slice(0, n - 1) + "…" : one
}

export const usd = (n: number) => "$" + (n < 0.01 ? n.toFixed(5) : n.toFixed(4))

export const num = (n: number) => Math.round(n).toLocaleString("en-US")

/**
 * Strip terminal control characters from model output so a reply cannot move the cursor, change the title
 * or hide text. Newline, carriage return and tab survive. Safe on split chunks: removing ESC alone
 * neutralises any sequence.
 */
/** Bidirectional overrides and isolates: they can make text display in a different order than it runs. */
const BIDI = /[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g

/** Untrusted text for the terminal: control characters (escape sequences) and bidi controls removed. */
export function sanitize(s: string): string {
  return s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "").replace(BIDI, "")
}

/**
 * Untrusted text that must show as one honest line, such as the command in an approval prompt:
 * line breaks and carriage returns become a visible ⏎ so nothing can hide behind them, bidi controls show as [U+XXXX].
 */
export function oneLine(s: string): string {
  return s
    .replace(/\r\n|[\r\n\v\f\x85\u2028\u2029]/g, " ⏎ ")
    .replace(BIDI, (ch) => `[U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}]`)
    .replace(/\t/g, " ")
    .replace(/[\x00-\x08\x0e-\x1f\x7f-\x9f]/g, "")
}

export function shortCwd(cwd: string, homeDir = os.homedir()): string {
  if (homeDir && cwd.toLowerCase().startsWith(homeDir.toLowerCase())) return "~" + cwd.slice(homeDir.length).replace(/\\/g, "/")
  return cwd
}

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g
export const stripAnsi = (s: string) => s.replace(ANSI, "")

/** Terminal columns one character takes: 0 for combining marks and format characters, 2 for wide CJK and emoji. */
export function charWidth(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0
  if (/^[\p{Mn}\p{Me}\p{Cf}]$/u.test(ch)) return 0
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  )
    return 2
  return 1
}

/** Visible width of a string, ignoring colour codes. */
export function strWidth(s: string): number {
  let w = 0
  for (const ch of stripAnsi(s)) w += charWidth(ch)
  return w
}

/** Cut a (possibly coloured) string to at most `max` columns; colour codes are kept. */
export function truncWidth(s: string, max: number, ellipsis = "…"): string {
  if (strWidth(s) <= max) return s
  let out = ""
  let w = 0
  const limit = max - strWidth(ellipsis)
  for (const part of s.split(/(\x1b\[[0-9;?]*[A-Za-z])/)) {
    if (part.startsWith("\x1b[")) {
      out += part
      continue
    }
    for (const ch of part) {
      const cw = charWidth(ch)
      if (w + cw > limit) return out + ellipsis + "\x1b[0m"
      out += ch
      w += cw
    }
  }
  return out
}

/** Split a string into rows of at most `width` columns (colour codes do not count). */
export function wrapWidth(s: string, width: number): string[] {
  const rows: string[] = []
  let row = ""
  let w = 0
  for (const part of s.split(/(\x1b\[[0-9;?]*[A-Za-z])/)) {
    if (part.startsWith("\x1b[")) {
      row += part
      continue
    }
    for (const ch of part) {
      const cw = charWidth(ch)
      if (w + cw > width && w > 0) {
        rows.push(row)
        row = ""
        w = 0
      }
      row += ch
      w += cw
    }
  }
  rows.push(row)
  return rows
}

