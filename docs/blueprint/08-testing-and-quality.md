# 08. Testing and quality

## Pyramid

| Layer | Runs | Tooling | What it proves |
| --- | --- | --- | --- |
| Unit | every push, offline | `node:test` + `tsx` | pure logic: catalog search, SSE parser, glob, permission matcher, redaction, budget guard |
| Integration | every push, offline | local mock HTTP server | full turns against a fake Rapid Router: streaming, tool loops, error codes, media endpoints, retries |
| Contract | nightly | script comparing saved OpenAPI to live | upstream drift is caught before users hit it |
| Live smoke | manual or weekly, opt-in | real key, free model | the real API still behaves as the mock assumes |
| End-to-end terminal | pre-release | pseudo-terminal harness | prompts, approvals, Ctrl+C, resize |

## Mock server

`test/integration/mock-rr.ts` implements the subset of Rapid Router the client uses: `/models`, `/media/models`, `/chat/completions` (streaming and not), `/images/generations`, `/audio/*`, `/videos/*`, `/credits`, `/usage/*`, `/auth/key`, `/provisioning/*`. Scenarios are selected by a header or a magic model id: `mock/stream-text`, `mock/tool-loop`, `mock/error-402`, `mock/slow`, `mock/malformed-sse`, `mock/rate-limit`. The mock enforces the real envelope and field names so tests fail when the client drifts.

## Required test cases (non-exhaustive)

SSE parser
- chunks split mid-line and mid-UTF-8 sequence
- usage-only final chunk with empty `choices`
- tool-call deltas interleaved by index
- `extra_content` retained
- `[DONE]` handling, trailing partial line, over-long line rejected
- error object inside a `data:` line

Agent loop
- two-step tool loop ends with text
- cancelled tool still yields a tool message
- denied tool yields "Denied by user"
- step limit and repeated-failure stop
- model without tool support sends no tools

Permissions
- table tests: mode × risk × rule outcomes
- compound command splitting (`a && b`, `a; b`, pipes, `$(...)`, backticks, newlines)
- `realpath` symlink escape, `..` traversal, Windows drive and UNC paths, case-insensitive paths on Windows
- deny beats allow

Tools
- edit uniqueness, replace-all, CRLF files, files without trailing newline
- read windows and truncation note
- grep on binary and large files
- bash timeout kills the process tree, stdin closed

Money
- ledger sums `usage.cost` including a stream with usage only in the last chunk
- cap at exactly 100 percent stops before the next request
- low-balance warning thresholds

Security
- redaction removes `sk-rr-`, `sk-rr-mgmt-`, bearer values in logs, session files and error output
- terminal escape sequences stripped from model output
- media filename generated locally, server-supplied names ignored
- non-https base URL refused except localhost

Modalities
- magic-byte sniffing for PNG, JPEG, WEBP, WAV, MP3, MP4
- video poll loop: immediate `done`, processing then done, failed, timeout then resumable id

## Fixtures

Recorded real responses live in `test/fixtures/` with keys and personal data scrubbed by `scripts/scrub.mjs`. A fixture must state its source endpoint and capture date in a header comment.

## Quality bars

| Bar | Target |
| --- | --- |
| Type safety | `strict`, no `any` in `core/`, `agent/`, `permissions/` without a justified comment |
| Coverage | 90 percent lines in `core/`, `permissions/`, `agent/`; 80 percent overall |
| Lint | `tsc --noEmit` clean; unused code removed |
| Docs | every slash command and flag documented in the same PR |
| Changelog | updated for any user-visible change |
| Flake rate | zero tolerated; a flaky test is fixed or deleted within a week |

## CI

`.github/workflows/ci.yml`: Linux, macOS, Windows × Node 22 and 24: install with `npm ci`, typecheck, test, build; plus a dependency audit job. `release.yml` runs the full check again before publishing. Required status checks on `main`: all CI jobs.

## Benchmarks

`scripts/bench/` (added in M5) measures: start-up time, time to first token overhead over a raw `curl`, memory after 100 turns, cache-hit ratio on a scripted 30-turn task, and tokens per task on a fixed refactoring suite. Results are tracked per release in `docs/bench/`.

## Review checklist for maintainers

1. Does it respect the permission gate and never bypass it?
2. Could a secret reach a log, a file or a child process?
3. Does it add a runtime dependency or a network destination?
4. Are failure paths tested, not just the happy path?
5. Is behaviour identical on Windows?
