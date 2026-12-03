# Account fixtures

Response bodies for `/credits`, `/usage/summary`, `/usage/logs` and `/auth/key`, as an
API key sees them (rupees only: the `*_usd` fields of `/credits` and `/usage/summary`
are left out for API keys). Field names and types follow the live OpenAPI 1.0.0
(`https://rapidrouter.ai/api/openapi.json`, checked 2026-12-04). Values are made up.

Re-check these against the live spec when it changes (see docs/sop/api-drift.md),
or replace them with bodies recorded from a real key with all ids and names scrubbed.
