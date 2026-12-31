# Releasing Git Autopen

[CI](../.github/workflows/ci.yml) runs on branch pushes and pull requests. [Release](../.github/workflows/release.yml) calls the same checks against the exact revision it packages. The publication job alone can write repository contents or request provenance.

## Channels

| | Stable | Nightly |
| --- | --- | --- |
| Trigger | Push a matching `vMAJOR.MINOR.PATCH` tag from the history of `main` | Every day at 08:17 UTC on `main`, or run **Release** manually on `main` |
| Version | Must match Cargo, npm and the npm lockfile | Next patch plus `-nightly.YYYYMMDD.RUN` using UTC and the workflow run number |
| GitHub | Latest release | Dated prerelease, excluded from latest |
| App | Git Autopen | Git Autopen, with the same app ID, installer registration and data directory |

The schedule skips a commit that already has a published nightly. A draft or a tag alone does not count. Manual dispatch intentionally builds again. Each build gets its own tag. The packaging step sets nightly metadata in memory, leaving the checked-in manifests unchanged.

Stable and Nightly replace each other in place. Keep the Windows registration GUID, macOS bundle identifier, Linux package name, executable paths and shortcut targets identical. Older standalone Nightly builds keep their own installation and data. Resolve any pending history update there before switching. Both channels use the repository’s `autopen.profile` and backup refs.

## Check desktop delivery

Compatible packaged builds share `Git Autopen Preferences/preferences-v3.json` under the OS application data directory, including the selected update channel and spelling choices. On first use, they copy settings from `preferences-v2.json` or, if absent, `preferences.json` (v0.4.0). Keep both older files intact for earlier builds. Check that each version can reset its settings independently. The installation keeps one data directory for recent folders, sessions, diagnostics, verified download records, drafts and pending Git transactions. Development runs use an isolated preferences file.

1. In a disposable profile, test both launch choices across restarts. No automatic GitHub traffic may precede consent. A v1 opt-out stays off. An ambiguous v1 default must prompt once. Unreadable settings disable checks. Verify startup and six-hour checks after consent, manual checks, muted and dismissed notices, and cancellation on an external opt-out. Automatic installer downloads require separate consent. Import a backup that enables both permissions. Decline each one and check that the remaining preferences still import. Accept them separately and verify the choices after restarting.
2. Check Stable and Nightly separately. [The updater](../desktop/releases.cjs) reads the latest release for Stable and published dated prereleases for Nightly. Keep the [seven installer names and download links](../scripts/release.cjs), upload state, size and GitHub SHA-256 digest in sync. Missing or ambiguous assets must fail closed.
3. Start with an empty `dist` directory on each build host. Confirm that `npm run dist` fails if an installer helper fails, even after the app payload passes verification. Test installation, upgrade and removal in a disposable environment. Switch between the running and offered versions in **What’s New**. While viewing the offer, search its text and simulate a replacement or withdrawal. Confirm the open notes, selection and search position remain available. Confirm that Stable is the default, the pending choice differs from the running label until launch, and Nightly can return to a lower Stable version. Check cancellation, retry, **Later**, reuse after reopening, and verification before staging or revealing the package. Cancel a recheck with a postponed installer. Check that the offer, expanded details, keyboard focus and selected text survive. Simulate a failed OS handoff, a startup failure and an incompatible release. Check profiles, drafts, preferences and backups afterward. Review publisher and provenance checks separately.
4. On Linux, run `bash scripts/verify-linux-installers.sh` after `npm run dist`. It checks graphics and audio dependencies, conflicting RPM build ID links and the shared `/opt/git-autopen-desktop` path. Keep that path free of spaces for the Chromium sandbox. The installer’s `resources/package-type` keeps updates in the installed format even when both package managers are present. The Linux publish configuration lets electron-builder add it without a Git remote. Packaging uses `publish: 'never'`.
5. Run `npm test` and `npm run test:ui` locally to exercise synthetic release responses without publishing, installing or opening an external link. Pushes to `main` also exercise [real installations](../tests/desktop/installed-builds.cjs) on disposable GitHub-hosted Windows and macOS runners. The Windows test checks the installed supervisor, Start menu shortcut and removal choices. The macOS test uses Installer for both upgrade and downgrade. It checks the package receipt and waits for the installed app’s renderer to start at the original path. Test the graphical authorization prompt separately on a disposable Mac.

