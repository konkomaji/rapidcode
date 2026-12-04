# 09. Performance and efficiency

Efficiency has two meanings here: **tokens and money** (what the user pays) and **time and memory** (what the machine spends). Both have budgets.

## A. Tokens and money

### 1. Prompt-cache-friendly requests

Rapid Router bills cached input at the provider cache rate (80 to 92 percent below input price where a rate is held) and reports `usage.prompt_tokens_details.cached_tokens`. Caching keys on the prefix, so:

- the system prompt, project memory and tool definitions come first and never change between turns (tools sorted by name, no timestamps in them)
- history is append-only
- volatile facts (time, git status) are appended as the latest message, never inserted early
- switching models resets the cache for that conversation; the picker says so

Target: cache hit ratio above 70 percent of prompt tokens by turn 5 of a long session on providers that cache.

### 2. Context management

- Estimate tokens with chars / 3.6 (the same estimate Rapid Router's `/tokenize` uses for non-OpenAI families); exact counts via `/tokenize` for OpenAI-family models when precision matters
- Meter shown by `/context`; compaction at 80 percent of the model's `context_length`
- Compaction: summarise the oldest turns with a cheap model into one assistant-visible summary message, keep the last N turns verbatim, keep every unresolved tool call pair intact
- Safety net: `transforms: ["middle-out"]` on every request, so an oversized conversation degrades instead of failing; the response's `transforms_applied` is surfaced
- Tool output limits (30k chars) and `read_file` windows keep single results small; the model is told how to ask for more

### 3. Model selection economics

- `rapidrouter/auto` with `cost_tier` for mixed workloads
- Cheap model for background work (summaries, titles, commit messages); the user's chosen model for edits
- `:free` models for exploration, with the daily limit shown (`50`, or `1,000` after $10 lifetime paid usage)
- `provider.sort = "price" | "throughput" | "latency"` exposed through `/route`; `:nitro` and `:floor` suffixes
- `/compare` shows cost next to each answer so the price of quality is visible

### 4. Waste avoidance

- No retries on 4xx other than 429; no retry after a billed timeout (the same body replays free for 10 minutes; the client reuses an `Idempotency-Key` for non-streaming calls)
- Response cache header offered for repeated, deterministic prompts
- Batch API for bulk jobs (same price, no live latency requirement)
- Reasoning models: a visible warning when `max_tokens` is under 1,024 and the model reasons

### 5. Budget guards

Session cap, per-turn cap, low-balance pre-check and a spend line after every turn. See [03](03-agent-loop-and-tools.md).

## B. Time and memory

| Metric | Budget |
| --- | --- |
| Process start to prompt, warm cache | under 300 ms (goal 150 ms) |
| Time to first rendered token over raw API | under 30 ms added by the client |
| Idle memory | under 80 MB |
| Memory after 100 turns | under 200 MB, bounded by output caps |
| Package size | under 300 KB, no runtime dependencies |

Techniques
- No runtime dependencies means no module graph to load; a single build output keeps start-up cheap
- Lazy imports for rarely used modules (modalities, MCP, account commands)
- Catalog read from disk cache first; network refresh is async and never blocks the prompt
- One shared HTTP agent with keep-alive (Node's `fetch` pools connections), avoiding repeated TLS handshakes
- Streaming rendered with line-buffered writes; spinner only on a TTY; no per-token string concatenation of the whole history
- Read-only tool calls run in parallel (bounded to 8); network concurrency to the API bounded to 4 to stay under in-flight limits
- Large files streamed from disk for hashing and base64, not read twice
- Ctrl+C aborts fetch and kills child process trees, so nothing keeps running or billing unnoticed

## C. Measuring

_(planned, after 1.0)_ `rapidcode doctor` will print start-up time, catalog age, round-trip to `/health/inference`, and key limits. `--debug` will print per-request timing, `x-request-id`, `provider`, cache tokens and retry reasons, with secrets masked. Bench scripts in M5 produce comparable numbers per release.

## D. Anti-goals

- No background daemons, watchers or prefetch of model output
- No silent model downgrades; any substitution (failover, auto router) is displayed
- No hidden extra requests: summaries, titles and compactions are listed in `/cost` as their own lines
