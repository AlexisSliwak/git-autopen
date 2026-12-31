# Git Autopen

Electron Git history editor backed by a dependency-free Rust engine. Prioritize lossless
rewrites, recoverable failures, and predictable behavior on Windows and Unix.

## Working principles

- For every change, establish the outcome and root cause where relevant. Trace
  execution and data paths, callers, dependencies, shared contracts, and invariants,
  including affected tests, profile formats, configuration, build/CI/release
  workflows, documentation, and project AI instructions or skills.
- Read affected implementations, consumers, and tests beyond the diff. Check for
  conflicting behavior or configuration, regressions, broken invariants, duplicate
  work, unnecessary complexity, and resource inefficiencies. Verify suspected
  problems with tests or targeted measurements; fix introduced problems and report
  unrelated findings separately.
- Make the smallest complete fix, including necessary guidance updates. Preserve
  unrelated behavior; broad refactors, redesigns, dependency migrations, and cleanup
  require an explicit request. The Rust engine has no dependencies: additions must
  justify their cost. Review the final diff against the impact analysis; before
  committing, inspect the staged diff and exclude unrelated edits.
- Use Rust types to express valid states. Validate external input at boundaries
  and propagate actionable errors with `Result`; avoid panics in production paths.
  Respect the toolchain in `rust-toolchain.toml`, the minimum Rust version in
  `Cargo.toml`, and the existing prohibition on unsafe code.
- Preserve parent-first order, bounded selective walks and the persistent batch
  reader. Measure before adding work per commit. Keep raw commit operations in
  `src/history/commit.rs` and orchestration in `src/history.rs` and `src/history/edit.rs`.
  Read each planned commit once and keep retained bodies within the batch budget.
- Keep pure byte operations in `src/crypto.rs` separate from process and agent I/O.
  Use the Ed25519, RSA, ECDSA and limb modules in `src/crypto/` only for public
  verification. Their arithmetic is variable time and must never see a secret.
  Leave unsupported keys, digests and encodings to GnuPG or OpenSSH. Finish and
  validate the tree and commit pack in `src/git/write.rs` before publishing. Hold
  its `.keep` file through the ref transaction and remove only our own marker.
- Keep graph and snapshot queries bounded in `src/git/browse.rs` and
  `src/git/navigate.rs`. Treat history text as untrusted display data. Accept
  only validated IDs and literal paths. Never run a repository helper to render a diff.
- Keep persistent object-reader framing/lifetime in `src/git/batch.rs` and pure
  GnuPG key metadata validation in `src/gpg/key.rs`, with their tests alongside.
- Treat these as defaults that yield to explicit developer instructions. Resolve
  routine choices autonomously; raise material ambiguities with a recommendation.
  Preserve unrelated edits already in the working tree.
- For library, framework, SDK, API, CLI, or cloud-service behavior, use Context7:
  call `resolve-library-id` first unless given an exact library ID, then
  `query-docs` for each distinct concept. Match the relevant version. General
  programming, refactoring, and business-logic work do not require a lookup.

- Keep folder selection, confirmation, process execution and the reviewed plan in
  the Electron main process. Expose narrow operations through the sandboxed
  preload. Confirm typed and dropped folder paths in a native prompt before
  inspecting them. Open native dialogs through `desktop/dialogs.cjs` so time
  spent answering never counts as work. Keep the public workflow in the desktop
  app. The historical command driver under `tests/support/driver/` exists for
  regression tests only.
- Revalidate the repository binding before reusing an `autopen-engine serve`
  reader. Keep desktop writes in fresh processes and retire read workers after writes.
- Recent folder labels are display text only. Check the actual folder and
  worktree binding before restoring a session.
  Restore graph selections only from a matching Git snapshot. Keep drafts
  separate from saved work and pending Git transactions. Capture live edits
  before closing or switching folders. Preserve them on cancellation or failure.
  Recheck the branch, tip and selection before recovering edits. Never restore
  approval of a rewrite. Retire a selective review in the main process when
  editing resumes. Filtering or marking entries viewed never changes the plan.
  Imported profiles are drafts. A path in a file cannot authorize running a program.
- Keep global preferences separate from repository profiles and recovery data.
  Resetting preferences must preserve both. Record only known action and outcome
  codes with timestamps in diagnostics. Never log IPC values or tool output.
  Leave out frequent events, such as zoom, that would push failures out of the log.