### Verify in-place updates

In a disposable environment, install Stable, select Nightly, choose **Update and Restart**, then switch back. Check the running window and reopen it from the original shortcut each time. On Linux, test both DEB and RPM. Check the package manager’s configured state as well as the binary and launcher. Check macOS authorization and Linux’s graphical `pkexec` prompt, including denial.

[Preparation](../desktop/installation.cjs) requires a compatible release for the exact running tag as well as the selected target. Keep released assets available for recovery. Cancel during preparation and check that the original window, draft and verified download remain. Change the selected release and interrupt the helper before acknowledgment. Neither case may close the app.

The [native helper](../src/update.rs) waits outside the installation for the app to close. It checks the package digests and the installed version and archive digest in `resources/update-version` (macOS `Resources/update-version`). Test a failed restart and verify the previous version opens. Keep the recovery package until both the main process and renderer start at the original location. If system authorization prevents recovery, retain the recovery package, give repair instructions and leave workspace data alone.

In **Settings → Editor**, check that disabling spell checking leaves no active dictionaries on Windows and Linux, including after a restart and in the other channel. Save several languages while offline, reconnect and retry. Confirm macOS keeps its own language list. When updating Electron, compare [the dictionary list](../desktop/spellcheck.cjs) with the release’s `hunspell_dictionaries.zip` and Chromium’s `components/spellcheck/common/spellcheck_common.cc`. Count only the active version of each distinct dictionary and verify its uncompressed byte size.

Windows uses [build/icon.ico](../build/icon.ico) for the app and installer. This avoids a conversion helper that can crash after writing its output. When [build/icon.png](../build/icon.png) changes, regenerate the ICO at 16, 24, 32, 48, 64, 128 and 256 pixels. In a disposable Windows checkout, set `build.win.icon` to `build/icon.png` temporarily, run `npm run pack` and copy `dist/.icon-ico/icon.ico` after a successful build. Restore `build.win.icon` to `build/icon.ico` before testing both channels.

Use the native uninstaller or package manager. Confirm removal clears the selected binary and shortcuts and retains data by default. The [Windows installer](../build/installer.nsh) must wait for the target executable to close, even in silent mode. Check that an unrelated executable with the same name can keep running. Test both declines and explicit deletion with interrupted writes and unrelated files in place. Limit temporary-file deletion to the exact names generated by [storage](../desktop/storage.cjs). Silent removal and upgrades must retain records. Check the other installation, repositories, keys and shared settings after each case.

On Fedora, test a reinstall and downgrade at the same path. Also test replacement of a legacy path. Check that the launcher under `/usr/bin` resolves to the installed app each time. RPM runs the old package’s removal script during replacement. The [RPM removal hook](../build/rpm-after-remove.tpl) must keep a reused launcher, unregister obsolete paths and remove the AppArmor profile only on final removal. Let RPM own the app’s directories under `/opt` so removal cleans up empty folders and preserves unrelated files.

## Cut a stable release

1. Update `version` in [Cargo.toml](../Cargo.toml) and [package.json](../package.json). Refresh both lockfiles, review their diffs and write `docs/releases/vMAJOR.MINOR.PATCH.md`. Add the version’s highlights in [release-info.cjs](../desktop/release-info.cjs) and refresh the Nightly summary. The workflow puts installer and checksum links first on both channels, then the in-app summary and compatibility marker. Explain migration, signing status, requirements and recovery changes. For the first installer-only release, direct users of the old macOS, Linux and portable Windows builds to download the installer once from Releases.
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

