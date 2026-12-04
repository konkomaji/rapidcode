// Per-request routing and caching preferences (docs/blueprint/09-performance-and-efficiency.md, M5).
// Sources: Rapid Router docs "Auto router" (auto.cost_tier), "Provider routing" (provider.sort) and
// "Response caching" (X-RR-Cache, X-RR-Cache-TTL; non-streaming chat completions only).

export type CostTier = "low" | "medium" | "high"
export type ProviderSort = "price" | "throughput" | "latency"

export const COST_TIERS: CostTier[] = ["low", "medium", "high"]
export const PROVIDER_SORTS: ProviderSort[] = ["price", "throughput", "latency"]
export const CACHE_TTL_MAX = 86_400
export const CACHE_TTL_DEFAULT = 300

export interface RoutePrefs {
  /** Bias of rapidrouter/auto; ignored for other models. */
  costTier?: CostTier
  /** Provider order for every request; absent means the account default (price). */
  sort?: ProviderSort
  /** Response cache TTL in seconds; set means replies are requested whole (not streamed) with X-RR-Cache. */
  responseCacheTtl?: number
}

export const isAutoModel = (model: string) => model === "rapidrouter/auto" || model === "openrouter/auto"

/** Extra body fields for a chat request. `base` (for example require_parameters) is kept and merged. */
export function routeExtra(model: string, prefs: RoutePrefs | undefined, base: Record<string, unknown> = {}): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = { ...base }
  if (prefs?.sort) out.provider = { ...((base.provider as object) ?? {}), sort: prefs.sort }
  if (prefs?.costTier && isAutoModel(model)) out.auto = { cost_tier: prefs.costTier }
  return Object.keys(out).length ? out : undefined
}

/** Response-cache headers, when the cache is on. */
export function routeHeaders(prefs: RoutePrefs | undefined): Record<string, string> | undefined {
  if (!prefs?.responseCacheTtl) return undefined
  return { "X-RR-Cache": "true", "X-RR-Cache-TTL": String(prefs.responseCacheTtl) }
}

export function parseTier(v: string | undefined): CostTier | undefined {
  const t = v?.trim().toLowerCase()
  return COST_TIERS.find((x) => x === t)
}

export function parseSort(v: string | undefined): ProviderSort | undefined {
  const t = v?.trim().toLowerCase()
  return PROVIDER_SORTS.find((x) => x === t)
}

/** "300", "10m", "1h", "1d" -> seconds within 1..86400, or undefined. */
export function parseTtl(v: string | undefined): number | undefined {
  const m = v?.trim().match(/^(\d+)\s*(s|m|h|d)?$/i)
  if (!m) return undefined
  const n = Number(m[1]) * ({ s: 1, m: 60, h: 3600, d: 86400 } as Record<string, number>)[(m[2] ?? "s").toLowerCase()]
  return n >= 1 && n <= CACHE_TTL_MAX ? n : undefined
}

export function describePrefs(p: RoutePrefs): string[] {
  return [
    `cost tier   ${p.costTier ?? "medium (default)"}  (applies to rapidrouter/auto)`,
    `routing     ${p.sort ?? "account default (cheapest first)"}`,
    `resp cache  ${p.responseCacheTtl ? `on, ${p.responseCacheTtl}s (replies arrive whole, not streamed)` : "off"}`,
  ]
}
