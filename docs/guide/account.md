# Keys, analytics, request details and usage export

Four commands run from the shell, outside a session. Each one prints its result and exits.

| Command | Needs |
| --- | --- |
| `rapidcode keys ...` | a management key |
| `rapidcode analytics ...` | a management key |
| `rapidcode request <id>` | your runtime key (`RAPIDROUTER_API_KEY`) |
| `rapidcode export ...` | your runtime key (`RAPIDROUTER_API_KEY`) |

## The management key

A management key (`sk-rr-mgmt-...`) can create and change runtime keys and read account analytics. It cannot call models, and a runtime key cannot manage keys.

1. Create a management key in the Rapid Router dashboard.
2. Set it for the shell where you run these commands:

   ```powershell
   $env:RAPIDROUTER_MANAGEMENT_KEY = "sk-rr-mgmt-..."     # PowerShell
   ```

   ```sh
   export RAPIDROUTER_MANAGEMENT_KEY=sk-rr-mgmt-...        # bash, zsh
   ```

You can also put it in `~/.rapidcode/config.json` as `"managementKey"` (the file is written with mode 0600). RapidCode never reads it from project files and never sends it to model endpoints.

> **Warning:** a management key can create keys and revoke all of your keys. Keep it out of shell history and shared machines. Revoke it in the dashboard when you no longer need it.

## `rapidcode keys`

| Command | Does |
| --- | --- |
| `rapidcode keys list` | all runtime keys with id, name, prefix, state, spend and limit |
| `rapidcode keys show <id>` | one key in full |
| `rapidcode keys create <name> [settings]` | create a key; the secret is printed once |
| `rapidcode keys edit <id> [settings] [--name <name>]` | change settings |
| `rapidcode keys limit <id> <usd\|off> [--reset <period>]` | set or remove the spend limit |
| `rapidcode keys disable <id>` | the key answers 401 until it is enabled again |
| `rapidcode keys enable <id>` | undo `disable` |
| `rapidcode keys rotate <id> [--yes]` | create a new key with the same settings, then revoke the old one |
| `rapidcode keys delete <id> [--yes]` | revoke a key. This cannot be undone |

Add `--json` to `list`, `show` or `create` for the raw API response.

Settings for `create` and `edit`:

| Option | Meaning |
| --- | --- |
| `--limit <usd\|off>` | spend limit in USD |
| `--reset daily\|weekly\|monthly\|never` | when the limit starts again |
| `--monthly-cap <usd\|off>` | hard monthly cap in USD |
| `--models a,b\|all` | allowed models: exact ids or `provider/*` patterns |
| `--block a,b\|none` | models the key may never call |
| `--rpm <1-60\|default>` | requests per minute for this key |
| `--expires <date\|30d\|never>` | expiry: a date (`2027-01-31`), a number of days, or never |
| `--note <text>` | up to 200 characters |

Example: a key for a CI job that may spend $5 a month on two models:

```sh
rapidcode keys create ci-bot --limit 5 --reset monthly --models openai/gpt-5-mini,anthropic/claude-haiku-5-5
```

The secret appears once, under the key's details. RapidCode does not store it or write it to any log. Copy it straight into your secret store.

### Confirmations

`delete` and `rotate` ask before they act. Without a terminal (in a script or CI), they refuse with exit code 2 unless you add `--yes`.

### Rotate

`rotate` copies the name, note, limit, reset period, monthly cap, allowed and blocked models, rate limit, capture and PII settings to a new key. It copies the expiry date only if that date is more than 5 minutes away. Then it revokes the old key.

1. RapidCode creates the new key and prints its secret.
2. RapidCode revokes the old key.
3. If step 2 fails, the new key still works and the old one is still active. RapidCode prints the `rapidcode keys delete <id>` command to finish the job and exits with code 1.

Put the new secret in place before anything restarts, because requests that use the old key fail as soon as it is revoked.

## `rapidcode analytics`

Account usage grouped the way the dashboard's Explore tab groups it.

```sh
rapidcode analytics                                   # spend by model, last 30 days
rapidcode analytics --metric requests --by key --days 7
rapidcode analytics --by model --rollup day --from 2026-11-01 --to 2026-11-30
rapidcode analytics meta                              # what the query accepts
```

| Option | Values |
| --- | --- |
| `--metric` | `spend` (default), `requests`, `tokens`, `tokens_in`, `tokens_out`, `tokens_reasoning`, `tokens_cached`, `errors`, `cache_hits`, `latency_p50` |
| `--by` | `model` (default), `provider`, `key`, `app`, `user`, `kind`, `status`, `preset`, `day`, `week`, `month` |
| `--then` | a second grouping from the same list |
| `--rollup` | `none` (default), `day`, `week`, `month` |
| `--days` | rolling window, default 30, up to 366 |
| `--from`, `--to` | inclusive dates (IST) instead of `--days` |
| `--limit` | top groups, 1 to 50 (default 10); the rest fold into "Other" |
| `--json` | raw response |

## `rapidcode request <id>`

Shows the cost, tokens, provider, status and latency of one request. The id is the request id at the end of an error line (for example `req_8f21`), or an id from `/logs`. Inside a session, use `/request <id>`.

```
  id           req_8f21
  model        anthropic/claude-sonnet-5 via anthropic
  status       200
  cost         $0.012340
  tokens       41,200 in · 610 out · 38,000 cached
  latency      2310 ms
```

## `rapidcode export`

Saves a usage CSV for accounting: one row per IST day, key, model, provider and status.

```
rapidcode export                          # last 30 days
rapidcode export --days 7
rapidcode export --from 2026-11-01 --to 2026-11-30 --status err
rapidcode export --days 7 --out -         # print instead of saving
```

```
Wrote 214 rows (2026-11-05 to 2026-12-04) to rapidcode-output/rapidrouter-usage-2026-11-05-2026-12-04.csv
```

| Option | Meaning |
| --- | --- |
| `--days <n>` | the last n days, today included (default 30, at most 93) |
| `--from <date> --to <date>` | an exact range of IST days, `YYYY-MM-DD`, at most 92 days apart; use instead of `--days` |
| `--key-id <id>` | only one of your keys |
| `--model <id>` | only one model |
| `--status ok\|err` | only successful or only failed requests |
| `--q <text>` | model or provider contains the text |
| `--out <file>` | where to write; `-` prints to stdout. Default `rapidcode-output/rapidrouter-usage-<from>-<to>.csv` |

Columns: `date, key_id, model, provider, status, requests, tokens_in, tokens_out, tokens_cached, cost_usd`. Costs in the file are in US dollars, the unit the ledger books in. Days follow India time, like the dashboard. Inside a session, use `/export` with the same options.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | done |
| 1 | the API refused or failed (the message says why, with the request id when there is one) |
| 2 | usage error: unknown subcommand or option, a missing or wrong kind of key, `delete` or `rotate` without a terminal and without `--yes` |
