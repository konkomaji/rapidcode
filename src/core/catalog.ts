import fs from "node:fs"
import path from "node:path"
import { BASE, home } from "./config.js"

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

async function get(base: string, p: string, signal?: AbortSignal): Promise<any> {
  const res = await fetch(base + p, { signal })
  if (!res.ok) throw new Error(`${p}: HTTP ${res.status}`)
  return res.json()
}

export async function loadCatalog(base = BASE, signal?: AbortSignal): Promise<Entry[]> {
  const [chat, media] = await Promise.all([get(base, "/models", signal), get(base, "/media/models", signal)])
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

// ---- disk cache (docs/blueprint/06-config-and-state.md, catalog cache) ----

export const CATALOG_MAX_AGE_MS = 6 * 60 * 60 * 1000

export interface CatalogCache {
  fetchedAt: number
  chat: Entry[]
  media: Entry[]
}

export function catalogPath(): string {
  return path.join(home(), "catalog.json")
}

export function readCatalogCache(file = catalogPath()): CatalogCache | undefined {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"))
    if (typeof j?.fetchedAt === "number" && Array.isArray(j.chat) && Array.isArray(j.media)) return j as CatalogCache
  } catch {
    /* missing or corrupt cache: refetch */
  }
  return undefined
}

export function writeCatalogCache(entries: Entry[], file = catalogPath(), now = Date.now()): void {
  const c: CatalogCache = {
    fetchedAt: now,
    chat: entries.filter((e) => e.kind === "chat"),
    media: entries.filter((e) => e.kind !== "chat"),
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(c))
}

export interface CatalogState {
  entries: Entry[]
  fetchedAt?: number
  fromCache: boolean
  /** Set when a stale cache was returned and a refresh runs in the background. */
  refreshing?: Promise<Entry[]>
  error?: string
}

/**
 * Cache first, network second. A fresh cache returns at once; a stale one returns at once and
 * refreshes in the background; no cache (or refresh=true) waits for the network.
 */
export async function getCatalog(
  opts: { base?: string; file?: string; refresh?: boolean; maxAgeMs?: number; now?: number; timeoutMs?: number } = {},
): Promise<CatalogState> {
  const base = opts.base ?? BASE
  const file = opts.file ?? catalogPath()
  const now = opts.now ?? Date.now()
  const fetchFresh = async () => {
    const entries = await loadCatalog(base, AbortSignal.timeout(opts.timeoutMs ?? 15000))
    try {
      writeCatalogCache(entries, file)
    } catch {
      /* cache is an optimisation only */
    }
    return entries
  }
  const cached = opts.refresh ? undefined : readCatalogCache(file)
  if (cached) {
    const entries = [...cached.chat, ...cached.media]
    if (now - cached.fetchedAt <= (opts.maxAgeMs ?? CATALOG_MAX_AGE_MS)) return { entries, fetchedAt: cached.fetchedAt, fromCache: true }
    const refreshing = fetchFresh()
    refreshing.catch(() => {})
    return { entries, fetchedAt: cached.fetchedAt, fromCache: true, refreshing }
  }
  try {
    return { entries: await fetchFresh(), fetchedAt: now, fromCache: false }
  } catch (e) {
    const stale = readCatalogCache(file)
    if (stale) return { entries: [...stale.chat, ...stale.media], fetchedAt: stale.fetchedAt, fromCache: true, error: (e as Error).message }
    return { entries: [], fromCache: false, error: (e as Error).message }
  }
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
