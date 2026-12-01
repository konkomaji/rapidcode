import fs from "node:fs"
import path from "node:path"
import { spawn } from "node:child_process"
import { Client } from "../core/api.js"
import { c, spinner, usd } from "../tui/ui.js"

const OUT = "rapidcode-output"
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function openFile(p: string): void {
  if (process.env.RAPIDCODE_NO_OPEN) return
  try {
    const abs = path.resolve(p)
    if (process.platform === "win32") spawn("cmd", ["/c", "start", '""', abs], { detached: true, stdio: "ignore" }).unref()
    else spawn(process.platform === "darwin" ? "open" : "xdg-open", [abs], { detached: true, stdio: "ignore" }).unref()
  } catch {
    /* viewer is a convenience only */
  }
}

export function openUrl(u: string): void {
  if (process.env.RAPIDCODE_NO_OPEN) return
  try {
    if (process.platform === "win32") spawn("cmd", ["/c", "start", '""', u], { detached: true, stdio: "ignore" }).unref()
    else spawn(process.platform === "darwin" ? "open" : "xdg-open", [u], { detached: true, stdio: "ignore" }).unref()
  } catch {
    /* ignore */
  }
}

function sniffExt(b: Buffer, fallback: string): string {
  if (b[0] === 0x89 && b[1] === 0x50) return "png"
  if (b[0] === 0xff && b[1] === 0xd8) return "jpg"
  if (b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP") return "webp"
  if (b.subarray(0, 4).toString() === "RIFF") return "wav"
  if (b.subarray(0, 3).toString() === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return "mp3"
  if (b.subarray(4, 8).toString() === "ftyp") return "mp4"
  return fallback
}

function save(kind: string, b: Buffer, fallbackExt: string, i = 0): string {
  fs.mkdirSync(OUT, { recursive: true })
  const name = `${kind}-${new Date().toISOString().replace(/[:.]/g, "-")}${i ? "-" + i : ""}.${sniffExt(b, fallbackExt)}`
  const p = path.join(OUT, name)
  fs.writeFileSync(p, b)
  return p
}

async function download(url: string): Promise<Buffer> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

const cost = (n: unknown) => (typeof n === "number" ? c.dim(`  billed ${usd(n)}`) : "")

/** What a media request produced; the REPL records it in the shared session history. */
export interface MediaResult {
  cost: number
  files: string[]
  text?: string
}

export async function genImage(cl: Client, model: string, prompt: string): Promise<MediaResult> {
  const stop = spinner("generating image")
  let d: any
  try {
    d = await cl.data("/images/generations", { model, prompt, n: 1 })
  } finally {
    stop()
  }
  const items: any[] = d?.data ?? []
  if (!items.length) throw new Error("no image returned")
  const files: string[] = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    const buf = it.b64_json ? Buffer.from(it.b64_json, "base64") : await download(it.url)
    const p = save("image", buf, "png", i)
    files.push(p)
    console.log(c.green("  saved ") + p)
    openFile(p)
  }
  console.log(cost(d.cost))
  return { cost: d.cost ?? 0, files }
}

export async function genSpeech(cl: Client, model: string, input: string): Promise<MediaResult> {
  const stop = spinner("synthesising speech")
  let d: any
  try {
    d = await cl.data("/audio/speech", { model, input })
  } finally {
    stop()
  }
  if (!d?.audio) throw new Error("no audio returned")
  const p = save("speech", Buffer.from(d.audio, "base64"), d.format ?? "wav")
  console.log(c.green("  saved ") + p)
  openFile(p)
  console.log(cost(d.cost))
  return { cost: d.cost ?? 0, files: [p] }
}

export async function transcribe(cl: Client, model: string, file: string): Promise<MediaResult> {
  const p = file.trim().replace(/^["']|["']$/g, "")
  if (!fs.existsSync(p)) throw new Error(`file not found: ${p}`)
  const stop = spinner("transcribing")
  let d: any
  try {
    d = await cl.data("/audio/transcriptions", { model, audio_b64: fs.readFileSync(p).toString("base64") })
  } finally {
    stop()
  }
  const text = d?.text ?? JSON.stringify(d)
  console.log(text)
  console.log(cost(d?.cost))
  return { cost: d?.cost ?? 0, files: [], text }
}

export async function translate(cl: Client, model: string, text: string): Promise<MediaResult> {
  void model // the gateway always serves sarvam/mayura
  const m = text.match(/^([a-z]{2}-[A-Z]{2})\s+(.*)$/s)
  const target = m ? m[1] : "hi-IN"
  const input = m ? m[2] : text
  const stop = spinner("translating")
  let d: any
  try {
    d = await cl.data("/translate", { input, target_language_code: target })
  } finally {
    stop()
  }
  console.log(c.dim(`  ${d?.source_language_code ?? "auto"} -> ${target}`))
  const out = d?.translated_text ?? JSON.stringify(d)
  console.log(out)
  console.log(cost(d?.cost))
  return { cost: d?.cost ?? 0, files: [], text: out }
}

export async function genVideo(cl: Client, model: string, prompt: string): Promise<MediaResult> {
  let d: any = await cl.data("/videos/generations", { model, prompt })
  const spent = d?.cost ?? 0
  console.log(c.dim(`  render started (billed ${usd(spent)}), polling every 5s`))
  const stop = spinner("rendering video")
  try {
    const t0 = Date.now()
    while (d?.status === "processing") {
      if (Date.now() - t0 > 15 * 60_000) throw new Error(`still rendering after 15 min; id ${d.id}`)
      await sleep(5000)
      const s = await cl.data("/videos/generations/status", { id: d.id })
      d = { ...d, ...s }
    }
  } finally {
    stop()
  }
  if (d?.status === "failed" || !d?.video) throw new Error("video generation failed: " + JSON.stringify(d).slice(0, 300))
  const p = save("video", await download(d.video), "mp4")
  console.log(c.green("  saved ") + p)
  openFile(p)
  return { cost: spent, files: [p] }
}
