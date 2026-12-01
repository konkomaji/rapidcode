# Adding or changing a modality

Use this when Rapid Router adds a media kind or endpoint, or when an existing handler changes.

## Checklist

1. **Read the docs page** for the endpoint and compare with the live OpenAPI. Record the request shape, response envelope, billing unit and failure behaviour in [02-rapidrouter-integration.md](../blueprint/02-rapidrouter-integration.md).
2. **Extend the catalog** if the kind is new: add it to `Kind` and `KINDS` in `src/core/catalog.ts` and to the picker output.
3. **Create the handler** in `src/modalities/`:
   - input validation before any network call (file exists, size under the documented limit)
   - one call, with the abort signal
   - output saved under `rapidcode-output/` with a generated name; extension from magic bytes
   - remote URLs: https only, size cap, content-type allow-list
   - print cost and add it to the session ledger
   - say plainly when nothing was billed (documented failures only)
4. **Wire the mode**: typing a prompt with this kind selected runs the handler; add the one-shot slash command and a subcommand.
5. **Confirmations**: any kind that bills a large flat price at start (video) asks before sending.
6. **Mock server**: add the endpoint to `test/integration/mock-rr.ts` using the real envelope.
7. **Tests**: success, provider error, timeout, abort, oversized input, hostile filename or URL.
8. **Live smoke**: add one cheap call to the opt-in smoke suite.
9. **Docs**: update the modality table, the UX spec and the changelog.

## Billing sanity

Before merging, run the live smoke once and compare the reported `cost` with the dashboard ledger (`/balance`) to confirm the unit is understood.
