# Scripts and CI: `rapidcode -p`

`-p` runs one prompt with no questions asked, prints the answer, and exits. Use it in scripts, git hooks and CI.

```
rapidcode -p "explain what src/core/api.ts does"
git diff | rapidcode -p "write a commit message for this diff"
rapidcode -p "fix the failing test" --allow "bash(npm test)" --permission-mode acceptEdits --max-cost 0.50
rapidcode -p "list the TODOs" --output-format json | jq -r .result
```

- The prompt is the text after `-p`. Text piped on stdin is added after it, separated by a blank line. With `-p` alone, the prompt is stdin only. Stdin is capped at 5 MB.
- The rest works as in a session: the model, tools, `RAPIDCODE.md`, hooks, MCP servers, spend caps (`--max-cost`, `--max-turn-cost`), `--cost-tier` and `--route`.
- The run is saved as a session, so `rapidcode -c` (or `rapidcode -c -p "..."`) continues it.
- `-p` needs a chat model. For media, use `rapidcode image`, `say`, `transcribe`, `translate` or `video`.

## Approvals

Nobody can answer an approval prompt in a `-p` run, so any tool call that would ask is **denied**. The model is told, and the run ends with exit code 3. Choose up front what may run:

| To allow | Flag |
| --- | --- |
| file edits and new files in the project | `--permission-mode acceptEdits` |
| one command, or a command prefix | `--allow "bash(npm test)"`, `--allow "bash(git diff:*)"` |
| edits under a folder | `--allow "edit(src/**)"` |
| every tool of one MCP server | `--allow mcp__github` |
| everything (only in a throwaway container) | `--dangerously-skip-permissions` |

`--allow` can be given more than once. It uses the same rule format as `.rapidcode/permissions.json` (see [Tools and permissions](tools-and-permissions.md)). Your deny rules still apply. Reads inside the project need no flag.

Project hooks (`.rapidcode/hooks.json`) and project MCP servers (`.rapidcode/mcp.json`) run in `-p` only after you have approved them once in an interactive session. Until then they are skipped, with a notice on stderr.

## Output formats

| `--output-format` | stdout | stderr |
| --- | --- | --- |
| `text` (default) | the model's text as it streams | tool activity, notices, and a last line with tokens, cost and how the run ended |
| `json` | one JSON object when the run ends | notices only |
| `stream-json` | one JSON object per line as things happen, ending with the result | nothing |

The result object (`json`, and the last line of `stream-json`):

```json
{
  "type": "result",
  "ok": true,
  "stop": "done",
  "exit_code": 0,
  "result": "the model's last reply",
  "session_id": "k3x9...",
  "model": "anthropic/claude-sonnet-5",
  "steps": 3,
  "tool_calls": 2,
  "denied": [],
  "usage": { "input_tokens": 8123, "output_tokens": 412, "cached_tokens": 6900 },
  "cost_usd": 0.004213,
  "duration_ms": 5120
}
```

`stop` is one of:
- `done`
- `denied`: done, but a tool call was refused
- `budget`
- `step_limit`
- `repeated_failure`
- `malformed_args`
- `aborted`
- `error`

When something fails, the `error` field says what. `denied` lists each refused call as `{ tool, summary, reason }`.

`stream-json` events, in order:

| `type` | Fields |
| --- | --- |
| `start` | `session_id`, `model`, `cwd`, `tools`, `permission_mode` |
| `step` | `step` |
| `text` | `text` (a piece of the reply) |
| `reasoning` | `text` (when the model streams reasoning) |
| `tool_start` | `id`, `name`, `summary`, `arguments` (JSON string) |
| `tool_end` | `id`, `name`, `is_error`, `output` (first 4,000 characters) |
| `denied` | `tool`, `summary`, `reason`, `rule` (the `--allow` rule that would allow it) |
| `notice` | `message` (warnings, hook and MCP problems) |
| `result` | as above |

From 1.0, these shapes change only in major versions.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | done |
| 1 | the run stopped early: step limit, the same tool call failing again and again, or an unexpected error |
| 2 | usage: a bad flag, no API key, an empty prompt, or a model that is not a chat model |
| 3 | done, but at least one tool call was denied because nobody could approve it |
| 4 | a spend cap stopped the run |
| 5 | the Rapid Router API or the network failed (for example 402 balance too low) |
| 130 | interrupted (Ctrl+C) |

## In GitHub Actions

```yaml
- name: Review the diff
  env:
    RAPIDROUTER_API_KEY: ${{ secrets.RAPIDROUTER_API_KEY }}
  run: |
    git diff origin/main... | npx rapidcode -p "Review this diff for bugs. Be brief." \
      --model anthropic/claude-sonnet-5 --max-cost 0.25 --output-format json > review.json
```

Use a key with a monthly limit (`rapidcode keys create --limit ...`) for CI.
