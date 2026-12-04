# Saving tokens, time and money

Most of this works on its own. This page shows what RapidCode already does for you, and the few controls you can use when they help.

## What happens automatically

- **Prompt caching.** Every request starts with the same system prompt and tool list, followed by the conversation, and older messages are never changed. Providers that cache prompts can therefore reuse the start of the conversation. The line after each reply shows how many input tokens came from the cache (`1,200 in (1,100 cached)`) and how much that saved. `/cost` shows the session's prompt-cache hit rate.
- **Fitting the window.** When the conversation reaches 80% of the model's context window, older turns are summarised. `/context` shows the token meter, and `/compact` summarises now. As a safety net, Rapid Router trims the middle of an oversized conversation (middle-out) rather than failing it.
- **Switching models.** Each provider keeps its own cache, so the first request after `/model` starts a new one. The switch message says so.

## Commands

| Command | Does |
| --- | --- |
| `/context --exact` | counts the history's tokens with Rapid Router's free `/tokenize`. The count is exact for OpenAI-family models and an estimate for the rest |
| `/tier low\|medium\|high` | sets how cheap or strong a model `rapidrouter/auto` picks. Applies while `rapidrouter/auto` is the model |
| `/route price\|throughput\|latency\|default` | sets which provider serves first: cheapest, most tokens per second, or fastest to respond |
| `/cache on [ttl]` / `/cache off` | response cache: an identical request is replayed at $0 |
| `/compare [--models a,b,c] [--history] <prompt>` | sends one prompt to 2 to 4 models at once and shows each answer with its cost |
| `/batch ...` | queues bulk work through the Batch API (also `rapidcode batch`) |

Start-up flags `--cost-tier` and `--route`, and the config keys `costTier`, `providerSort` and `compareModels`, set the defaults (see [Configuration](configuration.md)).

## The auto router

`/model rapidrouter/auto` lets Rapid Router choose a model for each prompt. It sorts each prompt into one of four kinds: `light` (short chat), `code`, `indic` (Indian languages) or `heavy` (long context, tools or big outputs). `/tier low` leans towards cheaper models and `/tier high` towards stronger ones. The line after each reply shows the kind and the model chosen, for example `auto (code, low) -> z-ai/glm-5.3-flash`. You are billed at the chosen model's normal price.

## Response cache

`/cache on 10m` asks Rapid Router to store each reply for 10 minutes (from 1 second to 1 day; 5 minutes if you give no time). If the exact same request comes again, the stored reply is replayed and billed $0. A hit still shows in your usage log, at zero cost.

- Only an exact repeat counts: the same model, the same history and the same prompt. In a normal conversation the history grows with each turn, so hits are rare. The cache helps most for repeated one-off prompts, for example after `/clear`.
- While the cache is on, replies arrive in one piece instead of streaming, because the gateway caches only non-streamed requests. `/cache off` restores streaming.
- The line after each reply shows `response cache hit, billed $0` or `response cache miss, stored`.

## /compare

```
/compare --models anthropic/claude-sonnet-5-5,google/gemini-3.6-flash,openai/gpt-mini Explain this regex: ^\d{4}-\d\d$
```

- All the models run in parallel through `/chat/fanout`. Each answer prints with its tokens, cost and provider.
- Each model is billed on its own. A model that fails shows its error and is not billed.
- Without `--history`, only the prompt is sent. With `--history`, the whole conversation goes along too, which costs more.
- RapidCode remembers the model list, so the next time `/compare <prompt>` is enough.
- The answers are noted in the conversation, so your chat model can discuss them afterwards.

## Batches

For work that is not urgent, such as summarising 300 files or classifying a list, queue it:

```
rapidcode batch submit jobs.jsonl --model google/gemini-3.6-flash
rapidcode batch status batch_abc123
rapidcode batch results batch_abc123     # saved to rapidcode-output/batch-batch_abc123.jsonl
```

- `jobs.jsonl` holds one request per line. A line can be plain text (one prompt), `{"prompt": "..."}`, `{"messages": [...]}` or `{"body": {...}}` (a full chat completion body), each with an optional `"custom_id"` and `"model"`.
- `--system` adds a system prompt and `--max-tokens` sets an output limit for every line.
- A batch holds up to 500 requests.
- Each item is billed at the model's normal price as it runs.
- Anything still unfinished after 24 hours expires and is not billed.
- Results are kept for 30 days.
- `submit` asks for confirmation. Without a terminal, pass `--yes`.
- `rapidcode batch list` shows your batches, and `cancel <id>` stops one. Items already served keep their results.

In a session, use the same commands with `/batch`.

## Measuring prompt caching (for contributors)

`scripts/bench-cache.ts` runs a 30-turn conversation through RapidCode's own request path and reports the cache hit ratio for each turn and overall. It spends real money, so it stops at `--max-cost` (default $0.50):

```
RAPIDROUTER_API_KEY=sk-rr-v1-... npx tsx scripts/bench-cache.ts --model <anthropic model id> --turns 30
```

A healthy result is a hit ratio above 70% from turn 5 on. The script exits with 1 when the run is below the target.
