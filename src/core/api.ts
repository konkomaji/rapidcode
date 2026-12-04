import { BASE } from "./config.js"
import { ApiError, isAbort } from "./errors.js"
import { ChatAccumulator, SseDecoder, type ChatResult, type Msg } from "./sse.js"

export { ApiError } from "./errors.js"
export type { ChatResult, Msg, ToolCall, Usage } from "./sse.js"

async function errorFrom(res: Response): Promise<ApiError> {
  const text = await res.text().catch(() => "")
  let code = "http_" + res.status
  let msg = text.slice(0, 300)
  let details: Record<string, unknown> | undefined
  try {
    const j = JSON.parse(text)
    if (j?.error) {
      code = j.error.code ?? j.error.type ?? code
      msg = j.error.message ?? msg
      if (typeof j.error === "object") details = j.error
    }
  } catch {
    /* keep raw text */
  }
  return new ApiError(res.status, String(code), String(msg || res.statusText), res.headers.get("x-request-id") ?? undefined, details)
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const t = setTimeout(resolve, ms)
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t)
        reject(signal.reason)
      },
      { once: true },
    )
  })
}

/** Thrown when the caller aborts a stream. Carries whatever text arrived before the abort. */
export class StreamAborted extends Error {
  constructor(public partial: ChatResult) {
    super("aborted")
    this.name = "StreamAborted"
  }
}

export interface ClientOptions {
  base?: string
  /** Base delay for 429/502/503 retries when no Retry-After is sent. */
  retryBaseMs?: number
  maxRetries?: number
  fetch?: typeof fetch
}

/** The project page sent as HTTP-Referer for Rapid Router app attribution. */
export const APP_URL = "https://konkomaji.com/rapidcode/"

export class Client {
  readonly base: string
  private retryBaseMs: number
  private maxRetries: number
  private fetchImpl: typeof fetch

  constructor(
    public key: string,
    opts: ClientOptions = {},
  ) {
    this.base = (opts.base ?? BASE).replace(/\/$/, "")
    this.retryBaseMs = opts.retryBaseMs ?? 1500
    this.maxRetries = opts.maxRetries ?? 2
    this.fetchImpl = opts.fetch ?? fetch
  }

  private headers() {
    // app attribution (Rapid Router docs: /docs/attribution); both headers are stripped before the provider
    return { Authorization: `Bearer ${this.key}`, "Content-Type": "application/json", "HTTP-Referer": APP_URL, "X-Title": "RapidCode" }
  }

  private async fetchRetry(path: string, init: RequestInit): Promise<Response> {
    const signal = init.signal ?? undefined
    for (let attempt = 0; ; attempt++) {
      let res: Response
      try {
        res = await this.fetchImpl(this.base + path, init)
      } catch (e) {
        if (isAbort(e) || signal?.aborted) throw e
        throw new ApiError(0, "network", `could not reach ${this.base}: ${(e as Error).message}`)
      }
      if (res.ok) return res
      if ([429, 502, 503].includes(res.status) && attempt < this.maxRetries) {
        const ra = Number(res.headers.get("retry-after"))
        await res.body?.cancel().catch(() => {})
        await sleep(Math.min(ra > 0 ? ra * 1000 : this.retryBaseMs * (attempt + 1), 8000), signal)
        continue
      }
      throw await errorFrom(res)
    }
  }

  /** Raw JSON call. Returns the parsed body. */
  async call<T = any>(path: string, body?: unknown, method = "POST", signal?: AbortSignal): Promise<T> {
    const res = await this.fetchRetry(path, {
      method,
      headers: this.headers(),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
    return (await res.json()) as T
  }

  /** Call that returns the { ok, data } envelope's data. */
  async data<T = any>(path: string, body?: unknown, method = "POST", signal?: AbortSignal): Promise<T> {
    const j = await this.call<any>(path, body, method, signal)
    return (j && typeof j === "object" && "data" in j ? j.data : j) as T
  }

  /** Non-streamed chat completion, turned into the same ChatResult as a stream. */
  private async chatWhole(opts: {
    model: string
    messages: Msg[]
    tools?: unknown[]
    extra?: Record<string, unknown>
    signal?: AbortSignal
    onText?: (s: string) => void
    onReasoning?: (s: string) => void
    headers?: Record<string, string>
  }): Promise<ChatResult> {
    const body: Record<string, unknown> = { ...opts.extra, model: opts.model, messages: opts.messages, transforms: ["middle-out"] }
    if (opts.tools?.length) body.tools = opts.tools
    let res: Response
    try {
      res = await this.fetchRetry("/chat/completions", { method: "POST", headers: { ...this.headers(), ...opts.headers }, body: JSON.stringify(body), signal: opts.signal })
    } catch (e) {
      if (isAbort(e) || opts.signal?.aborted) throw new StreamAborted(new ChatAccumulator().result())
      throw e
    }
    const requestId = res.headers.get("x-request-id") ?? undefined
    let j: any
    try {
      j = await res.json()
    } catch (e) {
      if (isAbort(e) || opts.signal?.aborted) throw new StreamAborted(new ChatAccumulator().result(requestId))
      throw new ApiError(502, "bad_body", "the reply was not JSON", requestId)
    }
    const acc = new ChatAccumulator({ onText: opts.onText, onReasoning: opts.onReasoning })
    acc.apply(JSON.stringify(j && typeof j === "object" && "data" in j && !("choices" in j) ? j.data : j))
    const out = acc.result(requestId)
    out.cacheStatus = res.headers.get("x-rr-cache-status") ?? undefined
    return out
  }

  /** GET that returns the body as text (CSV downloads). */
  async text(path: string, signal?: AbortSignal): Promise<string> {
    const res = await this.fetchRetry(path, { method: "GET", headers: this.headers(), signal })
    return await res.text()
  }

  async chatStream(opts: {
    model: string
    messages: Msg[]
    tools?: unknown[]
    extra?: Record<string, unknown>
    signal?: AbortSignal
    onText?: (s: string) => void
    onReasoning?: (s: string) => void
    /** Extra request headers (response cache). */
    headers?: Record<string, string>
    /** false asks for the whole reply at once (needed for the response cache). Default true. */
    stream?: boolean
  }): Promise<ChatResult> {
    if (opts.stream === false) return this.chatWhole(opts)
    const body: Record<string, unknown> = {
      ...opts.extra,
      model: opts.model,
      messages: opts.messages,
      stream: true,
      stream_options: { include_usage: true },
      transforms: ["middle-out"],
    }
    if (opts.tools?.length) body.tools = opts.tools
    const res = await this.fetchRetry("/chat/completions", {
      method: "POST",
      headers: { ...this.headers(), ...opts.headers },
      body: JSON.stringify(body),
      signal: opts.signal,
    })
    const requestId = res.headers.get("x-request-id") ?? undefined
    if (!res.body) throw new ApiError(502, "no_body", "empty response body", requestId)

    const acc = new ChatAccumulator({ onText: opts.onText, onReasoning: opts.onReasoning })
    const sse = new SseDecoder()
    const reader = res.body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        for (const p of sse.push(value)) acc.apply(p)
        if (acc.done) break
      }
      for (const p of sse.end()) acc.apply(p)
    } catch (e) {
      if (isAbort(e) || opts.signal?.aborted) throw new StreamAborted(acc.result(requestId))
      if (e instanceof ApiError && !e.requestId) e.requestId = requestId
      if (e instanceof ApiError) throw e
      throw new ApiError(0, "network", `stream interrupted: ${(e as Error).message}`, requestId)
    } finally {
      reader.cancel().catch(() => {})
    }
    return acc.result(requestId)
  }
}
