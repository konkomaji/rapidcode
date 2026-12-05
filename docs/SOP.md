# Build SOP: what to build, in what order

This is the master work plan. Each milestone has a goal, deliverables, acceptance criteria and a test gate. Do not start a milestone until the previous gate is green. Design detail lives in [blueprint/](blueprint/).

**Legend:** `[seed]` = a starting module already exists in `src/`. `[new]` = nothing written yet.

## Repository layout (target)

```
src/
  index.ts               CLI entry, arg parsing, mode selection           [seed: stub]
  version.ts
  core/                  Rapid Router client, config, catalog
    api.ts               HTTP, SSE streaming, retry, error mapping        [seed]
    catalog.ts           chat + media model catalog, search               [seed]
    config.ts            paths, env, config file                          [seed]
  agent/                 turn engine: request build, stream, tool loop    [new]
  tools/                 tool registry and built-in tools
    builtin.ts           read, write, edit, list, grep, bash              [seed]
  permissions/           permission modes, rules, approval prompts        [new]
  context/               token estimate, compaction, project memory       [new]
  session/               message history, cost ledger, save/resume        [new]
  modalities/            image, tts, stt, translate, video, voice         [seed: media.ts]
  commands/              slash commands and subcommands
    account.ts           balance, usage, logs, key info, topup            [seed]
  tui/                   rendering, prompt, spinner, colours              [seed: ui.ts]
  mcp/                   MCP client (stdio) for external tools            [new]
test/
  unit/  integration/  fixtures/
docs/
  blueprint/  sop/  adr/
```

## M0. Foundation (complete)

- Repo, licence, contribution and security policy, CI matrix, issue and PR templates
- TypeScript strict, Node built-in test runner, zero runtime dependencies
- Docs: blueprint, SOP, ADRs

**Gate:** `npm run check` passes on Linux, macOS and Windows.

## M1. Interactive chat with live model switching

