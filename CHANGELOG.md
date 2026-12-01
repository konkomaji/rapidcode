# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com) and versions follow [SemVer](https://semver.org).

## [Unreleased]

### Added
- Agent tools (M2): `read_file`, `list_files`, `grep`, `write_file`, `edit_file`, `bash`, `todo`, `ask_user`, with JSON-schema argument checks and a 30,000-character output cap
- Agent loop: tool calls run until the model answers; read-only calls run in parallel; step limit (`--max-steps`, default 40); stops on 3 repeated failures or 3 rounds of malformed arguments; models without tool support get no tools
- Permission gate with modes `default`, `acceptEdits`, `plan` and `yolo` (`--permission-mode`, `--dangerously-skip-permissions`), rule files, deny-wins evaluation, compound-command splitting, symlink-safe workspace checks, and a trust prompt for project allow rules
- Approval prompt with a diff preview, `[a]lways` for a narrow rule, `/permissions [mode]`
- `bash` runs with Rapid Router keys removed from its environment; Ctrl+C or the timeout kills the whole process tree
- `--no-tools` for chat only
- User guide in `docs/guide/`: installation, quick start, usage, models and memory, tools and permissions, configuration, troubleshooting
- Install from GitHub with `npm install -g github:konkomaji/rapidcode` (a `prepare` script builds on install)

### Changed
- TypeScript 7 (`compilerOptions.types` now lists `node`)
- Piped input echoes each prompt and answer, so transcripts read like a session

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
