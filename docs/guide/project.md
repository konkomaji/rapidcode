# Project memory, custom commands, hooks and presets

## RAPIDCODE.md: instructions for every session

RapidCode reads instruction files into the system prompt of every session:

1. `~/.rapidcode/RAPIDCODE.md`: your own rules for every project.
2. `RAPIDCODE.md` in each folder from the project root (the nearest folder with `.git`) down to the folder you started in. Outer files come first, so a file in a subfolder can add to or narrow the project-wide one.

In a folder without `RAPIDCODE.md`, RapidCode reads `AGENTS.md` instead, if there is one. Each file is cut at 20 KB, and the whole set at 40 KB. The banner names the files in use.

Write what a new engineer would need: how to build and test, the folder layout, conventions, and what to avoid. The model follows these instructions unless they conflict with your own requests or its safety rules.

| Command | Does |
| --- | --- |
| `/init` | the model reads the project (README, manifests, CI, some source) and writes `RAPIDCODE.md`. It asks before writing, as with any file edit. If the file already exists, it improves it |
| `/init --template` | writes a blank outline instead, with no request sent. RapidCode does this also when tools are off |
| `/memory` | lists the instruction files in use, with their sizes |
| `/memory add <note>` | appends `- <note>` to `./RAPIDCODE.md`, creating the file if needed |
| `/memory reload` | rereads the files after you edit them by hand |

The system prompt stays the same for the whole session, so providers can cache it. After `/init` or `/memory add`, the cache starts over once.

## Custom slash commands

A Markdown file becomes a slash command:

```
.rapidcode/commands/fix.md          ->  /fix          (this project)
.rapidcode/commands/db/migrate.md   ->  /db:migrate   (folders become name parts)
~/.rapidcode/commands/standup.md    ->  /standup      (every project)
```

```markdown
---
description: Fix a GitHub issue
---
Fix issue $1. Read the relevant code first, make the smallest change, and run the tests.
Extra context: $ARGUMENTS
```

- `$ARGUMENTS` is everything typed after the command, and `$1` to `$9` are its words. Quotes group words: `/fix 42 "login page"`.
- If the template uses neither, what you type is added at the end.
- The `description` shows in `/help` and in the `/` menu. Without one, RapidCode uses the first line of the file.
- A project command replaces a user command of the same name. Built-in commands always come first.
- Names use lowercase letters, digits, `-` and `_`. A file can be up to 32 KB.
- Running a custom command sends its text as your message, billed like any other.

## Hooks

Hooks run shell commands on events. Use them to format a file after each edit, to block edits to generated files, or to give the model some context at the start. Nothing runs until you set them up.

They go in `~/.rapidcode/config.json` under `hooks`, or in the project's `.rapidcode/hooks.json`:

```json
{
  "hooks": {
    "SessionStart": [{ "command": "git status --short --branch" }],
    "PreToolUse": [{ "matcher": "edit_file|write_file", "command": "node scripts/no-generated.js" }],
    "PostToolUse": [{ "matcher": "edit_file|write_file", "command": "npx prettier --write \"$RAPIDCODE_FILE\"", "timeout": 60 }]
  }
}
```

| Event | When | Exit code 2 means |
| --- | --- | --- |
| `SessionStart` | once, before the first prompt | (none). What the command prints goes into the system prompt as notes |
| `PreToolUse` | before a tool runs, after the permission rules allow it | block the call. The model sees what the command printed to stderr |
| `PostToolUse` | after a tool runs | the model sees stderr together with the tool's result |

- `matcher` is a pattern for tool names, such as `bash`, `edit_file|write_file` or `.*`. With no `matcher`, the hook runs for every tool.
- `timeout` is in seconds: 1 to 600, default 30.
- Each command receives a JSON description of the event on stdin: `event`, `cwd`, `session_id`, `tool`, `args`, and, for `PostToolUse`, `result`.
- It also receives these environment variables: `RAPIDCODE_EVENT`, `RAPIDCODE_TOOL`, `RAPIDCODE_FILE` (the tool's `path`, made absolute), `RAPIDCODE_PROJECT_DIR` and `RAPIDCODE_SESSION_ID`.
- Commands run in the project folder, with PowerShell on Windows and `/bin/sh` elsewhere. Rapid Router keys are removed from their environment.
- Exit code 0 means success. Any other code except 2 shows a warning, and the work goes on.
- **Project hooks need your approval.** The first time a folder's `.rapidcode/hooks.json` has hooks, RapidCode shows the commands and asks. Your answer is kept for that exact file. Any edit to the file asks again. Hooks in your own config always run.

## Presets

A Rapid Router preset is a named template you manage in the dashboard. It holds a model (with fallbacks), sampling settings, reasoning settings and provider routing.

| Command | Does |
| --- | --- |
| `/preset triage` | the preset picks the model, sampling and routing (model `@preset/triage`) |
| `/preset triage --keep-model` | keeps your current model and takes the rest from the preset (`<model>@preset/triage`) |
| `/preset off` | goes back to the model you used before |
| `/preset` | lists your presets. An API key cannot list them, so RapidCode links to the dashboard instead |

- The line after each reply shows which preset version served it, for example `preset triage v3`.
- RapidCode always sends its own system prompt, so a preset's system prompt is not used.
- You can also start with a preset: `rapidcode -m @preset/triage`.

## Sessions

Sessions are saved as you go, in `~/.rapidcode/sessions/`. `rapidcode --continue` resumes the last session in this folder. `/resume` lists the earlier ones. See [Models and memory](models-and-memory.md).
