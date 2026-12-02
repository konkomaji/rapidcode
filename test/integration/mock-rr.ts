// Minimal fake Rapid Router for offline integration tests (docs/blueprint/08-testing-and-quality.md).
// Scenarios are chosen by magic model ids. Envelopes and field names follow the real API.
import http from "node:http"
import type { AddressInfo } from "node:net"

export interface SeenRequest {
  method: string
  path: string
  headers: http.IncomingHttpHeaders
  body: any
}

export interface Mock {
  url: string
  requests: SeenRequest[]
  chatRequests(): SeenRequest[]
  /** Balances GET /credits returns in turn; the last one repeats. */
  credits: number[]
  close(): Promise<void>
}

export const MOCK_MODELS = {
  data: [
    { id: "mock/a", provider: "mockprov", context_length: 100000, pricing: { input_per_m: 1, output_per_m: 2 }, capabilities: { tools: true } },
    { id: "mock/b", provider: "mockprov", context_length: 100000, pricing: { input_per_m: 3, output_per_m: 4 } },
    { id: "mock/small", provider: "mockprov", context_length: 400 },
    { id: "mock/gone", available: false },
  ],
}
export const MOCK_MEDIA = { ok: true, data: [{ id: "mock/img", kind: "image", provider: "mock" }] }

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

function chunk(obj: unknown): string {
  return `data: ${JSON.stringify(obj)}\n\n`
}

function textChunk(model: string, s: string) {
  return chunk({ id: "gen-1", model, provider: "mockprov", choices: [{ index: 0, delta: { content: s } }] })
}

// mock/nocost reports tokens but no cost, like a provider that does not price the request
function usageChunk(model: string) {
  const priced = model !== "mock/nocost"
  return chunk({
    id: "gen-1",
    model,
    provider: "mockprov",
    choices: [],
    usage: { prompt_tokens: 120, completion_tokens: 8, ...(priced ? { cost: 0.001, cost_without_cache: 0.0015 } : {}), prompt_tokens_details: { cached_tokens: 100 } },
  })
}

