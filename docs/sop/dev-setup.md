# Developer setup

## Requirements

- Node 22 or newer, npm 10 or newer
- Git
- A Rapid Router account if you want to run live smoke tests (optional; everything else is offline)

## Steps

```bash
git clone https://github.com/konkomaji/rapidcode.git
cd rapidcode
npm ci                 # installs dev tools
npm run build          # builds dist/
npm run check          # typecheck + tests, must be green
npm run dev -- --help  # run from source
```

## Daily loop

```bash
npm run typecheck
npm test
npm run dev            # run from source
npm run build          # emit dist/
```

## Live smoke tests (optional)

Use a dedicated key with a small limit so mistakes cost nothing.

1. Create a key in the Rapid Router dashboard with a limit of a few rupees
2. `export RAPIDROUTER_API_KEY=sk-rr-v1-...`
3. Run `npm run dev` and try a free model first (`/model <model-id>:free` for a model that has a free variant), then a cheap paid one. A scripted live smoke suite is planned
4. Never paste real keys into issues, logs, fixtures or screenshots

## Repository conventions

- Source in `src/`, tests in `test/` mirroring the path
- ESM with explicit `.js` extensions in imports (NodeNext)
- No runtime dependencies; dev dependencies only with justification
- LF line endings (`.gitattributes`), two-space indent (`.editorconfig`)
- Commits follow Conventional Commits: `feat(core): retry on 503`; work lands directly on `main`
- A change that users can see also updates `docs/guide/` and `CHANGELOG.md` in the same commit

## Windows notes

- Use PowerShell or Git Bash; the shell tool uses PowerShell on Windows
- Paths in tests use `path.join` and are compared after `path.resolve`
- CI runs Windows on every PR, so a green local run on Linux or macOS is not enough for path code

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `ERR_MODULE_NOT_FOUND` for a local file | import path is missing `.js` |
| Tests hang | an open handle (unclosed server or timer); close it in a `t.after` hook |
| 401 in smoke tests | key missing, revoked or disabled; check the dashboard |
| 429 in smoke tests | free-tier or rate limit; wait or use a paid model |
