import type { Entry } from "../core/catalog.js"
import type { Msg } from "../core/sse.js"
import { SUMMARY_TAG } from "../session/store.js"

/** Same estimate Rapid Router's /tokenize uses for non-OpenAI families (blueprint 09). */
export const CHARS_PER_TOKEN = 3.6
const PER_MESSAGE_OVERHEAD = 4

/** Compaction starts when the history passes this share of the model window. */
export const COMPACT_AT = 0.8

export function estimateText(s: string | null | undefined): number {
  return s ? Math.ceil(s.length / CHARS_PER_TOKEN) : 0
}

export function estimateMessages(msgs: Msg[]): number {
  let t = 0
  for (const m of msgs) {
    t += PER_MESSAGE_OVERHEAD + estimateText(m.content)
    for (const tc of m.tool_calls ?? []) t += estimateText(tc.function.name) + estimateText(tc.function.arguments)
  }
  return t
}

export function windowOf(e: Entry | undefined): number | undefined {
  return e?.ctx && e.ctx > 0 ? e.ctx : undefined
}

export function needsCompaction(tokens: number, window: number | undefined, ratio = COMPACT_AT): boolean {
  return window !== undefined && tokens > window * ratio
}

/**
 * Split history into an older head (to summarise) and a recent tail (kept verbatim).
 * Cuts only at a user message, so an assistant tool call and its tool results are never separated.
 * Returns undefined when there is nothing older than the kept turns.
 */
export function splitForCompaction(history: Msg[], keepTurns: number): { head: Msg[]; tail: Msg[] } | undefined {
  const users: number[] = []
  history.forEach((m, i) => {
    if (m.role === "user") users.push(i)
  })
  const keep = Math.max(0, keepTurns)
  if (users.length <= keep) return undefined
  const cut = keep === 0 ? history.length : users[users.length - keep]
  if (cut <= 0) return undefined
  return { head: history.slice(0, cut), tail: history.slice(cut) }
}

const MAX_RENDERED_MSG = 20_000

/** Plain-text transcript given to the summariser. */
export function renderTranscript(msgs: Msg[]): string {
  const lines: string[] = []
  for (const m of msgs) {
    let body = m.content ?? ""
    if (body.length > MAX_RENDERED_MSG) body = body.slice(0, MAX_RENDERED_MSG) + "\n[... truncated ...]"
    for (const tc of m.tool_calls ?? []) body += `\n[tool call ${tc.function.name}(${tc.function.arguments.slice(0, 2000)})]`
    const who = m.role === "tool" ? `TOOL RESULT (${m.tool_call_id ?? ""})` : m.role.toUpperCase()
    lines.push(`${who}:\n${body}`)
  }
  return lines.join("\n\n")
}

export const SUMMARY_SYSTEM = [
  "You compress conversation history for a terminal coding assistant so the conversation can continue on any model.",
  "Write a dense summary in bullet points that preserves:",
  "- the user's goals, requirements and preferences",
  "- decisions made and why",
  "- concrete facts: file paths, commands, error messages, values, names",
  "- code or text that later turns may need verbatim",
  "- the current state of the work and open questions or next steps",
  "If the transcript already contains an earlier summary, merge it in. Do not invent anything that is not in the transcript.",
].join("\n")

export function summaryRequest(head: Msg[], focus?: string): Msg[] {
  const ask = (focus ? `Pay special attention to: ${focus}\n\n` : "") + "Transcript to summarise:\n\n" + renderTranscript(head)
  return [
    { role: "system", content: SUMMARY_SYSTEM },
    { role: "user", content: ask },
  ]
}

/** The summary enters history as a user/assistant pair so roles keep alternating on every provider. */
export function summaryMessages(summary: string): Msg[] {
  return [
    { role: "user", content: `${SUMMARY_TAG}\n${summary.trim()}` },
    { role: "assistant", content: "Understood. I have the context from the earlier conversation and will continue from there." },
  ]
}
