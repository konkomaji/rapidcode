# Using the session

## Command line

```
rapidcode [options]
```

| Option | Meaning |
| --- | --- |
| `-m, --model <id>` | start with this model, any kind (`--model=<id>` also works) |
| `-c, --continue` | resume the most recent session started in this folder |
| `--permission-mode <mode>` | `default`, `acceptEdits` or `plan` |
| `--dangerously-skip-permissions` | yolo mode: every tool call runs without asking, including shell commands. Never saved |
| `--max-steps <n>` | tool-loop steps per turn, default 40 |
| `--max-cost <usd>` | session spend cap: warning at 80 percent, stop at 100 percent. See [Spending](spending.md) |
| `--max-turn-cost <usd>` | spend cap for one turn (a message and its tool steps) |
| `--no-tools` | chat only; no file or shell tools |
| `-v, --version` | print the version |
| `-h, --help` | print help |
| `keys`, `analytics`, `request <id>`, `export` | account subcommands; see [Keys, analytics, requests, export](account.md) |
| `-p "<prompt>"` | _(planned, M7)_ headless run; currently exits with code 2 |

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | normal exit |
| 1 | unexpected runtime error |
| 2 | usage error: unknown option, bad value, no API key in a non-interactive run, management key given, non-https base URL, a cap that is not a positive amount |
| 4 | the last turn ended at a spend cap |

Codes 3 (permission denied, headless) and 5 (network failure) are reserved for M7.

## The prompt line

```
anthropic/claude-sonnet-5  acceptEdits  $0.0123  ~/project >
```

Model, permission mode (hidden when `default`), session spend, folder. With a media model the kind is shown: `google/gemini-2.5-flash-image [image] ◆`.

## Slash commands

| Command | Does |
| --- | --- |
| `/help` | list commands |
| `/model [query]` | search and switch model (chat or media). Exact id switches at once; one match switches; several matches show a numbered list. Alias `/m` |
| `/models [kind\|query] [--refresh]` | list the catalog; kinds are `chat`, `image`, `tts`, `stt`, `translate`, `video`. `--refresh` re-downloads it |
| `/chat` | return to the last chat model |
| `/context [--exact]` | message count, token estimate and a meter against the model's window; `--exact` counts with `/tokenize` (free) |
| `/compact [focus]` | summarise older turns now; optional focus text tells the summariser what to keep |
| `/cost` | spend by model, with cached tokens, cache savings and the prompt-cache hit rate |
| `/compare [--models a,b,c] [--history] <prompt>` | one prompt on 2 to 4 models side by side, with each answer's cost |
| `/tier`, `/route`, `/cache` | auto-router cost tier, provider order, response cache; see [Saving tokens, time and money](efficiency.md) |
| `/batch ...` | bulk work through the Batch API |
| `/cap [usd\|off]`, `/cap turn [usd\|off]` | show or set the session and per-turn spend caps |
| `/clear` | start a new conversation; the old one stays available with `/resume` |
| `/clear --purge` | start a new conversation and delete the old session file |
| `/resume [n]` | list earlier sessions from this folder, or resume number `n` |
| `/permissions` | show mode and rules. Alias `/perm` |
| `/permissions <mode>` | switch to `default`, `acceptEdits` or `plan` |
| `/balance` | rupee balance and recent ledger rows |
| `/usage [7\|30]` | spend, requests and tokens for this key, the previous window, and this month's projection |
| `/logs [n]` | recent requests with status and cost |
| `/key` | this key's limit, usage and remaining |
| `/image`, `/say`, `/transcribe`, `/translate`, `/video`, `/voice` | one media request without changing model; see [Images, speech, video and voice](media.md) |
| `/export [options]` | save a usage CSV under `rapidcode-output/` (same options as `rapidcode export`) |
| `/request <id>` | cost, tokens and latency of one request; alias `/req` |
| `/topup [--wait]` | open the Rapid Router dashboard to add credit; `--wait` confirms in the terminal when the credit lands |
| `/exit` | leave; aliases `/quit`, `/q` |

A mistyped command gets a suggestion: `unknown command /modle. Did you mean /model?`. Tab completes command names.

## Typing input

| Input | Effect |
| --- | --- |
| line ending in `\` | continue on the next line; the message is sent when a line does not end in `\` |
| `//text` | send `/text` literally (a message that starts with a slash) |
| Up / Down | walk earlier inputs in this session |
| Ctrl+C while a reply or tool runs | abort it; the conversation stays valid |
| Ctrl+C at an approval prompt | cancel the approval and the turn |
| Ctrl+C at an empty prompt | press again within 2 seconds to exit |
| Ctrl+D at an empty prompt | exit |

## What a prompt does

The current model's kind decides:

| Kind | Typing a prompt |
| --- | --- |
| `chat` | agent turn: streamed reply, tool calls as needed |
| `image` | generates an image, saved under `rapidcode-output/` and opened |
| `tts` | speaks the text, audio saved and opened |
| `stt` | your input is an audio file path; prints the transcript |
| `translate` | `hi-IN Hello` style: target language code, then text (default `hi-IN`) |
| `video` | asks for confirmation (billed when the render starts), polls, saves the MP4 |

Prompts may start with the same options as the one-shot commands (`--n 2 ...`, `--voice meera ...`). Media results are noted in the conversation so a chat model can refer to them later. `--no-open` or `RAPIDCODE_NO_OPEN=1` stops files opening automatically. See [Images, speech, video and voice](media.md).

## Errors

Every API error prints one line: what happened, whether anything was billed, what to do, and the request id.

```
402 The balance is used up. Nothing was billed. Top up with /topup, then check /balance.   (req_8f21)
```

429, 502 and 503 are retried twice automatically (honouring `Retry-After`) before an error is shown. See [Troubleshooting](troubleshooting.md).
