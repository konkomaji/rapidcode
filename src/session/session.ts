import type { Entry, Kind } from "../core/catalog.js"
import type { Msg, Usage } from "../core/sse.js"
import { newSessionId, SessionStore, type LoadedSession, type UsageRecord } from "./store.js"

export interface LedgerRow extends UsageRecord {
  label: string
  kind: string
  requests: number
}

/**
 * One conversation. The history belongs to the session, not to a model: switching model (chat or media)
 * never touches it, and the next chat turn sends the full history to whichever chat model is current.
 */
export class Session {
  readonly id: string
  readonly cwd: string
  history: Msg[] = []
  model: Entry
  lastChatModel: string
  ledger = new Map<string, LedgerRow>()
  compactions = 0
  /** Requests in this process whose cost the API did not report (budget guards fail closed on these). */
  unpriced = 0
  store?: SessionStore

  constructor(opts: { model: Entry; cwd: string; id?: string; store?: SessionStore; lastChatModel?: string }) {
    this.id = opts.id ?? newSessionId()
    this.cwd = opts.cwd
    this.model = opts.model
    this.store = opts.store
    this.lastChatModel = opts.lastChatModel ?? (opts.model.kind === "chat" ? opts.model.id : "rapidrouter/auto")
    this.store?.write({ t: "model", at: now(), id: opts.model.id, kind: opts.model.kind })
  }

  /** Rebuild a session from its log. History, model, last chat model and spend carry over. */
  static resume(loaded: LoadedSession, lookup: (id: string) => Entry | undefined, fallback: Entry): Session {
    const id = loaded.modelId
    const model = (id && lookup(id)) || (id ? { id, kind: (loaded.modelKind as Kind) ?? "chat" } : fallback)
    const s = new Session({
      model,
      cwd: loaded.cwd,
      id: loaded.id,
      lastChatModel: loaded.lastChatModel ?? (model.kind === "chat" ? model.id : fallback.id),
    })
    s.history = [...loaded.history]
    s.compactions = loaded.compactions
    for (const u of loaded.usage) s.addLedger(u.label, u.kind, u.usage)
    s.store = SessionStore.open(loaded.file)
    return s
  }

  get kind(): Kind {
    return this.model.kind
  }

  get totalCost(): number {
    let t = 0
    for (const r of this.ledger.values()) t += r.cost
    return t
  }

  /** Messages for a chat request: the stable system prompt first, then the whole history. */
  messagesFor(system: string): Msg[] {
    // the model id goes last so the rest of the prompt stays byte-identical (provider caches are per model anyway)
    const who = `
The model answering right now is ${this.model.id}, served through Rapid Router. If asked which model you are, say that plainly: RapidCode is the terminal app, ${this.model.id} is the model. The user can switch with /model.`
    return [{ role: "system", content: system + who }, ...this.history]
  }

  append(msgs: Msg[], model?: string): void {
    for (const msg of msgs) {
      this.history.push(msg)
      this.store?.write({ t: "msg", at: now(), model: msg.role === "assistant" ? model : undefined, msg })
    }
  }

  /** Change model. History is kept; only the target of the next request changes. */
  switchModel(entry: Entry): { previous: Entry } {
    const previous = this.model
    this.model = entry
    if (entry.kind === "chat") this.lastChatModel = entry.id
    this.store?.write({ t: "model", at: now(), id: entry.id, kind: entry.kind })
    return { previous }
  }

  /** Replace history wholesale (compaction). The old messages stay in the log above this record. */
  replaceHistory(messages: Msg[]): void {
    this.history = [...messages]
    this.compactions++
    this.store?.write({ t: "history", at: now(), reason: "compact", messages })
  }

  clear(): void {
    this.history = []
    this.store?.write({ t: "history", at: now(), reason: "clear", messages: [] })
  }

  addUsage(label: string, kind: string, usage: Usage | undefined, extraCost?: number): UsageRecord {
    const priced = typeof usage?.cost === "number" || typeof extraCost === "number"
    if (!priced) this.unpriced++
    const cost = typeof usage?.cost === "number" ? usage.cost : (extraCost ?? 0)
    const rec: UsageRecord = {
      inTok: usage?.prompt_tokens ?? 0,
      outTok: usage?.completion_tokens ?? 0,
      cached: usage?.prompt_tokens_details?.cached_tokens ?? 0,
      cost,
      saved: typeof usage?.cost_without_cache === "number" ? Math.max(0, usage.cost_without_cache - cost) : 0,
    }
    this.addLedger(label, kind, rec)
    this.store?.write({ t: "usage", at: now(), label, kind, usage: rec })
    return rec
  }

  private addLedger(label: string, kind: string, u: UsageRecord): void {
    const row = this.ledger.get(label) ?? { label, kind, requests: 0, inTok: 0, outTok: 0, cached: 0, cost: 0, saved: 0 }
    row.requests++
    row.inTok += u.inTok
    row.outTok += u.outTok
    row.cached += u.cached
    row.cost += u.cost
    row.saved += u.saved
    this.ledger.set(label, row)
  }
}

const now = () => new Date().toISOString()
