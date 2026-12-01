# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com) and versions follow [SemVer](https://semver.org).

## [Unreleased]

### Added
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
