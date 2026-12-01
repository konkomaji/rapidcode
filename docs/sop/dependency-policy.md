# Dependency policy

## Runtime dependencies: none

The published package has zero runtime dependencies. Everything needed is in Node's standard library. This keeps the install small, removes most supply-chain risk and makes the code reviewable end to end ([ADR 0002](../adr/0002-zero-runtime-dependencies.md)).

A proposal to add one needs:

1. An ADR explaining why a built-in cannot do the job
2. Evidence the package is maintained, widely used and permissively licensed
3. Its own dependency tree (must be empty or tiny)
4. A vendored-copy alternative considered
5. Two maintainer approvals

## Development dependencies

Allowed when they save real effort and never ship in the package:

| Package | Reason |
| --- | --- |
| `typescript` | compiler |
| `tsx` | run TypeScript in dev and tests |
| `@types/node` | Node typings |

Rules: pin through the lockfile, review Dependabot PRs weekly, prefer fewer and older-and-stable over new and clever.

## GitHub Actions

Pinned by major version and updated by Dependabot. Workflows request the minimum `permissions`. Third-party actions are limited to well-known publishers; any new action needs review of its source.

## Updating

1. Dependabot opens a PR
2. CI must pass on all platforms
3. Read the changelog for breaking changes
4. Merge with a squash commit titled `chore(deps): ...`

## Licences

Every dependency, dev included, must be MIT, Apache-2.0, BSD or ISC compatible. `npm ls --all` is checked when a dependency is added.

## Vendoring

If a tiny helper is needed (for example a diff algorithm), copy a minimal, licence-compatible implementation into `src/vendor/` with its licence header and a note on origin, rather than adding a package.
