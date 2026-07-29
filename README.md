# git-autopen

`git-autopen` is a small, dependency-free Rust proxy that conditionally signs
new Git commits. A commit is signed with a repository-specific OpenPGP key when
its effective committer name and email exactly match the configured identity.
A different committer can use the same repository through the proxy; their new
commits are forced unsigned.

Cryptography remains in GnuPG. The tool validates and references an existing
key, but never imports, reads, or stores a private key or passphrase.

## Install

Rust 1.85 or newer is required. From a downloaded source checkout:

```console
cargo install --path . --locked
```

Ensure Cargo's binary directory is on `PATH`. Installing the executable as
`git-autopen` enables Git's external-command form, `git autopen ...`.

## Configure a repository

Run setup once inside each repository:

```console
git autopen setup \
  --name "Your Name" \
  --email "you@example.com" \
  --fingerprint <FULL_OPENPGP_PRIMARY_FINGERPRINT>
```

The 40- or 64-hex fingerprint must be the full fingerprint of a primary key
whose keyring entry has usable secret signing material. The secret material
may belong to the primary key or to a signing subkey, so an offline primary key
is supported.

Setup inspects key metadata but does not unlock the key or probe a hardware
token. GnuPG checks card presence and pinentry when a commit is signed.

Use `--gpg-program <PATH>` to select GnuPG explicitly. Otherwise setup checks
the included global `gpg.openpgp.program` and legacy `gpg.program` settings,
then `PATH`, then common Git for Windows locations. Repository-local GPG
settings are intentionally not executed during discovery.

Setup writes one `autopen.profile` value to the repository's local Git config.
It contains only the encoded name, email, public fingerprint, validated GnuPG
program path, and format version. Setup does not change global Git
configuration or standard `user.*`, `commit.gpgSign`, or `user.signingKey`
settings.

## Use

Run Git operations through the proxy:

```console
git autopen status
git autopen add src/main.rs
git autopen commit -m "Add signing policy"
git autopen rebase main
git autopen cherry-pick <commit>
```

The direct `git-autopen ...` form is equivalent. Use
`git-autopen -- <arguments>` if the first forwarded argument is one of the
tool's reserved words.

For supported commit-producing commands, the proxy:

1. loads and validates the repository profile;
2. asks Git for the effective committer identity;
3. selects the signed or forced-unsigned policy;
4. invokes Git with protected, command-scoped configuration; and
5. forwards Git's standard input, output, errors, and exit status.

The configured name and email are defaults for proxied commit-producing
commands. `GIT_COMMITTER_NAME` and `GIT_COMMITTER_EMAIL`, or explicit top-level
Git `-c user.name=... -c user.email=...` options, can select another committer.
For example:

```console
git -c user.name="Another User" \
    -c user.email="another@example.com" \
    autopen commit -m "Unsigned for this committer"
```

Authorship does not control the signing decision.

## Covered commit operations

The policy covers new commit objects created by:

- `commit`, including amend
- `merge` and merge-based `pull`
- `cherry-pick`
- `revert`
- `rebase`
- `am`
- `commit-tree`

Caller-supplied `-S`, `--gpg-sign`, and `--no-gpg-sign` controls are rejected
for these commands, including Git-accepted abbreviations. This prevents a
command argument from overriding the repository policy. Signing-like text used
as a commit message, filename, or pathspec remains valid.

If a matching committer's key is missing, unusable, or cannot be unlocked, Git
fails without advancing the commit. The proxy never silently falls back to an
unsigned matching commit.

Non-commit commands take a direct, one-process passthrough path.

## In-progress operations

Start and continue merge, cherry-pick, revert, rebase, and `am` sequences
through the proxy. Git can persist signing options in sequencer state, so the
proxy refuses a nonmatching continuation only when that saved option would
otherwise force a signature. Sequences started and continued by a nonmatching
committer remain unsigned, while a switch to the matching committer enables
signing.

Exact non-committing recovery commands such as `--abort`, `--quit`,
`--edit-todo`, and `--show-current-patch` remain available even when a profile
cannot be loaded.

## Boundaries

The guarantee applies only to operations invoked through `git-autopen`.
Calling `git` directly, or using an IDE that invokes Git directly, bypasses the
proxy.

Some Git operations create or reuse objects outside the supported
commit-signing interface:

- stash and autostash create internal unsigned commit objects;
- fast-forward merges and pulls, `cherry-pick --ff`, and no-op rebases can
  reuse existing commits without changing their signatures;
- Git aliases, external Git commands, hooks, `fast-import`, notes, and custom
  plumbing can create objects outside the supported command set.

Commit signing proves possession of a private key. Hosting providers and other
verifiers may additionally require the public key, email, or trust policy to be
registered separately.

## Build and test

The checked-in toolchain pins the primary tested compiler and includes rustfmt
and Clippy. The CI workflow also tests the declared Rust 1.85 minimum.

```console
cargo fmt --all -- --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all-targets -- --test-threads=1
cargo build --release
```

Integration tests use isolated temporary repositories, Git configuration, and
GnuPG homes. They generate short-lived generic keys such as
`Autopen Test <autopen@example.test>`, exercise real OpenPGP verification and
offline-primary signing-subkey behavior, and never read or modify the user's
Git identity, Git configuration, or OpenPGP keyring.

The optimized executable is written to `target/release/git-autopen` or
`target/release/git-autopen.exe` on Windows.

## License

MIT
