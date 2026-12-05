# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com) and versions follow [SemVer](https://semver.org).

## [Unreleased]

### Changed
- Releases publish to npm through trusted publishing (OIDC) from the `npm` GitHub environment; no npm token is stored
- Contact address for questions, conduct and security reports: hello@konkomaji.com (SECURITY, CODE_OF_CONDUCT, CONTRIBUTING, README, man page, package.json)

## [1.0.0-rc.1] - 2026-12-05

First release candidate for 1.0. Published to npm as `@konkomaji/rapidcode` under the `next` tag; the command is `rapidcode`.

### Added
- npm package `@konkomaji/rapidcode` with provenance, a CycloneDX SBOM, `SHA256SUMS` and a GitHub build attestation on each release
- The npm package runs no install scripts (the `prepare` build step is gone; clones run `npm run build`)
- Nightly `api-drift` workflow and `scripts/api-drift.mjs`: compare Rapid Router's live OpenAPI with `test/fixtures/openapi.snapshot.json` (51 operations, version 1.0.0, no drift on 2026-12-05)

### Changed
- Full interface: approvals and yes/no questions open as a dialog box (arrows and Enter, number keys, letter keys, Esc for no) instead of a typed `[y/N]` answer; piped input and `--plain` keep a text question
- Full interface: the session starts on a clear window with a boxed welcome panel (small RapidCode mark, model, folder, tools, tips); the input sits in a rounded box with a key-hint line under it
- Esc reacts after 50 ms instead of 500 ms
- New logo: two chevrons, white then green (`assets/`); the welcome panel draws it in block characters
- Colours follow the logo: accents (prompt, selection, tool dots, dialog borders, model) in green #42D392 where the terminal has 24-bit colour, bright green elsewhere
- Tool lines read like Claude Code: `● Update(src/a.ts)`, `● Bash(npm test)`, then `⎿  Updated src/a.ts with 2 additions and 1 removal` and the numbered diff (shown after the change when no approval box showed it already)
- The activity line shows a green star that grows and shrinks: `✻ Thinking… (3s · esc to interrupt)`
- Diffs in approvals show line numbers, with removed lines on a red background and added lines on green
- The old Windows console (cmd without Windows Terminal) gets square corners and an ASCII spinner, which its fonts can show
- The model is told which model it is, so "which model are you?" gets a straight answer; the base prompt asks for plain, answer-first replies

### Added
- Sign in with Rapid Router: `rapidcode login` opens the browser, you approve, and a key on your account is saved for you (OAuth with PKCE, one-time localhost callback). `rapidcode logout`, `/login` and `/logout` too. The first start without a key shows a login-method menu (sign in, or paste a key), like Claude Code
- Requests carry Rapid Router's app attribution headers (`X-Title: RapidCode`, `HTTP-Referer`)
- Goodbye panel on exit: session cost, a link to star the project on GitHub (with the star count, fetched at most once a day; `RAPIDCODE_NO_STARS=1` turns it off) and a feedback link
- README rewritten for first-time users: banner, badges, a 3-step install that works on npm 11, a screen preview, feature cards, FAQ and project status; the Rapid Router logo is no longer shown (RapidCode uses its own mark)
- Session rating on `/exit` (1 Bad, 2 Fine, 3 Good), saved only to `~/.rapidcode/feedback.jsonl`; `RAPIDCODE_NO_FEEDBACK=1` turns it off
- `RAPIDCODE_KEYLOG`: records raw key input to a file for terminal debugging

### Security
- Permission gate: an allowed command could carry a second command past the gate (backslash-escaped quotes, a carriage return that PowerShell reads as a new line, PowerShell `(...)` and `@(...)` subexpressions); one form also got past a deny rule. Every line break now separates commands; escapes, subexpressions, parentheses, unclosed quotes and file redirects make a command ask even when an allow rule matches; deny rules also match with quotes ignored. See [security review](docs/security/review-2026-12.md) R1, R2
- Approval prompts and tool lines show line breaks as `⏎` and bidi controls as `[U+XXXX]`, so a command can't display as something else; escape sequences in tool arguments are no longer printed raw (R3, R4)
- Stream parser drops hostile tool-call indexes and non-numeric usage instead of crashing or stalling (R5)
- Rapid Router keys and bearer tokens in tool output are redacted before they reach the model (R6)
- A note is printed when `RAPIDCODE_BASE_URL` sends the key somewhere other than the default (R7)
- Release workflow: actions pinned to commit SHAs; release candidates publish under `next` (R8)

