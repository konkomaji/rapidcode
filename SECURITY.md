# Security policy

## Reporting a vulnerability

Please do not file a public issue. Use the repository's private vulnerability reporting (GitHub: Security tab, "Report a vulnerability"). If that is unavailable, email [hello@konkomaji.com](mailto:hello@konkomaji.com) with "RapidCode security" in the subject. Do not include working exploits for other people's systems.

Include: affected version, reproduction steps, impact, and any suggested fix. Expect an acknowledgement within 3 working days and a status update within 10.

## Scope

In scope: the permission gate, file and shell tools, key and token handling, config and state files, the SSE parser, media download and save paths, and the release pipeline.

Out of scope: vulnerabilities in Rapid Router itself or in upstream model providers (report those to their owners), and issues that need a user to knowingly approve a dangerous action.

## Supported versions

Until 1.0, only the latest release receives fixes. After 1.0, the latest minor line.

## Design commitments

The full threat model is in [docs/blueprint/05-security-and-threat-model.md](docs/blueprint/05-security-and-threat-model.md). Highlights: secrets never logged, config file written mode 0600, writes and shell commands require approval by default, downloaded media is size- and type-checked, and releases are published with npm provenance, a build attestation, an SBOM and checksums. Review results: [docs/security/](docs/security/).
