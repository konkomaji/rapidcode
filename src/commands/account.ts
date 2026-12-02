import { Client } from "../core/api.js"
import { balanceInr } from "../core/budget.js"
import { isAbort } from "../core/errors.js"
import { SITE } from "../core/config.js"
import { openUrl } from "../modalities/media.js"
import { c, trunc } from "../tui/ui.js"

const inr = (n: unknown) => (typeof n === "number" || (typeof n === "string" && n !== "" && !isNaN(Number(n))) ? "₹" + Number(n).toFixed(2) : "n/a")

/** GET /credits: balance in rupees plus the last ledger rows. */
export async function balance(cl: Client, rows = 5): Promise<void> {
  const d = await cl.data("/credits", undefined, "GET")
  console.log(c.bold("Balance: ") + c.green(inr(d.balance_inr ?? d.balance)) + (d.balance_shared ? c.dim("  (shared org wallet)") : ""))
  const tx: any[] = Array.isArray(d.transactions) ? d.transactions.slice(0, rows) : []
  if (tx.length) {
    console.log(c.dim("Recent ledger:"))
    for (const t of tx) {
      const when = String(t.created_at ?? "").slice(0, 16).replace("T", " ")
      const amt = t.inr !== null && t.inr !== undefined ? (Number(t.inr) >= 0 ? "+" : "") + inr(t.inr).replace("₹-", "-₹") : t.delta_usd ?? ""
      console.log(`  ${c.dim(when)}  ${String(t.kind ?? "").padEnd(12)} ${amt}`)
    }
  }
  console.log(c.dim("Top up with /topup (opens the dashboard: UPI or card, GST invoice)."))
}

/** GET /usage/summary: totals and the biggest breakdown rows, in rupees. */
export async function usage(cl: Client, days = 7): Promise<void> {
  const d = await cl.data("/usage/summary?days=" + (days === 7 ? 7 : 30), undefined, "GET")
  const t = d.totals ?? {}
  const p = d.prev_totals ?? {}
  console.log(c.bold(`Usage, last ${days === 7 ? 7 : 30} days (this key)`))
  console.log(`  spend     ${inr(t.spend_inr)}${p.spend_inr !== undefined ? c.dim("   previous " + inr(p.spend_inr)) : ""}`)
  console.log(`  requests  ${t.requests ?? "n/a"}`)
  console.log(`  tokens    ${t.tokens ?? "n/a"}`)
  for (const [key, val] of Object.entries(d)) {
    if (!Array.isArray(val) || !val.length || typeof val[0] !== "object") continue
    if (/daily|series|day/i.test(key)) continue
    console.log(c.dim(`  ${key}:`))
    for (const r of (val as any[]).slice(0, 5)) {
      const label = r.model ?? r.name ?? r.provider ?? r.key_id ?? r.app ?? Object.values(r)[0]
      console.log(`    ${trunc(String(label), 40).padEnd(40)} ${inr(r.spend_inr)}  ${r.requests ?? ""}`)
    }
  }
}

/** GET /usage/logs: newest requests. */
export async function logs(cl: Client, n = 10): Promise<void> {
  const d = await cl.data(`/usage/logs?limit=${Math.min(Math.max(n, 1), 50)}`, undefined, "GET")
  const rows: any[] = Array.isArray(d) ? d : d.logs ?? d.items ?? d.rows ?? []
  if (!rows.length) return console.log(c.dim("no requests found"))
  for (const r of rows) {
    const when = String(r.created_at ?? r.ts ?? r.time ?? "").slice(5, 16).replace("T", " ")
    const status = r.status ?? r.status_code ?? ""
    const ok = String(status).startsWith("2")
    const cost = r.cost_inr !== undefined ? inr(r.cost_inr) : r.cost_usd !== undefined ? "$" + r.cost_usd : ""
    console.log(`  ${c.dim(when)}  ${ok ? c.green(String(status)) : c.red(String(status))}  ${trunc(String(r.model ?? ""), 36).padEnd(36)} ${cost}`)
  }
}

/** GET /auth/key: this key's own limit and spend. */
export async function keyInfo(cl: Client): Promise<void> {
  const d = await cl.data("/auth/key", undefined, "GET")
  console.log(c.bold("This key"))
  if (d.label || d.name) console.log(`  name       ${d.label ?? d.name}`)
  console.log(`  used       ${inr(d.usage_inr)}`)
  console.log(`  limit      ${d.limit_inr === null || d.limit_inr === undefined ? "none" : inr(d.limit_inr)}`)
  if (d.limit_remaining_inr !== undefined) console.log(`  remaining  ${inr(d.limit_remaining_inr)}`)
}

/** Recharge happens on the website; there is no documented top-up API. */
export function topup(): void {
  const url = SITE + "/dashboard"
  console.log(`Opening ${c.cyan(url)}`)
  console.log(c.dim("Pick the top-up / billing section there: UPI or card in rupees, GST invoice per top-up."))
  console.log(c.dim("Run /balance after paying to confirm the credit landed."))
  openUrl(url)
}

/** Current balance in rupees; throws when the API does not report one. */
export async function currentInr(cl: Client, signal?: AbortSignal): Promise<number> {
  const inrNow = balanceInr(await cl.data("/credits", undefined, "GET", signal))
  if (inrNow === undefined) throw new Error("the balance is not available from /credits")
  return inrNow
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const t = setTimeout(done, ms)
    function done() {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }
    function onAbort() {
      clearTimeout(t)
      reject(signal!.reason)
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })

/**
 * Poll GET /credits until the balance rises above `start` (a completed top-up), or the time runs out.
 * Network errors while polling are ignored; Ctrl+C (the signal) stops waiting.
 */
export async function waitForCredit(
  cl: Client,
  start: number,
  signal: AbortSignal,
  opts: { intervalMs?: number; timeoutMs?: number } = {},
): Promise<{ landed: boolean; inr: number }> {
  const interval = opts.intervalMs ?? 5000
  const deadline = Date.now() + (opts.timeoutMs ?? 15 * 60_000)
  let last = start
  while (Date.now() < deadline) {
    await wait(interval, signal)
    try {
      last = await currentInr(cl, signal)
    } catch (e) {
      if (isAbort(e) || signal.aborted) throw e
      continue
    }
    if (last > start + 0.005) return { landed: true, inr: last }
  }
  return { landed: false, inr: last }
}