import fs from "node:fs"
import path from "node:path"
import { spawn } from "node:child_process"
import { Client } from "../core/api.js"
import { ApiError, isAbort } from "../core/errors.js"
import { c, usd } from "../tui/ui.js"

/** Output folder, relative to the working directory. */
export const OUT = "rapidcode-output"

export type MediaKind = "image" | "tts" | "stt" | "translate" | "video" | "voice"

/** One-shot slash command name for each kind. */
export const ONE_SHOT: Record<MediaKind, string> = { image: "image", tts: "say", stt: "transcribe", translate: "translate", video: "video", voice: "voice" }

export interface MediaOpts {
  /** Leading --flags of the input (see splitFlags). */
  flags?: Record<string, string | true>
  signal?: AbortSignal
  /** Working directory; outputs go to <cwd>/rapidcode-output. */
  cwd?: string
  /** Open saved files with the OS viewer (default: on unless RAPIDCODE_NO_OPEN is set). */
  open?: boolean
  print?: (s: string) => void
  /** Poll interval and give-up time for video renders. */
  pollMs?: number
  pollTimeoutMs?: number
}

/** What a media request produced; the REPL records it in the shared session history. */
export interface MediaResult {
  cost: number
  files: string[]
  text?: string
  /** Extra lines for the history note (video id, stage costs). */
  note?: string
}

/** A failure after something was already billed; carries what was spent. */
export class BilledError extends Error {
  constructor(
    message: string,
    public cost: number,
  ) {
    super(message)
    this.name = "BilledError"
  }
}

export class MediaUsageError extends Error {}

// ---------- opening files ----------

function detach(target: string): void {
  if (process.platform === "win32") spawn("cmd", ["/c", "start", '""', target], { detached: true, stdio: "ignore" }).unref()
  else spawn(process.platform === "darwin" ? "open" : "xdg-open", [target], { detached: true, stdio: "ignore" }).unref()
}

export function openFile(p: string): void {
  if (process.env.RAPIDCODE_NO_OPEN) return
  try {
    detach(path.resolve(p))
  } catch {
    /* viewer is a convenience only */
  }
}

export function openUrl(u: string): void {
  if (process.env.RAPIDCODE_NO_OPEN) return
  try {
    detach(u)
  } catch {
    /* ignore */
  }
}

// ---------- input flags ----------

/**
 * Split leading `--flag value` / `--flag=value` / bare boolean flags from the rest of a line.
 * Only flags before the first non-flag word count, so a prompt may contain "--" freely.
 * Values may be quoted ("my file.wav"). `--` ends the flags.
 */
export function splitFlags(line: string, bools: string[] = []): { flags: Record<string, string | true>; rest: string } {
  const flags: Record<string, string | true> = {}
  let s = line.replace(/^\s+/, "")
  const word = (): string | undefined => {
    const m = s.match(/^"([^"]*)"|^'([^']*)'|^(\S+)/)
    if (!m) return undefined
    s = s.slice(m[0].length).replace(/^\s+/, "")
    return m[1] ?? m[2] ?? m[3]
  }
  while (s.startsWith("--")) {
    if (/^--(\s|$)/.test(s)) {
      s = s.slice(2).replace(/^\s+/, "")
      break
    }
    const tok = word()!
    const eq = tok.indexOf("=")
    const name = tok.slice(2, eq > 0 ? eq : undefined)
    if (eq > 0) flags[name] = tok.slice(eq + 1)
    else if (bools.includes(name)) flags[name] = true
    else {
      const v = word()
      if (v === undefined) throw new MediaUsageError(`--${name} needs a value`)
      flags[name] = v
    }
  }
  return { flags, rest: s.trim() }
}

const ALLOWED_FLAGS: Record<MediaKind, string[]> = {
  image: ["model", "edit", "mask", "size", "n"],
  tts: ["model", "voice", "lang"],
  stt: ["model", "lang"],
  translate: ["model", "to", "from"],
  video: ["model", "resume"],
  voice: ["model", "stt", "tts", "voice", "lang", "system", "format"],
}

