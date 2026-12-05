# Handling Rapid Router API changes

Rapid Router's catalogue and API move quickly. RapidCode reads the live catalogue at runtime, so new models appear without a release; endpoint or field changes need a response.

## Detection

- The nightly `api-drift` workflow runs `node scripts/api-drift.mjs`, which compares `test/fixtures/openapi.snapshot.json` with `https://rapidrouter.ai/api/openapi.json`. The run fails (and GitHub notifies the maintainers) when operations, auth schemes or required request fields differ. Run it locally the same way; `--write` refreshes the snapshot.
- _(planned)_ `rapidcode doctor` will report unknown response shapes it had to ignore.
- Users report errors with an `x-request-id`.

## Procedure

1. **Read what changed**: diff the OpenAPI, then the docs pages ([REFERENCES](../REFERENCES.md)) and `llms-full.txt`.
2. **Classify**
   - additive (new field or endpoint): no urgency, consider a feature
   - behavioural (billing unit, limit, default): update [02](../blueprint/02-rapidrouter-integration.md) and any user-facing cost text
   - breaking (removed or renamed): patch release
3. **Update the mock server** to match, then the client, then the tests, in that order, so tests prove the new behaviour.
4. **Refresh the snapshot** (`node scripts/api-drift.mjs --write`) only in the same PR that adapts the code.
5. **Note it** in the changelog under "Changed" with the date Rapid Router changed it, if known.
6. If the change removes a capability RapidCode relied on, update the [parity matrix](../blueprint/11-terminal-parity.md) and tell users plainly in the release notes.

## Principles

- Be a good API citizen: honour `Retry-After`, keep retries low, do not hammer `/tokenize` (30 requests per minute per IP) or the catalogue (cache it).
- Never work around a restriction (rate limit, session-only route, account policy). If it blocks users, raise it with Rapid Router politely.
- Credit and link to their documentation when describing behaviour.
