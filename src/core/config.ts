import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const BASE = (process.env.RAPIDCODE_BASE_URL ?? "https://rapidrouter.ai/api/v1").replace(/\/$/, "")
export const SITE = "https://rapidrouter.ai"

const dir = path.join(os.homedir(), ".rapidcode")
const file = path.join(dir, "config.json")

export interface Config {
  apiKey?: string
  model?: string
  defaults?: Record<string, string>
}

export function loadConfig(): Config {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Config
  } catch {
    return {}
  }
}

export function saveConfig(cfg: Config): void {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 })
}

export const configPath = file
