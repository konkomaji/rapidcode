# RapidCode user guide

How to install, run and configure RapidCode. This guide describes what works on `main` today. It is updated in the same commit as every user-visible change; features that are planned but not built are marked _(planned)_.

| Page | Read it when |
| --- | --- |
| [Installation](installation.md) | setting RapidCode up for the first time, updating or removing it |
| [Quick start](quick-start.md) | you want a first session in five minutes |
| [Using the session](usage.md) | you want every command, flag, key and exit code |
| [Images, speech, video and voice](media.md) | one-shot media commands, files, video, costs |
| [Models and memory](models-and-memory.md) | switching models, media models, compaction, resuming sessions |
| [Tools and permissions](tools-and-permissions.md) | letting the agent read, edit and run commands safely |
| [Project memory, custom commands, hooks, presets](project.md) | `RAPIDCODE.md`, `/init`, `/memory`, `.rapidcode/commands`, hooks, `/preset` |
| [Scripts and CI: `rapidcode -p`](headless.md) | running one prompt from a script, a git hook or CI; JSON output; exit codes |
| [Extending: MCP servers, commands, hooks](extending.md) | adding tools from MCP servers, and how extensions fit together |
| [Saving tokens, time and money](efficiency.md) | prompt caching, auto router, `/compare`, response cache, batches |
| [Spending and balance](spending.md) | setting spend caps, low-balance warning, topping up |
| [Keys, analytics, requests, export](account.md) | managing runtime keys, account analytics, one request's cost, usage CSV |
| [Configuration](configuration.md) | environment variables, config files, where state is kept |
| [Troubleshooting](troubleshooting.md) | something fails |

For how RapidCode is built (architecture, Rapid Router contract, security model), see the [blueprint](../blueprint/). For the build plan, see the [SOP](../SOP.md).

## Status

| Milestone | State |
| --- | --- |
| M1 chat, model switching, session memory | done |
| M2 agent tools and permissions | done |
| M3 money: budget caps, top-up wait, key management | done (live check against the real API still to do) |
| M4 media: one-shot commands, image edit, video resume, voice | done (live smoke run still to do) |
| M5 efficiency: `/compare`, batch, cache controls | done (live cache benchmark still to run) |
| Full terminal interface: input box, live balance status bar, `/` menu | done (`--plain` keeps the old prompt) |
| M6 project memory, custom commands, hooks, presets | done |
| M7 headless `-p`, MCP servers, extension surface | done |
| M9 hardening: security review, fuzzing, signed releases, man page, completions | in progress (QA runs, external gate review and two release candidates still to do) |
