import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const DEFAULT_BASE = "https://rapidrouter.ai/api/v1"
export const BASE = (process.env.RAPIDCODE_BASE_URL ?? DEFAULT_BASE).replace(/\/$/, "")
export const SITE = "https://rapidrouter.ai"
export const DEFAULT_MODEL = "rapidrouter/auto"

/** State directory: RAPIDCODE_HOME or ~/.rapidcode. Read on every call so tests can point it elsewhere. */
export function home(): string {
  return process.env.RAPIDCODE_HOME || path.join(os.homedir(), ".rapidcode")
}

export function configPath(): string {
  return path.join(home(), "config.json")
}

export interface Config {
  apiKey?: string
  managementKey?: string | null
  model?: string
  defaults?: Record<string, string>
  sessionLogs?: boolean
  /** Model used to summarise old turns; falls back to the current chat model. */
  compactModel?: string
  /** Session spend cap in USD. */
  maxCost?: number
  /** Per-turn spend cap in USD. */
  maxTurnCost?: number
  /** Warn before a turn when the balance is under this many rupees; 0 turns it off. Default 100. */
  lowBalanceInr?: number
  /** rapidrouter/auto bias: low, medium or high. */
  costTier?: string
  /** Provider order: price, throughput or latency. */
  providerSort?: string
  /** Models /compare uses when --models is not given. */
  compareModels?: string[]
  [k: string]: unknown
}

export function loadConfig(): Config {
  try {
    const j = JSON.parse(fs.readFileSync(configPath(), "utf8"))
    return j && typeof j === "object" ? (j as Config) : {}
  } catch {
    return {}
  }
}

export function saveConfig(cfg: Config): void {
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 })
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2), { mode: 0o600 })
}

/** Merge a patch into the user config. Unknown keys are kept. */
export function updateConfig(patch: Partial<Config>): Config {
  const cur = loadConfig()
  const next: Config = { ...cur, ...patch }
  if (patch.defaults) next.defaults = { ...cur.defaults, ...patch.defaults }
  saveConfig(next)
  return next
}

/** Refuse plain-http bases except loopback, so a key never travels in clear text. */
export function validateBase(url: string): string {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    throw new Error(`RAPIDCODE_BASE_URL is not a valid URL: ${url}`)
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(u.hostname)
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) {
    throw new Error(`RAPIDCODE_BASE_URL must use https (http is allowed only for localhost): ${url}`)
  }
  return url.replace(/\/$/, "")
}

export function resolveBase(env: NodeJS.ProcessEnv = process.env): string {
  return validateBase(env.RAPIDCODE_BASE_URL ?? DEFAULT_BASE)
}

/** Keys come only from the environment or the user config, never from project files. */
export function resolveKey(cfg: Config, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const k = env.RAPIDROUTER_API_KEY?.trim() || cfg.apiKey?.trim()
  return k || undefined
}

/** Management key for keys and analytics: env, then config. Never a runtime key. */
export function resolveManagementKey(cfg: Config, env: NodeJS.ProcessEnv = process.env): { key?: string; error?: string } {
  const k = env.RAPIDROUTER_MANAGEMENT_KEY?.trim() || (typeof cfg.managementKey === "string" ? cfg.managementKey.trim() : "")
  if (!k) return { error: "No management key. Create one in the dashboard and set RAPIDROUTER_MANAGEMENT_KEY (sk-rr-mgmt-...)." }
  if (!k.startsWith("sk-rr-mgmt-")) return { error: "RAPIDROUTER_MANAGEMENT_KEY must be a management key (sk-rr-mgmt-...); runtime keys cannot manage keys." }
  return { key: k }
}

/** Project settings may pick a model; keys, base URLs and permissions are ignored here (threat model T2). */
export interface ProjectSettings {
  model?: string
}

export function loadProjectSettings(cwd: string): ProjectSettings {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(cwd, ".rapidcode", "settings.json"), "utf8"))
    return typeof j?.model === "string" ? { model: j.model } : {}
  } catch {
    return {}
  }
}

/** Precedence: flag, env, project settings, user config, default. */
export function resolveStartModel(
  opts: { flag?: string; cfg: Config; project: ProjectSettings },
  env: NodeJS.ProcessEnv = process.env,
): string {
  return opts.flag || env.RAPIDCODE_MODEL || opts.project.model || opts.cfg.model || DEFAULT_MODEL
}

export const DEFAULT_LOW_BALANCE_INR = 100

const positive = (v: unknown): number | undefined => {
  const n = typeof v === "string" ? Number(v.trim().replace(/^\$/, "")) : v
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined
}

/** Spend caps. Precedence: flag, env (RAPIDCODE_MAX_COST_USD, RAPIDCODE_MAX_TURN_COST_USD), user config. Project files cannot set caps. */
export function resolveLimits(
  flags: { maxCost?: string; maxTurnCost?: string },
  cfg: Config,
  env: NodeJS.ProcessEnv = process.env,
): { maxCost?: number; maxTurnCost?: number; error?: string } {
  const pick = (flag: string | undefined, envName: string, cfgVal: unknown) => {
    for (const [v, from] of [[flag, "flag"], [env[envName], envName], [cfgVal, "config"]] as const) {
      if (v === undefined || v === "") continue
      const n = positive(v)
      if (n === undefined) return { error: `${from === "flag" ? "cap" : from} value ${JSON.stringify(v)} is not a positive USD amount` }
      return { n }
    }
    return {}
  }
  const a = pick(flags.maxCost, "RAPIDCODE_MAX_COST_USD", cfg.maxCost)
  const b = pick(flags.maxTurnCost, "RAPIDCODE_MAX_TURN_COST_USD", cfg.maxTurnCost)
  return { maxCost: a.n, maxTurnCost: b.n, error: a.error ?? b.error }
}

export function resolveLowBalance(cfg: Config): number {
  const v = cfg.lowBalanceInr
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : DEFAULT_LOW_BALANCE_INR
}