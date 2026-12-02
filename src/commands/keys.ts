// `rapidcode keys|analytics|request ...`: account control from the shell (M3, blueprint 11).
// keys and analytics need a management key (sk-rr-mgmt-...); request uses the runtime key.
// Shapes follow Rapid Router's OpenAPI 1.0.0 (/api/openapi.json, checked 2026-12-02).
import { ApiError } from "../core/errors.js"
import type { Client } from "../core/api.js"
import { c, trunc } from "../tui/ui.js"

export interface CliIO {
  out(s?: string): void
  err(s: string): void
  /** Answer to a yes/no question; null when there is no terminal to ask. */
  confirm(q: string): Promise<boolean | null>
}

export class UsageError extends Error {}

/** Split argv into positionals and --flags (`--x v`, `--x=v`, bare boolean flags listed in `bools`). */
export function parseFlags(argv: string[], bools: string[] = []): { pos: string[]; flags: Record<string, string | true> } {
  const pos: string[] = []
  const flags: Record<string, string | true> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith("--")) {
      pos.push(a)
      continue
    }
    const eq = a.indexOf("=")
    const name = a.slice(2, eq > 0 ? eq : undefined)
    if (eq > 0) flags[name] = a.slice(eq + 1)
    else if (bools.includes(name)) flags[name] = true
    else {
      const v = argv[++i]
      if (v === undefined) throw new UsageError(`--${name} needs a value`)
      flags[name] = v
    }
  }
  return { pos, flags }
}

const str = (v: string | true | undefined, name: string): string | undefined => {
  if (v === true) throw new UsageError(`--${name} needs a value`)
  return v
}

function usdFlag(v: string | true | undefined, name: string): number | null | undefined {
  const s = str(v, name)
  if (s === undefined) return undefined
  if (s === "off" || s === "none") return null
  const n = Number(s.replace(/^\$/, ""))
  if (!Number.isFinite(n) || n < 0) throw new UsageError(`--${name} must be a USD amount or "off"`)
  return n
}

function listFlag(v: string | true | undefined, name: string): string[] | null | undefined {
  const s = str(v, name)
  if (s === undefined) return undefined
  if (s === "all" || s === "none" || s === "") return null
  return s.split(",").map((x) => x.trim()).filter(Boolean)
}

/** Key settings shared by create and edit. Unknown flags are refused so a typo never silently does nothing. */
export function keySettings(flags: Record<string, string | true>, allowed: string[]): Record<string, unknown> {
  for (const k of Object.keys(flags)) if (!allowed.includes(k)) throw new UsageError(`unknown option --${k}`)
  const body: Record<string, unknown> = {}
  const limit = usdFlag(flags.limit, "limit")
  if (limit !== undefined) body.limit_usd = limit
  const reset = str(flags.reset, "reset")
  if (reset !== undefined) {
    if (!["daily", "weekly", "monthly", "never"].includes(reset)) throw new UsageError("--reset must be daily, weekly, monthly or never")
    body.limit_reset = reset === "never" ? null : reset
  }
  const cap = usdFlag(flags["monthly-cap"], "monthly-cap")
  if (cap !== undefined) body.monthly_cap_usd = cap
  const models = listFlag(flags.models, "models")
  if (models !== undefined) body.allowed_models = models
  const block = listFlag(flags.block, "block")
  if (block !== undefined) body.blocked_models = block
  const rpm = str(flags.rpm, "rpm")
  if (rpm !== undefined) {
    const n = Number(rpm)
    if (rpm === "default") body.rpm = null
    else if (!Number.isInteger(n) || n < 1 || n > 60) throw new UsageError("--rpm must be 1 to 60, or default")
    else body.rpm = n
  }
  const exp = str(flags.expires, "expires")
  if (exp !== undefined) {
    if (exp === "never") body.expires_at = null
    else {
      const d = /^\d+d$/.test(exp) ? new Date(Date.now() + parseInt(exp) * 86_400_000) : new Date(exp)
      if (isNaN(d.getTime())) throw new UsageError("--expires must be a date (2027-01-31), a number of days (30d) or never")
      body.expires_at = d.toISOString()
    }
  }
  const note = str(flags.note, "note")
  if (note !== undefined) body.note = note
  const name = str(flags.name, "name")
  if (name !== undefined) body.name = name
  return body
}

