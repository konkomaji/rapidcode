# Troubleshooting

## Start-up

| Symptom | Cause | Fix |
| --- | --- | --- |
| `rapidcode: command not found` / not recognised | install did not add npm's global folder to `PATH` | run `npm prefix -g` and add its `bin` (macOS/Linux) or the folder itself (Windows) to `PATH`; or use `npm run dev` from a clone |
| `No API key. Run rapidcode login, or set RAPIDROUTER_API_KEY` and exit code 2 | no key, and input is not a terminal so it cannot ask | run `rapidcode login` in a terminal, or set the variable ([Installation](installation.md#or-set-an-api-key-yourself)) |
| `holds a management key` | `sk-rr-mgmt-` key given | use a runtime key `sk-rr-v1-...` |
| `RAPIDCODE_BASE_URL must use https` | plain-http base URL | use https, or `http://localhost` for a local mock |
| `model catalog unavailable` | offline or the catalog endpoint failed, and no cache yet | check the network; `/models --refresh`; you can still `/model vendor/name` by exact id |
| `<id> is not in the catalog` | typo or a retired model | `/model` to pick another |
| Node errors about syntax or `node:` imports | Node older than 22 | upgrade Node |
| `npm warn install-scripts rapidcode@0.0.0 (prepare: tsc)` during install | newer npm lists packages that run build scripts | informational; the install still builds. If `rapidcode` then reports a missing `dist/index.js`, run `npm install-scripts approve rapidcode` and install again, or use a clone |

## During a session

| Message | Meaning | Fix |
| --- | --- | --- |
| `401 The key was rejected` | key wrong, revoked or disabled | check the key; `/key` |
| `402 The balance is used up` | wallet empty | `/topup`, then `/balance` |
| `402 This key hit its spending limit` | the key's own limit | raise it in the dashboard or use another key |
| `403 ... budget` | account or workspace budget reached | `/usage` |
| `404 Unknown or unavailable model` | model id wrong or offline | `/models`, `/model` |
| `429 The free daily quota is used up` | free tier limit | wait until midnight IST or pick a paid model |
| `429 Rate limited after automatic retries` | too many requests | wait a moment |
| `5xx Provider or gateway fault` | upstream failure after failover | retry or switch model |
| `Network error` | no connection to Rapid Router | check the network or proxy |
| `stopped before the next request: session spend ... reached the cap` | the session cap (`--max-cost`, `/cap`) | `/cap <higher>` or `/cap off`, then "continue" |
| `this turn spent ..., the per-turn cap is ...` | the per-turn cap | say "continue" for a new turn, or `/cap turn <usd>` |
| `request(s) reported no cost` | a cap is set but a reply had no price | answer `y` to go on, or switch model |
| `low balance: ₹... left` | balance under `lowBalanceInr` (default ₹100) | `/topup --wait` |
| `stopped after 40 steps` | the agent hit the step limit | say "continue", or raise `--max-steps` |
| `stopped: the same tool call failed 3 times` | the model is stuck | rephrase the request or switch model |
| `Rapid Router trimmed the middle of the history` | conversation too long for the model | `/compact`, or a model with a bigger window |
| `the model spent its output budget on reasoning` | reasoning model ran out of output tokens | ask for less, or use a non-reasoning model |
| `chat only: this model has no tool support` | the model cannot call tools | `/model` to a tool-capable model |

Quote the request id in brackets at the end of an error when you report a problem.

## Keys and analytics commands

| Message | Cause | Fix |
| --- | --- | --- |
| `No management key` | `RAPIDROUTER_MANAGEMENT_KEY` is not set | create one in the dashboard and set it ([Keys](account.md)) |
| `must be a management key` | a runtime key `sk-rr-v1-...` was given | use the `sk-rr-mgmt-...` key |
| `401 ... keys and analytics need a management key` | the management key is wrong or revoked | check it in the dashboard |
| `refusing to revoke without a terminal; add --yes` | `delete` or `rotate` in a script | add `--yes` if you mean it |
| `the new key works, but revoking the old key ... failed` | `rotate` created the new key, the revoke failed | run the printed `rapidcode keys delete <id>` |

## The agent keeps asking for approval

That is the `default` mode. Options: `/permissions acceptEdits` for edits; an `allow` rule such as `bash(npm test)` for commands you run often; answer `a` (always) at the prompt. See [Tools and permissions](tools-and-permissions.md).

## Project rules are ignored

`/permissions` says the project's allow rules are not trusted. Restart RapidCode in that folder and answer yes to the trust prompt. Editing `.rapidcode/permissions.json` asks again by design.

## Reporting a bug

Open an issue at <https://github.com/konkomaji/rapidcode/issues> with the RapidCode version (`rapidcode --version`), OS, Node version, the error line with its request id, and steps to reproduce. Never paste your key; session files have keys redacted but check before sharing.

## Arrow keys or Esc do nothing

Esc reacts after about 50 ms. If keys still misbehave in your terminal, record what the terminal sends:

```
set RAPIDCODE_KEYLOG=1        (cmd)
$env:RAPIDCODE_KEYLOG = "1"   (PowerShell)
RAPIDCODE_KEYLOG=1 rapidcode  (bash, zsh)
```

Press the keys that fail, exit, and attach `~/.rapidcode/keylog.jsonl` to an issue. The log records everything you type, so do not type secrets while it is on. Set a file path instead of `1` to write elsewhere.

## Boxes or the spinner show as `?` in cmd

The old Windows console uses fonts without rounded corners or braille. RapidCode detects it (no `WT_SESSION`, `TERM_PROGRAM` or `TERM`) and draws square corners and an ASCII spinner. Windows Terminal shows the full set.
