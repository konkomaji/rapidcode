# Tools and permissions

With a chat model that supports tools, the agent works in the folder where you started RapidCode (the workspace).

## Tools

| Tool | Risk | What it does |
| --- | --- | --- |
| `read_file` | read | numbered lines, 2,000-line window, `offset` and `limit` for more |
| `list_files` | read | recursive listing with optional glob (`src/**/*.ts`); skips `node_modules`, `.git`, `dist`; 500 files max |
| `grep` | read | regex search; skips binary files and files over 1 MB; 200 matches max |
| `write_file` | write | create or overwrite a file |
| `edit_file` | write | replace exact text; must match once unless `replace_all`; works on CRLF files |
| `bash` | exec | runs a command (PowerShell on Windows, `/bin/sh` elsewhere); 120 s timeout |
| `todo` | read | the agent's visible task list |
| `ask_user` | read | the agent asks you a question instead of guessing |
| `mcp__<server>__<tool>` | exec | tools from MCP servers ([Extending](extending.md#mcp-servers)); ask in default and acceptEdits mode, blocked in plan mode |

Tool output sent to the model is capped at 30,000 characters. Rapid Router keys and bearer tokens in tool output are replaced with `[redacted-key]` / `[redacted]` before the model sees them. `bash` runs without `RAPIDROUTER_API_KEY`, `RAPIDROUTER_MANAGEMENT_KEY` or any variable holding an `sk-rr-` value, so a command cannot read your key. Ctrl+C or the timeout kills the command and everything it started.

Models whose catalog entry says they have no tool support get no tools (the banner says "chat only"). `--no-tools` turns tools off for any model.

## Permission modes

| Mode | Reads in workspace | Edits in workspace | Shell commands | Outside the workspace |
| --- | --- | --- | --- | --- |
| `default` | run | ask | ask | ask |
| `acceptEdits` | run | run | ask | ask |
| `plan` | run | refused | refused | reads ask, rest refused |
| `yolo` | run | run | run | run |

Set the mode with `--permission-mode`, `/permissions <mode>`, or `"permissionMode"` in `~/.rapidcode/config.json`. `yolo` exists only with `--dangerously-skip-permissions`, prints a red banner, and is never saved.

Files that often hold secrets (`.env`, `.env.*` except `.env.example`, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `credentials`, `.npmrc`, `.netrc`) always ask, even for reads, unless a rule allows them.

## Approvals

```
╭─ Run this command? ─────────────────────────────╮
│ npm test                                        │
│ runs a command                                  │
│                                                 │
│   1. Yes                                        │
│   2. Yes, and don't ask again  bash(npm test)   │
│ › 3. No                                         │
╰─────────────────────────────────────────────────╯
  ↑↓ select · enter confirm · 1-3 pick · esc no
```

Pick with the arrow keys and Enter, press the option's number, or press `y`, `a` or `n`. Esc means no. With piped input or `--plain`, the same options are asked as a text question (`[y/a/N]`).

- Edits show a diff and default to yes; shell commands default to no.
- "Yes, and don't ask again" (`a`) allows the shown rule for this session, then asks whether to save it to `.rapidcode/permissions.json`.
- No "always" is offered for compound commands (`a && b`) or command substitutions.
- A denied call is reported to the model as denied, and it is told not to retry.

## Rules

Rules live in two files with the same format:

- `~/.rapidcode/permissions.json`: yours, always trusted
- `<project>/.rapidcode/permissions.json`: the project's, can be committed

```json
{
  "allow": ["bash(npm test)", "bash(git status)", "edit(src/**)"],
  "deny": ["bash(rm -rf *)", "read(.env*)", "write(.git/**)"],
  "additionalDirectories": ["../shared"]
}
```

| Rule | Matches |
| --- | --- |
| `bash(npm test)` | `npm test` and `npm test --watch`, not `npm testing` |
| `bash(npm run *)` | any command starting with `npm run ` |
| `read(src/**)` | `read_file`, `list_files`, `grep` under `src/` |
| `write(docs/**)` | `write_file` and `edit_file` under `docs/` |
| `edit(src/app.ts)` | `edit_file` on that file only |
| `read(.env*)` | a pattern without `/` matches the file name at any depth |
| `bash` / `read` / ... | the whole kind |
| `mcp__github` | every tool of the `github` MCP server |
| `mcp__github__create_issue` | that one MCP tool |

How a call is decided, first match wins:

1. Any deny rule matches: refused. Deny beats everything, including yolo. For commands, deny rules also check each piece of the command with quotes ignored, so `rm` hidden in a quoted string is refused too (this can refuse a harmless `echo "rm -rf"`; that is on purpose).
2. yolo: run.
3. plan mode and the call is not a read: refused.
4. Allow rules match: run. For a compound command (`&&`, `||`, `;`, `|`, any line break) every part must be allowed. Some commands always ask even when a rule matches, because their parts can't be read reliably for both `sh` and PowerShell: command substitution (`$(...)`, backticks, `@(...)`), parentheses, a backslash before a quote or separator, an unclosed quote, or output redirected to a file (`> out.txt`; `2>&1` and `> /dev/null` are fine).
5. Sensitive file: ask.
6. The mode's default from the table above.

Paths are resolved through symlinks first, so a link that points outside the workspace counts as outside.

### Trusting a project's rules

A cloned repository could ship rules that pre-approve dangerous commands. So a project's `allow` rules and `additionalDirectories` are ignored until you trust them: at start-up RapidCode lists them and asks once. Trust is tied to the exact file contents; editing the file asks again. A project's `deny` rules always apply. `/permissions` shows which rules are active.
