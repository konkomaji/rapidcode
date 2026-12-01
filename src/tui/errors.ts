import { ApiError, redact } from "../core/errors.js"

/** One-line advice for an error: what happened, what it cost, what to do next (blueprint 01 error model, 07 copy tone). */
export function explain(e: unknown): string {
  if (!(e instanceof ApiError)) return redact(e instanceof Error ? e.message : String(e))
  const code = e.code
  const detail = e.message && e.message !== code ? ` (${trimDetail(e.message)})` : ""
  let line: string
  switch (true) {
    case e.status === 0:
      line = `Network error: could not reach Rapid Router. Nothing was billed. Check your connection and try again.${detail}`
      break
    case e.status === 401:
      line = `401 The key was rejected: missing, revoked or disabled. Nothing was billed. Check RAPIDROUTER_API_KEY or run /key.`
      break
    case e.status === 402 && (code === "key_cap_reached" || code === "key_limit_reached"):
      line = `402 This key hit its spending limit. Nothing was billed. Raise the limit in the dashboard, or use another key.`
      break
    case e.status === 402:
      line = `402 The balance is used up. Nothing was billed. Top up with /topup, then check /balance.`
      break
    case e.status === 403 && (code === "budget_exceeded" || code === "workspace_budget_exceeded"):
      line = `403 The account or workspace budget is reached. Nothing was billed. See /usage.`
      break
    case e.status === 403 && code === "guardrail_blocked":
      line = `403 Your guardrail blocked this request. Nothing was billed.${detail}`
      break
    case e.status === 403:
      line = `403 Not allowed for this key.${detail}`
      break
    case e.status === 404:
      line = `404 Unknown or unavailable model. Nothing was billed. Pick another with /model or list them with /models.${detail}`
      break
    case e.status === 429 && code === "free_tier_exhausted":
      line = `429 The free daily quota is used up; it resets at midnight IST. Switch to a paid model with /model.`
      break
    case e.status === 429:
      line = `429 Rate limited after automatic retries. Wait a moment and try again.${detail}`
      break
    case e.status >= 500:
      line = `${e.status} Provider or gateway fault; failover was already tried. Try again or switch model with /model.${detail}`
      break
    default:
      line = `${e.status} ${code}${detail}`
  }
  return redact(line + (e.requestId ? `   (${e.requestId})` : ""))
}

function trimDetail(s: string): string {
  const one = s.replace(/\s+/g, " ").trim()
  return one.length > 160 ? one.slice(0, 159) + "…" : one
}
