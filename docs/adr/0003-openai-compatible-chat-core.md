# 0003. OpenAI-compatible chat as the core wire format

Status: Accepted
Date: 2026-12-01

## Context

Rapid Router exposes `/chat/completions` (OpenAI shape), `/responses` (OpenAI Responses shape) and `/messages` (Anthropic shape). All three run through the same routing, failover and billing. Models from every provider are reachable through the chat completions shape, including tool calls translated for Anthropic models.

## Decision

The agent loop uses `/chat/completions` with streaming and tools for every chat model. Other wire formats are optional transports added later behind a flag.

## Alternatives considered

- **`/messages` for Claude models and chat completions for the rest:** two code paths and two streaming parsers for little gain, since Rapid Router already translates.
- **`/responses`:** stateless on Rapid Router, so the client would resend history anyway; less widely mirrored by other tools.

## Consequences

- One streaming parser, one tool-call accumulator, one set of tests
- Provider-specific behaviour (for example Gemini thought signatures) is handled once, by echoing `extra_content` unchanged
- Anthropic-only features that the translation does not carry would need the `/messages` transport; tracked as an optional later feature
