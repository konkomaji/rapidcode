# 0006. AccountPort with a deep-link fallback for session-only features

Status: Accepted
Date: 2026-12-01

## Context

Rapid Router authenticates some account operations (budgets, alerts, guardrails, teams, presets management, BYOK, audit) with a dashboard session credential, and offers no documented command-line credential for them. Top-up is a website payment flow with no documented API.

## Decision

Account features sit behind an `AccountPort` interface. The default implementation opens the matching dashboard page, shows what would change, and confirms by re-reading state through any API-key endpoint available. A session-backed implementation is added only when Rapid Router documents a credential meant for command-line use. RapidCode does not scrape the site, ask for dashboard passwords, or replay browser cookies.

## Alternatives considered

- **Reverse-engineer the dashboard session:** fragile, against the spirit of the service, and a security risk for users.
- **Omit the features:** loses the "everything from the terminal" goal where a clean fallback exists.

## Consequences

- Honest, safe behaviour today; full terminal parity the day a credential exists, with no refactor
- The parity matrix documents the gap and the upstream requests
- Some commands open a browser instead of completing in place
