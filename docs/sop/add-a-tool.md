# Adding an agent tool

Use this for any new built-in tool. Tools from MCP servers follow [the MCP section of the blueprint](../blueprint/03-agent-loop-and-tools.md) instead.

## Checklist

1. **Open an issue** describing the tool, its risk class and why the model needs it.
2. **Choose the risk class**: `read`, `write`, `exec` or `network`. When unsure, pick the higher one. The permission gate acts on this value, not on the tool's own opinion.
3. **Define the schema.** JSON Schema, `additionalProperties: false`, every field described, required fields listed. Keep arguments small and flat.
4. **Write the description for the model**: what it does, when to use it, what it returns, limits. No marketing language.
5. **Implement `run`** in `src/tools/`:
   - resolve paths with `realpath` and check them against the workspace
   - honour `ctx.signal` (stop work, kill child processes)
   - cap output at 30,000 characters and say what was dropped
   - return errors as `{ isError: true, content: "Error: ..." }`, never throw
6. **Register** it in the registry (sorted by name; the tool list must be byte-stable between turns for prompt caching).
7. **Permissions**: add default rules to the permission table tests; confirm `plan` mode denies it if it is not `read`.
8. **Tests** (`test/unit/tools/<name>.test.ts`):
   - happy path on a temp directory
   - invalid arguments
   - path escape and symlink escape
   - abort mid-run
   - output truncation
   - Windows path behaviour
9. **Docs**: add a row to the built-in tools table in the blueprint and a line in the changelog.
10. **Security impact** section in the PR, even if the answer is "none, read-only".

## Review gate

Two approvals for any tool with risk above `read`.

## Do not

- Shell out from a tool other than `bash`
- Read environment variables that contain keys
- Make network calls from a tool not classed `network`
- Write outside the workspace without an explicit `additionalDirectories` entry
