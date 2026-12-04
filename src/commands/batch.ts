// Batch API (M5): queue up to 500 chat completions, run within 24 h at standard per-token prices.
// Source: Rapid Router docs "Batch API" and OpenAPI 1.0.0 (/batches, /batches/{id}, /results, /cancel).
import fs from "node:fs"
import path from "node:path"
import type { Client } from "../core/api.js"
import { ApiError } from "../core/errors.js"
import { OUT, safeName } from "../modalities/media.js"
import { c, trunc, usd } from "../tui/ui.js"
import { parseFlags, UsageError, type CliIO } from "./keys.js"

export const BATCH_MAX = 500

export const BATCH_HELP = `rapidcode batch <command>   bulk chat completions, run within 24 hours at standard prices
  submit <file> [--model m] [--system text] [--max-tokens n] [--yes]
                     queue the requests in <file> (JSONL, or plain text: one prompt per line)
  list               your batches, newest first
  status <id>        progress of one batch
  results <id> [--out file]
                     save the results (JSONL) under rapidcode-output/ and summarise them
  cancel <id>        stop a queued or running batch; finished items keep their results
Each JSONL line is one of: {"prompt": "..."}, {"messages": [...]}, {"body": {...}} (a full chat
completion body), each with an optional "custom_id". --model fills in lines without a model.
Items are billed one by one as they run; anything unfinished after 24 hours expires unbilled.`

export interface BatchItem {
  custom_id: string
  body: Record<string, unknown>
}

/** Turn a JSONL or plain-text file into batch items. Throws UsageError naming the bad line. */
export function parseBatchFile(text: string, opts: { model?: string; system?: string; maxTokens?: number } = {}): BatchItem[] {
  const lines = text.split(/\r?\n/).map((l, i) => ({ l: l.trim(), n: i + 1 })).filter((x) => x.l && !x.l.startsWith("#"))
  const items: BatchItem[] = []
  const ids = new Set<string>()
  for (const { l, n } of lines) {
    let j: any
    if (l.startsWith("{")) {
      try {
        j = JSON.parse(l)
      } catch {
        throw new UsageError(`line ${n}: not valid JSON`)
      }
    } else j = { prompt: l }
    let body: Record<string, unknown>
    if (j.body && typeof j.body === "object") body = { ...j.body }
    else if (Array.isArray(j.messages)) body = { messages: j.messages }
    else if (typeof j.prompt === "string" && j.prompt.trim()) body = { messages: [{ role: "user", content: j.prompt }] }
    else throw new UsageError(`line ${n}: needs "prompt", "messages" or "body"`)
    if (j.model && !body.model) body.model = j.model
    if (!body.model && opts.model) body.model = opts.model
    if (!body.model) throw new UsageError(`line ${n}: no model; add "model" to the line or pass --model`)
    if (opts.system && Array.isArray(body.messages) && !(body.messages as any[]).some((m) => m?.role === "system"))
      body.messages = [{ role: "system", content: opts.system }, ...(body.messages as any[])]
    if (opts.maxTokens && body.max_tokens === undefined) body.max_tokens = opts.maxTokens
    if (body.stream) throw new UsageError(`line ${n}: streaming is not supported inside a batch`)
    const id = typeof j.custom_id === "string" && j.custom_id ? j.custom_id : `item-${items.length + 1}`
    if (ids.has(id)) throw new UsageError(`line ${n}: custom_id ${id} is used twice`)
    ids.add(id)
    items.push({ custom_id: id, body })
  }
  if (!items.length) throw new UsageError("the file has no requests")
  if (items.length > BATCH_MAX) throw new UsageError(`${items.length} requests; a batch holds at most ${BATCH_MAX}`)
  return items
}

