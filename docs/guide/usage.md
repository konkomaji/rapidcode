# Using the session

## Command line

```
rapidcode [options]
rapidcode login      sign in with Rapid Router in your browser
rapidcode logout     remove the saved key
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
| `sessions list [--all]` | saved sessions for this folder, or every folder |
| `sessions purge [--all] [--older-than <days>] [--yes]` | delete saved sessions; asks first unless `--yes` |
| `completion bash\|zsh\|fish\|powershell` | shell completion script ([Installation](installation.md#shell-completion-and-man-page)) |
| `-p "<prompt>"` | one prompt, no questions, then exit; also reads stdin. See [Scripts and CI](headless.md) |
| `--output-format <f>` | with `-p`: `text`, `json` or `stream-json` |
| `--allow <rule>` | with `-p`: allow a tool call nobody can approve, for example `"bash(npm test)"` or `mcp__github`; repeatable |

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | normal exit |
| 1 | unexpected runtime error |
| 2 | usage error: unknown option, bad value, no API key in a non-interactive run, management key given, non-https base URL, a cap that is not a positive amount |
| 3 | `-p` only: done, but a tool call was denied because nobody could approve it |
| 4 | the last turn ended at a spend cap |
| 5 | `-p` only: the Rapid Router API or the network failed |
| 130 | `-p` only: interrupted with Ctrl+C |

In `-p` runs, code 1 also covers a run that stopped early (step limit, repeated tool failures).

## The screen

In a terminal, RapidCode shows an input box pinned to the bottom, with a status bar under it:

```
  ● Read src/api.ts
  Retries now back off up to 8 s.
  2,431 in (1,980 cached) · 212 out · $0.0009 · session $0.0123
⠹ thinking · 3s · esc to stop
────────────────────────────────────────────────────────────
› fix the timeout in api.ts
────────────────────────────────────────────────────────────
  anthropic/claude-sonnet-5 · acceptEdits · ₹1,234.50 ↓₹2.40 · $0.0123 · ctx 18% · ~/project
```

- Replies stream above the box. Finished lines go into the terminal's normal scrollback, so scrolling, selecting and copying work as usual.
- The status bar shows the model, the permission mode (hidden when `default`), your Rapid Router balance, how much it has dropped since the session started, the session's spend, how full the context window is, and the folder. With a media model the kind is shown: `google/gemini-2.5-flash-image [image]`.
- The balance is fetched again after every request that costs money, and every minute while you are idle. It turns yellow below the low-balance threshold (see [Spending](spending.md)). `ctx` turns yellow from 60% of the window; older turns are summarised at 80%.
- Typing `/` opens a menu of commands under the box. Up and Down choose, Tab completes, Enter runs the selected command.
- You can type while a reply runs. Pressing Enter queues the message, and it is sent when the reply ends.

`--plain` (or `RAPIDCODE_PLAIN=1`) switches back to a one-line prompt instead of the box: `anthropic/claude-sonnet-5  $0.0123  ~/project >`. RapidCode also uses the plain prompt when input or output is not a terminal, and when `TERM=dumb`.

## Slash commands

| Command | Does |
| --- | --- |
| `/help` | list commands |
| `/model [query]` | search and switch model (chat or media). Exact id switches at once; one match switches; several matches show a numbered list. Alias `/m` |
| `/models [kind\|query] [--refresh]` | list the catalog; kinds are `chat`, `image`, `tts`, `stt`, `translate`, `video`. `--refresh` re-downloads it |
| `/chat` | return to the last chat model |
| `/context [--exact]` | message count, token estimate and a meter against the model's window; `--exact` counts with `/tokenize` (free) |
| `/compact [focus]` | summarise older turns now; optional focus text tells the summariser what to keep |
| `/login` | sign in with Rapid Router in the browser; the new key is saved and used right away |
| `/logout` | remove the saved key from this computer |
| `/cost` | spend by model, with cached tokens, cache savings and the prompt-cache hit rate |
| `/compare [--models a,b,c] [--history] <prompt>` | one prompt on 2 to 4 models side by side, with each answer's cost |
| `/tier`, `/route`, `/cache` | auto-router cost tier, provider order, response cache; see [Saving tokens, time and money](efficiency.md) |
| `/batch ...` | bulk work through the Batch API |
| `/cap [usd\|off]`, `/cap turn [usd\|off]` | show or set the session and per-turn spend caps |
| `/clear` | start a new conversation; the old one stays available with `/resume` |
| `/clear --purge` | start a new conversation and delete the old session file |
| `/resume [n]` | list earlier sessions from this folder, or resume number `n` |
| `/init [--template]` | create `RAPIDCODE.md` for this project ([Project memory](project.md)) |
| `/memory [add <note> \| reload]` | instruction files in use; add a note to `./RAPIDCODE.md` |
| `/preset [slug [--keep-model] \| off]` | use a Rapid Router preset |
| `/mcp` | MCP servers in this session and their tools ([Extending](extending.md)) |
| `/<custom>` | your own commands from `.rapidcode/commands/*.md` ([Custom commands](project.md#custom-slash-commands)) |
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
| Alt+Enter or Ctrl+J | new line inside the message |
| pasted text | stays one message, line breaks included |
| `//text` | send `/text` literally (a message that starts with a slash) |
| Up / Down | walk earlier inputs in this session (in the `/` menu: choose a command) |
| Left / Right, Home / End, Ctrl+A / Ctrl+E | move the cursor; with Ctrl or Alt, Left and Right move by word |
| Ctrl+U / Ctrl+K / Ctrl+W | delete to the start of the line, to its end, or the word before the cursor |
| Ctrl+L | clear the screen |
| Esc | while a reply runs: stop it. In a dialog: answer no. Otherwise: close the `/` menu, or clear the input |
| Up / Down, Enter, 1-9 in a dialog | choose an option and confirm it |
| Ctrl+C while a reply or tool runs | abort it; the conversation stays valid |
| Ctrl+C at an approval prompt | cancel the approval and the turn |
| Ctrl+C at an empty prompt | press again within 2 seconds to exit |
| Ctrl+D at an empty prompt | exit |

On `/exit` after a few messages, RapidCode asks how the session went (1 Bad, 2 Fine, 3 Good, Esc skips). The answer is written to `~/.rapidcode/feedback.jsonl` on your computer only; nothing is sent. `RAPIDCODE_NO_FEEDBACK=1` turns the question off. The goodbye panel shows the session cost and links to star the project and report feedback; the star count comes from one request to api.github.com at most once a day (`RAPIDCODE_NO_STARS=1` turns it off).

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
