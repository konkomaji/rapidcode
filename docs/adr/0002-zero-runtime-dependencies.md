# 0002. Zero runtime dependencies

Status: Accepted
Date: 2026-12-01

## Context

A coding agent runs shell commands and holds API keys. Every dependency is code that executes with those privileges, and supply-chain attacks on npm packages are common.

## Decision

The published package has no runtime dependencies. Terminal colours, spinners, argument parsing, SSE handling, glob matching, JSON schema validation and the rest are small, tested modules in this repository. Development-only dependencies are allowed.

## Alternatives considered

- **Use popular libraries (commander, chalk, ora, zod, ink):** faster to start, but large transitive trees and a bigger attack surface.
- **Vendor selected libraries:** possible for tiny pieces under `src/vendor/` with licence headers.

## Consequences

- Smaller install, faster start-up, easier audit, simpler provenance story
- More code to maintain ourselves; mitigated by tests and by keeping features modest
- A full-screen terminal UI framework is out of scope; the interface is line-oriented with careful rendering
- New runtime dependencies need an ADR (see the dependency policy)
