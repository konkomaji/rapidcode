import fs from "node:fs"
import path from "node:path"
import { redact } from "../core/errors.js"
import type { Msg } from "../core/sse.js"
import { home } from "../core/config.js"

/**
 * Session log: one JSON record per line (docs/blueprint/06-config-and-state.md, session files).
 * Append-only, so a crash loses at most the line being written. Secrets are redacted on write.
 */
export type SessionRecord =
  | { t: "meta"; v: 1; id: string; cwd: string; startedAt: string }
  | { t: "msg"; at: string; model?: string; msg: Msg }
  | { t: "model"; at: string; id: string; kind: string }
  | { t: "usage"; at: string; label: string; kind: string; usage: UsageRecord }
  | { t: "history"; at: string; reason: "compact" | "clear"; messages: Msg[] }

export interface UsageRecord {
  inTok: number
  outTok: number
  cached: number
  cost: number
  saved: number
}

export function sessionsDir(): string {
  return path.join(home(), "sessions")
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

export function newSessionId(): string {
  return Math.random().toString(36).slice(2, 8)
}

export class SessionStore {
  /** Records held back until the first message or usage, so idle launches leave no empty files. */
  private pending: SessionRecord[] = []
  private started: boolean

  private constructor(
    readonly file: string,
    started: boolean,
  ) {
    this.started = started
  }

  static create(cwd: string, id: string, dir = sessionsDir(), now = new Date()): SessionStore {
    const s = new SessionStore(path.join(dir, `${stamp(now)}-${id}.jsonl`), false)
    s.pending.push({ t: "meta", v: 1, id, cwd, startedAt: now.toISOString() })
    return s
  }

  static open(file: string): SessionStore {
    return new SessionStore(file, true)
  }

  get exists(): boolean {
    return this.started
  }

  write(rec: SessionRecord): void {
    if (!this.started) {
      this.pending.push(rec)
      if (rec.t === "meta" || rec.t === "model") return
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 })
      this.started = true
      const lines = this.pending.map((r) => redact(JSON.stringify(r)) + "\n").join("")
      this.pending = []
      fs.appendFileSync(this.file, lines, { mode: 0o600 })
      return
    }
    fs.appendFileSync(this.file, redact(JSON.stringify(rec)) + "\n", { mode: 0o600 })
  }

  remove(): void {
    fs.rmSync(this.file, { force: true })
  }
}

export interface LoadedSession {
  file: string
  id: string
  cwd: string
  startedAt: string
  history: Msg[]
  modelId?: string
  modelKind?: string
  lastChatModel?: string
  usage: { label: string; kind: string; usage: UsageRecord }[]
  compactions: number
}

export function readRecords(file: string): SessionRecord[] {
  const out: SessionRecord[] = []
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line) as SessionRecord)
    } catch {
      /* a torn last line after a crash is skipped */
    }
  }
  return out
}

/** Replay a session file into its final state. */
export function loadSession(file: string): LoadedSession {
  const recs = readRecords(file)
  const meta = recs.find((r) => r.t === "meta") as Extract<SessionRecord, { t: "meta" }> | undefined
  const s: LoadedSession = {
    file,
    id: meta?.id ?? path.basename(file, ".jsonl"),
    cwd: meta?.cwd ?? "",
    startedAt: meta?.startedAt ?? "",
    history: [],
    usage: [],
    compactions: 0,
  }
  for (const r of recs) {
    if (r.t === "msg") s.history.push(r.msg)
    else if (r.t === "model") {
      s.modelId = r.id
      s.modelKind = r.kind
      if (r.kind === "chat") s.lastChatModel = r.id
    } else if (r.t === "usage") s.usage.push({ label: r.label, kind: r.kind, usage: r.usage })
    else if (r.t === "history") {
      s.history = [...r.messages]
      if (r.reason === "compact") s.compactions++
    }
  }
  return s
}

export interface SessionInfo {
  file: string
  id: string
  cwd: string
  startedAt: string
  mtimeMs: number
  messages: number
  preview: string
}

/** Recent sessions, newest first, optionally only those started in `cwd`. */
export function listSessions(opts: { cwd?: string; dir?: string; limit?: number } = {}): SessionInfo[] {
  const dir = opts.dir ?? sessionsDir()
  let names: string[]
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl"))
  } catch {
    return []
  }
  const out: SessionInfo[] = []
  for (const n of names) {
    const file = path.join(dir, n)
    try {
      const st = fs.statSync(file)
      const s = loadSession(file)
      if (opts.cwd && path.resolve(s.cwd).toLowerCase() !== path.resolve(opts.cwd).toLowerCase()) continue
      const firstUser = s.history.find((m) => m.role === "user" && !String(m.content ?? "").startsWith(SUMMARY_TAG))
      out.push({
        file,
        id: s.id,
        cwd: s.cwd,
        startedAt: s.startedAt,
        mtimeMs: st.mtimeMs,
        messages: s.history.length,
        preview: String(firstUser?.content ?? "").replace(/\s+/g, " ").slice(0, 60),
      })
    } catch {
      /* unreadable file: skip */
    }
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs || b.file.localeCompare(a.file))
  return opts.limit ? out.slice(0, opts.limit) : out
}

/** Marks the user message that carries a compaction summary. */
export const SUMMARY_TAG = "[Summary of earlier conversation]"
