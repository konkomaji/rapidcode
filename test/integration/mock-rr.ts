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
  /** Runtime keys known to the provisioning routes. */
  keys: any[]
  /** Status polls each video id has had. */
  videoPolls: Map<string, number>
  /** Batches created through POST /batches. */
  batches: Map<string, any>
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

export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
export const WAV = Buffer.concat([Buffer.from("RIFF", "latin1"), Buffer.from([0x24, 0, 0, 0]), Buffer.from("WAVEfmt ", "latin1"), Buffer.alloc(24)])
export const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom", "latin1"), Buffer.alloc(12)])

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
  const keys: any[] = []
  let keySeq = 0
  const MGMT = "Bearer sk-rr-mgmt-test"

  const videoPolls = new Map<string, number>()
  const batches = new Map<string, any>()
  let batchSeq = 0
  const responseCache = new Map<string, string>()

  /** /chat/fanout, /batches*, /tokenize (M5). mock/error-402 fails inside fanout and batches. */
  function efficiency(path: string, body: any, req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const answer = (model: string, msgs: any[], prefix: string) => ({
      id: "gen-x",
      object: "chat.completion",
      model,
      provider: "mockprov",
      choices: [{ index: 0, message: { role: "assistant", content: `${prefix}:${model}:${msgs.length}` }, finish_reason: "stop" }],
      usage: { prompt_tokens: 50, completion_tokens: 5, cost: 0.002 },
    })
    if (path === "/chat/fanout") {
      const models: string[] = Array.isArray(body?.models) ? body.models : []
      if (!models.length || models.length > 4 || body?.stream) return json(res, 400, { ok: false, error: { code: "bad_request", message: "models missing, more than 4 models, or stream:true" } }), true
      const results = models.map((m) =>
        m === "mock/error-402"
          ? { model: m, status: 402, body: { error: { code: "insufficient_balance", message: "Balance too low" } } }
          : { model: m, status: 200, body: answer(m, body.messages ?? [], "fan") },
      )
      return json(res, 200, { ok: true, data: { results } }), true
    }
    if (path === "/presets") return json(res, 401, { ok: false, error: { code: "unauthorized", message: "This endpoint needs a dashboard session" } }), true
    if (path === "/tokenize") {
      const model = String(body?.model ?? "")
      const exact = model.startsWith("openai/")
      return json(res, 200, { ok: true, data: { tokens: 40 + (body?.messages?.length ?? 0), exact, encoding: exact ? "o200k_base" : null } }), true
    }
    const u = new URL(path, "http://x")
    if (!u.pathname.startsWith("/batches")) return false
    const view = (b: any) => ({ id: b.id, object: "batch", status: b.status, discount_pct: 0, request_counts: b.counts, created_at: 1764835200, expires_at: 1764921600, completed_at: b.status === "completed" ? 1764838800 : null })
    if (u.pathname === "/batches" && req.method === "POST") {
      const items: any[] = Array.isArray(body?.requests) ? body.requests : []
      if (!items.length || items.length > 500 || items.some((i) => !i?.body?.model)) return json(res, 400, { ok: false, error: { code: "invalid_batch", message: "Invalid batch" } }), true
      const b = { id: `batch_${++batchSeq}`, status: "queued", items, counts: { total: items.length, completed: 0, failed: 0 }, polls: 0 }
      batches.set(b.id, b)
      return json(res, 200, view(b)), true
    }
    if (u.pathname === "/batches" && req.method === "GET") return json(res, 200, { object: "list", data: [...batches.values()].reverse().map(view) }), true
    const m = u.pathname.match(/^\/batches\/([^/]+)(\/results|\/cancel)?$/)
    const b = m && batches.get(decodeURIComponent(m[1]))
    if (!b) return json(res, 404, { ok: false, error: { code: "not_found", message: "No such batch" } }), true
    const advance = () => {
      if (b.status === "queued") b.status = "running"
      else if (b.status === "running") {
        b.status = "completed"
        b.counts.failed = b.items.filter((i: any) => i.body.model === "mock/error-402").length
        b.counts.completed = b.items.length - b.counts.failed
      }
    }
    if (m![2] === "/cancel") {
      if (["completed", "cancelled", "expired", "failed"].includes(b.status)) return json(res, 409, { ok: false, error: { code: "conflict", message: "Batch already finished" } }), true
      b.status = "cancelled"
      return json(res, 200, view(b)), true
    }
    if (m![2] === "/results") {
      if (b.status === "queued" || b.status === "running") return json(res, 409, { ok: false, error: { code: "conflict", message: "Batch is still queued or running" } }), true
      const lines = b.items.map((i: any) =>
        JSON.stringify(
          i.body.model === "mock/error-402"
            ? { custom_id: i.custom_id, error: { code: "insufficient_balance", message: "Balance too low" } }
            : { custom_id: i.custom_id, response: answer(i.body.model, i.body.messages ?? [], "batch") },
        ),
      )
      res.writeHead(200, { "content-type": "application/x-ndjson" })
      return res.end(lines.join("\n") + "\n"), true
    }
    advance()
    return json(res, 200, view(b)), true
  }

  /**
   * Media endpoints. Magic models: mock/fail (400 before billing), mock/img-url (image by link),
   * mock/vsync (video done at once), mock/vfail (render fails after start), mock/voicefail (502 after STT billed).
   * Files: /files/v.mp4, /files/i.png, /files/page.html (not media), /files/big (over any cap).
   */
  function media(path: string, body: any, req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const origin = `http://${req.headers.host}`
    const model: string = body?.model ?? ""
    const fail = () => json(res, 400, { ok: false, error: { code: "bad_request", message: "the provider rejected the prompt" } })
    if (path.startsWith("/files/")) {
      const f = path.slice(7)
      if (f === "v.mp4") return res.writeHead(200, { "content-type": "video/mp4", "content-length": String(MP4.length) }), res.end(MP4), true
      if (f === "i.png") return res.writeHead(200, { "content-type": "image/png" }), res.end(PNG), true
      if (f === "page.html") return res.writeHead(200, { "content-type": "text/html" }), res.end("<html></html>"), true
      if (f === "big") return res.writeHead(200, { "content-type": "video/mp4", "content-length": String(600 * 1024 * 1024) }), res.end(), true
      return json(res, 404, { ok: false }), true
    }
    if (path === "/images/generations") {
      if (model === "mock/fail") return fail(), true
      const item = model === "mock/img-url" ? { url: origin + "/files/i.png" } : { b64_json: PNG.toString("base64") }
      return json(res, 200, { ok: true, data: { data: Array.from({ length: body?.n ?? 1 }, () => item), cost: 0.02 * (body?.n ?? 1) } }), true
    }
    if (path === "/images/edits") {
      if (model === "mock/fail" || !/^data:image\/(png|jpeg|webp);base64,|^https:\/\//.test(body?.image ?? "")) return fail(), true
      return json(res, 200, { ok: true, data: { data: [{ b64_json: PNG.toString("base64") }], cost: 0.03 } }), true
    }
    if (path === "/audio/speech") {
      if (model === "mock/fail") return fail(), true
      return json(res, 200, { ok: true, data: { model, audio: WAV.toString("base64"), format: "wav", cost: 0.004 } }), true
    }
    if (path === "/audio/transcriptions") {
      if (!body?.audio_b64) return fail(), true
      return json(res, 200, { ok: true, data: { model, text: "hello from the mock", language_code: body.language ?? "en-IN", billed_minutes: 1, cost: 0.006 } }), true
    }
    if (path === "/translate") {
      return json(res, 200, { ok: true, data: { model: "sarvam/mayura", translated_text: `[${body?.target_language_code}] ${body?.input}`, source_language_code: body?.source_language_code ?? "en-IN", cost: 0.001 } }), true
    }
    if (path === "/videos/generations") {
      if (model === "mock/fail") return json(res, 502, { ok: false, error: { code: "provider_error", message: "Video provider failed to start" } }), true
      if (model === "mock/vsync") return json(res, 200, { ok: true, data: { model, id: "vsync_1", status: "done", video: origin + "/files/v.mp4", cost: 0.4 } }), true
      const id = model === "mock/vfail" ? "vid_fail" : model === "mock/vslow" ? "vid_slow" : "vid_1"
      return json(res, 200, { ok: true, data: { model, id, status: "processing", poll: "/v1/videos/generations/status", cost: 0.5 } }), true
    }
    if (path === "/videos/generations/status") {
      const id: string = body?.id ?? ""
      const n = (videoPolls.get(id) ?? 0) + 1
      videoPolls.set(id, n)
      if (id === "vid_fail") return json(res, 200, { ok: true, data: { id, status: "failed", video: null, message: "content policy" } }), true
      if (id === "vid_slow" || n < 2) return json(res, 200, { ok: true, data: { id, status: "processing", progress: 0.5, video: null } }), true
      return json(res, 200, { ok: true, data: { id, status: "done", progress: 1, video: origin + "/files/v.mp4" } }), true
    }
    if (path === "/voice/chat") {
      if (model === "mock/voicefail") return json(res, 502, { ok: false, error: { code: "provider_error", message: "chat stage failed", billed_stages: ["stt"] } }), true
      return json(res, 200, { ok: true, data: { transcript: "what is chai", reply_text: "Tea with spices.", audio_b64: WAV.toString("base64"), audio_mime: "audio/wav", models: { stt: "mock/stt", chat: model || "mock/a", tts: "mock/tts" }, usage: { stt_cost_usd: 0.001, chat_cost_usd: 0.002, tts_cost_usd: 0.003, cost_usd_total: 0.006 } } }), true
    }
    return false
  }

  /** Provisioning, analytics (management key) and /generation (runtime key). */
  function account(path: string, body: any, req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const auth = req.headers.authorization ?? ""
    const u = new URL(path, "http://x")
    if (u.pathname === "/generation") {
      const id = u.searchParams.get("id")
      if (id !== "req_known") json(res, 404, { ok: false, error: { code: "not_found", message: "No generation with that id" } })
      else json(res, 200, { ok: true, data: { id, model: "mock/a", provider_name: "mockprov", created_at: "2026-12-02T10:00:00Z", total_cost: 0.00123, tokens_prompt: 1200, tokens_completion: 80, native_tokens_cached: 1000, latency: 812, status: 200 } })
      return true
    }
    if (u.pathname === "/usage/export") {
      const from = u.searchParams.get("from") ?? ""
      const to = u.searchParams.get("to") ?? ""
      if (!/^\d{4}-\d\d-\d\d$/.test(from) || !/^\d{4}-\d\d-\d\d$/.test(to)) return json(res, 400, { ok: false, error: { code: "bad_request", message: "from and to are required (YYYY-MM-DD)" } }), true
      if (u.searchParams.get("key_id") === "key_missing") return json(res, 404, { ok: false, error: { code: "not_found", message: "key_id is not a key on this account" } }), true
      const head = "date,key_id,model,provider,status,requests,tokens_in,tokens_out,tokens_cached,cost_usd\n"
      const body = from === "2020-01-01" ? "" : `${from},key_1,mock/a,mockprov,ok,12,4800,320,2000,0.0123\n${to},key_1,mock/b,mockprov,err,1,90,0,0,0\n`
      res.writeHead(200, { "content-type": "text/csv", "content-disposition": `attachment; filename=rapidrouter-usage-${from}-${to}.csv` })
      res.end(head + body)
      return true
    }
    const isMgmt = u.pathname.startsWith("/provisioning/") || u.pathname.startsWith("/analytics/")
    if (!isMgmt) return false
    if (auth !== MGMT) return json(res, 401, { ok: false, error: { code: "unauthorized", message: "Missing or invalid management key" } }), true
    if (u.pathname === "/analytics/meta") return json(res, 200, { ok: true, data: { metrics: [{ id: "spend" }, { id: "requests" }], dimensions: [{ id: "model" }], rollups: ["none", "day"] } }), true
    if (u.pathname === "/analytics/query") {
      return json(res, 200, { ok: true, data: { metric: body?.metric ?? "spend", group: body?.group ?? "model", subgroup: null, rollup: "none", label: "Spend", total: 1.5, groups: ["mock/a", "mock/b"], rows: [{ t: null, group: "mock/a", value: 1.25, requests: 40 }, { t: null, group: "mock/b", value: 0.25, requests: 9 }], echo: body } }), true
    }
    if (u.pathname === "/provisioning/keys") {
      if (req.method === "GET") return json(res, 200, { ok: true, data: keys }), true
      if (!body?.name) return json(res, 400, { ok: false, error: { code: "bad_request", message: "name is required" } }), true
      const id = `key_${++keySeq}`
      const k = { id, prefix: `sk-rr-v1-${id}`, spend_usd: "0", limit_spent_usd: 0, limit_remaining_usd: body.limit_usd ?? null, disabled: false, created_at: "2026-12-02T10:00:00Z", last_used_at: null, ...body }
      keys.push(k)
      return json(res, 200, { ok: true, data: { ...k, secret: `sk-rr-v1-secret-${id}` } }), true
    }
    const m = u.pathname.match(/^\/provisioning\/keys\/([^/]+)$/)
    const k = m && keys.find((x) => x.id === decodeURIComponent(m[1]))
    if (!k) return json(res, 404, { ok: false, error: { code: "not_found", message: "Key not found" } }), true
    if (req.method === "GET") return json(res, 200, { ok: true, data: k }), true
    if (req.method === "PATCH") return Object.assign(k, body), json(res, 200, { ok: true, data: k }), true
    if (req.method === "DELETE") return keys.splice(keys.indexOf(k), 1), json(res, 200, { ok: true, data: { id: k.id } }), true
    return false
  }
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
    if (account(path, body, req, res)) return
    if (media(path, body, req, res)) return
    if (efficiency(path, body, req, res)) return
    if (path === "/credits") {
      if (!credits.length) return json(res, 503, { ok: false, error: { code: "unavailable", message: "no balance scripted" } })
      const b = credits.length > 1 ? credits.shift()! : credits[0]
      return json(res, 200, { ok: true, data: { balance_inr: b, transactions: [] } })
    }
    if (path !== "/chat/completions") return json(res, 404, { ok: false, error: { code: "not_found", message: "no route" } })

    const model: string = body?.model ?? ""
    const n = (perModel.get(model) ?? 0) + 1
    perModel.set(model, n)
    const msgs: any[] = body?.messages ?? []
    const sse = { "content-type": "text/event-stream", "x-request-id": `req_${model.replace(/\W/g, "")}_${n}` }

    if (model === "mock/error-402") return json(res, 402, { ok: false, error: { code: "insufficient_balance", message: "Balance too low" } }, { "x-request-id": "req_402" })
    if (model === "mock/key-cap") return json(res, 402, { ok: false, error: { code: "key_cap_reached", message: "limit" } }, { "x-request-id": "req_cap" })
    if (model === "mock/rate-limit" && n === 1) return json(res, 429, { ok: false, error: { code: "rate_limited", message: "slow down" } }, { "retry-after": "0" })

    const auto = model === "rapidrouter/auto" ? { bucket: body?.auto?.cost_tier === "low" ? "light" : "code", chosen: "mock/a" } : undefined
    if (body?.stream !== true) {
      // whole reply; X-RR-Cache replays an identical body free
      const key = JSON.stringify(body)
      const cacheOn = String(req.headers["x-rr-cache"] ?? "") === "true"
      const hit = cacheOn && responseCache.has(key)
      const reply = {
        id: "gen-1",
        object: "chat.completion",
        model: auto?.chosen ?? model,
        provider: "mockprov",
        ...(auto ? { auto_router: auto } : {}),
        choices: [{ index: 0, message: { role: "assistant", content: `whole:${model}:${msgs.length}` }, finish_reason: "stop" }],
        usage: { prompt_tokens: 120, completion_tokens: 8, cost: hit ? 0 : 0.001, prompt_tokens_details: { cached_tokens: 0 } },
      }
      if (cacheOn && !hit) responseCache.set(key, "stored")
      return json(res, 200, reply, { ...(cacheOn ? { "x-rr-cache-status": hit ? "hit" : "miss" } : {}), "x-request-id": sse["x-request-id"] })
    }
    res.writeHead(200, sse)
    if (auto) res.write(chunk({ id: "gen-1", model: auto.chosen, provider: "mockprov", auto_router: auto, choices: [] }))
    const preset = /@preset\/([\w.-]+)/.exec(model)
    if (preset) res.write(chunk({ id: "gen-1", model, preset: { slug: preset[1], version: 3 }, choices: [] }))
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
    videoPolls,
    batches,
    keys,
    chatRequests: () => requests.filter((r) => r.path === "/chat/completions"),
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections()
        server.close(() => r())
      }),
  }
}
