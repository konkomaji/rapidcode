# 10. Roadmap and risks

The build order and acceptance criteria live in [SOP.md](../SOP.md). This page adds the release plan, post-1.0 ideas and the risks I track.

## Release plan

| Version | Contents | Exit criteria |
| --- | --- | --- |
| 0.1 | M1 chat with live model switching | usable daily for chat; picker and errors solid |
| 0.2 | M2 agent tools and permissions | multi-file edits with approvals; abort safe |
| 0.3 | M3 money: balance, usage, top-up flow, keys, budget guards | spend cap proven by test |
| 0.4 | M4 modalities | all six kinds pass the live smoke suite |
| 0.5 | M5 efficiency | cache ratio and compaction targets met |
| 0.6 | M6 memory, sessions, custom commands | resume works across restarts |
| 0.7 | M7 headless and MCP | scripts and CI can call it |
| 0.9 | M9 hardening, release candidates | external review done |
| 1.0 | stable CLI surface | no open high severity issues |

Pre-1.0 minor versions may change flags with a changelog note. From 1.0 the CLI flags, exit codes, config schema and `--output-format json` shapes follow SemVer.

## Post-1.0 ideas

- Realtime voice over WebSocket once Rapid Router ships its realtime API
- Session-authenticated control plane (budgets, alerts, guardrails, presets, teams, BYOK, audit) the moment a terminal-usable credential exists
- Rapid Router OAuth "sign in" flow for team installs, so each user pays with their own credits
- Editor integration via a small stdio protocol (like language servers)
- Sandboxed exec (container or OS sandbox) for the `bash` tool
- Cost forecasting before large batch jobs using catalog prices and `/tokenize`
- Plugin registry with signed packages
- Localised UI strings (Hindi first)

## Risks and mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Rapid Router changes or removes an endpoint | features break | contract tests against OpenAPI nightly; defensive parsing; compatibility notes in releases |
| Session-only features never get a terminal credential | parity gap | deep-link fallbacks; upstream request recorded; no scraping or credential workarounds |
| Agent quality varies across models | poor results blamed on the tool | capability gating, model hints in the picker, `rapidrouter/auto` guidance, honest docs |
| Spend surprises | user trust | caps, pre-checks, per-turn cost, confirmation for video and bulk |
| Dangerous command approved by habit | data loss | default-no for exec, rule narrowing, diff previews, `plan` mode |
| Windows shell differences | bugs | PowerShell first-class, Windows CI, path tests |
| Single-maintainer bus factor | project stalls | docs-first, small codebase, ADRs, contributor guide, second release approver |
| Trademark or branding complaint | takedown | clear unofficial status, attributed references, remove on request |
| Supply-chain compromise | users harmed | zero runtime deps, provenance, two-person release, audit gates |

## Decision log

Non-obvious choices are recorded as ADRs in [docs/adr](../adr/). Superseded decisions stay in the log with their status updated.

## Out of scope for the foreseeable future

A hosted service, a paid tier, analytics, or any feature that needs RapidCode to hold user credentials on a server.
