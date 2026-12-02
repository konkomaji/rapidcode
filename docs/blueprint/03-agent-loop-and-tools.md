# 03. Agent loop and tools

## Turn engine

```
runTurn(session, userInput, signal):
  push user message
  for step in 1..MAX_STEPS (default 40):
    ensureFits(session)                     // see 09
    guardBudget(session)                    // stop if cap reached
    reply = stream(request(session))        // render deltas live
    push assistant message (with tool_calls if any)
    account usage
    if no tool_calls: return
    results = dispatch(reply.tool_calls)    // parallel for read-only, serial otherwise
    push one tool message per call, in order
  stop with "step limit reached"
```

Invariants
1. **History validity.** Every assistant `tool_call` id gets exactly one `tool` message before the next model request, even when cancelled ("Cancelled by user") or denied ("Denied by user").
2. **Append-only.** Earlier messages are never edited after being sent; this preserves the cacheable prefix. Compaction replaces a prefix wholesale and is logged.
3. **Echo unchanged.** Tool calls (including `extra_content`) are stored exactly as received.
4. **One writer.** Only the turn engine mutates session history.
5. **Abort is prompt.** `AbortSignal` is passed to fetch and to child processes; Ctrl+C returns control within 200 ms.

## Request assembly

Order, stable first:
1. System prompt (static text + environment block: OS, shell, cwd, date, git branch)
2. Project memory (`RAPIDCODE.md`)
3. Tool definitions (sorted by name, so the bytes never change between turns)
4. Conversation history

Anything volatile (time, git status) goes in a trailing system-reminder-style user message, not the prefix.

## Capability gating

| Model flag | Effect |
| --- | --- |
| `capabilities.tools === false` | send no tools; session shows "chat only" |
| `capabilities.vision` | allow image attachments (`@image.png`) |
| `capabilities.reasoning` | do not set a low `max_tokens`; surface reasoning token count |
| unknown | send tools, rely on `require_parameters: true` so unsupported routes are skipped |

## Tool contract

```ts
interface Tool {
  name: string                       // snake_case, unique
  description: string                // model-facing: what it does and when to use it
  schema: JSONSchema                 // validated before run
  risk: "read" | "write" | "exec" | "network"
  run(args: unknown, ctx: ToolContext): Promise<ToolResult>
}
interface ToolContext { cwd: string; signal: AbortSignal; session: SessionView }
interface ToolResult { content: string; isError?: boolean; display?: string }
```

Rules
- Arguments are parsed from the model's JSON string, validated against `schema`, and rejected with a model-readable error (the model can retry).
- Output is capped at 30,000 characters with a truncation note stating how much was dropped.
- Errors are returned as results (`Error: ...`), never thrown into the loop.
- A tool declares its `risk`; the permission gate decides, not the tool.

## Built-in tools

| Tool | Risk | Behaviour |
| --- | --- | --- |
| `read_file` | read | numbered lines, `offset` and `limit`, 2,000-line default window |
| `list_files` | read | recursive, skips `node_modules`, `.git`, `dist`, output dir; glob; 500 cap |
| `grep` | read | regex, binary and over-1 MB files skipped, 200-match cap |
| `write_file` | write | creates parents; refuses paths outside the workspace unless allowed |
| `edit_file` | write | exact `old_string`, must be unique unless `replace_all`; shows diff before approval |
| `bash` | exec | PowerShell on Windows, `/bin/sh` elsewhere; 120 s timeout; stdin closed; process tree killed on abort |
| `web_fetch` (M5) | network | GET with size cap; HTML to text; off in `plan` mode |
| `ask_user` (M2) | read | lets the model ask a question instead of guessing |
| `todo` (M2) | read | a visible task list the model maintains |
| MCP tools (M7) | per server | risk defaults to `exec` unless the server config says otherwise |

Parallelism: consecutive `read`-risk calls in one model reply run concurrently (max 8); any `write`, `exec` or `network` call runs alone and in order.

## Permission model

Modes

| Mode | read | write | exec | network |
| --- | --- | --- | --- | --- |
| `default` | allow in workspace | ask | ask | ask |
| `acceptEdits` | allow | allow in workspace | ask | ask |
| `plan` | allow | deny | deny | deny |
| `yolo` | allow | allow | allow | allow |

`yolo` requires an explicit flag (`--dangerously-skip-permissions`) and prints a banner; it is never persisted.

Rules (`.rapidcode/permissions.json`)