### Added
- `rapidcode sessions list [--all]` and `rapidcode sessions purge [--all] [--older-than <days>] [--yes]`
- `rapidcode completion bash|zsh|fish|powershell` and a man page (`man rapidcode`)
- Releases attach the npm tarball, a CycloneDX SBOM, `SHA256SUMS` and a GitHub build attestation
- `npm run fuzz`: seeded fuzzing of the SSE decoder, chunk accumulator, tool arguments, command splitter and terminal sanitising; CI runs it on every push
- Manual QA script and terminal compatibility matrix ([docs/sop/manual-qa.md](docs/sop/manual-qa.md))
- Headless mode (M7): `rapidcode -p "<prompt>"` runs one prompt and exits; piped stdin is added to the prompt (`-p` alone reads only stdin); `--output-format text|json|stream-json`; exit codes 0 done, 1 error, 2 usage, 3 a tool call denied, 4 spend cap, 5 API or network, 130 interrupted. See [Scripts and CI](docs/guide/headless.md)
- `--allow <rule>` (repeatable) for `-p` runs, since nobody can approve: approvals are answered "no" with the rule that would allow it
- MCP client (stdio): servers from config `mcpServers` and from `.rapidcode/mcp.json` (trust prompt per content) add tools named `mcp__<server>__<tool>`; every call goes through the permission gate; `mcp__<server>` rules allow a whole server; `/mcp` lists servers and tools. See [Extending](docs/guide/extending.md)
- ADR 0007: extensions run out of process (MCP, commands, hooks); no in-process plugins
- Project memory (M6): `RAPIDCODE.md` (or `AGENTS.md`) from the project root down to cwd, plus `~/.rapidcode/RAPIDCODE.md`, goes into the system prompt; `/init` has the model write it (`--template` for an outline); `/memory [add <note> | reload]`
- Custom slash commands from `.rapidcode/commands/**/*.md` and `~/.rapidcode/commands/` with `$ARGUMENTS` and `$1`..`$9`, in `/help`, the `/` menu and suggestions
- Hooks on `SessionStart`, `PreToolUse` (exit 2 blocks) and `PostToolUse` (exit 2 sends feedback to the model), from config `hooks` or `.rapidcode/hooks.json` (project file needs a trust prompt per content)
- `/preset <slug> [--keep-model] | off`: Rapid Router presets (`@preset/x`, `model@preset/x`); the reply line shows the preset version
- User guide page [Project memory, custom commands, hooks, presets](docs/guide/project.md)
- Full terminal interface: input box pinned to the bottom with a live status bar (model, mode, ₹ balance and its drop this session, session spend, context use, folder); replies stream above it into normal scrollback; `/` opens a command menu; multi-line input with Alt+Enter, Ctrl+J or paste; type-ahead queues the next message; Esc stops a reply; word and line editing keys. `--plain` or `RAPIDCODE_PLAIN` keeps the one-line prompt
- Efficiency (M5): `/compare [--models a,b,c] [--history] <prompt>` runs one prompt on 2 to 4 models through `/chat/fanout`, each answer with its cost; failures bill nothing; the list is remembered (`compareModels`)
- `rapidcode batch submit|list|status|results|cancel` and `/batch` for the Batch API (JSONL or plain-text input, up to 500 requests, results saved under `rapidcode-output/`)
- `/tier low|medium|high` and `--cost-tier` (config `costTier`) bias `rapidrouter/auto`; the reply line shows the router's bucket and choice
- `/route price|throughput|latency|default` and `--route` (config `providerSort`) set `provider.sort`
- `/cache on [ttl]|off`: response cache (`X-RR-Cache`); replies arrive whole while it is on, hits show as billed $0
- `/context --exact` counts tokens with the free `/tokenize`; `/cost` shows the prompt-cache hit rate
- `scripts/bench-cache.ts`: live 30-turn prompt-cache benchmark (opt-in, spends money)
- User guide page [Saving tokens, time and money](docs/guide/efficiency.md)
- Media one-shot commands (M4): `/image`, `/say`, `/transcribe`, `/translate`, `/video`, `/voice`, each with `--model`; the current model stays. See [Images, speech, video and voice](docs/guide/media.md)
- Image edit with `/image --edit <file> [--mask <file>]` (`/images/edits`); `--n` and `--size` for generation
- `/say --voice --lang` (Sarvam defaults to `hi-IN`); `/transcribe --lang`; `/translate --to --from`
- Video: confirmation before the render, progress, `/video --resume <id>` after Ctrl+C or the 15-minute wait, video returned inline or by link
- `/voice`: audio question in, transcript, reply text and spoken reply out, with each stage's cost; a failed stage names what was already billed
- Media prompts accept the same leading options when a media model is current
- `--no-open` to save media without opening it
- Downloads are https only, media content types only, capped at 500 MB (video) and 50 MB (other); file types come from magic bytes; outputs never overwrite and stay inside `rapidcode-output/`
- `npm run smoke`: opt-in live round-trip per media kind (spends money; needs `RAPIDCODE_SMOKE=1`)
- Spend caps (M3): `--max-cost` (session) and `--max-turn-cost` (one turn), also from `RAPIDCODE_MAX_COST_USD`, `RAPIDCODE_MAX_TURN_COST_USD` or `maxCost` / `maxTurnCost` in the config. Checked before every billable request, compaction included: one warning at 80 percent, no new request at 100 percent. A reply with no reported cost asks before spending more when a cap is set (fail closed). Without a cap, a one-time notice past $1
- `/cap` shows and changes caps during a session; exit code 4 when the last turn ended at a cap
- Low-balance warning before a turn (default under ₹100, `lowBalanceInr` in the config); the balance is read in the background and never delays a turn
- `/topup --wait` opens the dashboard and confirms in the terminal when the credit lands
- User guide page [Spending and balance](docs/guide/spending.md)
- `rapidcode keys list|show|create|edit|limit|disable|enable|rotate|delete` with a management key (`RAPIDROUTER_MANAGEMENT_KEY`); the new secret is printed once; `delete` and `rotate` confirm, and need `--yes` without a terminal
- `rapidcode analytics` (spend, requests, tokens and more, grouped and rolled up) and `rapidcode analytics meta`
- `rapidcode request <id>` and `/request <id>`: cost, tokens and latency of one request
- User guide page [Keys, analytics, request details and usage export](docs/guide/account.md)
- `rapidcode export` and `/export`: usage CSV for accounting (`--days`, `--from`/`--to`, `--key-id`, `--model`, `--status`, `--q`, `--out`), saved under `rapidcode-output/`
- `/usage` shows this month's spend and projection, and the error count
- Agent tools (M2): `read_file`, `list_files`, `grep`, `write_file`, `edit_file`, `bash`, `todo`, `ask_user`, with JSON-schema argument checks and a 30,000-character output cap
- Agent loop: tool calls run until the model answers; read-only calls run in parallel; step limit (`--max-steps`, default 40); stops on 3 repeated failures or 3 rounds of malformed arguments; models without tool support get no tools
- Permission gate with modes `default`, `acceptEdits`, `plan` and `yolo` (`--permission-mode`, `--dangerously-skip-permissions`), rule files, deny-wins evaluation, compound-command splitting, symlink-safe workspace checks, and a trust prompt for project allow rules
- Approval prompt with a diff preview, `[a]lways` for a narrow rule, `/permissions [mode]`
- `bash` runs with Rapid Router keys removed from its environment; Ctrl+C or the timeout kills the whole process tree
- `--no-tools` for chat only
- User guide in `docs/guide/`: installation, quick start, usage, models and memory, tools and permissions, configuration, troubleshooting
- Install from GitHub with `npm install -g github:konkomaji/rapidcode` (a `prepare` script builds on install)

