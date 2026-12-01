# 0001. TypeScript on Node 22+

Status: Accepted
Date: 2026-12-01

## Context

RapidCode is a terminal program that streams network responses, spawns processes and talks JSON. It must run on Windows, macOS and Linux, install easily for developers, and be approachable for contributors.

## Decision

Write RapidCode in strict TypeScript targeting Node 22 and newer, distributed through npm.

## Alternatives considered

- **Go or Rust single binary:** excellent start-up and distribution, but a smaller contributor pool for this ecosystem and slower iteration on a fast-moving API surface.
- **Python:** quick to write, but start-up time, packaging on Windows and type safety are weaker for a long-lived CLI.
- **Plain JavaScript:** less friction, but loses compile-time checks on API shapes that change often.

## Consequences

- Built-in `fetch`, `readline`, `child_process`, `node:test` and `AbortController` remove the need for libraries
- Node 22 is the floor so the test runner's glob support and stable `fetch` are available
- Users need Node installed; a bundled binary can be added later without changing the code
- TypeScript strict mode gives us a safety net against upstream shape drift
