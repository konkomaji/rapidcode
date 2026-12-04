# Configuration

## Precedence

Highest wins: command-line flags, environment variables, project settings (`.rapidcode/settings.json`), user config (`~/.rapidcode/config.json`), built-in defaults.

Keys are read only from the environment or the user config, never from project files, so a cloned repository cannot supply or redirect a key.

## Environment variables

| Variable | Meaning |
| --- | --- |
| `RAPIDROUTER_API_KEY` | runtime key (`sk-rr-v1-...`) |
| `RAPIDROUTER_MANAGEMENT_KEY` | management key (`sk-rr-mgmt-...`) for `rapidcode keys` and `rapidcode analytics` |
| `RAPIDCODE_MODEL` | start-up model |
| `RAPIDCODE_HOME` | state folder, default `~/.rapidcode` |
| `RAPIDCODE_BASE_URL` | API base, default `https://rapidrouter.ai/api/v1`. Must be https; plain http only for `localhost` / `127.0.0.1` |
| `RAPIDCODE_MAX_COST_USD` | default session spend cap in USD |
| `RAPIDCODE_MAX_TURN_COST_USD` | default per-turn spend cap in USD |
| `RAPIDCODE_NO_OPEN` | any value: do not open generated media files |
| `RAPIDCODE_PLAIN` | any value: use the one-line prompt instead of the input box (same as `--plain`) |
| `NO_COLOR` | any value: no colour |

## User config: `~/.rapidcode/config.json`

Written with mode 0600. All keys are optional; unknown keys are kept when RapidCode updates the file.

```json
{
  "apiKey": "sk-rr-v1-...",
  "model": "anthropic/claude-sonnet-5",
  "defaults": { "image": "google/gemini-2.5-flash-image" },
  "permissionMode": "default",
  "sessionLogs": true,
  "compactModel": "anthropic/claude-haiku-5-5",
  "maxCost": 2,
  "maxTurnCost": 0.5,
  "lowBalanceInr": 100
}
```

| Key | Meaning | Written by RapidCode |
| --- | --- | --- |
| `apiKey` | key used when `RAPIDROUTER_API_KEY` is not set | when you say yes at the first-run prompt |
| `managementKey` | management key used when `RAPIDROUTER_MANAGEMENT_KEY` is not set ([Keys](account.md)) | no |
| `model` | last chat model | on every chat-model switch |
| `defaults.<kind>` | last model per media kind | on every media-model switch and every one-shot `--model` |
| `permissionMode` | `default`, `acceptEdits` or `plan` | no |
| `sessionLogs` | `false` stops writing session files | no |
| `compactModel` | model used for summaries | no |
| `costTier` | `low`, `medium` or `high` for `rapidrouter/auto` ([Efficiency](efficiency.md)) | no |
| `providerSort` | `price`, `throughput` or `latency` | no |
| `compareModels` | the model list `/compare` uses without `--models` | on every `/compare --models` |
| `mcpServers` | MCP servers to start in every session ([Extending](extending.md#mcp-servers)) | no |
| `hooks` | shell commands on `SessionStart`, `PreToolUse`, `PostToolUse` ([Project](project.md#hooks)) | no |
| `maxCost` | session spend cap in USD ([Spending](spending.md)) | no |
| `maxTurnCost` | per-turn spend cap in USD | no |
| `lowBalanceInr` | warn before a turn when the balance is under this many rupees; default 100, `0` turns it off | no |

## Project settings: `<project>/.rapidcode/settings.json`

```json
{ "model": "anthropic/claude-haiku-5-5" }
```

Only `model` is read. Keys, base URLs, permissions and spend caps in this file are ignored.

## Files RapidCode keeps

| Path | Purpose |
| --- | --- |
| `~/.rapidcode/config.json` | user config, optional key (0600) |
| `~/.rapidcode/catalog.json` | model catalog cache, refreshed after 6 hours |
| `~/.rapidcode/sessions/*.jsonl` | session logs, secrets redacted (folder 0700, files 0600) |
| `~/.rapidcode/permissions.json` | your permission rules |
| `~/.rapidcode/trust.json` | which project rule, hook and MCP files you trusted |
| `<project>/.rapidcode/permissions.json` | project permission rules |
| `<project>/.rapidcode/settings.json` | project model choice |
| `<project>/.rapidcode/hooks.json` | project hooks, run only after you trust the file ([Project](project.md#hooks)) |
| `<project>/.rapidcode/mcp.json` | project MCP servers, started only after you trust the file ([Extending](extending.md#mcp-servers)) |
| `<project>/.rapidcode/commands/*.md`, `~/.rapidcode/commands/*.md` | custom slash commands |
| `RAPIDCODE.md` (project folders), `~/.rapidcode/RAPIDCODE.md` | instructions added to the system prompt (`AGENTS.md` is read when there is no `RAPIDCODE.md`) |
| `<project>/rapidcode-output/` | generated images, audio and video |

Add `rapidcode-output/` to your project's `.gitignore`.
