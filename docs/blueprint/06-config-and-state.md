# 06. Configuration and state

## Precedence

Highest wins:

1. Command-line flags
2. Environment variables
3. Project settings: `<project>/.rapidcode/settings.json`
4. User config: `~/.rapidcode/config.json`
5. Built-in defaults

Secrets (keys) are read only from flags-by-env, environment variables, or the user config. They are never read from project files, so a cloned repository cannot supply or redirect a key.

## Environment variables

| Variable | Meaning |
| --- | --- |
| `RAPIDROUTER_API_KEY` | runtime key (`sk-rr-v1-...`), the same name Rapid Router's docs and MCP server use |
| `RAPIDROUTER_MANAGEMENT_KEY` | management key (`sk-rr-mgmt-...`) for `keys` and `analytics` |
| `RAPIDCODE_MODEL` | start-up model |
| `RAPIDCODE_BASE_URL` | override the API base (https only, or localhost) |
| `RAPIDCODE_MAX_COST_USD` | session spend cap |
| `RAPIDCODE_HOME` | state directory, default `~/.rapidcode` |
| `RAPIDCODE_NO_OPEN` | do not open generated files |
| `NO_COLOR` | disable colour |

## User config (`~/.rapidcode/config.json`, mode 0600)

```json
{
  "apiKey": "sk-rr-v1-...",
  "managementKey": null,
  "model": "anthropic/claude-sonnet-5",
  "defaults": {
    "image": "google/gemini-2.5-flash-image",
    "tts": "openai/tts-1",
    "stt": "openai/whisper-large-v3",
    "translate": "sarvam/mayura",
    "video": "google/veo-3.0-fast"
  },
  "permissionMode": "default",
  "sessionLogs": true,
  "balanceWarnInr": 100
}
```

Saving a key is always an explicit prompt ("Save key to ~/.rapidcode/config.json? y/N"). Environment variables are the recommended path.

## Project settings (`.rapidcode/settings.json`)

```json
{
  "model": "anthropic/claude-haiku-5-5",
  "maxSteps": 40,
  "provider": { "sort": "price", "ignore": [] },
  "mcpServers": {
    "docs": { "command": "node", "args": ["./tools/docs-mcp.js"], "risk": "read" }
  }
}
```

Project settings may choose a model and routing but cannot set keys, base URLs, or widen permissions (see T2 in [05](05-security-and-threat-model.md)).

## Permissions file (`.rapidcode/permissions.json`)

Format in [03](03-agent-loop-and-tools.md). A project `allow` list takes effect only after the user trusts the repository once; trust is recorded in `~/.rapidcode/trust.json` keyed by a hash of the repository root path and the permissions file contents, so editing the file revokes trust.

## Project memory (`RAPIDCODE.md`)

Plain Markdown loaded into the system prompt after the base instructions. `/init` generates a first draft from the repository layout. Nested `RAPIDCODE.md` files in subfolders load when the agent reads files there. Total memory is capped (default 20k characters) and the TUI shows when truncation happened.

## Custom commands (`.rapidcode/commands/*.md`)

A file named `review.md` becomes `/review`. Front matter sets `description`, optional `model`, and optional `allowed-tools`. The body is a prompt template; `$ARGUMENTS` expands to the text after the command. Commands run through the normal permission gate.

## Hooks

Off by default. Configured in project or user settings:

```json
{ "hooks": { "preTool": "./scripts/audit.sh", "sessionStart": "echo started" } }
```

Hooks run with a filtered environment, a 10 s timeout, and receive a JSON event on stdin. A non-zero exit from `preTool` denies the call.

## Session files

`~/.rapidcode/sessions/<yyyymmdd-hhmmss>-<id>.jsonl`, one JSON record per message or event: role, content, tool calls, usage, cost, model, timestamps. Secrets are redacted on write. `--continue` resumes the last session in the current directory; `/resume` lists recent ones. `sessionLogs: false` disables writing.

## Catalog cache

`~/.rapidcode/catalog.json`: `{ fetchedAt, chat: [...], media: [...] }`. Refreshed in the background after 6 hours, forced with `/models --refresh`.

## File locations summary

| Path | Purpose | Created with |
| --- | --- | --- |
| `~/.rapidcode/config.json` | user config and optional key | 0600 |
| `~/.rapidcode/trust.json` | trusted repositories | 0600 |
| `~/.rapidcode/catalog.json` | catalog cache | default |
| `~/.rapidcode/sessions/` | session logs | 0700 |
| `<project>/.rapidcode/` | project settings, rules, commands | committed by the project |
| `<project>/rapidcode-output/` | generated media | git-ignored |

## Migration policy

Config files carry a `version` field once the schema stabilises. Readers accept older versions and write the newest; a downgrade never deletes unknown keys.