```json
{
  "allow": ["bash(npm test)", "bash(git status)", "edit(src/**)"],
  "deny":  ["bash(rm -rf *)", "read(.env*)", "write(.git/**)"],
  "additionalDirectories": ["../shared"]
}
```

- Evaluation order: deny, then allow, then mode default. Deny always wins.
- `bash` patterns match the command prefix on word boundaries; compound commands (`&&`, `;`, pipes, `$(...)`, backticks) are split and every part must be allowed, so `git status && rm -rf /` is not allowed by `bash(git status)`.
- Paths are resolved with `realpath` and compared against the workspace and `additionalDirectories`; symlink escapes are denied.
- Approval prompt offers: yes once, yes always for this exact rule (written to the project rules file only on explicit confirmation), no. Edits show a unified diff.

## Implementation notes (M2)

Code: `src/tools/registry.ts` (contract, validation), `src/tools/builtin.ts`, `src/tools/diff.ts`, `src/permissions/permissions.ts`, `src/agent/loop.ts`.

- Gate order, first match wins: deny rules, `yolo`, `plan` (anything but read is denied without asking), allow rules, sensitive files, mode default.
- Sensitive files (`.env`, `.env.*` except `.env.example`, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `credentials`, `.npmrc`, `.netrc`) are **asked**, not silently denied, in every mode but `yolo`; an explicit allow rule (for example `read(.env)`) lets them through. This keeps the T13 protection without blocking legitimate work.
- Rule kinds: `read(...)` covers `read_file`, `list_files`, `grep`; `write(...)` covers `write_file` and `edit_file`; `edit(...)` covers `edit_file` only; `bash(...)`; or a tool's own name. A path pattern with no `/` matches a file name at any depth (like `.gitignore`).
- A command substitution (`$(...)` or backticks) is never auto-allowed; its contents are still checked against deny rules. `2>&1` style redirects are not treated as separators.
- Project allow rules and `additionalDirectories` need a one-time trust prompt per version of the file (SHA-256 of the file, keyed by folder, in `~/.rapidcode/trust.json`). Project deny rules apply at once. User rules live in `~/.rapidcode/permissions.json`.
- "Always" adds the narrowest rule to the session; saving it to `.rapidcode/permissions.json` is a second, explicit yes. Compound commands get no "always".
- Child processes get the environment without `RAPIDROUTER_*_KEY` and without any value containing `sk-rr-`. Abort and timeout kill the whole process tree (`taskkill /T` on Windows, process group elsewhere).
- Stops: 40 steps (`--max-steps`), the same failing call 3 times, or 3 consecutive rounds of malformed arguments.
- Spend caps (`src/core/budget.ts`): `BudgetGuard.check` runs before every request in the loop and again after `ensureFits`, so compaction counts. At or over 100 percent (with a 1e-9 tolerance for float sums) the next request does not start and the turn ends with `stop: "budget"`; nothing is appended to history. Unpriced replies (`usage.cost` missing) are counted on the session; with a cap set the loop asks through `AgentUI.confirmSpend`, and stops when there is no answer.
- Not yet built from the tables above: `/retry`, `web_fetch` (M5).

## Prompt-injection stance

Tool output and file contents are untrusted data. The system prompt tells the model so, and the permission gate does not rely on the model's judgement: a prompt-injected "run this command" still needs approval or a pre-existing allow rule. `web_fetch` content is wrapped and labelled as untrusted.

## Limits and guards

| Guard | Default | Flag |
| --- | --- | --- |
| Max steps per turn | 40 | `--max-steps` |
| Session cost cap | none, but warn at $1 | `--max-cost` |
| Per-turn cost cap | none | `--max-turn-cost` |
| Tool output cap | 30k chars | |
| Bash timeout | 120 s | `--bash-timeout` |
| Repeated identical failing call | stop after 3 | |

## Failure handling

| Failure | Behaviour |
| --- | --- |
| Model returns malformed tool JSON | return an error result naming the problem; allow a retry; stop after 3 consecutive |
| Model returns empty text with `finish_reason: length` and reasoning tokens | show the `reasoning_consumed_budget` explanation and suggest a larger `max_tokens` or a non-reasoning model |
| Tool throws | converted to an error result |
| Stream drops mid-turn | keep partial text, mark the turn incomplete, offer `/retry` |
| 402 mid-loop | stop the loop, keep history valid, point to `/topup` |
