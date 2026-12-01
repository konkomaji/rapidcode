# 0005. The model's kind drives the session mode

Status: Accepted
Date: 2026-12-01

## Context

Rapid Router carries chat, image, text-to-speech, transcription, translation and video models, each behind a different endpoint and billed in a different unit. The goal is to switch between them from one prompt.

## Decision

The session has one current model. Its kind (`chat`, `image`, `tts`, `stt`, `translate`, `video`) from the catalogue decides what a typed prompt does. `/model` changes it. Dedicated slash commands run another kind once without changing the current model. Chat history is kept across chat-to-chat switches and is not sent to media models.

## Alternatives considered

- **Separate commands only (no modes):** simple but makes "just keep typing" impossible for media sessions.
- **Infer the endpoint from the prompt text:** surprising and could bill the wrong thing.

## Consequences

- Behaviour is explicit and visible in the prompt line
- Each kind needs a handler with its own validation, saving and billing display
- Adding a new kind means one handler and one catalogue entry
