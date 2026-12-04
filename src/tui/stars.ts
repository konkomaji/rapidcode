import fs from "node:fs"
import path from "node:path"

export const REPO = "konkomaji/rapidcode"
export const REPO_URL = `https://github.com/${REPO}`
export const ISSUES_URL = `${REPO_URL}/issues/new`

interface Cache {
  stars: number
  at: number
}

/**
 * The project's GitHub star count for the goodbye screen. Reads a cache under `home`; refreshes it at most
 * once a day with one unauthenticated GET to api.github.com (no user data is sent). Off with RAPIDCODE_NO_STARS=1.
 */
export class Stars {
  private file: string
  value?: number

  constructor(home: string) {
    this.file = path.join(home, "stars.json")
    try {
      const c = JSON.parse(fs.readFileSync(this.file, "utf8")) as Cache
      if (Number.isFinite(c.stars)) this.value = c.stars
    } catch {
      /* no cache yet */
    }
  }

  /** Refresh in the background; never throws, never delays exit. */
  refresh(): void {
    if (process.env.RAPIDCODE_NO_STARS) return
    try {
      const c = JSON.parse(fs.readFileSync(this.file, "utf8")) as Cache
      if (Date.now() - c.at < 24 * 3600_000) return
    } catch {
      /* refresh */
    }
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 4000)
    t.unref()
    fetch(`https://api.github.com/repos/${REPO}`, { headers: { accept: "application/vnd.github+json", "user-agent": "rapidcode" }, signal: ctrl.signal })
      .then(async (r) => {
        if (!r.ok) return
        const j = (await r.json()) as { stargazers_count?: unknown }
        if (typeof j.stargazers_count !== "number") return
        this.value = j.stargazers_count
        fs.mkdirSync(path.dirname(this.file), { recursive: true })
        fs.writeFileSync(this.file, JSON.stringify({ stars: this.value, at: Date.now() }))
      })
      .catch(() => {})
      .finally(() => clearTimeout(t))
  }
}
