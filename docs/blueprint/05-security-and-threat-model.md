# 05. Security and threat model

## Assets

1. Rapid Router API key and management key (spend authority)
2. The user's source code and files
3. The user's machine (shell access)
4. The user's money (credit balance)
5. Supply chain integrity of the published package

## Trust boundaries

```
 user  --(approves)-->  RapidCode  --(HTTPS)-->  Rapid Router  -->  model providers
                           |
                           +--(reads/writes/executes)--> local machine
                           +--(downloads)--> media URLs
```

Untrusted inputs: model output, tool output, file contents, web pages, downloaded media, MCP server responses, `RAPIDCODE.md` in a cloned repo.

## Threats and controls

| ID | Threat | Control |
| --- | --- | --- |
| T1 | Prompt injection in files or web content makes the model run harmful commands | Permission gate independent of the model; exec and write need approval or an explicit allow rule; compound-command splitting; deny rules win; untrusted-content labelling |
| T2 | Malicious repo ships `.rapidcode/permissions.json` that pre-allows dangerous commands | Project rules can only **narrow** by default; project `allow` rules require a one-time trust prompt per repo, stored by repo path hash |
| T2b | Malicious repo ships `.rapidcode/hooks.json` (shell commands) or `RAPIDCODE.md` (prompt injection) | Project hooks never run until the user approves the exact file content (hash in `~/.rapidcode/trust.json`); any edit asks again. `RAPIDCODE.md` is shown in the banner and carries no permissions: the permission gate still applies to every tool call |
| T3 | Key leaks through logs, crash output, session files or screenshots | Redaction filter on every log and persisted record (`sk-rr-`, `sk-rr-mgmt-`, bearer tokens); key never in argv; config file mode 0600; `--debug` prints headers with the key masked |
| T4 | Key sent to the wrong host | Base URL must be https unless `localhost`; changing it prints a warning; management and runtime keys are never sent to the same path families |
| T5 | Runaway spend from a loop or a stuck retry | Step limit, session and turn cost caps, repeated-failure stop, retry cap of 2, low-balance pre-check; recommend a capped key |
| T6 | Path traversal or symlink escape in file tools | `realpath` check against workspace plus allow-list; deny on mismatch |
| T7 | Command injection via tool arguments | Arguments are passed to the shell as one command string only for the `bash` tool, which is approval-gated; no other tool shells out |
| T8 | Malicious media download (huge file, wrong type, path trick) | https only, size cap, content-type allow-list, filenames generated locally, never taken from the server |
| T9 | Terminal escape injection from model or tool output | Strip or escape control sequences (except SGR colours we emit) before printing untrusted text |
| T10 | Supply-chain attack on the npm package | Zero runtime dependencies; lockfile committed; `npm ci` in CI; `npm audit` gate; provenance-signed publishes; two-person release rule; pinned GitHub Action versions reviewed by Dependabot |
| T11 | Malicious MCP server | Servers are explicit opt-in per project; tools default to `exec` risk; server stderr is never executed; environment passed to servers is allow-listed |
| T12 | Denial of service via enormous tool output or SSE line | Output caps; SSE line cap (1 MB); JSON parse guarded |
| T13 | Sensitive file contents sent to a model unintentionally | Default deny for `.env*`, `*.pem`, `id_rsa*`, `.aws/credentials` reads; secret scanner (opt-in) on tool output before it is added to history; Rapid Router guardrails can additionally redact |
| T14 | Users mistaking RapidCode for an official Rapid Router product | Unofficial disclaimer in the README, `--help` and `--version`; the Rapid Router logo appears only as an attributed, hotlinked reference in the README and is never bundled in the package or used as RapidCode's own branding; removal on request ([REFERENCES](../REFERENCES.md#marks-and-logo)) |
| T15 | Stale approval reuse | "Always" approvals are rule-scoped, listed by `/permissions`, and revocable |

## Secure defaults checklist

- Default mode is `default`; `yolo` is flag-only and never persisted
- No telemetry, no update ping, no analytics
- Config and session files created with restrictive permissions where the OS supports it
- `rapidcode-output/` and `.rapidcode/sessions/` are in the generated `.gitignore` suggestion
- Session logs omit the `Authorization` header and any `sk-rr-` pattern
- Child processes receive a filtered environment (the Rapid Router key variables are removed) so a model-run command cannot read them

## Data handling

- RapidCode stores no prompts or responses remotely. Rapid Router itself stores only metadata unless request capture is turned on for a key; RapidCode never turns it on.
- Prompts go to the chosen provider through Rapid Router; each provider has its own retention policy. `/privacy` prints the provider policy link for the current model (list in Rapid Router's "Provider logging" docs). Sarvam is the India-resident option.
- Local session logs are the user's data; `/clear --purge` and `rapidcode sessions purge` delete them.

## Vulnerability handling

See [SECURITY.md](../../SECURITY.md) and [sop/triage.md](../sop/triage.md). Severity SLA: critical 72 h to patch, high 7 days, medium 30 days.

## Review gates

- Any PR touching `permissions/`, `tools/`, `core/config.ts`, key handling, or the release workflow needs two approvals and a completed "Security impact" section.
- Before 1.0: external review of the permission gate and a fuzzing run on the SSE and tool-argument parsers.