const SETTINGS = ["limit", "reset", "monthly-cap", "models", "block", "rpm", "expires", "note"]

const money = (v: unknown) => (v === null || v === undefined || v === "" ? "none" : "$" + Number(v).toFixed(2))
const day = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 10) : "never")

function keyState(k: any): string {
  if (k.disabled) return c.red("disabled")
  if (k.expires_at && Date.parse(k.expires_at) < Date.now()) return c.yellow("expired")
  return c.green("active")
}

function limitText(k: any): string {
  if (k.limit_usd === null || k.limit_usd === undefined) return "none"
  const left = k.limit_remaining_usd === null || k.limit_remaining_usd === undefined ? "" : `, ${money(k.limit_remaining_usd)} left`
  return `${money(k.limit_usd)}${k.limit_reset ? " " + k.limit_reset : ""}${left}`
}

export function keyLines(k: any): string[] {
  const rows: [string, string][] = [
    ["id", String(k.id ?? "")],
    ["name", String(k.name ?? "")],
    ["prefix", String(k.prefix ?? "")],
    ["state", keyState(k)],
    ["spend", money(k.spend_usd)],
    ["limit", limitText(k)],
    ["monthly cap", money(k.monthly_cap_usd)],
    ["models", Array.isArray(k.allowed_models) ? k.allowed_models.join(", ") : "all"],
    ["blocked", Array.isArray(k.blocked_models) && k.blocked_models.length ? k.blocked_models.join(", ") : "none"],
    ["rpm", k.rpm === null || k.rpm === undefined ? "default" : String(k.rpm)],
    ["expires", day(k.expires_at)],
    ["created", day(k.created_at)],
    ["last used", day(k.last_used_at)],
  ]
  if (k.note) rows.splice(2, 0, ["note", String(k.note)])
  if (k.capture) rows.push(["capture", c.yellow(`on, ${k.capture_days ?? 7} days`)])
  if (k.rotated_from) rows.push(["rotated from", String(k.rotated_from)])
  return rows.map(([a, b]) => `  ${a.padEnd(12)} ${b}`)
}

/** Settings of an existing key in the shape create expects, for rotate. */
export function settingsOf(k: any): Record<string, unknown> {
  const body: Record<string, unknown> = { name: k.name }
  if (k.note) body.note = k.note
  if (k.limit_usd !== null && k.limit_usd !== undefined) body.limit_usd = Number(k.limit_usd)
  if (k.limit_reset) body.limit_reset = k.limit_reset
  if (k.monthly_cap_usd !== null && k.monthly_cap_usd !== undefined) body.monthly_cap_usd = Number(k.monthly_cap_usd)
  if (Array.isArray(k.allowed_models)) body.allowed_models = k.allowed_models
  if (Array.isArray(k.blocked_models)) body.blocked_models = k.blocked_models
  if (typeof k.rpm === "number") body.rpm = k.rpm
  // an expiry must be at least a minute ahead; an expired or near one is dropped rather than failing the rotate
  if (k.expires_at && Date.parse(k.expires_at) > Date.now() + 5 * 60_000) body.expires_at = k.expires_at
  if (typeof k.capture === "boolean") body.capture = k.capture
  if (k.capture && k.capture_days) body.capture_days = k.capture_days
  if (typeof k.guard_pii === "boolean") body.guard_pii = k.guard_pii
  return body
}

function printSecret(io: CliIO, k: any): void {
  io.out(c.bold("  secret       ") + String(k.secret ?? "(not returned)"))
  io.out(c.yellow("  Shown once and not stored anywhere. Copy it now; it cannot be shown again."))
}

