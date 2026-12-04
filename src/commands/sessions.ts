import fs from "node:fs"
import { listSessions, sessionsDir } from "../session/store.js"
import type { CliIO } from "./keys.js"

const USAGE = `rapidcode sessions list [--all]                         sessions saved for this folder (--all: every folder)
rapidcode sessions purge [--all] [--older-than <days>] [--yes]
                                                         delete them; asks first unless --yes`

/** `rapidcode sessions list|purge`: local session files, no API call. */
export async function sessionsCommand(argv: string[], io: CliIO, cwd = process.cwd()): Promise<number> {
  const [sub, ...rest] = argv
  if (!sub || sub === "--help" || sub === "-h" || sub === "help") {
    io.out(USAGE)
    return sub ? 0 : 2
  }
  const all = rest.includes("--all")
  const yes = rest.includes("--yes") || rest.includes("-y")
  let olderDays: number | undefined
  const oi = rest.indexOf("--older-than")
  if (oi >= 0) {
    olderDays = Number(rest[oi + 1])
    if (!Number.isFinite(olderDays) || olderDays < 0) {
      io.err("--older-than needs a number of days")
      return 2
    }
  }
  const known = new Set(["--all", "--yes", "-y", ...(oi >= 0 ? ["--older-than", rest[oi + 1]] : [])])
  const unknown = rest.find((a) => !known.has(a))
  if (unknown !== undefined) {
    io.err(`unknown option ${unknown}\n${USAGE}`)
    return 2
  }
  const sessions = listSessions({ ...(all ? {} : { cwd }), limit: Number.MAX_SAFE_INTEGER }).filter(
    (s) => olderDays === undefined || Date.now() - s.mtimeMs > olderDays * 86_400_000,
  )
  const where = all ? "in all folders" : "for this folder"

  if (sub === "list") {
    if (!sessions.length) {
      io.out(`no sessions ${where} (${sessionsDir()})`)
      return 0
    }
    for (const s of sessions) {
      const when = new Date(s.mtimeMs).toISOString().slice(0, 16).replace("T", " ")
      io.out(`${s.id}  ${when}  ${String(s.messages).padStart(4)} msgs  ${all ? s.cwd + "  " : ""}${s.preview}`)
    }
    io.out(`${sessions.length} session${sessions.length === 1 ? "" : "s"} ${where}. Resume one with /resume in a session.`)
    return 0
  }

  if (sub === "purge") {
    if (!sessions.length) {
      io.out(`no sessions ${where} to delete`)
      return 0
    }
    if (!yes) {
      const ok = await io.confirm(`Delete ${sessions.length} session file${sessions.length === 1 ? "" : "s"} ${where}? This cannot be undone. [y/N] `)
      if (ok === null) {
        io.err("not a terminal: add --yes to delete without asking")
        return 2
      }
      if (!ok) {
        io.out("nothing deleted")
        return 0
      }
    }
    let n = 0
    for (const s of sessions) {
      try {
        fs.rmSync(s.file, { force: true })
        n++
      } catch (e) {
        io.err(`could not delete ${s.file}: ${(e as Error).message}`)
      }
    }
    io.out(`deleted ${n} session file${n === 1 ? "" : "s"}`)
    return n === sessions.length ? 0 : 1
  }

  io.err(`unknown sessions command ${sub}\n${USAGE}`)
  return 2
}
