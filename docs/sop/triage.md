# Issue and report triage

## Intake

Every new issue gets a first response within 3 working days: acknowledge, label, ask for missing information.

## Labels

| Label | Meaning |
| --- | --- |
| `bug` | behaviour differs from documentation |
| `enhancement` | new capability |
| `docs` | documentation only |
| `rapid-router` | root cause is in Rapid Router, not RapidCode |
| `needs-info` | waiting on the reporter |
| `good first issue` | small, well-scoped, mentored |
| `security` | handled privately, see below |
| `blocked-upstream` | needs a Rapid Router change ([parity matrix](../blueprint/11-terminal-parity.md)) |

## Severity

| Level | Examples | Target |
| --- | --- | --- |
| Critical | key or file exfiltration, permission gate bypass, silent unbounded spend | patch within 72 h |
| High | data loss, wrong money shown, crash in the main loop | within 7 days |
| Medium | wrong output in one modality, bad error text | next minor |
| Low | cosmetic, docs typos | when convenient |

## Steps for a bug

1. Reproduce on the latest release and on `main`. Ask for version, Node, OS, model and the `x-request-id`.
2. Decide the layer: RapidCode, Rapid Router gateway, or the model provider.
3. If it is upstream, label `rapid-router`, link the request id, and tell the reporter to contact Rapid Router support with it. Do not send RapidCode bug reports to Rapid Router support.
4. Add a failing test first, then fix.
5. Link the PR, close with the release that contains the fix.

## Security reports

1. Reports arrive privately (see [SECURITY.md](../../SECURITY.md)). Acknowledge within 3 working days.
2. Reproduce, assign severity, and agree a disclosure date with the reporter (default 90 days, sooner when fixed).
3. Develop the fix in a private branch; request a CVE through the repository's advisory feature when warranted.
4. Release the patch, publish the advisory, credit the reporter unless they decline.
5. Add a regression test and update the threat model if a new class of issue was found.

## Stale items

`needs-info` issues with no reply for 30 days are closed with a note; they can be reopened.

## Spending incidents

If a user reports unexpected spend: ask for the session log (redacted), `/cost` output and the dashboard usage rows; check whether a guard failed; treat a guard failure as High severity.
