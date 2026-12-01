# Models and memory

## Choosing a model

- `/model sonnet` searches ids, kinds and providers; every word must match. A single match switches at once.
- `/model anthropic/claude-sonnet-5` switches to an exact id.
- `/model google/gemma-4-31b-it:free` uses the free variant when the model has one.
- `/model rapidrouter/auto` lets Rapid Router pick per prompt; the reply line shows `auto -> <model>`.
- `/models video` lists a kind; `/models --refresh` re-downloads the catalog.

The start-up model is chosen in this order: `-m` flag, `RAPIDCODE_MODEL`, `model` in `.rapidcode/settings.json`, the last model you used (saved in `~/.rapidcode/config.json`), then `rapidrouter/auto`.

The catalog is cached in `~/.rapidcode/catalog.json` and refreshed in the background when older than 6 hours.

## The conversation belongs to the session, not the model

Switching model never clears the conversation. The next chat reply goes to the new model with the full history. Media models never receive the history, but what they produce (file paths, transcripts, translations) is noted in it, so after `/chat` the chat model knows what was made.

```
> remember the number 42
> /model gpt
> what number did I give you?        <- the new model sees the earlier turns
```

The prompt cache restarts on a new model, so the first reply after a switch costs full input price.

## Long conversations: compaction

Before each chat turn RapidCode estimates the conversation size (characters / 3.6). Over 80 percent of the current model's context window, it summarises the older turns and keeps the last two exchanges word for word. This also happens right after you switch to a model with a smaller window. A tool call and its results are never split.

- `/context` shows the meter.
- `/compact` does it now; `/compact the API design decisions` tells the summariser what to keep.
- Each summary request is billed and listed in `/cost` as `<model> · compaction`.
- Set `compactModel` in `~/.rapidcode/config.json` to summarise with a cheaper model.

Rapid Router's `middle-out` transform stays on as a safety net; if it trims, the reply line says so.

## Sessions on disk

Every session is written to `~/.rapidcode/sessions/<date>-<time>-<id>.jsonl`, one record per message, model switch, cost and compaction. API keys and bearer tokens are replaced with `[redacted]` before writing. Nothing is written until the first message, so opening and closing RapidCode leaves no file.

| Want | Do |
| --- | --- |
| continue the last session in this folder | `rapidcode --continue` |
| pick an earlier one | `/resume` |
| start fresh, keep the old one | `/clear` |
| start fresh and delete the old file | `/clear --purge` |
| never write session files | `"sessionLogs": false` in `~/.rapidcode/config.json` |

Resuming restores the history, the current model, the last chat model, and the spend so far.

## Interrupting

Ctrl+C during a reply keeps what was already printed, marked as interrupted; the model sees it next turn. With no text yet, the turn is dropped. A failed request adds nothing.
