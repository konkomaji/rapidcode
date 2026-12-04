import { browserLogin } from "../auth/login.js"
import { configPath, loadConfig, saveConfig, updateConfig } from "../core/config.js"
import { openUrl } from "../modalities/media.js"
import type { CliIO } from "./keys.js"

export const LOGIN_HELP = `rapidcode login    sign in with Rapid Router in your browser; the new key is saved for you
rapidcode logout   remove the saved key from this computer`

/** The site that hosts /oauth/authorize, from the API base (https://rapidrouter.ai/api/v1 -> https://rapidrouter.ai). */
export function siteOf(base: string): string {
  return base.replace(/\/api\/v1\/?$/, "").replace(/\/$/, "")
}

export async function loginCommand(argv: string[], io: CliIO, base: string): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) return io.out(LOGIN_HELP), 0
  const key = await browserLogin({ site: siteOf(base), base, open: openUrl, say: (l) => io.err(l) })
  updateConfig({ apiKey: key })
  io.out(`Signed in. Key ${key.slice(0, 12)}… saved to ${configPath()} (file mode 0600).`)
  if (process.env.RAPIDROUTER_API_KEY) io.out("Note: RAPIDROUTER_API_KEY is set in this shell and takes precedence over the saved key.")
  io.out("Give the key a spend limit in the Rapid Router dashboard. Start with: rapidcode")
  return 0
}

export function logoutCommand(argv: string[], io: CliIO): number {
  if (argv.includes("--help") || argv.includes("-h")) return io.out(LOGIN_HELP), 0
  const cfg = loadConfig()
  if (!cfg.apiKey) {
    io.out("No saved key on this computer.")
    return 0
  }
  delete cfg.apiKey
  saveConfig(cfg)
  io.out("Removed the saved key from this computer. It still works on your account until you revoke it in the Rapid Router dashboard.")
  return 0
}