### Changed
- CI uses actions/checkout v7 and actions/setup-node v6
- TypeScript 7 (`compilerOptions.types` now lists `node`)
- Piped input echoes each prompt and answer, so transcripts read like a session

### Fixed
- On Windows, shell commands (bash tool, hooks) now report the program's own exit code instead of PowerShell's 0 or 1
- A non-streamed reply with several tool calls kept only the last call
- `/usage` showed `n/a` for every model and key row and never showed the previous window; it now reads the fields the API sends (`cost_inr`, `totals.prev_spend_inr`)
- Windows-only test failures on CI: 8.3 short temp paths in the symlink test, and a cold PowerShell start exceeding the 3 s test timeout

### Added (M1)
- Interactive session (M1): streaming chat, prompt line with model, spend and folder, per-turn token and cost line, `\` line continuation, Ctrl+C abort, double Ctrl+C or Ctrl+D to exit, first-run key prompt with opt-in save
- `/model` picker over chat and media models, `/models`, `/chat`, `/cost`, `/clear`, `/help`, `/exit`, and `/balance`, `/usage`, `/logs`, `/key`, `/topup`; unknown commands suggest the closest match
- Conversation memory that survives model switches: one session history sent to whichever chat model is current; media results noted in history
- Context meter (`/context`) and compaction (`/compact`, automatic at 80% of the current model's window, including right after switching to a smaller model)
- Session logs in `~/.rapidcode/sessions/*.jsonl` with secrets redacted; `--continue` and `/resume` restore history, model and spend
- Catalog disk cache with 6-hour background refresh
- Clear one-line errors for 401, 402, 403, 404, 429, 5xx and network failures, with the `x-request-id`
- `-m/--model`, `-c/--continue`; `RAPIDCODE_HOME`, `RAPIDCODE_NO_OPEN`; plain-http base URLs refused except localhost
- SSE parser, context, config, session and error-advice unit tests; mock Rapid Router server and integration tests
- Project layout, CI for Linux, macOS and Windows, issue and PR templates
- Blueprint, build SOP and architecture decision records
- Seed modules: Rapid Router HTTP client with SSE streaming, model catalog, built-in tools, media handlers, account commands, terminal helpers
- Unit tests for catalog search and `:free` resolution
