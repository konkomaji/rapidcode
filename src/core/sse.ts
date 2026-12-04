import { ApiError } from "./errors.js"

export interface ToolCall {
  id: string
  type: "function"
  function: { name: string; arguments: string }
  extra_content?: unknown
}

export interface Msg {
  role: "system" | "user" | "assistant" | "tool"
  content: string | null
  tool_calls?: ToolCall[]
  tool_call_id?: string
}

export interface Usage {
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
  cost?: number
  cost_without_cache?: number
  prompt_tokens_details?: { cached_tokens?: number }
  completion_tokens_details?: { reasoning_tokens?: number }
}

export interface ChatResult {
  message: Msg
  usage?: Usage
  finish?: string
  provider?: string
  /** Model id the gateway reports (differs from the request for rapidrouter/auto). */
  model?: string
  autoChosen?: string
  /** rapidrouter/auto's prompt class: light, code, indic or heavy. */
  autoBucket?: string
  /** The preset that served the request, with its version. */
  preset?: { slug: string; version?: number }
  transforms?: string[]
  warning?: string
  requestId?: string
  /** X-RR-Cache-Status of a non-streamed reply: miss, hit or hit-hangup. */
  cacheStatus?: string
}

/** Longest SSE line accepted before the stream is treated as broken. */
export const MAX_SSE_LINE = 4 * 1024 * 1024

/**
 * Turns raw stream bytes into SSE `data:` payloads.
 * Handles chunks split mid-line and mid-UTF-8 sequence, CRLF line ends and `:` keep-alive comments.
 */
export class SseDecoder {
  private dec = new TextDecoder()
  private buf = ""

  constructor(private maxLine = MAX_SSE_LINE) {}

  push(chunk: Uint8Array | string): string[] {
    this.buf += typeof chunk === "string" ? chunk : this.dec.decode(chunk, { stream: true })
    const out: string[] = []
    let nl: number
    while ((nl = this.buf.indexOf("\n")) >= 0) {
      const p = this.line(this.buf.slice(0, nl))
      if (p !== undefined) out.push(p)
      this.buf = this.buf.slice(nl + 1)
    }
    if (this.buf.length > this.maxLine) throw new ApiError(502, "sse_line_too_long", "stream line exceeded the size limit")
    return out
  }

  end(): string[] {
    this.buf += this.dec.decode()
    const rest = this.buf
    this.buf = ""
    const p = this.line(rest)
    return p === undefined ? [] : [p]
  }

  private line(raw: string): string | undefined {
    const l = raw.endsWith("\r") ? raw.slice(0, -1) : raw
    if (!l.startsWith("data:")) return undefined
    const payload = l.slice(5).trim()
    return payload || undefined
  }
}

/** Tool calls kept from one reply; a hostile index past this is dropped instead of growing a sparse array. */
export const MAX_TOOL_CALLS = 128

const USAGE_NUMBERS = ["prompt_tokens", "completion_tokens", "total_tokens", "cost", "cost_without_cache"] as const

/** Keep only finite, non-negative numbers from a usage object, so cost math never sees a string or NaN. */
export function cleanUsage(u: any): Usage {
  const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0
  const out: Usage = {}
  for (const k of USAGE_NUMBERS) if (ok(u?.[k])) out[k] = u[k]
  if (ok(u?.prompt_tokens_details?.cached_tokens)) out.prompt_tokens_details = { cached_tokens: u.prompt_tokens_details.cached_tokens }
  if (ok(u?.completion_tokens_details?.reasoning_tokens)) out.completion_tokens_details = { reasoning_tokens: u.completion_tokens_details.reasoning_tokens }
  return out
}

/** Applies OpenAI-style chat chunks to build one assistant message. */
export class ChatAccumulator {
  text = ""
  usage?: Usage
  finish?: string
  provider?: string
  model?: string
  autoChosen?: string
  autoBucket?: string
  preset?: { slug: string; version?: number }
  transforms?: string[]
  warning?: string
  done = false
  private calls: ToolCall[] = []

  constructor(
    private cb: { onText?: (s: string) => void; onReasoning?: (s: string) => void } = {},
  ) {}

  /** Apply one `data:` payload. Throws ApiError for an error object inside the stream. */
  apply(payload: string): void {
    if (payload === "[DONE]") {
      this.done = true
      return
    }
    let j: any // stream chunks are untyped JSON; every field is read defensively
    try {
      j = JSON.parse(payload)
    } catch {
      return
    }
    if (!j || typeof j !== "object") return
    if (j.error) {
      const e = j.error
      throw new ApiError(typeof e.status === "number" ? e.status : 502, String(e.code ?? e.type ?? "stream_error"), String(e.message ?? "stream error"))
    }
    if (typeof j.provider === "string") this.provider = j.provider
    if (typeof j.model === "string") this.model = j.model
    if (j.usage && typeof j.usage === "object") this.usage = cleanUsage(j.usage)
    if (typeof j.auto_router?.chosen === "string") this.autoChosen = j.auto_router.chosen
    if (typeof j.auto_router?.bucket === "string") this.autoBucket = j.auto_router.bucket
    if (typeof j.preset?.slug === "string") this.preset = { slug: j.preset.slug, ...(typeof j.preset.version === "number" ? { version: j.preset.version } : {}) }
    if (Array.isArray(j.transforms_applied)) this.transforms = j.transforms_applied.map(String)
    if (typeof j.warning?.code === "string") this.warning = j.warning.code
    const ch = Array.isArray(j.choices) ? j.choices[0] : undefined
    if (!ch) return
    if (ch.finish_reason) this.finish = String(ch.finish_reason)
    const d = ch.delta ?? ch.message ?? {}
    const r = d.reasoning_content ?? d.reasoning
    if (typeof r === "string" && r) this.cb.onReasoning?.(r)
    if (typeof d.content === "string" && d.content) {
      this.text += d.content
      this.cb.onText?.(d.content)
    }
    const whole = !ch.delta && Boolean(ch.message)
    const tcs: any[] = Array.isArray(d.tool_calls) ? d.tool_calls : []
    for (let k = 0; k < tcs.length; k++) {
      const tc = tcs[k]
      if (!tc || typeof tc !== "object") continue
      // a whole (non-streamed) message lists calls without index; streamed deltas carry one
      const i = typeof tc.index === "number" ? tc.index : whole ? k : 0
      if (!Number.isInteger(i) || i < 0 || i >= MAX_TOOL_CALLS) continue
      const cur = (this.calls[i] ??= { id: "", type: "function", function: { name: "", arguments: "" } })
      if (typeof tc.id === "string" && tc.id) cur.id = tc.id.slice(0, 200)
      if (typeof tc.function?.name === "string") cur.function.name = (cur.function.name + tc.function.name).slice(0, 200)
      if (typeof tc.function?.arguments === "string") cur.function.arguments += tc.function.arguments
      // Gemini 3 thought signatures must be echoed back unchanged
      if (tc.extra_content !== undefined) cur.extra_content = tc.extra_content
    }
  }

  result(requestId?: string): ChatResult {
    const tool_calls = this.calls.filter(Boolean).map((t, i) => ({ ...t, id: t.id || `call_${Date.now()}_${i}` }))
    const message: Msg = { role: "assistant", content: this.text || null }
    if (tool_calls.length) message.tool_calls = tool_calls
    return {
      message,
      usage: this.usage,
      finish: this.finish,
      provider: this.provider,
      model: this.model,
      autoChosen: this.autoChosen,
      autoBucket: this.autoBucket,
      preset: this.preset,
      transforms: this.transforms,
      warning: this.warning,
      requestId,
    }
  }
}
