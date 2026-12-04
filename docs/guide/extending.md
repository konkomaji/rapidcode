# Extending RapidCode: MCP servers, commands and hooks

RapidCode has three ways to extend it. None of them loads code into RapidCode itself:

| Extension | What it adds | Where |
| --- | --- | --- |
| MCP servers | tools the model can call (GitHub, databases, browsers, your own services) | `mcpServers` in `~/.rapidcode/config.json`, or `.rapidcode/mcp.json` |
| Custom slash commands | your own prompts as `/commands` | `.rapidcode/commands/*.md`, `~/.rapidcode/commands/*.md` ([details](project.md#custom-slash-commands)) |
| Hooks | shell commands at the start of a session and around tool calls | `hooks` in config, or `.rapidcode/hooks.json` ([details](project.md#hooks)) |

There are no in-process plugins. An extension always runs as a separate program, or as plain text, so it can't read your API key from RapidCode's memory or get around the permission gate. The reasons are in [ADR 0007](../adr/0007-extension-surface.md).

## MCP servers

The [Model Context Protocol](https://modelcontextprotocol.io) is the standard way to give a model tools. RapidCode is an MCP client: it starts each server as a local program and talks to it over stdin and stdout.

```json
{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "ghp_..." }
    },
    "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "./docs"], "timeout": 60 },
    "old": { "command": "my-server", "disabled": true }
  }
}
```

| Field | Meaning |
| --- | --- |
| `command`, `args` | the program to start. On Windows, `npx` and other `.cmd` launchers work |
| `env` | extra environment variables for the server. Rapid Router keys are never passed on |
| `timeout` | seconds one tool call may take, from 1 to 3600; default 120 |
| `disabled` | `true` keeps the entry without starting the server |

- **Starting.** Servers start when a session starts, all at the same time. If one fails, RapidCode shows a notice and the session goes on without it. `/mcp` lists the running servers and their tools.
- **Tool names.** Each server tool appears to the model as `mcp__<server>__<tool>`, for example `mcp__github__create_issue`.
- **Permissions.** MCP tools go through the same gate as the built-in tools:
  - In the default mode, each call asks first. "Always" saves a rule for that one tool.
  - `mcp__github` in your allow rules allows every tool of the `github` server. `mcp__github__create_issue` allows just that tool. Deny rules work the same way.
  - Plan mode blocks MCP tools.
  - In `-p` runs, allow them with `--allow mcp__github`.
- **Project servers.** A project's `.rapidcode/mcp.json` starts servers only after you approve its exact contents, once per folder. Any change to the file asks again. Servers in your own config always start.
- **Not supported yet.** Remote (HTTP) servers, and server features other than tools (resources, prompts, sampling). A server that needs these still starts, but only its tools are used.
- **Turning tools off.** `--no-tools` turns off MCP servers along with the built-in tools.

A tool's description and output come from the server, and the model treats them as untrusted, like file contents. Only add servers you trust.
