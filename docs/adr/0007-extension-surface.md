# 0007. Extensions run out of process: MCP, commands and hooks, no code plugins

Status: Accepted
Date: 2026-12-04

## Context

Users want to add tools and automation to RapidCode. A plugin system that loads JavaScript into the RapidCode process could read the API key from memory, change requests, and skip the permission gate (ADR 0004). It would also turn the plugin API into a contract we must keep stable, and it would bring the risks of a dependency tree (ADR 0002).

## Decision

RapidCode can be extended in three ways, and none of them runs code in its process:

- **MCP servers (stdio).** These add tools. Each tool call goes through the permission gate as `mcp__<server>__<tool>`, the same way a built-in tool does.
- **Custom slash commands.** These are Markdown prompt templates.
- **Hooks.** These are shell commands that run at SessionStart, PreToolUse and PostToolUse. They get JSON on stdin and return an exit code.

Before a project file can start a program (`.rapidcode/hooks.json`, `.rapidcode/mcp.json`), the user must trust its exact contents. In `-p` runs, only files the user already trusts are used. Child processes never get Rapid Router keys.

## Alternatives considered

- **In-process JS plugins.** These are the most flexible, but they break the key-isolation and gate guarantees. Every internal type would also become public API.
- **MCP only.** MCP cannot cover prompt shortcuts or reacting to tool calls. Commands and hooks are smaller and cover those cases.
- **Remote (HTTP) MCP transport now.** This needs OAuth and session handling. We will add it when users ask for it, behind the same gate.

## Consequences

- Extensions can be written in any language and fail separately from RapidCode.
- MCP resources, prompts and sampling are not supported. Only the tools of a server are used.
- The supported extension surface is the MCP protocol, the commands format and the hook contract. The docs in `docs/guide/extending.md` and `docs/guide/project.md` define it.
