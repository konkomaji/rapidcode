# 02. Rapid Router integration contract

Source of truth: Rapid Router's public docs (`/docs`, `/llms-full.txt`) and OpenAPI 3.1 (`/api/openapi.json`). This file records what RapidCode relies on. Re-verify against the live OpenAPI before each release (see [sop/release.md](../sop/release.md)).

## Base and auth

| Item | Value |
| --- | --- |
| Base URL | `https://rapidrouter.ai/api/v1` (override with `RAPIDCODE_BASE_URL`) |
| Inference auth | `Authorization: Bearer sk-rr-v1-...` (also `x-api-key`) |
| Management auth | `Authorization: Bearer sk-rr-mgmt-...`, provisioning and analytics only |
| Session auth | dashboard JWT, account routes only (see [11](11-terminal-parity.md)) |
| Error envelope | `{ "ok": false, "error": { "code", "message" } }` |
| Media envelope | `{ "ok": true, "data": ... }` |
| Anthropic-style base | `https://rapidrouter.ai/api` (no `/v1`; the SDK appends it) |

A management key is rejected by inference routes and a runtime key by provisioning routes. RapidCode keeps them in separate config slots and never sends one where the other is expected.

## Endpoint map

| RapidCode feature | Endpoint | Auth | Notes |
| --- | --- | --- | --- |
| Chat, agent loop | `POST /chat/completions` | key | stream with `stream_options.include_usage` |
| Catalog (chat) | `GET /models` | none | `available`, `pricing`, `capabilities`, `variants` |
| Catalog (media) | `GET /media/models` | none | `{id, kind, provider}` |
| Endpoint health | `GET /models/{id}/endpoints`, `/uptime` | none | per-provider price, latency, 72 h uptime |
| Token estimate | `POST /tokenize` | none | exact for OpenAI models, chars/3.6 estimate otherwise; 30 req/min per IP |
| Image | `POST /images/generations`, `/images/edits` | key | `n` 1 to 4; per-image billing |
| Speech | `POST /audio/speech` | key | per character |
| Transcribe | `POST /audio/transcriptions` | key | `audio_b64`, per minute |
| Translate | `POST /translate` | key | always `sarvam/mayura` |
| Video | `POST /videos/generations`, `/videos/generations/status` | key | async; flat price debited at start |
| Voice chat | `POST /voice/chat` | key | STT + chat + TTS, up to 15 MB audio |
| Compare | `POST /chat/fanout` | key | up to 4 models, each billed |
| Batch | `POST /batches`, `GET /batches/{id}`, `/results`, `/cancel` | key | up to 500 items, 24 h window |
| Balance | `GET /credits` | key | rupees only with a key |
| Spend | `GET /usage/summary`, `/usage/logs`, `/usage/export` | key | this key's own figures |
| Key limit | `GET /auth/key` | key | limit, usage, remaining |
| Per-request detail | `GET /generation` | key | |
| Provisioning | `GET/POST /provisioning/keys`, `GET/PATCH/DELETE /provisioning/keys/{id}` | management | |
| Analytics | `GET /analytics/meta`, `POST /analytics/query` | management | |
| Presets list | `GET /presets` | session | name a preset in `model` or `preset` |
| Anthropic wire | `POST /messages`, `/messages/count_tokens` | key | optional alternate transport |
| OAuth app login | `/oauth/authorize`, `POST /auth/keys` | none | PKCE; yields a runtime key |

## Request shape RapidCode sends

```json
{
  "model": "vendor/model",
  "messages": [ ... ],
  "tools": [ ... ],
  "stream": true,
  "stream_options": { "include_usage": true },
  "transforms": ["middle-out"]
}
```

- Model ids are namespaced `vendor/model`. Suffixes in use: `:free`, `:online`, `:nitro`, `:floor`. `rapidrouter/auto` selects per prompt. `@preset/slug` and `model@preset/slug` call presets.
- `provider` object: `only`, `ignore`, `order`, `sort`, `max_price`, `require_parameters`, `allow_fallbacks`. RapidCode sets `require_parameters: true` whenever tools are sent and exposes the rest via `/route`.
- Optional headers: `Idempotency-Key` (non-streaming only), `X-RR-Cache: true` plus `X-RR-Cache-TTL` (non-streaming), `HTTP-Referer` and `X-Title` (attribution; off by default, because they make an app publicly listed).

## Response fields RapidCode reads

| Field | Use |
| --- | --- |
| `provider` | shown in the turn summary |
| `usage.cost` | USD billed; summed into the session ledger |
| `usage.prompt_tokens_details.cached_tokens` | cache-hit reporting |
| `usage.cost_without_cache` | savings display (present only when saved) |
| `usage.completion_tokens_details.reasoning_tokens` | reasoning transparency |
| `warning.code = reasoning_consumed_budget` | explain empty replies |
| `fallbacks_tried` | show when failover happened |
| `auto_router.{bucket,chosen}` | show which model auto picked |
| `transforms_applied` | tell the user a conversation was trimmed |
| `healing_applied` | count repaired JSON replies |
| `x-request-id`, `traceparent` headers | quoted in every error and in `--debug` |

## Streaming rules

- SSE lines start `data: `; terminate on `data: [DONE]`.
- With `include_usage`, a final chunk has empty `choices` and carries `usage` (including `cost`). Code must not index `choices[0]` blindly.
- Tool call deltas arrive with `index`; accumulate `id`, `function.name`, `function.arguments` by index.
- Gemini 3 attaches `extra_content.google.thought_signature` to tool calls; it must be sent back unchanged.
- On Anthropic models a JSON-schema response arrives as a single chunk.
- Mid-stream errors can arrive as `{ "error": { ... } }` inside `data:`; treat as fatal for the turn.
- Guardrail output checks hold a stream until it ends; keep-alive comments arrive meanwhile. Do not time out on a quiet stream shorter than the request timeout.

## Limits to respect

| Limit | Value | RapidCode behaviour |
| --- | --- | --- |
| Requests per minute per key | 60 to 1,200, grows with balance | back off on 429 using `Retry-After`; show `X-RateLimit-*` in `--debug` |
| In flight per account | 8 to 64 | cap parallel tool-driven requests to 4 |
| Free tier | 50 requests per day (1,000 after $10 lifetime paid), IST reset | detect `free_tier_exhausted`, offer a paid model |
| Free reply cap | 4,096 output tokens | warn on `:free` long outputs |
| PDF | 20 MB per file | refuse larger before upload |
| Audio on `/voice/chat` | 15 MB | refuse larger before upload |
| Batch | 500 items, results kept 30 days | warn on download deadline |
| Usage export | 92-day window | stitch windows |

## Billing semantics to surface

- Price is the provider list price per million tokens; a flat platform fee is charged once at top-up, never per request.
- A failed media generation bills nothing. A video bills at render start.
- A request blocked by a guardrail on input is not billed; a reply withheld on output is billed.
- A cancelled stream bills only what was produced; a cancelled non-streaming request is still billed and its answer can be replayed free for 10 minutes by resending the same body.
- Reasoning tokens are billed as output.
- BYOK requests bill only the platform fee (`"byok": true`).

## Compatibility policy

- Unknown response fields are ignored; missing optional fields never throw.
- Every field above is read defensively (`?.`) because Rapid Router adds fields over time.
- `contract` tests (see [08](08-testing-and-quality.md)) diff a saved copy of the OpenAPI spec against the live one in CI and open an issue on drift.
