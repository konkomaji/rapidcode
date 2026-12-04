import fs from "node:fs"
import path from "node:path"
import { Client } from "../core/api.js"
import { balanceInr } from "../core/budget.js"
import { isAbort } from "../core/errors.js"
import { SITE } from "../core/config.js"
import { openUrl } from "../modalities/media.js"
import { c, trunc } from "../tui/ui.js"
import { parseFlags, UsageError, type CliIO } from "./keys.js"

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

/** GET /usage/summary: totals, previous window, month projection and the biggest breakdown rows, in rupees. */
export async function usage(cl: Client, days = 7): Promise<void> {
  const n = days === 7 ? 7 : 30
  const d = await cl.data("/usage/summary?days=" + n, undefined, "GET")
  const t = d.totals ?? {}
  const prev = t.prev_spend_inr ?? d.prev_totals?.spend_inr
  console.log(c.bold(`Usage, last ${n} days (this key)`))
  console.log(`  spend     ${inr(t.spend_inr)}${prev !== undefined && prev !== null ? c.dim("   previous " + inr(prev)) : ""}`)
  console.log(`  requests  ${t.requests ?? "n/a"}${Number(t.errors) > 0 ? c.dim(`   ${t.errors} errors`) : ""}`)
  console.log(`  tokens    ${t.tokens ?? "n/a"}`)
  const m = d.month
  if (m && m.spend_inr !== undefined && m.spend_inr !== null)
    console.log(`  month     ${inr(m.spend_inr)} so far${m.projected_inr !== undefined && m.projected_inr !== null ? c.dim(`   projected ${inr(m.projected_inr)} (day ${m.day} of ${m.days_in_month})`) : ""}`)
  for (const [key, val] of Object.entries(d)) {
    if (!Array.isArray(val) || !val.length || typeof val[0] !== "object") continue
    if (/daily|series|day/i.test(key)) continue
    console.log(c.dim(`  ${key}:`))
    for (const r of (val as any[]).slice(0, 5)) {
      const label = r.model ?? r.key_name ?? r.name ?? r.provider ?? r.key_id ?? r.app ?? Object.values(r)[0]
      console.log(`    ${trunc(String(label), 40).padEnd(40)} ${inr(r.cost_inr ?? r.spend_inr).padStart(10)}  ${r.requests ?? ""}`)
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
  console.log(`Opening ${c.accent(url)}`)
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
export const EXPORT_HELP = `rapidcode export [options]   usage CSV for accounting (this API key's requests)
  --days <n>        last n IST days, today included (default 30, at most 93)
  --from <date>     first IST day, YYYY-MM-DD (with --to, instead of --days)
  --to <date>       last IST day, YYYY-MM-DD
  --key-id <id>     only one of your keys
  --model <id>      only one model
  --status ok|err   only successful or only failed requests
  --q <text>        model or provider contains text
  --out <file>      where to write; "-" prints to stdout
                    (default rapidcode-output/rapidrouter-usage-<from>-<to>.csv)
Columns: date,key_id,model,provider,status,requests,tokens_in,tokens_out,tokens_cached,cost_usd`

const DAY_MS = 86_400_000
const isoDay = /^\d{4}-\d{2}-\d{2}$/

/** Today's date in India (the API's day boundary), YYYY-MM-DD. */
export function istToday(now = Date.now()): string {
  return new Date(now + 5.5 * 3_600_000).toISOString().slice(0, 10)
}

function dayNum(s: string, name: string): number {
  const t = Date.parse(s + "T00:00:00Z")
  if (!isoDay.test(s) || isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s) throw new UsageError(`--${name} must be a date like 2026-12-01`)
  return t / DAY_MS
}

/** The export window and filters as a query string; refuses what the API would reject (from after to, over 92 days apart). */
export function exportQuery(flags: Record<string, string | true>, today = istToday()): { from: string; to: string; query: string } {
  const known = ["days", "from", "to", "key-id", "model", "status", "q", "out"]
  for (const k of Object.keys(flags)) if (!known.includes(k)) throw new UsageError(`unknown option --${k}`)
  for (const [k, v] of Object.entries(flags)) if (v === true || v === "") throw new UsageError(`--${k} needs a value`)
  const f = flags as Record<string, string>
  let from: string, to: string
  if (f.from || f.to) {
    if (!f.from || !f.to) throw new UsageError("--from and --to go together")
    if (f.days) throw new UsageError("use --days or --from/--to, not both")
    ;[from, to] = [f.from, f.to]
    const span = dayNum(to, "to") - dayNum(from, "from")
    if (span < 0) throw new UsageError("--from is after --to")
    if (span > 92) throw new UsageError("the range is at most 92 days apart (93 days)")
  } else {
    const n = f.days === undefined ? 30 : Number(f.days)
    if (!Number.isInteger(n) || n < 1 || n > 93) throw new UsageError("--days must be a whole number from 1 to 93")
    to = today
    from = new Date((dayNum(today, "to") - (n - 1)) * DAY_MS).toISOString().slice(0, 10)
  }
  if (f.status && f.status !== "ok" && f.status !== "err") throw new UsageError("--status must be ok or err")
  const q = new URLSearchParams({ from, to })
  if (f["key-id"]) q.set("key_id", f["key-id"])
  if (f.model) q.set("model", f.model)
  if (f.status) q.set("status", f.status)
  if (f.q) q.set("q", f.q)
  return { from, to, query: q.toString() }
}

/** GET /usage/export: write the CSV to a file (or stdout with --out -). Returns an exit code. */
export async function exportCommand(cl: Client, argv: string[], io: CliIO, opts: { today?: string; cwd?: string; signal?: AbortSignal } = {}): Promise<number> {
  const { pos, flags } = parseFlags(argv)
  if (pos.length) throw new UsageError(`unexpected argument ${pos[0]}; see rapidcode export --help`)
  const { from, to, query } = exportQuery(flags, opts.today)
  const csv = await cl.text("/usage/export?" + query, opts.signal)
  const rows = Math.max(csv.split(/\r?\n/).filter((l) => l.trim()).length - 1, 0)
  const out = flags.out as string | undefined
  if (out === "-") {
    process.stdout.write(csv.endsWith("\n") ? csv : csv + "\n")
    return 0
  }
  const cwd = opts.cwd ?? process.cwd()
  const file = path.resolve(cwd, out ?? path.join("rapidcode-output", `rapidrouter-usage-${from}-${to}.csv`))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, csv)
  io.out(`Wrote ${rows} row${rows === 1 ? "" : "s"} (${from} to ${to}) to ${path.relative(cwd, file) || file}`)
  if (!rows) io.out(c.dim("No usage in that range."))
  return 0
}
