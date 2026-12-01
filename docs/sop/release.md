# Release procedure

Two people are involved for any release above a patch: the author and an approver.

## Before tagging

1. `main` is green on CI (Linux, macOS, Windows; Node 22 and 24).
2. Run the contract check against the live OpenAPI ([api-drift.md](api-drift.md)); resolve any drift.
3. Run the live smoke suite with a capped key; record the result.
4. Update `CHANGELOG.md`: move Unreleased entries under the new version and date; note breaking changes first.
5. Bump `version` in `package.json` and `src/version.ts` together.
6. Confirm `npm pack --dry-run` lists only `dist/`, `LICENSE`, `README.md` and `package.json`.
7. `npm audit --omit=dev` shows nothing at high or above (there are no runtime dependencies, so this should be empty).
8. Re-read the security checklist in [05](../blueprint/05-security-and-threat-model.md) for anything the release touches.

## Tagging

```bash
git switch main && git pull
git tag -s vX.Y.Z -m "RapidCode vX.Y.Z"
git push origin vX.Y.Z
```

The `release` workflow runs the full check, builds, publishes to npm with provenance, and creates the GitHub release with generated notes.

## After release

1. Install from npm in a clean directory and run `rapidcode --version` and `rapidcode doctor`.
2. Smoke test on Windows, macOS and Linux.
3. Edit the GitHub release notes to add upgrade notes.
4. Close the milestone and open the next one.

## Pre-releases

Tags like `v0.5.0-rc.1` publish under the `next` dist-tag. Release candidates run for at least a week before the final tag for any minor from 0.9 onward.

## Hotfix

1. Branch from the release tag: `fix/<topic>`
2. Fix, test, changelog
3. Patch version, tag, publish
4. Merge the fix back into `main`

## Rollback

`npm deprecate rapidcode@X.Y.Z "reason, use X.Y.Z+1"`. Never unpublish a version that has been installed. Publish a fixed patch quickly and say what happened in the release notes.

## Credentials

- The npm token lives only in the repository's encrypted secrets, scoped to publishing this package
- Rotate it after any maintainer change
- Releases are signed with the releasing maintainer's key; the approver verifies the tag