export function checkFlags(kind: MediaKind, flags: Record<string, string | true>): void {
  for (const k of Object.keys(flags)) if (!ALLOWED_FLAGS[kind].includes(k)) throw new MediaUsageError(`unknown option --${k} for /${ONE_SHOT[kind]} (allowed: ${ALLOWED_FLAGS[kind].map((f) => "--" + f).join(", ")})`)
  for (const [k, v] of Object.entries(flags)) if (v === true || v === "") throw new MediaUsageError(`--${k} needs a value`)
}

// ---------- files ----------

export interface Sniffed {
  ext: string
  type: "image" | "audio" | "video"
  mime: string
}

/** File type from magic bytes. The server's name or content type is never trusted for the extension. */
export function sniff(b: Buffer): Sniffed | undefined {
  const at = (o: number, s: string) => b.length >= o + s.length && b.subarray(o, o + s.length).toString("latin1") === s
  if (b.length >= 8 && b[0] === 0x89 && at(1, "PNG")) return { ext: "png", type: "image", mime: "image/png" }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", type: "image", mime: "image/jpeg" }
  if (at(0, "RIFF") && at(8, "WEBP")) return { ext: "webp", type: "image", mime: "image/webp" }
  if (at(0, "GIF87a") || at(0, "GIF89a")) return { ext: "gif", type: "image", mime: "image/gif" }
  if (at(0, "RIFF") && at(8, "WAVE")) return { ext: "wav", type: "audio", mime: "audio/wav" }
  if (at(0, "ID3")) return { ext: "mp3", type: "audio", mime: "audio/mpeg" }
  if (at(0, "OggS")) return { ext: "ogg", type: "audio", mime: "audio/ogg" }
  if (at(0, "fLaC")) return { ext: "flac", type: "audio", mime: "audio/flac" }
  if (at(4, "ftyp")) {
    const brand = b.subarray(8, 12).toString("latin1")
    if (/^M4A|^M4B/.test(brand)) return { ext: "m4a", type: "audio", mime: "audio/mp4" }
    if (brand === "qt  ") return { ext: "mov", type: "video", mime: "video/quicktime" }
    return { ext: "mp4", type: "video", mime: "video/mp4" }
  }
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { ext: "webm", type: "video", mime: "video/webm" }
  if (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0) {
    // MPEG frame sync: layer bits 00 mean AAC in ADTS, anything else is MPEG audio (mp3)
    return (b[1] & 0x06) === 0 ? { ext: "aac", type: "audio", mime: "audio/aac" } : { ext: "mp3", type: "audio", mime: "audio/mpeg" }
  }
  return undefined
}

const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i

/** A file name safe on every OS: no separators, control or reserved characters, no reserved device names, at most 80 chars. */
export function safeName(s: string): string {
  let n = s
    .normalize("NFKC")
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[.\-]+|[.\-\s]+$/g, "")
    .slice(0, 80)
    .replace(/[.\-\s]+$/, "")
  if (!n || WIN_RESERVED.test(n.split(".")[0])) n = "file" + (n ? "-" + n : "")
  return n
}

/** Write bytes to <cwd>/rapidcode-output/<kind>-<time>[-n].<ext>, never overwriting, never outside that folder. */
export function saveOutput(kind: string, b: Buffer, opts: { cwd?: string; ext?: string; now?: Date } = {}): string {
  const dir = path.resolve(opts.cwd ?? process.cwd(), OUT)
  fs.mkdirSync(dir, { recursive: true })
  const ext = safeName(opts.ext ?? sniff(b)?.ext ?? "bin").toLowerCase()
  const stem = safeName(`${kind}-${(opts.now ?? new Date()).toISOString().replace(/[:.]/g, "-")}`)
  for (let i = 0; ; i++) {
    const p = path.join(dir, `${stem}${i ? "-" + i : ""}.${ext}`)
    if (path.dirname(p) !== dir) throw new Error("refusing to write outside " + dir)
    try {
      fs.writeFileSync(p, b, { flag: "wx" })
      return p
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e
    }
  }
}