const enc = encodeURIComponent

export const KEYS_HELP = `rapidcode keys <command>   manage runtime keys (needs RAPIDROUTER_MANAGEMENT_KEY)

  list                         all keys with state, spend and limit
  show <id>                    one key in full
  create <name> [settings]     new key; the secret is printed once
  edit <id> [settings] [--name <name>]
  limit <id> <usd|off> [--reset daily|weekly|monthly|never]
  disable <id> | enable <id>   a disabled key answers 401 until enabled
  rotate <id> [--yes]          new key with the same settings, then revoke the old one
  delete <id> [--yes]          revoke a key (cannot be undone)

Settings: --limit <usd|off> --reset <period> --monthly-cap <usd|off>
          --models a,b|all --block a,b|none --rpm <1-60|default>
          --expires <date|30d|never> --note <text>`

export async function keysCommand(cl: Client, argv: string[], io: CliIO): Promise<number> {
  const [sub, ...rest] = argv
  const { pos, flags } = parseFlags(rest, ["yes", "json"])
  const json = flags.json === true
  delete flags.json
  const need = (n: number, what: string) => {
    if (pos.length < n) throw new UsageError(`usage: rapidcode keys ${what}`)
  }
  switch (sub) {
    case "list":
    case "ls": {
      const keys: any[] = await cl.data("/provisioning/keys", undefined, "GET")
      if (json) return io.out(JSON.stringify(keys, null, 2)), 0
      if (!keys.length) return io.out(c.dim("no keys")), 0
      io.out(c.dim(`  ${"id".padEnd(14)} ${"name".padEnd(24)} ${"prefix".padEnd(13)} ${"state".padEnd(9)} ${"spend".padStart(10)}  limit`))
      for (const k of keys) {
        const state = keyState(k)
        const pad = " ".repeat(Math.max(0, 9 - state.replace(/\x1b\[[0-9;]*m/g, "").length))
        io.out(`  ${trunc(String(k.id), 14).padEnd(14)} ${trunc(String(k.name ?? ""), 24).padEnd(24)} ${String(k.prefix ?? "").padEnd(13)} ${state}${pad} ${money(k.spend_usd).padStart(10)}  ${limitText(k)}`)
      }
      return 0
    }
    case "show":
    case "get": {
      need(1, "show <id>")
      const k = await cl.data(`/provisioning/keys/${enc(pos[0])}`, undefined, "GET")
      if (json) return io.out(JSON.stringify(k, null, 2)), 0
      for (const l of keyLines(k)) io.out(l)
      return 0
    }
    case "create": {
      need(1, "create <name> [settings]")
      const body = { name: pos.join(" "), ...keySettings(flags, SETTINGS) }
      const k = await cl.data("/provisioning/keys", body, "POST")
      if (json) return io.out(JSON.stringify(k, null, 2)), 0
      io.out(c.green(`created key ${k.id}`))
      for (const l of keyLines(k)) io.out(l)
      printSecret(io, k)
      return 0
    }
    case "edit": {
      need(1, "edit <id> [settings]")
      const body = keySettings(flags, [...SETTINGS, "name"])
      if (!Object.keys(body).length) throw new UsageError("nothing to change; give at least one setting")
      const k = await cl.data(`/provisioning/keys/${enc(pos[0])}`, body, "PATCH")
      io.out(c.green(`updated key ${pos[0]}`))
      for (const l of keyLines(k)) io.out(l)
      return 0
    }
    case "limit": {
      need(2, "limit <id> <usd|off> [--reset period]")
      const body = keySettings({ ...flags, limit: pos[1] }, ["limit", "reset"])
      const k = await cl.data(`/provisioning/keys/${enc(pos[0])}`, body, "PATCH")
      io.out(`  limit        ${limitText(k)}`)
      return 0
    }
    case "disable":
    case "enable": {
      need(1, `${sub} <id>`)
      const k = await cl.data(`/provisioning/keys/${enc(pos[0])}`, { disabled: sub === "disable" }, "PATCH")
      io.out(`${k.name ?? pos[0]}: ${keyState(k)}`)
      return 0
    }
    case "delete":
    case "revoke": {
      need(1, "delete <id> [--yes]")
      if (flags.yes !== true) {
        const ok = await io.confirm(`Revoke key ${pos[0]}? Requests using it fail at once. This cannot be undone. [y/N] `)
        if (ok === null) throw new UsageError("refusing to revoke without a terminal; add --yes")
        if (!ok) return io.out(c.dim("cancelled")), 0
      }
      await cl.data(`/provisioning/keys/${enc(pos[0])}`, undefined, "DELETE")
      io.out(`revoked ${pos[0]}`)
      return 0
    }
    case "rotate": {
      need(1, "rotate <id> [--yes]")
      const old = await cl.data(`/provisioning/keys/${enc(pos[0])}`, undefined, "GET")
      if (flags.yes !== true) {
        const ok = await io.confirm(`Create a replacement for ${old.name ?? pos[0]} and then revoke the old key? [y/N] `)
        if (ok === null) throw new UsageError("refusing to rotate without a terminal; add --yes")
        if (!ok) return io.out(c.dim("cancelled")), 0
      }
      const fresh = await cl.data("/provisioning/keys", settingsOf(old), "POST")
      io.out(c.green(`created replacement ${fresh.id}`))
      printSecret(io, fresh)
      try {
        await cl.data(`/provisioning/keys/${enc(pos[0])}`, undefined, "DELETE")
        io.out(`revoked the old key ${pos[0]}`)
      } catch (e) {
        io.err(c.red(`the new key works, but revoking the old key ${pos[0]} failed: ${(e as Error).message}. Run: rapidcode keys delete ${pos[0]}`))
        return 1
      }
      return 0
    }
    case undefined:
    case "help":
    case "-h":
    case "--help":
      io.out(KEYS_HELP)
      return 0
    default:
      throw new UsageError(`unknown keys command "${sub}". See: rapidcode keys help`)
  }
}

export const ANALYTICS_HELP = `rapidcode analytics [options]   account usage (needs RAPIDROUTER_MANAGEMENT_KEY)

  --metric <m>     spend (default), requests, tokens, tokens_in, tokens_out, tokens_reasoning,
                   tokens_cached, errors, cache_hits, latency_p50
  --by <dim>       model (default), provider, key, app, user, kind, status, preset, day, week, month
  --then <dim>     a second grouping
  --rollup <r>     none (default), day, week, month
  --days <n>       rolling window, default 30, up to 366
  --from <date> --to <date>   inclusive IST dates instead of --days
  --limit <n>      top groups, 1 to 50 (default 10); the rest fold into "Other"
  --json           raw response
rapidcode analytics meta         what the query accepts`

export async function analyticsCommand(cl: Client, argv: string[], io: CliIO): Promise<number> {
  const { pos, flags } = parseFlags(argv, ["json"])
  if (pos[0] === "help" || flags.help) return io.out(ANALYTICS_HELP), 0
  if (pos[0] === "meta") {
    const m = await cl.data("/analytics/meta", undefined, "GET")
    if (flags.json) return io.out(JSON.stringify(m, null, 2)), 0
    io.out(`metrics     ${(m.metrics ?? []).map((x: any) => x.id).join(", ")}`)
    io.out(`dimensions  ${(m.dimensions ?? []).map((x: any) => x.id).join(", ")}`)
    io.out(`rollups     ${(m.rollups ?? []).join(", ")}`)
    return 0
  }
  if (pos.length) throw new UsageError(`unexpected "${pos[0]}". See: rapidcode analytics help`)
  const known = ["metric", "by", "then", "rollup", "days", "from", "to", "limit", "json"]
  for (const k of Object.keys(flags)) if (!known.includes(k)) throw new UsageError(`unknown option --${k}`)
  const body: Record<string, unknown> = {}
  const s = (k: string) => str(flags[k], k)
  if (s("metric")) body.metric = s("metric")
  if (s("by")) body.group = s("by")
  if (s("then")) body.subgroup = s("then")
  if (s("rollup")) body.rollup = s("rollup")
  for (const k of ["days", "limit"]) {
    const v = s(k)
    if (v === undefined) continue
    const n = Number(v)
    if (!Number.isInteger(n) || n < 1) throw new UsageError(`--${k} must be a positive whole number`)
    body[k] = n
  }
  if (s("from")) body.from = s("from")
  if (s("to")) body.to = s("to")
  const d = await cl.data("/analytics/query", body, "POST")
  if (flags.json) return io.out(JSON.stringify(d, null, 2)), 0
  const isSpend = d.metric === "spend"
  const fmt = (v: number) => (isSpend ? "$" + v.toFixed(isSpend && v < 1 ? 4 : 2) : Number.isInteger(v) ? v.toLocaleString("en-US") : v.toFixed(2))
  io.out(c.bold(`${d.label ?? d.metric} by ${d.group}${d.subgroup ? ` then ${d.subgroup}` : ""}`) + (d.total !== null && d.total !== undefined ? c.dim(`   total ${fmt(Number(d.total))}`) : ""))
  const rows: any[] = Array.isArray(d.rows) ? d.rows : []
  if (!rows.length) return io.out(c.dim("  no data in this window")), 0
  for (const r of rows) {
    const label = [r.t, r.group, r.subgroup].filter((x) => x !== null && x !== undefined && x !== "").join("  ")
    io.out(`  ${trunc(label, 52).padEnd(52)} ${fmt(Number(r.value)).padStart(12)}${typeof r.requests === "number" ? c.dim(`  ${r.requests} req`) : ""}`)
  }
  return 0
}

/** GET /generation: one request's cost and tokens, by request id (x-request-id) or log id. */
export async function requestLines(cl: Client, id: string, signal?: AbortSignal): Promise<string[]> {
  const g = await cl.data(`/generation?id=${enc(id)}`, undefined, "GET", signal)
  const n = (v: unknown) => (typeof v === "number" ? v.toLocaleString("en-US") : "n/a")
  const lines = [
    `  id           ${g.id ?? id}`,
    `  model        ${g.model ?? "n/a"}${g.provider_name ? c.dim(` via ${g.provider_name}`) : ""}`,
    `  status       ${g.status ?? "n/a"}`,
    `  when         ${String(g.created_at ?? "").replace("T", " ").slice(0, 19) || "n/a"}`,
    `  cost         ${typeof g.total_cost === "number" ? "$" + g.total_cost.toFixed(6) : "n/a"}`,
    `  tokens       ${n(g.tokens_prompt)} in · ${n(g.tokens_completion)} out${g.native_tokens_cached ? ` · ${n(g.native_tokens_cached)} cached` : ""}${g.native_tokens_reasoning ? ` · ${n(g.native_tokens_reasoning)} reasoning` : ""}`,
    `  latency      ${typeof g.latency === "number" ? g.latency + " ms" : "n/a"}${g.cache_hit ? c.dim("  (response cache hit)") : ""}`,
  ]
  return lines
}

/** Human message for a failed account command. */
export function cliError(e: unknown, management = true): string {
  if (management && e instanceof ApiError && e.status === 401) return `401 ${e.message}. keys and analytics need a management key (sk-rr-mgmt-...) in RAPIDROUTER_MANAGEMENT_KEY${e.requestId ? `   (${e.requestId})` : ""}`
  if (e instanceof ApiError) return `${e.status || "network"} ${e.message}${e.requestId ? `   (${e.requestId})` : ""}`
  return (e as Error)?.message ?? String(e)
}
