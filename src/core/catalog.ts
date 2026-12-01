import { BASE } from "./config.js"

export type Kind = "chat" | "image" | "tts" | "stt" | "translate" | "video"
export const KINDS: Kind[] = ["chat", "image", "tts", "stt", "translate", "video"]

export interface Entry {
  id: string
  kind: Kind
  provider?: string
  inPerM?: number
  outPerM?: number
  ctx?: number
  tools?: boolean
  vision?: boolean
  reasoning?: boolean
  free?: boolean
}

async function get(path: string): Promise<any> {
  const res = await fetch(BASE + path)
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`)
  return res.json()
}

export async function loadCatalog(): Promise<Entry[]> {
  const [chat, media] = await Promise.all([get("/models"), get("/media/models")])
  const out: Entry[] = [{ id: "rapidrouter/auto", kind: "chat", provider: "rapidrouter", tools: true }]
  for (const m of chat.data ?? []) {
    if (m.available === false) continue
    out.push({
      id: m.id,
      kind: "chat",
      provider: m.provider ?? m.owned_by,
      inPerM: m.pricing?.input_per_m,
      outPerM: m.pricing?.output_per_m,
      ctx: m.context_length,
      tools: m.capabilities?.tools,
      vision: m.capabilities?.vision,
      reasoning: m.capabilities?.reasoning,
      free: Array.isArray(m.variants) && m.variants.includes("free"),
    })
  }
  const list = media?.data?.data ?? media?.data ?? []
  for (const m of list) {
    if (KINDS.includes(m.kind)) out.push({ id: m.id, kind: m.kind, provider: m.provider })
  }
  return out
}

export function findExact(cat: Entry[], q: string): Entry | undefined {
  const id = q.trim().toLowerCase()
  const e = cat.find((x) => x.id.toLowerCase() === id)
  if (e) return e
  const free = id.match(/^(.*):free$/)
  if (free) {
    const base = cat.find((x) => x.id.toLowerCase() === free[1] && x.free)
    if (base) return { ...base, id: base.id + ":free", inPerM: 0, outPerM: 0 }
  }
  return undefined
}

export function search(cat: Entry[], q: string): Entry[] {
  const toks = q.toLowerCase().split(/\s+/).filter(Boolean)
  return cat
    .filter((e) => {
      const hay = `${e.id} ${e.kind} ${e.provider ?? ""}`.toLowerCase()
      return toks.every((t) => hay.includes(t))
    })
    .sort((a, b) => a.id.length - b.id.length || a.id.localeCompare(b.id))
}

export function describe(e: Entry): string {
  if (e.kind !== "chat") return `${e.provider ?? ""}`
  const bits: string[] = []
  if (e.free) bits.push("free variant")
  if (e.inPerM !== undefined && e.outPerM !== undefined) bits.push(`$${e.inPerM}/$${e.outPerM} per M`)
  if (e.ctx) bits.push(`${Math.round(e.ctx / 1000)}k ctx`)
  if (e.tools) bits.push("tools")
  if (e.vision) bits.push("vision")
  if (e.reasoning) bits.push("reasoning")
  return bits.join(" · ")
}