const unquote = (p: string) => p.trim().replace(/^["']|["']$/g, "")

/** Read a local media file, check it exists, its size and its type by magic bytes. */
export function readMedia(file: string, want: "image" | "audio", maxBytes: number, cwd = process.cwd()): { buf: Buffer; sniffed?: Sniffed; path: string } {
  const p = path.resolve(cwd, unquote(file))
  let st: fs.Stats
  try {
    st = fs.statSync(p)
  } catch {
    throw new MediaUsageError(`file not found: ${unquote(file)}`)
  }
  if (!st.isFile()) throw new MediaUsageError(`not a file: ${unquote(file)}`)
  if (st.size > maxBytes) throw new MediaUsageError(`${unquote(file)} is ${mb(st.size)}; the limit is ${mb(maxBytes)}`)
  const buf = fs.readFileSync(p)
  const sniffed = sniff(buf)
  if (want === "image" && (!sniffed || !["png", "jpg", "webp"].includes(sniffed.ext))) throw new MediaUsageError(`${unquote(file)} is not a PNG, JPEG or WEBP image`)
  return { buf, sniffed, path: p }
}

const mb = (n: number) => (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + " MB"

export const DOWNLOAD_LIMITS = { video: 500 * 1024 * 1024, other: 50 * 1024 * 1024 }
const OK_TYPES = /^(image|audio|video)\/|^application\/octet-stream|^binary\/octet-stream/i

/** https only (http for localhost), with a size cap and a content-type allow-list; streams so an oversized body is cut off. */
export async function download(url: string, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    throw new Error(`the result link is not a valid URL: ${String(url).slice(0, 120)}`)
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]"
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) throw new Error(`refusing to download over ${u.protocol.replace(":", "")}: ${u.origin}`)
  let res: Response
  try {
    res = await fetch(u, { signal, redirect: "follow" })
  } catch (e) {
    if (isAbort(e) || signal?.aborted) throw e
    throw new Error(`download failed: ${(e as Error).message}`)
  }
  if (res.url && new URL(res.url).protocol !== "https:" && !local) throw new Error("download redirected away from https")
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`)
  const type = res.headers.get("content-type") ?? ""
  if (type && !OK_TYPES.test(type)) {
    await res.body?.cancel().catch(() => {})
    throw new Error(`download refused: content type ${type.split(";")[0]} is not media`)
  }
  const len = Number(res.headers.get("content-length"))
  if (len > maxBytes) {
    await res.body?.cancel().catch(() => {})
    throw new Error(`download refused: ${mb(len)} is over the ${mb(maxBytes)} limit`)
  }
  const chunks: Buffer[] = []
  let total = 0
  const reader = res.body!.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      throw new Error(`download stopped: over the ${mb(maxBytes)} limit`)
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks)
}

// ---------- shared ----------

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(signal!.reason)
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })

function ctx(o: MediaOpts) {
  const print = o.print ?? ((s: string) => console.log(s))
  const open = o.open ?? !process.env.RAPIDCODE_NO_OPEN
  const flags = o.flags ?? {}
  const str = (k: string) => (typeof flags[k] === "string" ? (flags[k] as string) : undefined)
  return { print, open, flags, str, cwd: o.cwd ?? process.cwd(), signal: o.signal }
}

function keep(kind: string, buf: Buffer, x: ReturnType<typeof ctx>, want: Sniffed["type"], fallbackExt?: string): string {
  const s = sniff(buf)
  if (s && s.type !== want && !(want === "video" && s.ext === "mp4")) throw new Error(`the ${kind} result is a ${s.type} file (${s.ext}), not ${want}`)
  if (!s && !fallbackExt) throw new Error(`the ${kind} result is not a recognised ${want} file`)
  const p = saveOutput(kind, buf, { cwd: x.cwd, ext: s?.ext ?? fallbackExt })
  x.print(c.green("  saved ") + path.relative(x.cwd, p))
  if (x.open) openFile(p)
  return p
}

const billed = (n: unknown) => (typeof n === "number" ? c.dim(`  billed ${usd(n)}`) : c.dim("  cost not reported"))
const num = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : 0)

// ---------- handlers ----------

/** /images/generations, or /images/edits with --edit <file|https url> [--mask <file>]. */
export async function genImage(cl: Client, model: string, input: string, o: MediaOpts = {}): Promise<MediaResult> {
  const x = ctx(o)
  const edit = x.str("edit")
  let d: any
  if (edit) {
    const image = /^https:\/\//i.test(edit) ? edit : dataUrl(readMedia(edit, "image", 8 * 1024 * 1024, x.cwd))
    const body: Record<string, unknown> = { model, image }
    if (input) body.prompt = input
    const mask = x.str("mask")
    if (mask) body.mask = dataUrl(readMedia(mask, "image", 8 * 1024 * 1024, x.cwd))
    if (x.str("size")) body.size = x.str("size")
    d = await cl.data("/images/edits", body, "POST", x.signal)
  } else {
    if (!input) throw new MediaUsageError("say what to draw, for example: /image a hornbill on a tea branch")
    const body: Record<string, unknown> = { model, prompt: input }
    const n = x.str("n") === undefined ? 1 : Number(x.str("n"))
    if (!Number.isInteger(n) || n < 1 || n > 4) throw new MediaUsageError("--n must be 1 to 4")
    body.n = n
    if (x.str("size")) body.size = x.str("size")
    d = await cl.data("/images/generations", body, "POST", x.signal)
  }
  const items: any[] = d?.data ?? []
  if (!items.length) throw new BilledError("no image returned", num(d?.cost))
  const files: string[] = []
  for (const it of items) {
    const buf = it.b64_json ? Buffer.from(it.b64_json, "base64") : await download(it.url, DOWNLOAD_LIMITS.other, x.signal)
    files.push(keep("image", buf, x, "image"))
  }
  x.print(billed(d?.cost))
  return { cost: num(d?.cost), files }
}

function dataUrl(f: { buf: Buffer; sniffed?: Sniffed }): string {
  return `data:${f.sniffed!.mime};base64,${f.buf.toString("base64")}`
}

/** /audio/speech with --voice and --lang; Sarvam models default to hi-IN. */
export async function genSpeech(cl: Client, model: string, input: string, o: MediaOpts = {}): Promise<MediaResult> {
  const x = ctx(o)
  if (!input) throw new MediaUsageError("give the text to speak, for example: /say Namaste, welcome")
  const body: Record<string, unknown> = { model, input }
  if (x.str("voice")) body.voice = x.str("voice")
  const lang = x.str("lang") ?? (model.startsWith("sarvam/") ? "hi-IN" : undefined)
  if (lang) body.language = lang
  if (input.length > 500) x.print(c.dim(`  ${input.length.toLocaleString("en-US")} characters (speech is billed per character)`))
  const d = await cl.data("/audio/speech", body, "POST", x.signal)
  if (!d?.audio) throw new BilledError("no audio returned", num(d?.cost))
  const p = keep("speech", Buffer.from(d.audio, "base64"), x, "audio", d.format === "wav" || d.format === "mp3" ? d.format : undefined)
  x.print(billed(d.cost))
  return { cost: num(d.cost), files: [p] }
}

export const STT_WARN_BYTES = 15 * 1024 * 1024

/** /audio/transcriptions: the input is an audio file path. */
export async function transcribe(cl: Client, model: string, input: string, o: MediaOpts = {}): Promise<MediaResult> {
  const x = ctx(o)
  if (!input) throw new MediaUsageError("give an audio file, for example: /transcribe meeting.mp3")
  const f = readMedia(input, "audio", 100 * 1024 * 1024, x.cwd)
  if (!f.sniffed || f.sniffed.type !== "audio") throw new MediaUsageError(`${unquote(input)} is not an audio file (wav or mp3)`)
  if (!["wav", "mp3"].includes(f.sniffed.ext)) x.print(c.yellow(`  ${f.sniffed.ext} audio may be refused; wav and mp3 always work`))
  if (f.buf.length > STT_WARN_BYTES) x.print(c.yellow(`  ${mb(f.buf.length)} is large; many providers refuse audio over ${mb(STT_WARN_BYTES)}`))
  const body: Record<string, unknown> = { model, audio_b64: f.buf.toString("base64") }
  if (x.str("lang")) body.language = x.str("lang")
  const d = await cl.data("/audio/transcriptions", body, "POST", x.signal)
  const text = typeof d?.text === "string" ? d.text : ""
  x.print(text || c.dim("(no speech found)"))
  const extra = [d?.language_code ? `language ${d.language_code}` : "", typeof d?.billed_minutes === "number" ? `${d.billed_minutes} billed min` : ""].filter(Boolean).join(", ")
  x.print(billed(d?.cost) + (extra ? c.dim(` (${extra})`) : ""))
  return { cost: num(d?.cost), files: [], text }
}

const LANG = /^[a-z]{2,3}-[A-Z]{2}$/

/** /translate: target from --to or a leading "hi-IN" word (default hi-IN); source auto unless --from. Always sarvam/mayura. */
export async function translate(cl: Client, _model: string, input: string, o: MediaOpts = {}): Promise<MediaResult> {
  const x = ctx(o)
  const m = input.match(/^([a-z]{2,3}-[A-Z]{2})\s+([\s\S]*)$/)
  const target = x.str("to") ?? (m ? m[1] : "hi-IN")
  const text = x.str("to") ? input : m ? m[2] : input
  if (!LANG.test(target)) throw new MediaUsageError(`--to must be a language code like hi-IN or ta-IN`)
  if (x.str("from") && !LANG.test(x.str("from")!)) throw new MediaUsageError(`--from must be a language code like en-IN`)
  if (!text.trim()) throw new MediaUsageError("give the text to translate, for example: /translate ta-IN Good morning")
  const body: Record<string, unknown> = { input: text, target_language_code: target }
  if (x.str("from")) body.source_language_code = x.str("from")
  const d = await cl.data("/translate", body, "POST", x.signal)
  x.print(c.dim(`  ${d?.source_language_code ?? x.str("from") ?? "auto"} -> ${target}`))
  const out = typeof d?.translated_text === "string" ? d.translated_text : ""
  x.print(out)
  x.print(billed(d?.cost))
  return { cost: num(d?.cost), files: [], text: out }
}

/**
 * /videos/generations then poll /videos/generations/status (free) until done.
 * Billed flat when the render starts. --resume <id> skips the start and keeps polling.
 * On timeout or Ctrl+C the render keeps going server-side and the id is printed for --resume.
 */
export async function genVideo(cl: Client, model: string, input: string, o: MediaOpts = {}): Promise<MediaResult> {
  const x = ctx(o)
  const resume = x.str("resume")
  let d: any
  let spent = 0
  if (resume) {
    d = { id: resume, status: "processing" }
    x.print(c.dim(`  resuming ${resume} (polling is not billed)`))
  } else {
    if (!input) throw new MediaUsageError("describe the video, for example: /video a kite over Jaipur at dusk")
    d = await cl.data("/videos/generations", { model, prompt: input }, "POST", x.signal)
    spent = num(d?.cost)
    x.print(c.dim(`  render started, id ${d?.id ?? "?"}, billed ${typeof d?.cost === "number" ? usd(d.cost) : "(cost not reported)"}`))
  }
  const hint = () => `/video --resume ${d?.id}`
  const interval = o.pollMs ?? 5000
  const deadline = Date.now() + (o.pollTimeoutMs ?? 15 * 60_000)
  let lastProgress = ""
  const has = (v: any) => Boolean(v?.video || v?.video_b64)
  const over = (v: any) => v?.status === "failed" || v?.status === "expired"
  try {
    for (let polls = 0; !has(d) && !over(d); polls++) {
      if (polls > 0 && d?.status === "done") break
      if (!d?.id) throw new Error("the video start returned no id")
      if (Date.now() > deadline) throw new BilledError(`still rendering after ${Math.round((o.pollTimeoutMs ?? 15 * 60_000) / 60_000)} min; the render continues. Fetch it later with ${hint()}`, spent)
      if (polls > 0 || !resume) await sleep(interval, x.signal)
      const s = await cl.data("/videos/generations/status", { id: d.id }, "POST", x.signal)
      d = { ...d, ...s }
      const pct = typeof s?.progress === "number" ? `${Math.round(s.progress <= 1 ? s.progress * 100 : s.progress)}%` : ""
      if (pct && pct !== lastProgress) x.print(c.dim(`  ${pct}`))
      lastProgress = pct || lastProgress
    }
  } catch (e) {
    if (e instanceof BilledError) throw e
    if (isAbort(e) || x.signal?.aborted) throw new BilledError(`stopped waiting; the render continues. Fetch it later with ${hint()}`, spent)
    if (spent) throw new BilledError(`${(e as Error).message}; the start was billed. Try ${hint()}`, spent)
    throw e
  }
  if (d?.status === "failed" || d?.status === "expired") throw new BilledError(`video ${d.status}${d.message ? ": " + d.message : ""}${spent ? " (the start was billed)" : ""}`, spent)
  const url = typeof d?.video === "string" ? d.video : d?.video?.url ?? d?.video?.uri
  const buf = d?.video_b64 ? Buffer.from(d.video_b64, "base64") : url ? await download(url, DOWNLOAD_LIMITS.video, x.signal) : undefined
  if (!buf) throw new BilledError(`the render finished without a video; try ${hint()}`, spent)
  const p = keep("video", buf, x, "video", d?.format === "mp4" ? "mp4" : undefined)
  return { cost: spent, files: [p], note: `video id ${d.id}` }
}

/** /voice/chat: audio file in, transcript + reply text + spoken reply out. --model is the chat model (server default when absent). */
export async function voiceChat(cl: Client, model: string, input: string, o: MediaOpts = {}): Promise<MediaResult> {
  const x = ctx(o)
  if (!input) throw new MediaUsageError("give an audio file with your question, for example: /voice question.wav")
  const f = readMedia(input, "audio", 15 * 1024 * 1024, x.cwd)
  if (!f.sniffed || f.sniffed.type !== "audio") throw new MediaUsageError(`${unquote(input)} is not an audio file`)
  const body: Record<string, unknown> = { audio_b64: f.buf.toString("base64"), mime_type: f.sniffed.mime }
  if (model) body.model = model
  for (const [flag, field] of [["stt", "stt_model"], ["tts", "tts_model"], ["voice", "voice"], ["lang", "language"], ["system", "system"], ["format", "response_format"]] as const)
    if (x.str(flag)) body[field] = x.str(flag)
  let d: any
  try {
    d = await cl.data("/voice/chat", body, "POST", x.signal)
  } catch (e) {
    const stages: unknown = e instanceof ApiError ? (e.details as any)?.billed_stages : undefined
    if (Array.isArray(stages) && stages.length) throw new BilledError(`${(e as Error).message} (already billed: ${stages.join(", ")}; see /logs)`, 0)
    throw e
  }
  const u = d?.usage ?? {}
  x.print(c.dim("  you said: ") + (d?.transcript ?? ""))
  x.print(d?.reply_text ?? "")
  const files: string[] = []
  if (d?.audio_b64) files.push(keep("voice", Buffer.from(d.audio_b64, "base64"), x, "audio"))
  const stages = [["stt", u.stt_cost_usd], ["chat", u.chat_cost_usd], ["tts", u.tts_cost_usd]]
    .filter(([, v]) => typeof v === "number")
    .map(([k, v]) => `${k} ${usd(v as number)}`)
  const total = typeof u.cost_usd_total === "number" ? u.cost_usd_total : stages.length ? num(u.stt_cost_usd) + num(u.chat_cost_usd) + num(u.tts_cost_usd) : undefined
  x.print(billed(total) + (stages.length ? c.dim(` (${stages.join(" · ")})`) : ""))
  const models = d?.models ? `models ${[d.models.stt, d.models.chat, d.models.tts].filter(Boolean).join(" -> ")}` : ""
  return { cost: num(total), files, text: `you said: ${d?.transcript ?? ""}\nreply: ${d?.reply_text ?? ""}`, note: models }
}

export const HANDLERS: Record<MediaKind, (cl: Client, model: string, input: string, o?: MediaOpts) => Promise<MediaResult>> = {
  image: genImage,
  tts: genSpeech,
  stt: transcribe,
  translate,
  video: genVideo,
  voice: voiceChat,
}
