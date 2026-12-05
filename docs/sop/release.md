# Release procedure

Two people are involved for any release above a patch: the author and an approver.

## Before tagging

1. `main` is green on CI (Linux, macOS, Windows; Node 22 and 24).
2. Run the contract check against the live OpenAPI ([api-drift.md](api-drift.md)); resolve any drift.
3. Run the live smoke suite with a capped key; record the result.
4. Run the [manual QA script](manual-qa.md) on Windows, macOS and Linux (release candidates and finals); fill in the terminal matrix.
5. Update `CHANGELOG.md`: move Unreleased entries under the new version and date; note breaking changes first.
6. Bump `version` in `package.json` and `src/version.ts` together.
7. Confirm `npm pack --dry-run` lists only `dist/`, `man/`, `LICENSE`, `README.md` and `package.json` (CI checks this too).
8. `npm audit --omit=dev` shows nothing at high or above (there are no runtime dependencies, so this should be empty).
9. `npm run fuzz` passes (CI runs it on every push).
10. Re-read the security checklist in [05](../blueprint/05-security-and-threat-model.md) for anything the release touches.

## Tagging

```bash
git switch main && git pull
git tag -s vX.Y.Z -m "RapidCode vX.Y.Z"   # -a when no signing key is set up
git push origin vX.Y.Z
```

The `release` workflow:

1. checks that the tag, `package.json` and `src/version.ts` agree;
2. runs the full check and `npm audit`;
3. builds and packs the tarball;
4. writes a CycloneDX SBOM (`npm sbom`) and `SHA256SUMS`;
5. attests the tarball and SBOM (GitHub build provenance);
6. installs npm 11.6.2 (trusted publishing needs 11.5.1 or newer) and publishes that exact tarball to npm with provenance, authenticated by OIDC (tags with a `-`, such as `v1.0.0-rc.1`, go to the `next` dist-tag);
7. creates the GitHub release (marked pre-release for `-` tags) with the tarball, SBOM and checksums attached.

Every action in the workflows is pinned to a full commit SHA; Dependabot proposes updates.

## After release

1. Install from npm in a clean directory (`npm i -g @konkomaji/rapidcode`, or `@next` for a release candidate) and run `rapidcode --version`, `npm audit signatures` and `echo hi | rapidcode -p`.
2. Smoke test on Windows, macOS and Linux.
3. Edit the GitHub release notes to add upgrade notes.
4. Close the milestone and open the next one.

## Verifying a release

Anyone can check a release without trusting the maintainers' machines:

```bash
gh release download vX.Y.Z --repo konkomaji/rapidcode
sha256sum -c SHA256SUMS
gh attestation verify konkomaji-rapidcode-X.Y.Z.tgz --repo konkomaji/rapidcode
```

### Reproducible build

The tarball is reproducible: `npm pack` fixes file times and order, `tsc` output depends only on the sources and the locked TypeScript version, and there are no runtime dependencies. To rebuild it and compare:

```bash
git clone https://github.com/konkomaji/rapidcode && cd rapidcode
git checkout vX.Y.Z
npm ci                 # exact devDependency versions from package-lock.json
npm run build
npm pack
sha256sum konkomaji-rapidcode-X.Y.Z.tgz   # must equal the line in SHA256SUMS
```

Use the Node major from the release workflow (22). A different npm major can change the tarball's metadata; in that case compare the unpacked files (`tar -xzf` both, then `diff -r`). Two clean builds on the same machine gave byte-identical tarballs when this was written (2026-12-04).

## Pre-releases

Tags like `v0.5.0-rc.1` publish under the `next` dist-tag. Release candidates run for at least a week before the final tag for any minor from 0.9 onward.

## Hotfix

1. Branch from the release tag: `fix/<topic>`
2. Fix, test, changelog
3. Patch version, tag, publish
4. Merge the fix back into `main`

## Rollback

`npm deprecate @konkomaji/rapidcode@X.Y.Z "reason, use X.Y.Z+1"`. Never unpublish a version that has been installed. Publish a fixed patch quickly and say what happened in the release notes.

## Credentials

- The package is published as `@konkomaji/rapidcode` (the unscoped name `rapidcode` belongs to another project); the command is still `rapidcode`
- Publishing uses npm trusted publishing (OIDC): npm trusts `release.yml` in `konkomaji/rapidcode`, running in the GitHub environment `npm`, which accepts only `v*.*.*` tags. There is no npm token in the repository. The package requires two-factor authentication for every other way of publishing

- Review the trusted publisher on npmjs.com (package Settings) after any maintainer change
- Releases are signed with the releasing maintainer's key; the approver verifies the tag