const when = (t: unknown) => (typeof t === "number" && t > 0 ? new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ") : "-")

export function batchLine(b: any): string {
  const rc = b?.request_counts ?? {}
  const done = `${rc.completed ?? 0}/${rc.total ?? "?"} done${rc.failed ? `, ${rc.failed} failed` : ""}`
  const color = b?.status === "completed" ? c.green : b?.status === "failed" || b?.status === "expired" ? c.red : b?.status === "cancelled" ? c.dim : c.yellow
  return `${String(b?.id ?? "?").padEnd(28)} ${color(String(b?.status ?? "?").padEnd(10))} ${done.padEnd(22)} ${c.dim("created " + when(b?.created_at))}`
}

/** Summarise a results JSONL: counts, cost from each response's usage, and a short preview per item. */
export function summariseResults(jsonl: string): { ok: number; failed: number; cost: number; preview: string[] } {
  let ok = 0
  let failed = 0
  let cost = 0
  const preview: string[] = []
  for (const line of jsonl.split(/\r?\n/)) {
    if (!line.trim()) continue
    let j: any
    try {
      j = JSON.parse(line)
    } catch {
      continue
    }
    const r = j.response?.body ?? j.response
    if (j.error || !r) {
      failed++
      preview.push(`${c.red("✗")} ${j.custom_id}  ${trunc(String(j.error?.message ?? j.error ?? "no response"), 70)}`)
      continue
    }
    ok++
    if (typeof r.usage?.cost === "number") cost += r.usage.cost
    preview.push(`${c.green("✓")} ${j.custom_id}  ${trunc(String(r.choices?.[0]?.message?.content ?? ""), 70)}`)
  }
  return { ok, failed, cost, preview }
}

export async function batchCommand(cl: Client, argv: string[], io: CliIO, opts: { cwd?: string; signal?: AbortSignal } = {}): Promise<number> {
  const [sub, ...rest] = argv
  const { pos, flags } = parseFlags(rest, ["yes"])
  const id = pos[0]
  const need = () => {
    if (!id) throw new UsageError(`rapidcode batch ${sub} <id>`)
    return encodeURIComponent(id)
  }
  const cwd = opts.cwd ?? process.cwd()
  switch (sub) {
    case "submit": {
      if (!id) throw new UsageError("rapidcode batch submit <file> [--model m]")
      const known = ["model", "system", "max-tokens", "yes"]
      for (const k of Object.keys(flags)) if (!known.includes(k)) throw new UsageError(`unknown option --${k}`)
      const file = path.resolve(cwd, id)
      if (!fs.existsSync(file)) throw new UsageError(`file not found: ${id}`)
      const maxTokens = flags["max-tokens"] === undefined ? undefined : Number(flags["max-tokens"])
      if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens < 1)) throw new UsageError("--max-tokens must be a positive whole number")
      const items = parseBatchFile(fs.readFileSync(file, "utf8"), { model: flags.model as string | undefined, system: flags.system as string | undefined, maxTokens })
      const models = [...new Set(items.map((i) => String(i.body.model)))]
      io.out(`${items.length} request${items.length === 1 ? "" : "s"} for ${models.slice(0, 3).join(", ")}${models.length > 3 ? ` and ${models.length - 3} more` : ""}`)
      if (!flags.yes) {
        const ok = await io.confirm("Queue them? Each is billed at the model's normal price as it runs. [y/N] ")
        if (ok === null) throw new UsageError("no terminal to confirm; pass --yes to queue the batch")
        if (!ok) return io.out("cancelled; nothing queued"), 0
      }
      const b = await cl.data("/batches", { requests: items }, "POST", opts.signal)
      io.out(`queued ${c.bold(String(b.id))}  ${c.dim(String(b.status ?? ""))}`)
      if (typeof b.discount_pct === "number" && b.discount_pct > 0) io.out(c.dim(`  discount ${b.discount_pct}%`))
      io.out(c.dim(`  check with: rapidcode batch status ${b.id}   results: rapidcode batch results ${b.id}`))
      return 0
    }
    case "list": {
      const d = await cl.data("/batches", undefined, "GET", opts.signal)
      const rows: any[] = Array.isArray(d) ? d : (d?.data ?? [])
      if (!rows.length) return io.out(c.dim("no batches yet")), 0
      for (const b of rows) io.out(batchLine(b))
      return 0
    }
    case "status": {
      const b = await cl.data(`/batches/${need()}`, undefined, "GET", opts.signal)
      io.out(batchLine(b))
      if (b.expires_at) io.out(c.dim(`  window ends ${when(b.expires_at)}${b.completed_at ? `, finished ${when(b.completed_at)}` : ""}`))
      return 0
    }
    case "cancel": {
      const b = await cl.data(`/batches/${need()}/cancel`, {}, "POST", opts.signal)
      io.out(batchLine(b))
      io.out(c.dim("  items already served keep their results"))
      return 0
    }
    case "results": {
      const enc = need()
      let text: string
      try {
        text = await cl.text(`/batches/${enc}/results`, opts.signal)
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          const b = await cl.data(`/batches/${enc}`, undefined, "GET", opts.signal).catch(() => undefined)
          throw new UsageError(`batch ${id} is still ${b?.status ?? "running"}${b ? ` (${b.request_counts?.completed ?? 0}/${b.request_counts?.total ?? "?"} done)` : ""}; try again later`)
        }
        throw e
      }
      const out = typeof flags.out === "string" ? path.resolve(cwd, flags.out) : path.join(cwd, OUT, `batch-${safeName(id!)}.jsonl`)
      fs.mkdirSync(path.dirname(out), { recursive: true })
      fs.writeFileSync(out, text)
      const s = summariseResults(text)
      io.out(`${s.ok} ok, ${s.failed} failed${s.cost ? `, cost ${usd(s.cost)}` : ""} -> ${path.relative(cwd, out) || out}`)
      for (const l of s.preview.slice(0, 10)) io.out("  " + l)
      if (s.preview.length > 10) io.out(c.dim(`  … ${s.preview.length - 10} more in the file`))
      return 0
    }
    default:
      throw new UsageError(sub ? `unknown batch command ${sub}; see rapidcode batch --help` : BATCH_HELP)
  }
}
