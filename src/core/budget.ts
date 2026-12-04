// Spend guards (blueprint 03 "Limits and guards", 09 §5). Pure logic; the agent loop and REPL call it.
// Principle: fail closed on money. A cap that cannot be checked asks before spending more.

export interface Limits {
  /** Session cap in USD (--max-cost). */
  maxCost?: number
  /** Per-turn cap in USD (--max-turn-cost). A turn is one user message and every tool step it causes. */
  maxTurnCost?: number
}

export interface Spent {
  session: number
  turn: number
  /** Requests whose cost the API did not report. */
  unpriced: number
}

export type Verdict =
  | { action: "ok"; notices: string[] }
  | { action: "stop"; reason: "session_cap" | "turn_cap"; message: string }
  | { action: "ask"; message: string }

export const WARN_AT = 0.8
/** Without a cap, say once when the session passes this much. */
export const SOFT_NOTICE_USD = 1
// float sums of many small costs can land a hair under the cap
const EPS = 1e-9

const money = (n: number) => "$" + (n >= 1 ? n.toFixed(2) : n.toFixed(4))

export function parseUsd(s: string | undefined): number | undefined | "invalid" {
  if (s === undefined || s.trim() === "") return undefined
  const n = Number(s.trim().replace(/^\$/, ""))
  return Number.isFinite(n) && n > 0 ? n : "invalid"
}

export class BudgetGuard {
  private warnedSession = false
  private warnedTurn = false
  private softNoticed = false
  private acceptedUnpriced = 0

  constructor(public limits: Limits = {}) {}

  get active(): boolean {
    return this.limits.maxCost !== undefined || this.limits.maxTurnCost !== undefined
  }

  /** Change caps. Warnings re-arm, so a raised cap warns again at its own 80 percent. */
  set(limits: Limits): void {
    this.limits = { ...limits }
    this.warnedSession = false
    this.warnedTurn = false
  }

  startTurn(): void {
    this.warnedTurn = false
  }

  /** The user agreed to go on although some costs are unknown. */
  acceptUnpriced(n: number): void {
    this.acceptedUnpriced = n
  }

  /** Call before every billable request. At exactly 100 percent the next request does not start. */
  check(spent: Spent): Verdict {
    const { maxCost, maxTurnCost } = this.limits
    if (maxCost !== undefined && spent.session >= maxCost - EPS) {
      return { action: "stop", reason: "session_cap", message: `session spend ${money(spent.session)} reached the cap of ${money(maxCost)}; /cap <usd> raises it` }
    }
    if (maxTurnCost !== undefined && spent.turn >= maxTurnCost - EPS) {
      return { action: "stop", reason: "turn_cap", message: `this turn spent ${money(spent.turn)}, the per-turn cap is ${money(maxTurnCost)}; say "continue" for another turn or /cap turn <usd>` }
    }
    if (this.active && spent.unpriced > this.acceptedUnpriced) {
      const n = spent.unpriced
      return { action: "ask", message: `${n} request${n === 1 ? "" : "s"} reported no cost, so the spend cap cannot be checked exactly` }
    }
    const notices: string[] = []
    if (maxCost !== undefined && !this.warnedSession && spent.session >= maxCost * WARN_AT) {
      this.warnedSession = true
      notices.push(`session spend ${money(spent.session)} is over ${Math.round(WARN_AT * 100)}% of the ${money(maxCost)} cap`)
    }
    if (maxTurnCost !== undefined && !this.warnedTurn && spent.turn >= maxTurnCost * WARN_AT) {
      this.warnedTurn = true
      notices.push(`this turn spent ${money(spent.turn)}, over ${Math.round(WARN_AT * 100)}% of the ${money(maxTurnCost)} per-turn cap`)
    }
    if (maxCost === undefined && !this.softNoticed && spent.session >= SOFT_NOTICE_USD) {
      this.softNoticed = true
      notices.push(`session spend passed ${money(SOFT_NOTICE_USD)}; set a cap with /cap <usd> or --max-cost`)
    }
    return { action: "ok", notices }
  }

  describe(): string[] {
    const { maxCost, maxTurnCost } = this.limits
    return [
      `  session cap   ${maxCost === undefined ? "none" : money(maxCost)}`,
      `  per-turn cap  ${maxTurnCost === undefined ? "none" : money(maxTurnCost)}`,
    ]
  }
}

/**
 * Knows the wallet balance without blocking a turn: refreshes in the background when stale,
 * and warns when the last known balance is under the threshold (rupees).
 */
export class BalanceWatch {
  last?: { inr: number; at: number }
  /** First balance seen this session, for the drop shown in the status bar. */
  first?: number
  private inflight?: Promise<void>
  private listeners: (() => void)[] = []
  private warnedAt?: { inr: number; at: number }

  constructor(
    private fetchInr: () => Promise<number | undefined>,
    public thresholdInr: number,
    private opts: { maxAgeMs?: number; rewarnMs?: number; now?: () => number } = {},
  ) {}

  private now(): number {
    return (this.opts.now ?? Date.now)()
  }

  /** Never throws; a failed fetch keeps the previous value. */
  refresh(): Promise<void> {
    this.inflight ??= this.fetchInr()
      .then((inr) => {
        if (typeof inr === "number" && Number.isFinite(inr)) {
          this.last = { inr, at: this.now() }
          this.first ??= inr
          for (const f of this.listeners) f()
        }
      })
      .catch(() => {})
      .finally(() => {
        this.inflight = undefined
      })
    return this.inflight
  }

  /** Call `f` whenever a fetch brings a balance. */
  onChange(f: () => void): void {
    this.listeners.push(f)
  }

  /** Call before a turn. Starts a refresh when the value is stale; returns a warning at most every rewarnMs, or sooner when the balance halves. */
  warning(): string | undefined {
    if (this.thresholdInr <= 0) return undefined
    const t = this.now()
    if (!this.last || t - this.last.at > (this.opts.maxAgeMs ?? 5 * 60_000)) void this.refresh()
    const b = this.last
    if (!b || b.inr >= this.thresholdInr) return undefined
    const w = this.warnedAt
    if (w && t - w.at < (this.opts.rewarnMs ?? 10 * 60_000) && b.inr > w.inr / 2) return undefined
    this.warnedAt = { inr: b.inr, at: t }
    return `low balance: ₹${b.inr.toFixed(2)} left (warning below ₹${this.thresholdInr}); /topup --wait to add credit`
  }
}

/** Balance in rupees from GET /credits, or undefined when the field is missing. */
export function balanceInr(d: any): number | undefined {
  const v = d?.balance_inr ?? d?.balance
  const n = typeof v === "string" ? Number(v) : v
  return typeof n === "number" && Number.isFinite(n) ? n : undefined
}
