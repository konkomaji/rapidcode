# 11. Terminal parity: doing everything from the shell

The goal is complete access to Rapid Router from the terminal. What is possible depends on which credential Rapid Router accepts for each operation. This page maps every capability to the credential it needs, what RapidCode ships, and the fallback where no terminal-usable credential exists.

Credential tiers (from Rapid Router's OpenAPI security schemes):

| Tier | Credential | Obtained how | Terminal-native |
| --- | --- | --- | --- |
| A | Runtime API key `sk-rr-v1-...` (Bearer or `x-api-key`) | Dashboard, API keys; or OAuth PKCE | yes |
| B | Management key `sk-rr-mgmt-...` (provisioning and analytics only) | Dashboard, Keys | yes |
| C | Dashboard session JWT | browser login | not offered by Rapid Router for CLI use |
| D | Website only | browser | no API |

## Parity matrix

| Capability | Tier | RapidCode command | Status |
| --- | --- | --- | --- |
| Chat, tools, streaming, structured output | A | session, `-p` | M1, M2 |
| Anthropic-format and Responses-format calls | A | `--wire anthropic\|responses` | M5 |
| Image, speech, transcription, translation, video, voice | A | `/image`, `/say`, `/transcribe`, `/translate`, `/video`, `/voice` | done (M4) |
| Fanout compare, Batch API | A | `/compare`, `batch` | done (M5) |
| Embeddings, rerank, decisions | A | `rapidcode embed`, `rerank`, `decide` | M7 |
| Model catalogue, endpoints, uptime | none | `models`, `/models` | M1 |
| Token estimate | none | `/context`, `/context --exact` | done (M5) |
| Balance and ledger | A | `balance` | seeded, M3 |
| Usage summary, request logs, CSV export | A | `usage`, `logs`, `export` | done (M3) |
| This key's limit and spend | A | `key` | seeded, M3 |
| Per-request detail (`/generation`) | A | `rapidcode request <id>`, `/request` | done (M3) |
| Create, list, limit, disable, delete, rotate runtime keys | B | `keys ...` | done (M3) |
| Analytics queries | B | `analytics ...` | done (M3) |
| OAuth "sign in with Rapid Router" for apps | none | `rapidcode login --app` | M6 |
| Top up credits (UPI or card, GST invoice) | D | `topup [--wait]` | done (M3): opens browser, polls balance |
| Account budget (daily, weekly, monthly) | C | `budget` | M8, fallback deep link |
| Spend alerts, anomaly alerts | C | `alerts` | M8, fallback deep link |
| Release radar | C | `radar` | M8, fallback deep link |
| Guardrails create, assign, test, events | C | `guardrails ...` | M8, fallback deep link |
| Presets create and version | C | `preset` (use is Tier A) | use: M6; manage: M8 |
| Teams, invites, roles, shared balance | C | `team ...` | M8, fallback deep link |
| Key editor (capture, allowed models, caps) beyond provisioning | C | `keys edit` | provisioning covers most; rest M8 |
| BYOK provider keys | C | `byok` | M8, fallback deep link |
| Audit log | C | `audit` | M8, fallback deep link |
| Request capture read (`/logs/:id/body`) | C | `capture` | M8 |
| Billing details, invoices | D | `invoices` | opens browser |

## How RapidCode handles each tier

**Tier A and B** are implemented directly. Keys live in separate slots; a management key is never sent to inference routes.

**Tier C** (session-only) is built behind one interface so the day Rapid Router offers a suitable credential, nothing else changes:

```ts
interface AccountPort {
  getBudget(): Promise<Budget>;       setBudget(b: Budget): Promise<void>
  listAlerts(): Promise<Alerts>;      setAlerts(a: Alerts): Promise<void>
  listGuardrails(): Promise<Guardrail[]> ...
}
class SessionAccountPort implements AccountPort { /* uses a session credential when available */ }
class DeepLinkAccountPort implements AccountPort { /* opens the matching dashboard page */ }
```

`DeepLinkAccountPort` is the default. It prints what would be changed, opens the dashboard section, and where possible waits and re-reads state to confirm. It never scrapes the website, never asks for the user's dashboard password, and never stores or replays browser cookies. A session credential is accepted only if Rapid Router documents one for command-line use (for example a personal access token or a device-code login).

**Tier D** opens the browser and, for money, polls Tier A state to confirm the result.

## Top-up flow (terminal-assisted)

```
$ rapidcode topup --wait
Balance now ₹ 412.50
Opening https://rapidrouter.ai/dashboard ... pay with UPI or card, GST invoice included.
Waiting for payment (Ctrl+C to stop watching)...
Credit received: +₹ 1,000.00   Balance ₹ 1,412.50
```

Implementation: record the starting balance and the latest ledger row, open the page, poll `GET /credits` every 5 s with a 15 minute ceiling, report the first positive ledger row of kind top-up. No card or UPI data ever touches RapidCode.

## Upstream requests

Things that would give a fuller terminal experience, in priority order. They are suggestions for Rapid Router, tracked here so they can be raised politely and referenced in issues:

1. A command-line credential for account routes (personal access token with scopes, or OAuth device-code flow) so Tier C becomes terminal-native. Partly met (2026-12): "Sign in with Rapid Router" (OAuth PKCE) now gives a runtime key from the browser, used by `rapidcode login`; account routes that need a dashboard session (`/v1/audit`, `/v1/keys`) still have no terminal credential
2. A documented top-up API or hosted-checkout link endpoint that returns a payment URL and an order id, so `topup` can deep-link straight to a prefilled amount
3. A webhook or polling endpoint for payment status by order id
4. Scope controls on runtime keys (read-only account endpoints, no inference)
5. Official streaming `usage` event for media endpoints

Until any of these exist, RapidCode ships the fallback and does not work around the restriction.

## Principle

Complete access means: everything Rapid Router lets an authenticated client do, RapidCode exposes as a command. Where Rapid Router offers no client credential, RapidCode says so plainly and hands the user to the right page, instead of pretending or circumventing.
