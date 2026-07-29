# git-autopen

`git-autopen` adds OpenPGP signatures to commits that already exist in a Git
branch. It finds commits whose author or committer identity exactly matches a
configured name and email, recreates those commits with a selected GnuPG key,
and consistently rewrites affected descendants.

It does not proxy `git commit`, configure automatic signing, or change future
commit behavior. Normal future commits remain normal Git commands.

## Important: this rewrites history

A Git signature is stored inside the commit object. Adding one necessarily
changes that commit's object ID, and changing a parent ID changes every
descendant ID. Trees, messages, authors, committers, timestamps, and additional
commit headers are preserved, but commit IDs change.

Preview before applying, coordinate with anyone sharing the branch, and expect
to force-push rewritten branches with an appropriate lease. A signature added
today proves possession of the key today; it does not prove that the historical
commit was originally signed.

## Install

Download the archive for your platform from
[GitHub Releases](https://github.com/AlexisSliwak/git-autopen/releases), extract
it, and place `git-autopen` or `git-autopen.exe` in a directory on `PATH`.

The release archives are accompanied by `SHA256SUMS`. With the
[GitHub CLI](https://cli.github.com/) installed, their build provenance can
also be verified:

```console
gh attestation verify <DOWNLOADED_ARCHIVE> --repo AlexisSliwak/git-autopen
```

Rust 1.85 or newer is required when installing from crates.io:

```console
cargo install git-autopen --locked
```

To install from a downloaded source checkout instead:

```console
cargo install --path . --locked
```

Ensure Cargo's binary directory is on `PATH`. The executable can be called as
either `git-autopen` or Git's external-command form, `git autopen`.

## Configure a repository

Run setup inside the repository:

```console
git autopen setup \
  --name "Your Name" \
  --email "you@example.com" \
  --fingerprint <FULL_OPENPGP_PRIMARY_FINGERPRINT> \
  --match author
```

`--match` accepts:

- `author` — sign commits with the matching author; this is the default;
- `committer` — sign commits with the matching committer;
- `either` — sign when either identity matches.

Matching is exact for both name and email. The 40- or 64-hex fingerprint must
identify a primary OpenPGP key with usable secret signing material. A signing
subkey and offline primary key are supported.

Use `--gpg-program <PATH>` to select GnuPG explicitly. Otherwise setup checks
included global `gpg.openpgp.program` and legacy `gpg.program` settings, then
`PATH`, then common Git for Windows locations. Setup validates key metadata but
does not import, read, or store private keys or passphrases.

Configuration is stored only in the repository's local `autopen.profile`.
Global Git identity and signing settings are not changed.

## Preview and apply

Preview the current branch:

```console
git autopen sign-history
```

The preview reports:

- reachable and identity-matching commit counts;
- matching commits already signed by the configured key;
- matching commits that need signatures;
- unsigned descendants that must be recreated.

No objects or refs are changed by a preview.

Apply the exact plan:

```console
git autopen sign-history --apply
```

The tool signs each required matching commit, verifies the resulting signature,
recreates affected unsigned descendants, and then atomically:

1. creates a backup under `refs/git-autopen/backups/`; and
2. moves the current branch from its expected old tip to the rewritten tip.

If signing, verification, object creation, or the atomic ref transaction fails,
the branch is not moved. Newly written but unreachable objects are harmless and
can later be pruned by Git.

Running the preview again is idempotent: commits already signed by the
configured primary key are reused when their parents have not changed.

## Safety rules

The rewrite refuses to run when:

- the current branch has tracked worktree or index changes;
- `HEAD` is detached;
- the repository is shallow;
- replacement objects or legacy grafts are active;
- an affected nonmatching descendant already has a commit signature;
- changing a parent would invalidate an embedded signed merge tag.

An unmatched signed descendant cannot be recreated without invalidating its
existing signature, so the tool fails instead of silently removing or replacing
someone else's signature.

Untracked files are ignored because the final tree is unchanged.

## Scope and recovery

Each run rewrites only commits reachable from the currently checked-out branch.
Other local branches, tags, remote-tracking refs, and remotes are not changed.
Run and review the tool separately on another branch if that branch also needs
historical signatures.

The successful command prints its old tip, new tip, and backup ref. Keep that
backup until the rewritten history has been reviewed and published. To preserve
the old history as a normal branch:

```console
git branch history-before-signing <printed-backup-ref>
```

After review, publishing a previously shared branch generally requires a
carefully coordinated force-with-lease push:

```console
git push --force-with-lease origin <branch>
```

## Implementation

The scanner uses one parent-first revision walk and a persistent
`git cat-file --batch` process. Commit objects are parsed and rebuilt as raw
bytes, so non-UTF-8 messages, encoding headers, merge parents, timestamps, and
unknown headers are preserved.

OpenPGP detached signatures are created by the configured GnuPG executable,
embedded using Git's multiline `gpgsig` header format, written through
`git hash-object`, and verified by Git before refs are updated.

## Build and test

The checked-in toolchain pins the primary compiler. CI also tests the Rust 1.85
minimum on Ubuntu and runs the primary suite on Windows and Ubuntu.

```console
cargo fmt --all -- --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all-targets -- --test-threads=1
cargo build --release
```

Integration tests use isolated temporary repositories, Git configuration, and
GnuPG homes. They generate short-lived generic keys and `.example.test`
identities, verify real OpenPGP signatures, exercise merges and failure
rollback, and never read or modify the user's Git identity or OpenPGP keyring.

The optimized executable is written to `target/release/git-autopen` or
`target/release/git-autopen.exe` on Windows.

## License

MIT