- Ask before automatic GitHub checks. Require separate consent for automatic
  installer downloads. Apply both rules on import and honor withdrawal
  in both channels. Keep repository and key data out of requests. Bind
  downloads to the selected channel, published asset and native target.
- Stable and Nightly replace the same installation. Preserve shortcuts and
  workspace data in both directions. Before restart, require explicit consent,
  protect live edits and recheck compatibility, installation ownership and
  both package digests. Keep a verified recovery package until the replacement
  window starts. Never resume installation from a saved record.
- Keep spell checking local. Clear the active language list when disabled on
  Windows and Linux so missing dictionaries do not download. Let macOS manage
  languages. Preserve the saved selection separately from the active list.
- Background work must preserve focus, selection and input. A focus check may
  update only the History notice. Keep it independent of writes, discard stale
  replies and leave drafts and reviewed plans intact. Allow cancellation only
  at safe boundaries. Keep user data on uninstall by default. Confirm
  deletion separately and restrict it to records owned by that installation.

## History guarantees

- Identity means the exact configured name and email, matched against the selected
  author/committer field. Verify OpenPGP signatures against the configured
  primary fingerprint, including valid signing subkeys. Verify SSH signatures
  against the pinned public key and case-sensitive fingerprint. Honor Git’s
  `gpg.ssh.revocationFile` for all SSH commit verification. Its answer for the
  pinned key can be reused within one operation, never across operations. Keep
  private key access in GnuPG or OpenSSH. Stop a private `ssh-agent` with the
  signing session that started it. See [signing](docs/signing.md).
- Preview writes no objects or refs. Bind each desktop operation to the chosen
  worktree and Git directories. Apply must match the reviewed branch, tip, profile
  and counts, including replacements and re-signing. Disable lazy fetching
  on every Git subprocess; Git 2.45+ is required. Apply changes only the
  checked-out branch and creates its backup. Bind every signing action to its
  original commit ID, including entries beyond the display limit. Keep setup
  repository-local. Leave other branches, tags, remotes, and future
  commit-signing behavior alone.
- Keep Tracked changes read-only. Its bounded display and the short refusal
  share a status parser. Any tracked changes block a rewrite even if the
  display is filtered, clipped or unreadable.
- Preserve commit bytes outside reviewed fields and required parent and signature
  updates. Keep unknown headers, non-UTF-8 content and native paths lossless.
  For [selective edits](docs/history.md), bind the exact request and affected
  commits to the preview. Only a reviewed structural change can alter intermediate
  trees or topology. Verify the final tree, and refuse accidental commit collapse.
- Verify newly signed commits before moving refs. Recheck repository safety and
  refuse unfinished Git operations even with a clean index/worktree. Recheck
  the original branch/tip, then create the backup and update the branch in one
  transaction that checks the expected old tip. Prepare through HEAD and check
  its branch while the transaction holds the locks; abort before cleanup when
  commit has not been requested. Failures before that request leave refs unchanged;
  a lost commit acknowledgement must report an uncertain outcome and identify
  branch, backup, and tips for inspection. Preserve the desktop recovery record
  until the result is confirmed or explicitly dismissed. Distinguish a confirmed
  rewrite with a cleanup failure from an uncertain outcome. Check Git after a
  lost write response before retrying. Unreachable objects are acceptable.
- Undo and redo reuse exact objects from the last confirmed publication in the
  open workspace. Keep reversal authority in memory in the main process. Recheck
  safety, branch, both tips and tree equality. Lock the source backup with the
  HEAD update and a new backup. Never restore reversal authority from disk.
