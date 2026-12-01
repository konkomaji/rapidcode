# 0004. Permission gate independent of the model

Status: Accepted
Date: 2026-12-01

## Context

Models read untrusted text (files, web pages, tool output) and can be steered by it. A system prompt that says "ask before running commands" is advice, not enforcement.

## Decision

Every tool call passes through a deterministic permission gate in client code. The gate classifies the call by the tool's declared risk, applies the mode and the deny and allow rules, and either runs, asks the user, or refuses. The model's text has no influence on the decision. Compound shell commands are split and each part is checked. Project rules may narrow permissions but need an explicit one-time trust prompt before they can allow anything.

## Alternatives considered

- **Trust the model to ask:** fails under prompt injection.
- **Container sandbox only:** strong, but heavy for first release and not available everywhere; kept as a later hardening step.
- **Allow-list of fixed commands:** too restrictive for real work.

## Consequences

- Predictable behaviour and testable table-driven rules
- Slight friction from approvals; mitigated by narrow "always" rules and `acceptEdits` mode
- The `bash` tool remains the highest-risk surface and gets the most review