**Status:** done (merged in PR #5). Also pulled forward: `/context` and `/compact` (M5), session save and resume (M6). Per-project persistent input history is still open.

**Goal:** a usable terminal chat that can change model at any moment.

Deliverables
- REPL loop with history, multi-line (`\` continuation), Ctrl+C abort, double Ctrl+C exit `[new]`
- First-run key onboarding: read `RAPIDROUTER_API_KEY`, else prompt and optionally save to `~/.rapidcode/config.json` (mode 0600) `[new]`
- Streaming chat via `Client.chatStream` `[seed]`
- `/model [query]` fuzzy picker over chat and media models, `/models [kind]`, `/chat` to return to the last chat model `[new]` on top of `catalog.ts` `[seed]`
- Per-turn token and cost line, `/cost` session total, `/clear`, `/help`, `/exit`
- Banner shows current model, kind and working directory

Acceptance
- Switching chat models mid-conversation keeps history and the next reply comes from the new model
- A 401, 402, 403, 404, 429 and 5xx each print a clear one-line explanation plus the `x-request-id`
- Startup to first prompt under 300 ms with a warm catalog cache (see [09](blueprint/09-performance-and-efficiency.md))

Tests: SSE parser unit tests (split chunks, usage-only final chunk, `[DONE]`, mid-stream error), mock-server integration test for a full streamed turn, picker unit tests.

## M2. Agent: tools, permissions, loop

**Status:** implemented on `main`. All three acceptance criteria have tests (`test/integration/agent.test.ts`). Not yet: `/retry` after a dropped stream.

**Goal:** the model can read, edit and run things safely.

Deliverables
- Tool registry with JSON-schema argument validation `[new]` around `tools/builtin.ts` `[seed]`
- Agent loop with step limit, abort, tool result truncation, parallel read-only tool calls `[new]`
- Permission modes `default`, `acceptEdits`, `plan` (read-only), `yolo`; rules file `.rapidcode/permissions.json`; per-call approval prompt with diff preview `[new]`
- Echo tool calls back unchanged, including `extra_content` (Gemini thought signatures) `[seed]`
- Graceful handling of models without tool support (capability flag)

Acceptance
- A write or shell call never runs without approval in `default` mode
- Ctrl+C during a tool run kills the child process and leaves history valid (every tool call has a result)
- `plan` mode cannot change disk state through any tool

Tests: tool unit tests on a temp directory, path-escape tests, permission-matcher table tests, mock-server test of a two-step tool loop.

## M3. Account and money in the terminal

**Goal:** no need to open the dashboard for day-to-day money questions.

**Status:** implemented on `main`. Budget guards (`--max-cost`, `--max-turn-cost`, `/cap`, exit code 4, fail closed on unpriced replies), low-balance warning, `/topup --wait`, `rapidcode keys`, `rapidcode analytics`, `rapidcode request <id>` / `/request`. Both acceptance criteria have tests (`test/integration/agent.test.ts`); key management runs against the mock in `test/integration/account.test.ts`. Request shapes follow the live OpenAPI 1.0.0 (checked 2026-12-02). `rapidcode export` / `/export` (CSV, `/usage/export`). Account rendering is tested against fixtures shaped by the live OpenAPI (`test/fixtures/account/`, checked 2026-12-04). Open: a live check with real keys.

Deliverables (see [11](blueprint/11-terminal-parity.md) for what is API-key, management-key or session-only)
- `/balance`, `/usage [7|30]`, `/logs [n]`, `/key` `[seed: commands/account.ts]`
- `/topup` opens the dashboard; with `--wait` it polls `/credits` until the balance rises, then confirms in the terminal `[new]`
- Budget guards: `--max-cost <usd>` session cap, per-turn token cap, warning at 80 percent, hard stop at 100 percent `[new]`
- Low-balance warning before a turn when balance is under a threshold `[new]`
- `rapidcode keys ...` subcommands using a management key: list, create with limit and allowed models, disable, delete, rotate (create then delete) `[new]`
- `rapidcode analytics ...` using the management key's analytics endpoints `[new]`

Acceptance
- A runaway agent loop stops at the session cap and reports spend
- `/topup --wait` detects a completed payment without the user typing anything

Tests: account command rendering against recorded fixtures, budget-guard unit tests, management-key flow against a mock server.

## M4. Modalities: image, audio, video

**Goal:** every Rapid Router media model usable from the same session.

**Status:** implemented on `main`. One-shot commands with `--model`, mode-follow prompts with the same flags, image edit, video resume, `/voice`, safe downloads, magic-byte types, sanitised non-overwriting outputs, `--no-open`. Mock-server tests for every endpoint, magic-byte and path tests (`test/unit/media.test.ts`, `test/integration/media.test.ts`). Opt-in live suite `npm run smoke` (`test/smoke/media.smoke.ts`) written; not yet run against the live API (needs a key). Request and response shapes follow the live OpenAPI 1.0.0 (checked 2026-12-04). Open: a live smoke run; the picker does not yet flag edit-capable models.

Deliverables `[seed: modalities/media.ts]`
- Mode follows the selected model's kind: typing a prompt while an image model is selected generates an image
- One-shot commands that do not change mode: `/image`, `/say`, `/transcribe`, `/translate`, `/video`, `/voice`, each with `--model`
- Outputs saved under `rapidcode-output/`, opened with the OS viewer, filenames sanitised
- Video: async create then poll; cost shown at start; confirmation before render; resumable by id
- Image edit (`/images/edits`) with a local file input
- Size and content-type checks on downloaded media

Acceptance
- Each of the six kinds round-trips against the live API in the opt-in smoke suite
- A failed generation prints the provider error and bills nothing

Tests: mock-server tests for each endpoint, magic-byte sniffing tests, path-sanitisation tests.

## M5. Efficiency: cost, speed, context

**Goal:** match the best terminal agents on tokens per task.

**Status:** implemented on `main`. Prompt-cache-friendly requests (tested: each request extends the previous one byte for byte, system prompt and tools unchanged), cached tokens, savings and hit rate shown; compaction, `/context [--exact]`, middle-out; `rapidrouter/auto` with `/tier` and `--cost-tier`; `/route`; `/compare` via `/chat/fanout`; `rapidcode batch` and `/batch`; response cache `/cache`. Tests in `test/integration/efficiency.test.ts` and `test/unit/routing.test.ts`; small-window compaction in `test/integration/chat.test.ts`. Shapes from the live OpenAPI 1.0.0 and the public docs (checked 2026-12-04). Open: run `scripts/bench-cache.ts` against an Anthropic model (needs a key); if the ratio is low, add explicit cache breakpoints.

Deliverables (details in [09](blueprint/09-performance-and-efficiency.md))
- Append-only history and stable prefix so prompt caching hits; report `cached_tokens` and `cost_without_cache`
- Context meter and compaction at 80 percent of the model window; `transforms: ["middle-out"]` as the safety net
- `/compact`, `/context`
- `rapidrouter/auto` as a selectable model; `cost_tier` control
- `/compare <prompt>` using `/chat/fanout` to run up to 4 models at once
- `/batch` for bulk jobs via the Batch API
- Response-cache opt-in header for repeat prompts

Acceptance
- On the benchmark script, a 30-turn task shows a cache hit ratio above 70 percent on Anthropic models
- Compaction keeps a task completing on a model with a small window

## Interface (added 2026-12-04)

**Status:** implemented on `main`. Inline full interface in `src/tui/screen.ts`: live region with streamed line, activity line, input box, `/` menu and status bar (model, mode, live ₹ balance and session drop, session spend, context %, cwd); all stdout and stderr routed through it; multi-line input, paste, type-ahead, editing keys. Dialogs (`choose()`) for approvals and yes/no questions, boxed welcome and goodbye panels, session rating on `/exit`, legacy-console glyphs, 50 ms Esc, `RAPIDCODE_KEYLOG`. Plain readline stays for pipes, tests, `TERM=dumb` and `--plain`. Tests in `test/unit/screen.test.ts` drive it through a small VT emulator. Open: manual QA in Windows Terminal, PowerShell, cmd.exe, macOS Terminal, iTerm2 and common Linux terminals (M9 matrix).

## M6. Project memory and customisation

Deliverables
- `RAPIDCODE.md` project instructions loaded into the system prompt; `/init` to create one
- Custom slash commands from `.rapidcode/commands/*.md`
- Session save and resume (`~/.rapidcode/sessions/*.jsonl`), `/resume`, `--continue`
- Presets: `/preset <slug>` calls Rapid Router presets by name
- Hooks: shell commands on events (pre-tool, post-tool, session-start), off unless configured

**Status:** implemented on `main` (2026-12-04). `src/project/instructions.ts` (RAPIDCODE.md/AGENTS.md, root to cwd, user file, 20/40 KB caps), `/init` (agent writes it; `--template` outline), `/memory`; `src/project/commands.ts` (custom commands, namespaces, templates); `src/hooks/hooks.ts` (SessionStart, PreToolUse, PostToolUse; JSON on stdin, RAPIDCODE_* env, exit 2 semantics; project `.rapidcode/hooks.json` trusted per content hash); `/preset` via `@preset/` model forms (listing presets is session-only upstream, so `/preset` links to the dashboard). Session save, `/resume` and `--continue` were done in M1. Tests: `test/unit/project.test.ts`, `test/integration/project.test.ts`. Open: `rapidcode sessions list|purge` subcommand.

## M7. Headless and extensibility

Deliverables
- `rapidcode -p "<prompt>"` non-interactive run; `--output-format text|json|stream-json`; documented exit codes
- MCP client over stdio so any MCP server adds tools; the permission gate applies to them
- Plugin surface kept small and documented

**Status:** done. `-p` with stdin, three output formats, exit codes 0/1/2/3/4/5/130 and `--allow` rules ([headless.md](guide/headless.md)); stdio MCP client with paged `tools/list`, cancellation, timeouts, Windows `.cmd` launchers, `mcp__server__tool` names through the gate, project `mcp.json` trust-gated, `/mcp` ([extending.md](guide/extending.md)); extension surface fixed by [ADR 0007](adr/0007-extension-surface.md). Remote (HTTP) MCP and MCP resources/prompts are not in scope.

## M8. Session-only control plane (depends on Rapid Router)

**Status (2026-12-04, checked against the live OpenAPI spec):** Rapid Router now offers "Sign in with Rapid Router" (OAuth PKCE, `POST /v1/auth/keys`); shipped as `rapidcode login`/`logout`, `/login`/`/logout` and the first-run menu. It returns a runtime key, not a dashboard session, so `/v1/audit` and `/v1/keys` (dashboard session JWT) stay out of reach; budgets, alerts, guardrails, teams and BYOK have no API routes yet. Key management works through the management key (`rapidcode keys`). Unused but available: `/v1/decisions`, `/v1/embeddings`, `/v1/rerank`, `/v1/messages`, `/v1/responses`.

Budgets, alerts, guardrails, teams, presets management, BYOK, audit and the key editor are session-authenticated today. Ship them behind the `AccountPort` interface as soon as Rapid Router offers a terminal-usable credential; until then the parity matrix defines the fallback (deep link to the dashboard section). See [11](blueprint/11-terminal-parity.md) and [upstream requests](blueprint/11-terminal-parity.md#upstream-requests).

## M9. Hardening and 1.0

Deliverables
- Security review against [05](blueprint/05-security-and-threat-model.md); fuzzing of the SSE parser and tool-argument parser
- Windows, macOS, Linux manual QA script; terminal compatibility matrix
- Signed releases with npm provenance, SBOM, reproducible build notes
- Man page and shell completions

**Status:** in progress.
- Done: security review ([review 2026-12](security/review-2026-12.md): one high, three medium and four low findings, all fixed); a seeded fuzz suite for the SSE decoder, chunk accumulator, tool arguments, command splitter and terminal output, run at 12,000 iterations per property in CI; QA script and terminal matrix ([manual-qa.md](sop/manual-qa.md)); release workflow with SHA-pinned actions, a CycloneDX SBOM, `SHA256SUMS`, build attestation and npm provenance; reproducible tarball; man page; completions for bash, zsh, fish and PowerShell; `rapidcode sessions list|purge`.
- Release candidate 1 prepared (2026-12-05): `1.0.0-rc.1`, npm package `@konkomaji/rapidcode` (the unscoped name belongs to another project), API contract checked against the live OpenAPI (no drift), nightly drift workflow added.
- rc.1 published 2026-12-05: npm `@konkomaji/rapidcode@1.0.0-rc.1` (`next` and `latest`), signed provenance, GitHub release with SBOM, checksums and build attestation; the released tarball matches a local rebuild byte for byte.
- Release workflow moved to npm trusted publishing (2026-12-05); first exercised by rc.2.
- Open: run the QA script on all three OSes against it; external review of the permission gate; rc.2; then 1.0.0.

**Gate for 1.0:** all acceptance criteria above met, no open high-severity security issue, two release candidates with no regressions.

## Working agreements

- One milestone item per PR; each PR updates tests, docs and the changelog
- Every item names its owner in the issue before work starts
- Anything needing a Rapid Router API that does not exist is recorded in the parity matrix and raised upstream; the feature ships with the documented fallback
