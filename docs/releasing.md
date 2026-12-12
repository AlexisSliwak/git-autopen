# Releasing Git Autopen

[CI](../.github/workflows/ci.yml) runs on branch pushes and pull requests. [Release](../.github/workflows/release.yml) calls the same checks against the exact revision it packages. The publication job alone can write repository contents or request provenance.

## Channels

| | Stable | Nightly |
| --- | --- | --- |
| Trigger | Push a matching `vMAJOR.MINOR.PATCH` tag from the history of `main` | Every day at 08:17 UTC on `main`, or run **Release** manually on `main` |
| Version | Must match Cargo, npm and the npm lockfile | Next patch plus `-nightly.YYYYMMDD.RUN` using UTC and the workflow run number |
| GitHub | Latest release | Dated prerelease, excluded from latest |
| App | Git Autopen | Git Autopen Nightly, with its own app ID and data directory |

The schedule skips a commit that already has a published nightly. A draft or a tag alone does not count. Manual dispatch intentionally builds again. Each build gets its own tag. The packaging step sets nightly metadata in memory, leaving the checked-in manifests unchanged.

A repository's `autopen.profile` and backup refs are shared by both apps. Resolve a pending signing record in the channel that created it before working on that repository elsewhere.

## Cut a stable release

1. Update `version` in [Cargo.toml](../Cargo.toml) and [package.json](../package.json). Refresh both lockfiles, review their diffs and write `docs/releases/vMAJOR.MINOR.PATCH.md`. Explain migration, signing status, requirements and recovery changes.
2. Run [the local checks](../README.md#build-and-test), including packaging. Push the reviewed commit to `main` and wait for all [hosted checks](https://github.com/AlexisSliwak/git-autopen/actions/workflows/ci.yml) on that commit.
3. In a clean checkout at that commit, publish only its annotated tag. These commands assume `origin` points to the release repository.

```bash
set -euo pipefail
git fetch origin main --tags
test -z "$(git status --porcelain)"
test "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)"
version=$(node -p "require('./package.json').version")
tag="v$version"
git tag -a "$tag" -m "Git Autopen $tag"
git push origin "refs/tags/$tag"
```

4. Monitor [Release](https://github.com/AlexisSliwak/git-autopen/actions/workflows/release.yml). Verify the commit, latest or prerelease status, six platform assets, `SHA256SUMS` and provenance. If a runner fails before publication, inspect the logs and rerun failed jobs on the same revision for a transient failure. For a code fix, ship a new revision and version. Never move a published tag or overwrite published binaries. Check for a partial draft before retrying a failed upload.

To exercise the full prerelease pipeline on demand from the repository root, run `gh workflow run release.yml --ref main`. This publishes a real prerelease. For local packaging only, use `npm run dist` or set `AUTOPEN_RELEASE_VERSION` to the next patch followed by a valid nightly suffix. For a base of `0.3.0`, an example is `AUTOPEN_RELEASE_VERSION=0.3.1-nightly.20261212.1 npm run dist`.

## Build and publishing safeguards

- [The planner](../scripts/release.cjs) rejects mismatched stable versions and off-branch nightly requests. [The packager](../scripts/package.cjs) checks the channel metadata, app archive and native Rust engine before platform signing.
- Native runners build Windows x64 NSIS and portable executables, macOS Intel and Apple silicon DMGs, and Linux x64 and ARM64 AppImages. The publish job requires all six expected names, checksums the installers and attests the installers and checksum file before creating the release.
- Windows publisher signing uses `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`. macOS Developer ID signing uses `CSC_LINK` and `CSC_KEY_PASSWORD`. Notarization also needs `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`. Configure these only as GitHub Actions secrets. Without publisher credentials, Windows artifacts are unsigned and hosted macOS builds use ad hoc signing. Document the actual status in the release notes.
- GitHub provenance identifies the producing workflow. OS publisher signatures, Apple notarization and the user's OpenPGP signatures on Git commits serve separate purposes.

## Verify a download

Download your installer and `SHA256SUMS` from the **same** [GitHub release](https://github.com/AlexisSliwak/git-autopen/releases). Use a fresh folder. With GitHub CLI and GNU coreutils, run the following in that folder, substituting your actual asset name.

```bash
set -euo pipefail
repo=AlexisSliwak/git-autopen
asset=git-autopen-0.3.0-linux-x86_64.AppImage
gh attestation verify SHA256SUMS --repo "$repo"
gh attestation verify "$asset" --repo "$repo"
sha256sum --check --ignore-missing --strict SHA256SUMS
```

Check that the attestation identifies this repository's `release.yml` workflow and the intended commit. Confirm your file is listed with `OK`. Stop on any mismatch or missing verification.
