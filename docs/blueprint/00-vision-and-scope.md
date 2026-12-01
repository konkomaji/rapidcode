# 00. Vision and scope

## Vision

A single terminal program that gives a developer everything Rapid Router offers: a coding agent, every model modality, and account control, with rupee-aware cost transparency. Open source, dependency-free, auditable.

## Problem

1. Open terminal agents target a fixed provider list. Rapid Router is not on it, and their request paths assume one provider's quirks.
2. No terminal agent lets you move between chat, image, speech, transcription and video models inside one session.
3. Money is invisible. Agent loops burn tokens, and an Indian user needs an INR balance, GST-invoiced top-ups and hard spend caps without opening a browser.

## Users

- Indian developers and agencies paying in rupees who want Claude, GPT, Gemini and Sarvam behind one key
- Teams that hand capped keys to staff or customers (provisioning API)
- Anyone who wants an open, inspectable agent instead of a closed one

## Goals

| ID | Goal | Measure |
| --- | --- | --- |
| G1 | Switch to any catalog model at any time | `/model` works for all chat and media kinds; history survives chat-to-chat switches |
| G2 | Coding-agent parity for daily work | read, search, edit, run, with approvals; completes multi-step tasks |
| G3 | Cost control built in | per-turn cost, session cap, balance and usage in the terminal |
| G4 | Efficient | cache-friendly requests, compaction, small startup time |
| G5 | Open and safe | MIT, zero runtime deps, no telemetry, documented threat model |
| G6 | Complete terminal access wherever Rapid Router allows it | parity matrix kept current |

## Non-goals

- A GUI or web app (the CLI core may later back one)
- Hosting models or acting as a gateway ourselves
- Bypassing Rapid Router billing, limits or terms
- Storing prompts or responses remotely
- Presenting as an official Rapid Router product

## Principles

1. **Honest tooling.** Say what it cost and what happened. Never hide a billed failure.
2. **Least privilege.** Reads are cheap; writes and execution ask.
3. **Small and boring.** Node built-ins, plain TypeScript, no framework.
4. **Provider-neutral core.** The agent speaks the OpenAI-compatible chat shape; Rapid Router specifics live in `core/`.
5. **Fail closed on money.** If a budget guard cannot be evaluated, stop and ask.

## Constraints

- Rapid Router exposes some account features only to a dashboard session (see [11](11-terminal-parity.md)). RapidCode degrades to a documented fallback and never fakes access.
- Model quality in an agent loop varies; capability flags (`capabilities.tools`, `json`, `vision`) gate features.
- Windows is a first-class platform (PowerShell for the shell tool, path handling).

## Success criteria for 1.0

All SOP acceptance criteria met. A developer can install, onboard in under two minutes, complete a multi-file refactor with an Anthropic model, switch to a cheap model for a follow-up, generate an image and a voice clip, check balance and top up, and stay under a stated spend cap, entirely in the terminal.
