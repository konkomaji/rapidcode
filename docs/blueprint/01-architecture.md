# 01. Architecture

## Layers

```
 +--------------------------------------------------------------+
 | CLI entry         args, mode (interactive | headless | cmd)  |
 +--------------------------------------------------------------+
 | TUI               prompt, slash commands, stream rendering,  |
 |                   approvals, spinner, status line            |
 +--------------------------------------------------------------+
 | Session           history, current model + kind, cost ledger,|
 |                   permission mode, cwd, abort controller     |
 +------------+------------------------+------------------------+
 | Agent      | Modality router        | Account services       |
 | turn engine| image/tts/stt/video/...| credits, usage, keys,  |
 | + tools    |                        | topup                  |
 +------------+---------+--------------+------------------------+
 | Permission gate      | Context manager (tokens, compaction)   |
 +----------------------+----------------------------------------+
 | Rapid Router client   HTTP, SSE, retry, error map, tracing    |
 +--------------------------------------------------------------+
 | Catalog (cached)   Config + secrets   Local state files       |
 +--------------------------------------------------------------+
```

Dependencies point downward only. `core/` knows nothing about the TUI or the agent.

## Modules

| Module | Responsibility | Key interface |
| --- | --- | --- |
| `core/api.ts` | The only place that speaks HTTP to Rapid Router. Retry on 429, 502, 503 honouring `Retry-After`. SSE parse. Error envelope to `ApiError`. | `Client.call`, `Client.data`, `Client.chatStream` |
| `core/catalog.ts` | Load `/models` and `/media/models`, normalise to `Entry`, search, resolve `:free` | `loadCatalog`, `search`, `findExact` |
| `core/config.ts` | Paths, env, config file read and write | `loadConfig`, `saveConfig` |
| `agent/` | Build the request from the session, stream, accumulate tool calls, dispatch, loop | `runTurn(session, input, signal)` |
| `tools/` | Registry, schema validation, executors | `Tool { name, schema, risk, run }` |
| `permissions/` | Decide allow, ask or deny from mode plus rules | `decide(call, mode, rules)` |
| `context/` | Token estimate, compaction, project memory | `estimate`, `compact`, `loadProjectMemory` |
| `session/` | Messages, ledger, persistence | `Session`, `saveJsonl` |
| `modalities/` | One handler per kind | `Handler { kind, run(prompt, opts) }` |
| `commands/` | Slash commands and subcommands | `Command { name, run }` |
| `tui/` | Rendering and input | `render`, `ask`, `spinner` |
| `mcp/` | MCP stdio client; maps remote tools to `Tool` | `connect(server)` |

## Data flow: one agent turn

```
user text
  -> session.messages.push(user)
  -> context.ensureFits(session, model)        compaction if > 80% of window
  -> agent.buildRequest(session)               stable prefix, tools, transforms
  -> client.chatStream(...)                    SSE -> text deltas -> TUI
  -> assistant message (+ tool_calls)
  -> for each tool_call:
        permissions.decide -> ask user? -> tools.run (abortable, truncated)
        -> session.messages.push(tool result)
  -> loop until no tool_calls, step limit, or budget stop
  -> ledger.add(usage.cost); TUI prints the turn summary
```

## Modes

| Mode | Trigger | Behaviour |
| --- | --- | --- |
| Agent | current model kind is `chat` | tool loop |
| Media | current model kind is `image`, `tts`, `stt`, `translate` or `video` | input routed to the modality handler; output saved and opened |
| One-shot | `/image`, `/say`, ... | uses the remembered default model of that kind without changing mode |
| Headless | `-p` | no TUI; text or JSON output; approvals follow flags |

## State

- Process memory: the session.
- `~/.rapidcode/config.json`: key (optional), last model, per-kind defaults. Mode 0600.
- `~/.rapidcode/catalog.json`: cached catalog with timestamp.
- `~/.rapidcode/sessions/*.jsonl`: session logs (can be disabled), never contain secrets.
- `<project>/.rapidcode/`: `permissions.json`, `commands/`, `settings.json`.
- `<project>/RAPIDCODE.md`: project instructions.

## Error model

All network failures become `ApiError { status, code, message, requestId }`. The TUI maps them to one-line advice:

| Status or code | Advice shown |
| --- | --- |
| 401 | key missing, revoked or disabled; run `/key` |
| 402 `key_cap_reached`, `key_limit_reached` | key limit hit; raise it or use another key |
| 402 other | balance exhausted; `/topup` |
| 403 `budget_exceeded`, `workspace_budget_exceeded` | account or workspace budget; `/usage` |
| 403 `guardrail_blocked` | blocked by your guardrail, nothing billed |
| 404 | unknown model; `/models` |
| 429 `free_tier_exhausted` | free quota used; resets at midnight IST |
| 429 other | rate limit; auto-retried, then shown |
| 5xx | provider or gateway fault; failover was already tried |

## Extension points

- New tool: implement `Tool`, register, add tests ([sop/add-a-tool.md](../sop/add-a-tool.md))
- New modality: implement `Handler` ([sop/add-a-modality.md](../sop/add-a-modality.md))
- New account feature: add to `commands/` behind the `AccountPort` interface ([11](11-terminal-parity.md))
- External tools: MCP servers

## Technology choices

TypeScript strict on Node 22+, built-in `fetch`, `readline`, `child_process`, `node:test`. No runtime dependencies. Rationale in [ADR 0001](../adr/0001-typescript-on-node.md) and [ADR 0002](../adr/0002-zero-runtime-dependencies.md).
