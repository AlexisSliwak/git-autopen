# Git Autopen

[![CI](https://github.com/AlexisSliwak/git-autopen/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/AlexisSliwak/git-autopen/actions/workflows/ci.yml)
[Download stable](https://github.com/AlexisSliwak/git-autopen/releases/latest) · [Nightly builds](https://github.com/AlexisSliwak/git-autopen/releases) · [Release guide](docs/releasing.md)

Git Autopen is a local desktop app for adding OpenPGP signatures to existing Git commits. Open a repository, choose an identity and key, then review the changes before signing. The app recreates affected descendants and saves the original branch tip for recovery.

![Git Autopen's signing workspace with repository selection, signing profile, history preview and backups](docs/workspace.png)

## Install

Install Git 2.45 or newer and GnuPG on the machine running the app. Git Autopen needs a complete local branch history and a primary OpenPGP fingerprint with usable secret signing material. A signing subkey and offline primary are supported. For a passphrase-protected key, configure a graphical GnuPG pinentry that works in your desktop session.

Choose the [latest stable release](https://github.com/AlexisSliwak/git-autopen/releases/latest). The desktop app starts at v0.3.0. Older releases contain the command-line product.

| Platform | Download and launch |
| --- | --- |
| Windows x64 | Run the `win-x64.exe` installer or launch `win-x64-portable.exe` directly. |
| macOS | Choose `mac-arm64.dmg` for Apple silicon or `mac-x64.dmg` for Intel. Drag Git Autopen to Applications. |
| Linux | Choose the `linux-x86_64.AppImage` or `linux-arm64.AppImage` for your CPU. Make it executable, then open it in a desktop session. |

If Linux reports a missing `libfuse.so.2`, install your distribution's FUSE 2 compatibility library (`libfuse2t64` on Ubuntu 24.04) or run the executable with `--appimage-extract-and-run`. The [AppImage troubleshooting guide](https://docs.appimage.org/user-guide/troubleshooting/fuse.html) covers both options.

Each release includes `SHA256SUMS` and [GitHub build provenance](docs/releasing.md#verify-a-download). Windows may warn about an unknown publisher. macOS may block an app without Developer ID signing and notarization. Check the release notes and verify your download before opening it. You can also [run a checkout](#build-and-test).

**Git Autopen Nightly** is an optional prerelease for testing changes from `main`. Look for a dated `-nightly.` tag in [all releases](https://github.com/AlexisSliwak/git-autopen/releases). Nightly installs alongside stable and has separate recent folders and recovery notices. Both use the same repository-local profile and Git refs when you open the same checkout. Try a disposable clone first.

## Configure a repository

1. Select **Open repository** and choose a trusted repository folder. Selecting a subfolder opens its containing worktree. Git honors local configuration and hooks when working in that repository.
2. Open **Signing profile**. Enter the exact historical name and email and choose **Author**, **Committer**, or **Author or committer**. New profiles default to Author. Historical empty names or emails are preserved and cannot match the configured nonempty identity.
3. Select **Find local keys** or enter the full 40- or 64-hex primary fingerprint. GnuPG handles all private key operations and passphrase prompts. To use a particular installation, choose **Browse** beside the GnuPG executable.
4. Select **Save signing profile**. The app validates the secret signing key and saves one repository-local `autopen.profile` record. Existing v1 and v2 profiles load directly, including the original committer matching semantics of v1.

Automatic GnuPG discovery checks included global Git signing-program settings, executables on PATH and common Git for Windows locations. The app can reuse a stored executable path without re-encoding it through the UI. The desktop picker supports Unicode paths. Setup leaves global configuration and future commit signing settings alone. Linked worktrees share the repository profile. If a saved profile changes while you are editing, reload it and reapply your edits before saving.

The sidebar remembers the last eight repository folders on this device. **Signing guide → Clear recent list** removes those paths. The app opens to an empty workspace at startup. If a repository moves, use **Open repository** to select it again. If you set `GIT_AUTOPEN_GIT`, use the absolute path to the Git executable. Unset it to restore automatic discovery.

## Preview and apply

Select **Preview history** to inspect the repository, branch, tip, identity, primary fingerprint and counts. Preview writes no objects or refs. Missing objects must be fetched explicitly in Git.

Check how many matching commits need their first signature, how many must be signed again after a parent changes, and how many existing signatures would be replaced. **A signature that does not verify with the selected key may be valid under a different key.** Cancel if you want to keep it. Unchanged verified commits keep their IDs.

**Review and sign** opens a confirmation for the selected repository and key. Applying checks the worktree and Git directories, recomputes the plan, and compares the branch, tip, profile and counts to the preview. If they change, open the repository again and review a fresh preview. The engine verifies each new signature, repeats the safety checks, locks HEAD and the current branch, and creates the backup in the same transaction that moves the branch. Apply needs writable app data and a system temporary directory.

Keep the app open during signing and check for a GnuPG prompt. Adding a signature changes the commit ID and every affected descendant ID. Git Autopen preserves trees, messages, identities, timestamps, parent order, and unrelated headers. A signature made today establishes possession of the key today. Coordinate with collaborators before rewriting a shared branch. Publishing remains a separate Git operation.

## Safety rules

The following conditions stop a rewrite.

- The current branch has tracked worktree or index changes.
- `HEAD` is detached.
- A merge, cherry-pick, revert, rebase, `am`, sequenced operation, or bisect is in progress, even if the worktree is clean.
- The repository is shallow.
- Replacement objects or legacy grafts are active.
- A commit has an unsupported header beginning with `gpgsig`.
- An affected nonmatching descendant already has a commit signature.
- Changing a tagged parent would invalidate an embedded signed merge tag.

A merge tag is preserved unchanged when only its other parents change.

An unmatched signed descendant cannot be recreated without invalidating its
existing signature, so the tool fails instead of silently removing or replacing
someone else's signature.

Untracked files are ignored, including inside submodules, because the final tree
is unchanged. Tracked submodule changes and changed submodule commits still block
the rewrite, even when Git configuration normally hides them. Filenames that
coincide with commit IDs do not affect history reads or signature verification.

## Scope and recovery

After a successful apply, the app shows the original tip, new tip and backup ref. **Backups** reads the repository's actual refs, including backups from older releases. If the list is unavailable, fix the reported error and select **Refresh**. **Create recovery branch** gives the original tip a new local branch name and leaves the current checkout in place. Keep the backup until you have reviewed and published the rewritten history.

Each signing run affects only the checked-out branch. Other branches, tags, remote-tracking refs and remotes retain their tips. A repeat preview needs no changes when matching commits already verify with the selected key and their parents are unchanged.

A failure before the transaction commit request leaves the branch and backup refs untouched. Unreachable objects may remain. Just before that request, Git Autopen saves the branch, backup ref and both expected tips in the app's local data. The app clears the record after receiving a complete, matching result.

If signing was interrupted, Git may already have completed the transaction. Reopen the same folder with the same app channel and choose **Inspect outcome**. Compare the current branch and backup with both expected tips. **Keep record** retains the notice. **Dismiss record** clears it without changing any Git refs. If the record is incomplete, inspect the branch and **Backups** manually before retrying.

## Implementation

The planner reads a parent-first revision walk in batches of up to 128 IDs and
tracks which parents have changed. Preview retains only the state needed to
compute the plan. Apply records entries for changed commits, rereads them, and
replaces affected parent IDs in their original order. Each safety pass queries
bare/shallow state and the native HEAD path together. Apply repeats the full
safety check before publishing.

The persistent `git cat-file --batch-command --buffer` reader queues up to 128
requests and consumes one body at a time. Preview retains headers and drains the
whole message. Apply reserves space for the body and fills it as bytes arrive.
Both paths check the object ID, announced length and separator.

`src/history/commit.rs` rebuilds headers in the owned commit buffer. It preserves
non-UTF-8 data, folded and valueless unknown headers, unchanged parent spelling,
and commits ending at the final header newline. Inserting a signature reserves
space for its folded lines before moving the message. Git excludes all
`gpgsig`-prefixed headers from its verification payload, so an unrecognized
signature header stops the rewrite.

GnuPG signs sequentially. Git Autopen inserts the detached signature under
`gpgsig` or, for SHA-256 repositories, `gpgsig-sha256`. A persistent
`git hash-object --stdin-paths --no-filters` writer reuses one private scratch
file after each flushed object ID. Windows paths that cannot use this protocol
fall back to stdin. The writer and verifier enable Windows long-path support
for their own subprocesses.

Git verifies batches of up to 128 IDs. At 32 distinct signatures, verification
can use up to four workers, bounded by available CPU parallelism. Results are
matched to their requested IDs, including duplicates. Machine output uses UTF-8
with color, decoration and displayed signatures disabled. Every worker must
finish and the writer must exit successfully before the final safety check.

The ref transaction prepares through HEAD, confirms the locked branch, and
aborts unfinished preparations before waiting for Git. After requesting commit
it closes and drains the process. Only a confirmed publication supplies the new
tip and backup for the success summary. See [Scope and recovery](#scope-and-recovery).

## Build and test

From the repository root, use native Node.js 22.12 or newer (CI uses [Node 24](.node-version)), npm, rustup, Git 2.45+, and GnuPG. The primary Rust toolchain is pinned in [rust-toolchain.toml](rust-toolchain.toml). A desktop display and Electron runtime libraries are required to launch the app or run window tests.

```bash
rustup toolchain install --no-self-update
npm ci
npm start
```

The first start builds the private Rust engine and opens the signing workspace. Packaged users need Git and GnuPG. The installer includes Electron and the signing engine. To build an installer for the current OS and architecture, run `npm run dist`. Artifacts appear in `dist/`. Use `npm run pack` for an unpacked application.

```bash
cargo fmt --all -- --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all-targets -- --test-threads=1
rustup toolchain install 1.85.0 --profile minimal --no-self-update
cargo +1.85.0 test --all-targets -- --test-threads=1
cargo build --release
npm run format:check
npm test
npm run test:ui
npm run dist
```

On a Linux CI machine with Xvfb, run `xvfb-run -a npm run test:ui`. The window tests use disposable repositories, isolated Git configuration and temporary keys generated by [the integration fixtures](tests/support/mod.rs). They exercise confirmation, signing, a lost acknowledgement, backup inspection, recovery and an idempotent preview. The historical command driver under `tests/support/driver/` exercises existing engine regressions. The shipped application contains the desktop UI and private engine.

To capture the initial window during a test, run `AUTOPEN_TEST_SCREENSHOT="$PWD/workspace.png" npm run test:ui` with a fresh output path. The optional capture waits for a painted frame. The tests replace native picker and confirmation responses while using the real renderer, preload, IPC, engine, Git and GnuPG.

See [contributor guidance](AGENTS.md) for history guarantees and [the release guide](docs/releasing.md) for CI, channel selection and publication checks.

## License

MIT. Font and icon licenses are included with the [desktop assets](desktop/renderer/assets).
