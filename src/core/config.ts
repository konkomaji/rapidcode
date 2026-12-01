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
