# Architecture decision records

An ADR captures one decision: the context, the choice, the alternatives and the consequences. New ADRs are numbered in sequence. A decision is never deleted; when replaced, its status changes to `Superseded by NNNN`.

| ADR | Title | Status |
| --- | --- | --- |
| [0001](0001-typescript-on-node.md) | TypeScript on Node 22+ | Accepted |
| [0002](0002-zero-runtime-dependencies.md) | Zero runtime dependencies | Accepted |
| [0003](0003-openai-compatible-chat-core.md) | OpenAI-compatible chat as the core wire format | Accepted |
| [0004](0004-permission-gate-outside-the-model.md) | Permission gate independent of the model | Accepted |
| [0005](0005-model-kind-drives-mode.md) | The model's kind drives the session mode | Accepted |
| [0006](0006-account-port-and-deep-link-fallback.md) | AccountPort with a deep-link fallback for session-only features | Accepted |
| [0007](0007-extension-surface.md) | Extensions run out of process: MCP, commands and hooks | Accepted |

## Template

```
# NNNN. Title
Status: Proposed | Accepted | Superseded by NNNN
Date: YYYY-MM-DD

## Context
## Decision
## Alternatives considered
## Consequences
```
