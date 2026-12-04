# 07. Terminal UX specification

## Principles

- The prompt is always one line that says where you are: model, kind, spend.
- Anything that costs money says so before or right after.
- Output is plain text first; colour is an enhancement and respects `NO_COLOR`.
- Every error says what happened, what it cost, and what to do next.

## Prompt and status

In a terminal (the default) the interface is inline: finished output scrolls into the normal scrollback, and a live region pinned to the bottom holds the line being streamed, an activity line, the input box, the `/` menu and a status bar (`model · mode · ₹ balance ↓drop · session $ · ctx % · cwd`). There is no alternate screen. Everything written to stdout and stderr goes through the live region (`src/tui/screen.ts`). The balance is refetched after every billed request and every 60 s while idle. `--plain`, `RAPIDCODE_PLAIN`, `TERM=dumb` and non-TTY input or output use the one-line prompt below.

Plain prompt:

```
anthropic/claude-sonnet-5  $0.0123  ~/proj  >
```

Segments: current model, session cost, working directory. A media model uses a different glyph (`◆`) and shows its kind: `google/gemini-2.5-flash-image [image] ◆`.

After each agent turn:

```
  2,431 in (1,980 cached) · 212 out · $0.0009 · saved $0.0031 · session $0.0123
```

## Slash commands

| Command | Meaning |
| --- | --- |
| `/model [query]` | search and switch model (any kind) |
| `/models [kind\|query] [--refresh]` | list the catalog |
| `/chat` | return to the last chat model |
| `/image`, `/say`, `/transcribe`, `/translate`, `/video`, `/voice` | one-shot media with `--model` |
| `/compare <prompt>` | run up to 4 models side by side (`/chat/fanout`) |
| `/route [sort\|only\|ignore] ...` | set provider routing preferences for this session |
| `/preset <slug>` | use a Rapid Router preset |
| `/balance` | rupee balance and recent ledger rows |
| `/topup [--wait]` | open the top-up page; with `--wait`, poll until credit lands |
| `/usage [7\|30]` | spend, requests, tokens, top models |
| `/logs [n]` | recent requests with status and cost |
| `/key` | this key's limit, usage and remaining |
| `/cost` | session spend by model and kind |
| `/context` | token meter for the current history |
| `/compact [focus]` | summarise older turns |
| `/permissions` | show mode and rules; change mode |
| `/clear [--purge]` | clear history (and delete the session log) |
| `/resume`, `/init`, `/privacy`, `/doctor` | session resume, project memory, provider policy, diagnostics |
| `/help`, `/exit` | |

Unknown commands print a suggestion based on edit distance. Custom commands from `.rapidcode/commands/` appear in `/help`.

## Subcommands (non-interactive)

```
rapidcode                         interactive session
rapidcode -p "<prompt>"           headless run (flags below)
rapidcode models [kind]           list catalog
rapidcode balance | usage | logs | key | topup
rapidcode keys list|create|disable|enable|delete|rotate      management key
rapidcode analytics <query>                                  management key
rapidcode image|say|transcribe|translate|video ...           one-shot media
rapidcode batch submit|status|results|cancel
rapidcode doctor                  (planned, after 1.0)
rapidcode sessions list|purge
```

Common flags: `-m/--model`, `--max-cost`, `--max-steps`, `--permission-mode`, `--dangerously-skip-permissions`, `--continue`, `--output-format text|json|stream-json`, `--no-open`, `--debug`.

Exit codes: 0 success, 1 runtime error, 2 usage error, 3 permission denied in headless mode, 4 budget stop, 5 network or API failure, 130 interrupted.

Headless (`-p`): approvals are answered "no" and the run exits 3; `--allow <rule>` (repeatable) and `--permission-mode acceptEdits` widen what runs. `text` streams the reply to stdout and progress to stderr; `json` prints one result object; `stream-json` prints JSONL events (`start`, `step`, `text`, `reasoning`, `tool_start`, `tool_end`, `denied`, `notice`, `result`). Project hooks and MCP servers run only if already trusted. Shapes in [guide/headless.md](../guide/headless.md).

## Input handling

- `\` at end of line continues on the next line
- `@path` attaches a file (text inline, image, PDF, audio)
- `!command` runs a shell command directly after an approval prompt, output added to context
- Up and down arrows walk history stored per project
- Ctrl+C: abort the current request or tool; a second Ctrl+C at an idle prompt exits
- Ctrl+D at an empty prompt exits
- Pasted multi-line text is kept as one message when the terminal supports bracketed paste

## Approvals

```
  ? edit src/api.ts
    - const retries = 1
    + const retries = 3
  allow? [Y]es / [n]o / [a]lways for this rule:
```

Enter means yes only for edits and reads; for `bash` the default is no. "Always" writes a narrow rule (for example `bash(npm test)`) and asks again before saving it to the project file.

## Cost transparency

- Prices shown per million tokens in the picker, in USD from the catalog, with INR via the live rate where the API provides one
- Video and long text-to-speech ask for confirmation before spending
- A warning at 80 percent of `--max-cost` and a hard stop at 100 percent
- `/cost` breaks spend into chat, image, audio, video and other

## Accessibility and portability

- No reliance on colour alone; status words accompany colours
- Works without a TTY (headless) and in basic terminals (no cursor addressing required for core flows)
- Windows: PowerShell and Windows Terminal supported; cmd.exe works with colour off
- Right-to-left and Indic scripts pass through unchanged; width calculations use code-point-aware helpers

## Copy tone

Short, factual, no exclamation marks. Errors follow the pattern: what happened, cost, next step.

```
402 The key hit its monthly limit of $10. Nothing was billed. Raise it with `rapidcode keys`, or switch key.   (req_8f21)
```
