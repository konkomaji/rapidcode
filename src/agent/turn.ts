import { Client, StreamAborted, type ChatResult } from "../core/api.js"
import type { Msg } from "../core/sse.js"
import { estimateMessages, needsCompaction, splitForCompaction, summaryMessages, summaryRequest, windowOf } from "../context/context.js"
import { routeExtra, routeHeaders, type RoutePrefs } from "../core/routing.js"
import type { Session } from "../session/session.js"

/** Stable system prompt: first in every request and never edited, so provider prompt caches keep hitting. */
export const SYSTEM_PROMPT = [
  "You are the assistant inside RapidCode, an open-source terminal app for software work. Requests go through Rapid Router, which serves many models.",
  "The conversation may have been started with other models; treat all earlier assistant turns as your own context.",
  "Answer the question first, in plain words. Be concise and concrete: short paragraphs, short lists, code in fenced blocks.",
  "Output is shown in a terminal: use light Markdown (bold, lists, code); no tables wider than 80 columns, no HTML, no emoji decoration.",
  "If you are not sure, say what you do not know instead of guessing. Do not invent files, commands, flags or prices.",
].join("\n")

export interface TurnDeps {
  client: Client
  session: Session
  /** Model for summaries; defaults to the current chat model. */
  compactModel?: string
  /** System prompt; defaults to SYSTEM_PROMPT. Must stay the same for the whole session. */
  system?: string
  /** Routing and response-cache preferences, read on every request. */
  prefs?: () => RoutePrefs
}

export interface TurnOutcome {
  result?: ChatResult
  aborted: boolean
}

/** One chat turn. History stays valid on success, error and abort. */
export async function runChatTurn(
  deps: TurnDeps,
  input: string,
  cb: { onText?: (s: string) => void; onReasoning?: (s: string) => void; signal?: AbortSignal } = {},
): Promise<TurnOutcome> {
  const { client, session } = deps
  const user: Msg = { role: "user", content: input }
  const model = session.model.id
  try {
    const prefs = deps.prefs?.()
    const result = await client.chatStream({
      model,
      messages: [...session.messagesFor(deps.system ?? SYSTEM_PROMPT), user],
      extra: routeExtra(model, prefs),
      headers: routeHeaders(prefs),
      stream: prefs?.responseCacheTtl ? false : undefined,
      signal: cb.signal,
      onText: cb.onText,
      onReasoning: cb.onReasoning,
    })
    session.append([user, result.message], result.autoChosen ?? result.model ?? model)
    session.addUsage(model, "chat", result.usage)
    return { result, aborted: false }
  } catch (e) {
    if (e instanceof StreamAborted) {
      // Keep what the user saw, so the next turn can refer to it. With no text, drop the turn entirely.
      if (e.partial.message.content) {
        session.append([user, { role: "assistant", content: e.partial.message.content + "\n[reply interrupted by user]" }], model)
        if (e.partial.usage) session.addUsage(model, "chat", e.partial.usage)
      }
      return { result: e.partial, aborted: true }
    }
    throw e
  }
}

export interface CompactOutcome {
  compacted: boolean
  before: number
  after: number
  cost: number
  reason?: string
}

/** Summarise older turns into one pair of messages, keeping the last `keepTurns` user turns verbatim. */
export async function compactHistory(
  deps: TurnDeps,
  opts: { keepTurns?: number; focus?: string; signal?: AbortSignal } = {},
): Promise<CompactOutcome> {
  const { client, session } = deps
  const before = estimateMessages(session.history)
  const split = splitForCompaction(session.history, opts.keepTurns ?? 2)
  if (!split) return { compacted: false, before, after: before, cost: 0, reason: "not enough history to compact" }
  const model = deps.compactModel || (session.kind === "chat" ? session.model.id : session.lastChatModel)
  const res = await client.chatStream({ model, messages: summaryRequest(split.head, opts.focus), signal: opts.signal })
  const summary = res.message.content?.trim()
  if (!summary) return { compacted: false, before, after: before, cost: 0, reason: "the summariser returned nothing" }
  const rec = session.addUsage(`${model} · compaction`, "chat", res.usage)
  session.replaceHistory([...summaryMessages(summary), ...split.tail])
  return { compacted: true, before, after: estimateMessages(session.history), cost: rec.cost }
}

/**
 * Called before each chat turn. If history plus the new input passes 80 percent of the current model's
 * window (for example right after switching to a smaller model), older turns are summarised first.
 */
export async function ensureFits(
  deps: TurnDeps,
  input: string,
  notify: (msg: string) => void,
  signal?: AbortSignal,
): Promise<CompactOutcome | undefined> {
  const window = windowOf(deps.session.model)
  const system = deps.system ?? SYSTEM_PROMPT
  const tokens = estimateMessages(deps.session.messagesFor(system)) + estimateMessages([{ role: "user", content: input }])
  if (!needsCompaction(tokens, window)) return undefined
  notify(`context ~${tokens.toLocaleString("en-US")} tokens is over 80% of ${deps.session.model.id}'s ${window!.toLocaleString("en-US")} window; summarising older turns`)
  let out = await compactHistory(deps, { keepTurns: 2, signal })
  const after = estimateMessages(deps.session.messagesFor(system)) + estimateMessages([{ role: "user", content: input }])
  if (needsCompaction(after, window)) out = await compactHistory(deps, { keepTurns: 0, signal })
  return out
}