export async function startMock(): Promise<Mock> {
  const requests: SeenRequest[] = []
  const perModel = new Map<string, number>()
  const credits: number[] = []
  const server = http.createServer((req, res) => {
    let raw = ""
    req.on("data", (d) => (raw += d))
    req.on("end", () => {
      let body: any
      try {
        body = raw ? JSON.parse(raw) : undefined
      } catch {
        body = raw
      }
      const path = (req.url ?? "").replace(/^\/api\/v1/, "")
      requests.push({ method: req.method ?? "", path, headers: req.headers, body })
      route(path, body, req, res)
    })
  })

  function json(res: http.ServerResponse, status: number, obj: unknown, headers: Record<string, string> = {}) {
    res.writeHead(status, { "content-type": "application/json", ...headers })
    res.end(JSON.stringify(obj))
  }

  function route(path: string, body: any, req: http.IncomingMessage, res: http.ServerResponse) {
    if (path === "/models") return json(res, 200, MOCK_MODELS)
    if (path === "/media/models") return json(res, 200, MOCK_MEDIA)
    if (path === "/credits") {
      if (!credits.length) return json(res, 503, { ok: false, error: { code: "unavailable", message: "no balance scripted" } })
      const b = credits.length > 1 ? credits.shift()! : credits[0]
      return json(res, 200, { ok: true, data: { balance_inr: b, transactions: [] } })
    }
    if (path === "/images/generations") return json(res, 200, { ok: true, data: { data: [{ b64_json: PNG.toString("base64") }], cost: 0.02 } })
    if (path !== "/chat/completions") return json(res, 404, { ok: false, error: { code: "not_found", message: "no route" } })

    const model: string = body?.model ?? ""
    const n = (perModel.get(model) ?? 0) + 1
    perModel.set(model, n)
    const msgs: any[] = body?.messages ?? []
    const sse = { "content-type": "text/event-stream", "x-request-id": `req_${model.replace(/\W/g, "")}_${n}` }

    if (model === "mock/error-402") return json(res, 402, { ok: false, error: { code: "insufficient_balance", message: "Balance too low" } }, { "x-request-id": "req_402" })
    if (model === "mock/key-cap") return json(res, 402, { ok: false, error: { code: "key_cap_reached", message: "limit" } }, { "x-request-id": "req_cap" })
    if (model === "mock/rate-limit" && n === 1) return json(res, 429, { ok: false, error: { code: "rate_limited", message: "slow down" } }, { "retry-after": "0" })

    res.writeHead(200, sse)
    if (String(msgs[0]?.content ?? "").startsWith("You compress conversation history")) {
      res.write(textChunk(model, `SUMMARY(${String(msgs[1]?.content ?? "").length} chars)`))
      res.write(usageChunk(model))
      return res.end("data: [DONE]\n\n")
    }
    if (model === "mock/slow") {
      res.write(textChunk(model, "partial "))
      const t = setTimeout(() => res.end("data: [DONE]\n\n"), 10_000)
      req.on("close", () => clearTimeout(t))
      res.on("close", () => clearTimeout(t))
      return
    }
    if (model === "mock/malformed-sse") {
      res.write(": keep-alive\n\n")
      res.write("data: {not json\n\n")
      res.write("event: ping\n\n")
      res.write(textChunk(model, "survived"))
      res.write(usageChunk(model))
      return res.end("data: [DONE]\n\n")
    }
    if (model === "mock/mid-error") {
      res.write(textChunk(model, "half"))
      res.write(chunk({ error: { code: "provider_error", message: "upstream died", status: 502 } }))
      return res.end()
    }
    // scripted tool calls: a user message "TOOLS:[{name,args,extra?}]" makes the model call those tools;
    // after tool results arrive it answers "done:<tool messages>:<first tool result>"
    const lastMsg = msgs[msgs.length - 1]
    const lastUser = [...msgs].reverse().find((m) => m.role === "user")
    const loopScript = typeof lastUser?.content === "string" && lastUser.content.startsWith("LOOP:") ? lastUser.content.slice(5) : undefined
    if (lastMsg?.role === "tool" && !loopScript) {
      let k = msgs.length - 1
      while (k >= 0 && msgs[k].role === "tool") k--
      const results = msgs.slice(k + 1)
      res.write(textChunk(model, `done:${results.length}:${String(results[0].content).slice(0, 80)}`))
      res.write(usageChunk(model))
      return res.end("data: [DONE]\n\n")
    }
    const script = loopScript
      ? JSON.parse(loopScript)
      : typeof lastMsg?.content === "string" && lastMsg.content.startsWith("TOOLS:")
        ? JSON.parse(lastMsg.content.slice(6))
        : undefined
    if (script) {
      script.forEach((t: any, i: number) => {
        const args = typeof t.raw === "string" ? t.raw : JSON.stringify(t.args ?? {})
        const half = Math.floor(args.length / 2)
        res.write(chunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: i, id: `call_${i}`, type: "function", function: { name: t.name, arguments: args.slice(0, half) }, ...(t.extra ? { extra_content: t.extra } : {}) }] } }] }))
        res.write(chunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: i, function: { arguments: args.slice(half) } }] } }] }))
      })
      res.write(chunk({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }))
      res.write(usageChunk(model))
      return res.end("data: [DONE]\n\n")
    }
    // default: text that proves which model answered and how much history it received, split across writes
    const reply = `ok:${model}:${msgs.length}`
    const whole = textChunk(model, reply.slice(0, 4)) + textChunk(model, reply.slice(4)) + usageChunk(model) + "data: [DONE]\n\n"
    const cut = Math.floor(whole.length / 3)
    res.write(whole.slice(0, cut))
    setTimeout(() => {
      res.write(whole.slice(cut, cut * 2))
      res.end(whole.slice(cut * 2))
    }, 2)
  }

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/api/v1`,
    requests,
    credits,
    chatRequests: () => requests.filter((r) => r.path === "/chat/completions"),
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections()
        server.close(() => r())
      }),
  }
}
