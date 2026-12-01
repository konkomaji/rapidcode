import { BASE } from "./config.js"

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}

async function errorFrom(res: Response): Promise<ApiError> {
  const text = await res.text()
  let code = "http_" + res.status
  let msg = text.slice(0, 300)
  try {
    const j = JSON.parse(text)
    if (j?.error) {
      code = j.error.code ?? j.error.type ?? code
      msg = j.error.message ?? msg
    }
  } catch {
    /* keep raw text */
  }
  return new ApiError(res.status, code, msg)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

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
  cost?: number
  prompt_tokens_details?: { cached_tokens?: number }
}

export class Client {
  constructor(public key: string) {}

  private headers() {
    return { Authorization: `Bearer ${this.key}`, "Content-Type": "application/json" }
  }

  private async fetchRetry(path: string, init: RequestInit): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(BASE + path, init)
      if (res.ok) return res
      if ([429, 502, 503].includes(res.status) && attempt < 2) {
        const ra = Number(res.headers.get("retry-after"))
        await sleep(Math.min(ra > 0 ? ra * 1000 : 1500 * (attempt + 1), 8000))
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
  async data<T = any>(path: string, body?: unknown, method = "POST"): Promise<T> {
    const j = await this.call<any>(path, body, method)
    return (j && typeof j === "object" && "data" in j ? j.data : j) as T
  }

  async chatStream(opts: {
    model: string
    messages: Msg[]
    tools?: unknown[]
    signal?: AbortSignal
    onText: (s: string) => void
    onReasoning?: (s: string) => void
  }): Promise<{ message: Msg; usage?: Usage; finish?: string; provider?: string }> {
    const body: Record<string, unknown> = {
      model: opts.model,
      messages: opts.messages,
      stream: true,
      stream_options: { include_usage: true },
      transforms: ["middle-out"],
    }
    if (opts.tools?.length) body.tools = opts.tools
    const res = await this.fetchRetry("/chat/completions", {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
      signal: opts.signal,
    })
    if (!res.body) throw new ApiError(502, "no_body", "empty response body")

    let text = ""
    let usage: Usage | undefined
    let finish: string | undefined
    let provider: string | undefined
    const calls: ToolCall[] = []

    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ""
    const handle = (line: string) => {
      if (!line.startsWith("data:")) return
      const payload = line.slice(5).trim()
      if (!payload || payload === "[DONE]") return
      let j: any
      try {
        j = JSON.parse(payload)
      } catch {
        return
      }
      if (j.error) throw new ApiError(j.error.status ?? 502, j.error.code ?? "stream_error", j.error.message ?? "stream error")
      if (j.provider) provider = j.provider
      if (j.usage) usage = j.usage
      const ch = j.choices?.[0]
      if (!ch) return
      if (ch.finish_reason) finish = ch.finish_reason
      const d = ch.delta ?? {}
      const r = d.reasoning_content ?? d.reasoning
      if (typeof r === "string" && r) opts.onReasoning?.(r)
      if (typeof d.content === "string" && d.content) {
        text += d.content
        opts.onText(d.content)
      }
      for (const tc of d.tool_calls ?? []) {
        const i = tc.index ?? 0
        const cur = (calls[i] ??= { id: "", type: "function", function: { name: "", arguments: "" } })
        if (tc.id) cur.id = tc.id
        if (tc.function?.name) cur.function.name += tc.function.name
        if (tc.function?.arguments) cur.function.arguments += tc.function.arguments
        // Gemini 3 thought signatures must be echoed back unchanged
        if (tc.extra_content) cur.extra_content = tc.extra_content
      }
    }

    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let nl: number
      while ((nl = buf.indexOf("\n")) >= 0) {
        handle(buf.slice(0, nl).trim())
        buf = buf.slice(nl + 1)
      }
    }
    if (buf.trim()) handle(buf.trim())

    const tool_calls = calls.filter(Boolean).map((t, i) => ({ ...t, id: t.id || `call_${Date.now()}_${i}` }))
    const message: Msg = { role: "assistant", content: text || null }
    if (tool_calls.length) message.tool_calls = tool_calls
    return { message, usage, finish, provider }
  }
}