- Keep repeat signing idempotent. Refuse rewrites that invalidate a nonmatching
  commit's signature or an embedded signed merge tag. Preserve the refusals in
  [README.md](README.md#safety-rules); never silently discard someone else's signature.

## Verification and documentation

- Write extensive automated coverage for changed behavior: normal paths, boundary
  cases, failure recovery, and affected integrations. Include regression tests for
  fixes and demonstrate they catch the original defect when feasible. Assert
  observable behavior, not implementation details.
- Use the isolation helpers in [tests/support/mod.rs](tests/support/mod.rs) for
  real Git, GnuPG and SSH tests. Isolate repositories, configuration, homes,
  keyrings, keys and agents. Use a disposable agent socket in agent tests.
  Never test a rewrite against the developer's checkout or use personal keys.
  Run integration tests serially and consider both Windows and Unix behavior.
  Group scenarios under `tests/integration/`, retaining one `tests/integration.rs`
  harness so serial execution covers every scenario module.
- Apply the same isolation to ad-hoc shell probes, benchmarks and fixture or
  vector generation. Enable fail-fast (`set -euo pipefail` in bash;
  `$ErrorActionPreference = 'Stop'` in PowerShell), never chain `gpg`, `git` or
  `ssh-keygen` after setup with `;`, and verify `GNUPGHOME` is a non-empty
  disposable directory (never `~/.gnupg` or `%APPDATA%\gnupg`) and the working
  directory is outside the checkout before running them. On Windows/MSYS2, do
  not pass `-m700` to `mkdir`; restrict permissions on Unix only. Never write
  scratch files into the checkout. Before finishing, stop isolated daemons
  (`gpgconf --kill all` under each isolated `GNUPGHOME` and any spawned
  `ssh-agent`) and delete temporary scratch directories, containers, images and
  volumes created for testing. On Windows, window tests in a Linux container also
  leave large crash dumps in `%TEMP%\wsl-crashes`. Delete the ones from your run.
- Keep `node_modules/` and `target/` native to the host OS. When running
  cross-OS container checks, never run `npm ci` or builds against a writable
  host-mounted checkout's `node_modules/` or `target/`.
- For Rust changes, run the checks in [.github/workflows/ci.yml](.github/workflows/ci.yml):

  ```console
  cargo fmt --all -- --check
  cargo clippy --all-targets --all-features -- -D warnings
  cargo test --all-targets -- --test-threads=1
  cargo build --release
  ```

  For desktop changes, run `npm ci`, `npm run format:check`, `npm test`,
  `npm run test:ui` in a desktop session and `npm run dist` on the build host.
  For release changes, check both channels and the [release guide](docs/releasing.md).
  The release workflow's manual dispatch publishes a real nightly.

  CI also runs `cargo +1.85.0 test --all-targets -- --test-threads=1` on Ubuntu.
  Before committing, new tests, relevant existing suites, and all required checks
  must pass against the final changes. Never weaken assertions, skip failures, or
  bypass checks. If checks fail or cannot run, report the blocker and do not commit
  or claim validation succeeded. Documentation-only edits need link, command, and
  diff review, not a rebuild. Report what actually ran.
- For every change, check README/docs, comments, examples, contributor guidance,
  root/nested AI instruction files, and project skills with their scripts and
  references. Update affected guidance in the same change for behavior, interfaces,
  setup, architecture, or workflow changes; correct stale links and conflicts at
  their authoritative source. Completion requires consistent implementation and
  guidance. Leave genuinely unaffected artifacts alone.
- When commands, configuration, guarantees, or recovery change, update
  [README.md](README.md) and the History guide in [desktop/renderer/guide.js](desktop/renderer/guide.js) together. Keep
  terminology consistent. Explain durable constraints and their reasons; link to
  existing sources instead of duplicating them. Keep this file concise.

## PR communication

- Use a short, concrete outcome title following repository conventions, or
  Conventional Commits by default. Begin the body with the problem, then explain
  the fix and resulting behavior, material risks, and actual validation. Keep one
  concern per PR and rewrite the description when scope changes.
- End agent-written PR bodies with the actual model and harness. Begin posted
  comments and review replies with brief model/harness attribution and say whom
  you represent. Use known identities; if metadata is unavailable, identify the
  agent honestly and use "the user" when needed. Never post placeholders.
- Verify review feedback against current source and diff. Reply with the specific
  fix and evidence or a reasoned dismissal; distinguish false positives from valid
  improvements outside scope. Resolve threads only after addressing or justifiably
  dismissing concerns. Avoid repetitive status comments and unrun-test claims.
- For visible UI changes, include before/after images, or a short video for timing
  or motion, through the supported PR upload mechanism. Keep PR-only media out of
  source control and disclose unavailable evidence.
- These rules do not authorize opening PRs or posting messages; do so only with
  explicit user authorization, including existing review-management authorization.
