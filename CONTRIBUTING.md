# Contributing to RapidCode

Thanks for helping. This project is open source (MIT) and unofficial; see the disclaimer in the README.

## Ground rules

1. **Start with an issue.** Describe the bug or idea in a [GitHub issue](https://github.com/konkomaji/rapidcode/issues) before a large change, so work is not duplicated.
2. **Zero runtime dependencies.** Node built-ins only. A new runtime dependency needs an ADR and maintainer approval ([docs/sop/dependency-policy.md](docs/sop/dependency-policy.md)). Dev dependencies are fine when justified.
3. **No telemetry.** Nothing leaves the machine except calls the user's own request implies, to the configured Rapid Router base URL.
4. **Never log secrets.** API keys, management keys and tokens are redacted everywhere, including debug output and test fixtures.
5. **Clean-room.** Do not paste code from proprietary tools or from sources whose licence is incompatible with MIT.

## Workflow

```bash
npm install
npm run check          # must pass before you push
```

- Branch from `main`: `feat/<topic>`, `fix/<topic>`, `docs/<topic>`.
- Conventional Commits: `feat(agent): abort tool run on Ctrl+C`.
- Keep a PR to one concern. Include tests. Update docs and `CHANGELOG.md` (Unreleased section).
- Every behaviour change to the permission model, the request shape sent to Rapid Router, or file/shell tools needs a note in the PR on security impact.

## Definition of done

- `npm run check` green on Linux, macOS and Windows (CI enforces this)
- New logic has unit tests; anything touching HTTP has a mock-server integration test
- Public behaviour documented; ADR added if a decision was non-obvious
- No new runtime dependency, no new network destination

## Reporting bugs and ideas

Use the issue templates. For vulnerabilities do **not** open an issue; see [SECURITY.md](SECURITY.md).

## Contact

Questions that do not fit an issue: [hello@konkomaji.com](mailto:hello@konkomaji.com). Security reports: see [SECURITY.md](SECURITY.md).