4. Monitor [Release](https://github.com/AlexisSliwak/git-autopen/actions/workflows/release.yml). Verify the commit, latest or prerelease status, seven installer links and assets, `SHA256SUMS` and provenance. If a runner fails before publication, inspect the logs and rerun failed jobs on the same revision for a transient failure. For a code fix, ship a new revision and version. Never move a published tag or overwrite published binaries. Check for a partial draft before retrying a failed upload.

To exercise the full prerelease pipeline on demand from the repository root, run `gh workflow run release.yml --ref main`. This publishes a real prerelease. For local packaging only, use `npm run dist` or set `AUTOPEN_RELEASE_VERSION` to the next patch followed by a valid nightly suffix. For a base of `0.4.0`, an example is `AUTOPEN_RELEASE_VERSION=0.4.1-nightly.20261212.1 npm run dist`.

## Build and publishing safeguards

- [The planner](../scripts/release.cjs) rejects mismatched stable versions and off-branch nightly requests. [The packager](../scripts/package.cjs) checks the channel metadata, app archive, native Rust engine and update helper before platform signing.
- Native runners build a Windows x64 NSIS installer, macOS Intel and Apple silicon PKGs, and both DEB and RPM installers for Linux x64 and ARM64. The publish job requires all seven expected names, checksums the installers and attests the installers and checksum file before creating the release.
- Windows publisher signing uses `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`. On macOS, supply the Developer ID Application certificate via `CSC_LINK` and `CSC_KEY_PASSWORD` and the separate Developer ID Installer certificate via `CSC_INSTALLER_LINK` and `CSC_INSTALLER_KEY_PASSWORD`. Notarization also needs `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`. Configure these only as GitHub Actions secrets. Without publisher credentials the Windows and macOS installers are unsigned. Hosted macOS builds still sign the application ad hoc. Document the actual status in the release notes.
- GitHub provenance identifies the producing workflow. OS publisher signatures, Apple notarization and the user's OpenPGP or SSH signatures on Git commits serve separate purposes.

## History and profile compatibility

The release body must contain exactly one data compatibility marker from [release-info.cjs](../desktop/release-info.cjs). Keep the marker only if both directions preserve shared preferences, repository profiles, drafts and pending rewrite records. Change it when a build needs an incompatible migration. Missing, duplicate or unknown markers block in-app installation. Never add a marker to an older build without verifying its data support.

Before tagging, run the [full checks](../README.md#build-and-test) with Git 2.45+, GnuPG and OpenSSH available on the host. The Electron tests use disposable keyrings and repositories, a substituted clipboard and native dialog responses. Verify graph navigation, file comparisons, both signing formats, batch verification, selected edits, cancellation, uncertain publication, undo, redo and backup recovery. Check that the packaged archive contains the renderer modules and that both bundled executables match the native release build for each channel before signing.

Exercise shared configuration across Stable and Nightly. A v1 profile retains committer matching, v2 stores the OpenPGP program, and v3 pins the SSH public key and signing source. Older builds may reject a newer profile. Explain this in release notes, link the [transfer guide](signing.md#register-or-transfer-a-key), and preserve the original checkout and backup refs when switching channels. Confirm that neither channel restores a previous rewrite approval.

## Verify a download

Download your installer and `SHA256SUMS` from the **same** [GitHub release](https://github.com/AlexisSliwak/git-autopen/releases). Use a fresh folder. With GitHub CLI and GNU coreutils, run the following in that folder, substituting your actual asset name.

```bash
set -euo pipefail
repo=AlexisSliwak/git-autopen
asset=git-autopen-0.4.0-win-x64.exe
gh attestation verify SHA256SUMS --repo "$repo"
gh attestation verify "$asset" --repo "$repo"
sha256sum --check --ignore-missing --strict SHA256SUMS
```

Check that the attestation identifies this repository's `release.yml` workflow and the intended commit. Confirm your file is listed with `OK`. Stop on any mismatch or missing verification.
