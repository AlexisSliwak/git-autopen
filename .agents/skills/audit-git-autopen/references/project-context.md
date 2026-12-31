# Git Autopen audit map

Read before investigation; refresh paths and test symbols against the current checkout. All source anchors below are relative to the repository root. This map was derived from first-party implementations and existing tests, including working-tree edits. It describes investigation routes, not an executed audit.

## Source-backed priorities and ownership

### History integrity and final ref transaction (keep coupled)

Check both combined `rev-parse` queries. In src/git/repository.rs, discovery
normally reads the bare flag, Git directory, common directory and worktree root
together. Exercise separate lookups for bare repositories and ambiguous paths.
In src/git.rs, `Git::prepare_history_rewrite` normally reads the bare and shallow
flags, HEAD, graft and pack paths, tip and symbolic branch together. Check
fallback when the seven records are ambiguous, Git emits diagnostics or HEAD is
detached. It runs beside `git replace -l` and, for a bound worktree, `git
status`. Check that errors keep their fixed order. Include dangling symbolic
replacement refs, which other ref listings omit, and `GIT_REPLACE_REF_BASE`.
Preserve embedded newlines in native paths. Repeat all safety checks before
publication, including pending operations, replacements, grafts and tracked changes.
Exercise linked worktrees with Unix newlines and Windows Unicode, and bare
repositories with pending operations, read-only preview and idempotent apply.

**Authority:** AGENTS.md History guarantees; README.md Preview and apply, Safety rules, Scope and recovery.

**Branch signing** follows src/engine.rs preview/apply through Git::load_profile,
src/history.rs build_plan, src/git/walk.rs walk_revision_chunks and
src/git/batch.rs BatchCatFile::read_commit_headers_or_body. Check that planning
reads each commit once, retains only signed matches up to 4 MiB, drains every
other message and validates the separator even after complete headers. Larger
signed matches are read again one at a time through SignedCommits in
src/git/verify.rs. Retry interrupted reads and reject truncated bodies. Header
size is unrestricted.
Verify signed identity matches before propagating changes parent first. Track
each visited ID, retaining entries and ordered parent indices only for changed
commits during apply. Verify that the preview lists at most 10,000 original
IDs per action, preserves parent-first order and issues no per-row Git query.
Check both the displayed entries and the complete decision stream. Changing
a decision beyond the display limit must invalidate Apply even at equal counts.

**Apply** rereads changed objects in full, resolves parent indices and calls
rewrite_commit in src/history/commit.rs. Check unchanged parent spelling, an
empty message and EOF after the last header newline. Follow Profile::signing_session,
embed_signature and CommitWriter::write_commit. In src/git/verify.rs,
SignatureVerifier::check_while checks rewritten bytes on one worker while the
next commits are signed. Check its queue limits, that it joins the worker before
CommitWriter::finish and that a failed check outranks a later signing error. A
mismatch must stop publication. Only unresolved signatures wait for
CommitWriter::finish and verify_signed. Require both writer and verifier success
before rechecking repository safety, branch, tip and reviewed profile. Apply
keeps the verifier that planned the rewrite in the same process.

**Publication** goes through update_branch_with_backup and publish_tip in
src/git.rs. In src/git/transaction.rs check that preparation locks HEAD and its
referent, then rechecks the symbolic branch under lock. Abort before process
cleanup to release Windows locks. Once commit is requested, close, drain and
wait. A missing acknowledgement must report an uncertain outcome with the
branch, backup and tips.

**Questions:** Does every merge parent get mapped in original order? Can parsing/reconstruction change bytes outside parents/signatures, including continuation headers, non-UTF-8 messages, encoding, and timestamp metadata? Are SHA-1 and SHA-256 signature headers selected consistently? Can a verified matching descendant be incorrectly reused after a parent changes? Can an affected mergetag or a nonmatching signature escape planning refusal? Do merge tags for unchanged parents survive when a different parent changes? Is preview actually free of object writes as well as ref changes? Are unfinished operations refused even with a clean index/worktree, including in linked worktrees? Does a concurrent branch/tip/worktree change between planning and transaction violate the contract? Distinguish the safety recheck from what the transaction itself protects.

**Evidence:** tests/integration/ preview_apply_and_second_run_cover_complete_linear_history, sha256_history_uses_the_native_signature_header_and_is_idempotent, matching_signed_descendant_is_resigned_when_its_parent_changes, merge_topology_and_final_tree_survive_rewrite, refuses_to_invalidate_a_nonmatching_existing_signature, refuses_to_rewrite_an_affected_signed_merge_tag, signing_and_ref_transaction_failures_never_move_the_branch, safety_checks_reject_unsafe_repository_states. Read assertions, not just names. Byte parser/rebuilder tests live in src/history/commit.rs; src/history.rs owns orchestration. Compare raw object bytes (accounting only for allowed changes), mapped topology, final tree, branch and backup refs, and untouched other branches/tags/remotes in disposable fixtures. The linear-history and large-byte tests snapshot all objects, including unreachable ones, to check the no-object-write requirement for preview.

**Failure acceptance:** Unavailable signing key, malformed signature, write/verification failure, held branch lock, stale expected tip, or newly unsafe repository must yield failure with no tool-created backup or branch movement. Concurrent external changes must not be overwritten. Unreachable objects are allowed. Success has one backup at the original tip, the expected rewritten branch, and an idempotent second apply.

### Browsing and selective edits

Trace desktop/renderer/history.js, graph.js, commit-menu.js, finder.js, diff.js and editor.js through the sandboxed preload to desktop/main.cjs, desktop/history.cjs, desktop/workspace.cjs and src/engine.rs. Confirm only validated operations and IDs reach the bound repository. In src/git/browse.rs and src/git/navigate.rs, inspect query and snapshot binding, literal path handling, read limits and disabled external diff and text conversion tools. Exercise paged, shallow, detached, bare, orphaned, stashed and merged histories. Check tagged trees, byte-oriented names, binary files, symlinks, submodules, old reflog entries and ambiguous IDs. Render repository content as inert text. Detail reads may finish out of order. Check that menu commands distinguish single and group edits, comparison pins bind to IDs, and graph navigation rechecks snapshots before restoring selections.

Exercise tests/desktop/qol-*.test.cjs and the matching window workflows. Check hidden selection counts, selection undo, stale snapshot results, both paths of renames and clipping in patch and blame views. Page and filter a large edit, override one commit and split by file. Verify that review filters never narrow the approved plan and oversized selections leave the recoverable draft intact. Test inclusive author and committer dates around midnight in local time and UTC. Jump across a Blame page and a long patch, then change endpoints and check that viewed marks clear. Return from a review to one override and require a fresh preview. Try Skip and Rejoin with unused text, edit a joined squash message and move a filtered split page. Search across listed patches without matching clipped tails or notices. Select a range across Blame pages and compare the copied line endings with the source.

Check desktop/renderer/split-patch.js with a filtered rename and a long patch.
Move the file, undo and recover the draft. Keep patch text out of saved edits
and movement controls out of review. Trace desktop/renderer/review-list.js
through Changes and both reviews. Skip viewed entries in a sorted or filtered
list, cross page boundaries and compare copied IDs with the original matches.

Compare a sidebar ref against the focused commit. Follow a parent and a hidden child, reveal a Git result past the first ten pages and return to the original search. Verify date presets across a time change and a selection with hidden rows.

Cancel Find older matches and move a ref during paging. Paste copied summaries
with hidden rows, ambiguous prefixes and a carriage return in a subject.
Check that one bad ID leaves the selection intact. Shift-click both sides of
a rename after blank context lines and verify the Files revision, path and
line before choosing Blame. Open a literal name ending in a colon and digits.
Search and copy a sorted set of paths. Return to a recent file range and
check that origin search stays on the displayed Blame page. Edit several subjects across pages, preserving CRLF, trailers, skipped rows and previous overrides. Cancel a page read and inspect the surviving edits. Compare before-only and after-only searches. Undo and redo split and reorder changes. After Back to edit, try Apply
through the preload in an isolated fixture with confirmation stubbed to cancel.
It must require a fresh preview without prompting. A canceled confirmation
while the review stays open should keep the plan.

Trace the request and review digest through src/history/edit/request.rs and
src/history/edit.rs. In src/git/walk.rs check the ancestry path from a single
selection or the oldest structural member to the tip. For 2–128 selected commits
outside structural edits, the planner can exclude the parents of a common base
without an ancestry filter.
Check the full-walk fallback for roots, disconnected selections and excessive
parent counts. Require every selected ID to be reachable, including hidden rows.
Omitted parents retain their original IDs. When a merge side is omitted, check
the new reachable count against the original count minus affected commits plus
written commits. Probe convergence with a surviving sibling outside the walk.

Keep required descendant rewrites, explicit replacements, renewals and removals
distinct. Compare raw bytes and roots before and after. In src/history/structure.rs
and src/git/trees.rs check range topology, side children, conflict refusal, tree
ordering, mode bits, gitlinks and final tree equality. A new branch requires its
own confirmation and leaves the checkout unchanged.

Use tests/desktop/history.test.cjs, tests/desktop/workspace.test.cjs, tests/desktop/history-window.cjs and tests/integration/desktop/{graph,edits,keys}.rs. Cross-check docs/history.md and docs/signing.md. Confirm previews do not write objects or refs, editor cancellation retains drafts when promised, and neither signing nor editing approvals survive a repository switch. In selective edits, ensure the signer is decoded from the profile bytes in the review digest. Swap the executable while keeping the same fingerprint and verify the alternate program never runs and no refs move.

### Setup, profile compatibility, and signer identity

**Authority:** README.md Configure a repository; AGENTS.md identity/native-path guarantees; src/profile.rs tests including legacy_profiles_retain_committer_matching.

**Trace** the profile form through desktop/renderer/signing.js, the main-process picker, src/engine.rs and src/signing.rs Selection::save/test/public_key. Follow src/gpg.rs, src/gpg/key.rs and src/ssh.rs through Profile::ready, signing and verification. The historical driver uses src/lib.rs configure. History reloads via Git::load_profile and Profile::decode; it does not repeat setup discovery. Both setup discovery and the loaded-profile runtime boundary check Windows GnuPG path compatibility before execution: an extended drive/UNC path is normalized only when its canonical target equals the ordinary path target; unsupported device or unrepresentable verbatim paths fail closed because Git forwarding can select a different executable. Profile serialization itself remains pure and native-path preserving.

Check identity counts and examples for each match field, including one commit matching both roles. Copy an identity and paste it into a draft without changing the key. Reject ambiguous or multiline input. Exclude clipped or lossy identities. Verify key filters and fingerprint comparisons leave the selected key alone until explicitly chosen. Restore a saved key and its source together and require a new signing test result before showing proof. Change methods, move an SSH key pair and refresh discovery. A matching fingerprint at a different path requires an explicit choice. Compare the saved profile before and after cancelling.

- In src/gpg/agent.rs, GnuPG makes the first signature. For a batch, check the signing subkey or primary against the keygrip and packet template before reusing the adjacent `gpg-connect-agent` helper. Unsupported setup or an inquiry can return signing to GnuPG. A signing refusal or lost active connection must fail. Check packet assembly in src/gpg/packet.rs against an independent verifier.
- Follow SshSigningSession into src/ssh/agent.rs over a Unix socket or Windows named pipe. Check that a file key uses the user's agent only when it lists the exact public blob. On Unix, a batch may otherwise load the pair with `ssh-add` into the private agent in src/ssh/agent/private.rs. Check its 0700 directory, that the process and directory are gone after success and failure, and that a different private file never signs. Every other case, including any setup failure, uses `ssh-keygen -Y sign`. An agent refusal must not prompt a retry through another signer.
- In src/git/verify.rs, trace the exact unsigned payload into the Ed25519, RSA and ECDSA modules under src/crypto/ for supported OpenPGP and SSH signatures. Only public verification inputs belong here. Check that an unsupported key, curve, digest or encoding returns no verdict and reaches GnuPG or OpenSSH, and that one unsupported subkey leaves its siblings usable. Check GnuPG key validity and subkey binding before accepting exported key bytes. For SSH check the pinned key, fingerprint and `git` namespace before invoking any fallback.

**Questions:** Are name and email matched exactly in author, committer, and either modes without mailmap or lossy conversion? Do new profiles use the worktree override or global default, initially author? Does v1 retain committer matching and v2 retain its explicit mode? Do missing, duplicate, unsupported, or malformed local profiles fail closed? Do native Unix bytes and Windows wide paths survive stored-profile reuse and serialization? Does explicit unusable GnuPG fail rather than silently select another program? Does key metadata validate an exact primary with usable secret signing material, including signing subkeys/offline primary, while rejecting revoked/expired/disabled/unusable keys? Inspect gpg/key.rs parse_listing/validate_listing consumers and signature verification independently; setup validation alone cannot establish apply success.

**Evidence:** src/engine.rs, src/profile.rs, src/gpg.rs, and src/gpg/key.rs unit tests; tests/integration/ configured_identity_field_controls_historical_matching, setup_is_repository_local_and_unconfigured_history_fails_closed, replaces_a_matching_commits_signature_from_another_certificate, corrupted_matching_signature_is_replaced_instead_of_treated_as_verified. Observe isolated config before/after setup, decoded profiles, exact signed commit selection, and verified primary fingerprint. offline_primary_signs_and_verifies_through_a_secret_subkey also covers a real secret subkey imported without its primary secret. GnuPG fixtures do not establish real hardware-token or interactive pinentry behavior; record those as gaps if in scope.

### Effective configuration (cross-check both preceding flows)

Trace these inputs to their consumers without dumping personal configuration or secrets. Check that `Git::signing_hints` reads effective display values together, respects the last value, and never supplies executable or file paths. Keep trusted user-level lookups separate.

| Input | Source and effective consumer | Investigation |
| --- | --- | --- |
| Folder selection | desktop/workspace.cjs open/request -> src/engine.rs -> src/git/repository.rs | The picker may resolve a subfolder. Move a nested checkout before confirmation and replace it with an identical clone. Check both repositories for profile, object and ref changes. |
| Review and sign | desktop/workspace.cjs preview/apply -> native confirmation -> history::run_checked | Cancel preserves the preview. Apply consumes it and checks branch, tip, profile, counts and all original ID/action pairs. Trace the bounded list through desktop/renderer/signing-review.js. Reject altered rows and ignore stale detail replies. Close and immediately reopen review. Confirm the selected commit loads and viewed marks stay with the same plan. Search from the original tip, including pages of matches outside the plan. Verify that canceled reads, ID copies and viewed marks cannot change the plan. Check warnings with a second test key and a verified descendant whose parent changes. |
| Uncertain publication | src/git/transaction.rs -> recovery file in app data -> Workspace.open/acknowledge -> engine outcome | Lose the acknowledgement after a real commit. Inspect branch and backup across navigation and restart. Confirm a partial record blocks another apply and that failed backup reads cannot appear empty. |
| Undo or redo | Workspace.reverse -> native confirmation -> history::reverse -> Git::publish_tip | Require the last confirmed in-memory result. Check repeated previews reuse the reader and still recheck the backup. Switch worktrees, change HEAD, alter the backup or dirty the checkout. Check the locked source ref, identical tree, fresh backup, matching receipt and clearing of reversal authority on reopen. |
| Match field / stored version | Signing profile -> Profile::encode/decode -> history/commit parse_metadata | Author default for new setup, committer for legacy v1, explicit mode for v2 OpenPGP and v3 SSH. Change an external profile while editing and verify stale saves fail before writing. |
| autopen.profile | profile.rs CONFIG_KEY; git.rs local store/load | Require exactly one local value. Explicit config queries clear GIT_CONFIG so an alternate file cannot conflict with local profile access or global program discovery. |
| GnuPG picker or saved program | gpg::discover explicit branch -> stored PathBuf | Explicit path is validated, then used for signing, public-key lookup and Git verification fallback; relative/native paths and platform encoding matter. |
| gpg.openpgp.program, gpg.program, PATH | Git::global_config_value uses included global config; gpg::discover tries candidates, PATH gpg/gpg2, then Git-for-Windows candidates | Check that automatic PATH discovery continues after an unusable same-name executable, while explicit bare-name selection honors the first executable. Inspect empty settings, deduplication and native path resolution. Re-running setup versus merely changing environment may have different effects. |
| GIT_AUTOPEN_GIT | desktop/workspace.cjs engineEnvironment -> Git::discover -> all Git subprocesses | The desktop requires an absolute executable override and diagnoses invalid values. The isolated regression driver can use git on PATH. Check prevent_recursion and native command paths. |
| GnuPG home and inherited Git environment | Command construction in git.rs/gpg.rs; tests/support/mod.rs TestContext::base_command | Trace GNUPGHOME, Git directory/worktree/object/config overrides and process inheritance. Fixture isolation does not imply production sanitization. Establish intended support before alleging a violation. |
| SSH keys and agents | src/ssh.rs, src/profile.rs and desktop/profile-transfer.cjs | Inspect Git preferences, public-only duplicates, native .pub paths, picked agent identities, client capability checks, stalled listings, stale pairs, empty sockets, imported fingerprints and test signatures. Use disposable keys exclusively. Discovery must never launch a repository-provided key command. Verify public copy and export exclusions. |
| Verification fallbacks | src/git/verify.rs, src/git.rs parse_signature_verification and src/ssh.rs verify_external | For unresolved OpenPGP signatures, check `git show` uses the configured GnuPG program and matches G or U with the primary fingerprint. An OpenPGP signature with a SHA-224 digest reaches this path. For a matching SSH key or encoding that the engine does not support, check direct `ssh-keygen -Y verify` with a pinned allowed-signers file and principal. A configured `gpg.ssh.revocationFile` adds one such check of the first valid signature per operation. Exercise revoked keys, missing files and KRLs, and check that an invalid signature never consumes that check. Reject malformed or foreign SSH envelopes without spawning a verifier. Check mixed histories and program overrides. |

Inspect unset, empty, invalid and conflicting inputs in isolated scenarios.
The Electron main process retains the selection and reviewed plan. Check
engineEnvironment reuse against PATH and GIT_AUTOPEN_GIT changes. Distinguish
the environment inherited when a worker starts from the repository state
checked on each request. Desktop writes use fresh processes.

### Desktop settings, restoration and updates

Trace the renderer settings and profile actions through desktop/preload.cjs,
desktop/main.cjs and desktop/controls.cjs. Use the settings and workspace Node
tests, and the isolated settings-window.cjs fixture via `npm run test:ui`.
Check that worktree overrides inherit changed defaults and reset never deletes
profiles, recent folders or pending records. Race saves from both channels and
check recovery after a writer exits. On Windows, overlap permission reads
with a save. A temporary reader should allow replacement after closing. A
lasting lock must leave the previous file intact and release the writer lock.
Check desktop/renderer/navigation.js, guide.js and backups.js against app.js. Trace Check repository through Workspace.checkRepository to Git::prepare_history_rewrite. Try an unfinished operation with a clean index and a moved branch tip. Check the six-entry status limit, staged and unstaged renames, escaped paths and retry. Verify that a successful check can invalidate a stale preview but never approve one. Search Actions with a custom shortcut, filter topics and compare two backups during an open review. Refresh after moving a pinned backup ref. Check the original plan and focus afterwards. Label, pin, reorder and remove recent folders. Give two folders the same label and verify selection still uses their exact paths. Try a failed save and check labels after eviction. Test latest and distinct backups with duplicate tips, date filters and a moved ref. Step across pages between dated tips and restore the original results. Verify the Overview source and copied view summary after a tip change. Verify the last-opened workspace follows actual opens, independent of pin order.
In tests/desktop/qol-workspace-window.cjs cancel typed and dropped folder opens
before any lookup. Compare the first six refusal entries with the separate
1,000-row report in desktop/renderer/tracked-files.js. Check clipping, raw
path escaping, a bare repository and an active merge. Select rows across filters, cancel a refresh, then refresh successfully. Hidden selections belong only to the old report. Closing the report or
F1 help must preserve the warning and keyboard focus. Search multiple help topics and return to an in-progress edit. Exercise
desktop/renderer/commit-comparison.js with two History commits and with
previous backup tips. Include tied dates, matching trees, messages differing
only in line endings and a canceled detail read. Check that the pin survives.

Reopen a moved, replaced or cleared repository. Check desktop/session.cjs
against missing or invalid zoom levels, disconnected displays, collapsed
navigation, resized inspectors and diff layouts. Reopen a filtered, paged
selection and pin with unchanged refs, then change a tag and repeat. Verify
that only the matching snapshot restores the selection. Switch between same-named folders, repeat with restoration disabled and check that selections stay with their worktrees. Check Go to from the
opening screen and with a custom binding. Confirm desktop/workspace.cjs
verifies the original binding without restoring approval. Trace draft snapshots from the
history editor through desktop/drafts.cjs and desktop/storage.cjs. In the
drafts-window.cjs fixture, interrupt a preview and crash the renderer. Compare
the recovered input, saved profile and refs. Move the tip before reopening,
try malformed exports and verify an unresolved copy survives a failed restore.
Check that only the active worktree's unreadable regular file can be revealed.
Restore access and recheck. Autosave stays blocked until explicit recovery or discard. In desktop/renderer/draft-preview.js inspect an obsolete draft, search overrides, verify unused paths and order, and switch between a structural operation and retained metadata. Check whole-field copy, part copy above the clipboard limit, unchanged draft data and absence of a restored review.
Find a match spanning two text parts, copy the field and compare the original.
Check recovery after a fetch moves the selection past its old page. Reword a
restored batch override with a multiline body. Confirm profile-only recovery
keeps the entire draft in a separate file. Close immediately after typing.
Test Keep draft, Cancel and Discard edits during a switch, including a failed
open. Deny a draft save and deletion. Check startup cleanup against unrelated
temporary files. Change the saved profile while typing. Test both conflict
choices. Lose a profile or branch write reply and verify Git before retrying.
Deny receipt cleanup after a confirmed rewrite and verify the backup and Undo
after inspection.
Check that an imported executable hint cannot select a process. Inspect the
serialized diagnostic log for raw input, paths and tool output. Check shortcut lookup and filtered copies without execution, explicit project overrides equal to global values and restoring a single setting. Traverse setting matches after a result changes. Match Latest failure and This launch to the copied entries. Follow a failed update to its diagnostic events and check for later success.

Swap two conflicting shortcuts, then race a move against another settings
writer. Check the bindings together after a restart. Remove an update offer
while searching its release notes and verify that text and selection stay put.
Switch release summaries and check the restored position. Close and immediately
reopen What’s New. Verify the first search starts at the first match and the
previous close event cannot reset the new search position. Compare the copied
support summary with the searched events, update activity and channel names.

Trace spelling choices from desktop/renderer/spelling.js through desktop/controls.cjs
to desktop/spellcheck.cjs. Check the system default, filtering, selection totals,
cancellation, failed downloads and retry with tests/desktop/spellcheck-window.cjs.
Turn checking off, change languages and restart. Confirm the choices survive
without activating dictionaries. On macOS, leave language selection to the OS.

Trace startup, six-hour and manual checks from preferences through
desktop/controls.cjs, desktop/updater.cjs and desktop/releases.cjs to the exact
installer named by scripts/release.cjs. Keep the welcome screen usable during
a delayed launch check. Wait for its result before testing a periodic check.
In desktop/renderer/settings.js exercise a completion event arriving before the original check or download reply. Match the final status and permissions against the main process and tests/desktop/qol-settings.test.cjs.
Count GitHub requests before consent, after both launch choices, during v1
preference migration and after a second window withdraws permission during a
request. Check that preferences-v3.json is seeded from preferences-v2.json
before falling back to preferences.json. Preserve both older files for the
builds that use them. Reset each format independently. Import preferences requesting both permissions and
exercise each choice independently. Check manual requests, muted notices,
postponement after canceling a recheck, and focus and text selection during
transfers and delayed commit reads. Test a lower Stable version when returning
from Nightly, stale responses, the desktop/release-info.cjs compatibility marker,
and a postponed installer changed on disk. A receipt never authorizes installation.
Trace Update and Restart through desktop/installation.cjs and src/update.rs.
Check that both packages, their compatibility, the original installation and
live drafts are checked before the app closes. Abort the helper handoff and
simulate an unready renderer. The previous build must remain recoverable.
A stale record cannot authorize work or block a normal launch indefinitely.
Check both the running and pending channel and both release summaries. Use fixture responses,
disposable data and substituted OS actions. Never launch a downloaded installer
or dispatch a release for an audit. Compare the README, History guide, and
docs/releasing.md with the behavior exercised.

### Process lifetime, resource cost, and operator evidence

**Anchors:** src/process.rs start_piped, bounded_line, capture_with_input, and check_status; src/git.rs command/capture/capture_config/capture_with_input, src/git/write.rs CommitWriter/IndexPack, src/crypto.rs git_object_id and zlib_stored, src/git/verify.rs SignatureVerifier, src/git/transaction.rs Transaction::exchange/Drop, src/git/batch.rs BatchCatFile::read_commit/Drop (OID/framing checks and termination before wait); src/gpg.rs sign_payload; src/history.rs run and HistoryResult::write_to; src/engine.rs main, serve and framed_request.

Trace desktop/main.cjs through nativeEngine and ReadWorker in desktop/workspace.cjs.
Separate `autopen-engine serve` workers handle detail reads, foreground reads
and previews, and the background `graph-snapshot` check. Check length-prefixed
requests and status responses, the 16 MiB limits and recovery after a malformed
request. Reuse a Session only after checking the canonical root, directory
identities and linked-worktree pointers. Count Git launches across equivalent
paths, including Windows short names. Reject a subdirectory after the initial
selection. Check that dispatch errors discard the batch reader,
writes retire all readers even on failure, and closing the repository releases
its files.

Follow window focus through history.js, the preload, main.cjs and
Git::graph_snapshot in src/git/browse.rs. Compare the digest to a real page
after changing a tag, branch, shallow boundary or linked worktree. Check Git
traces for an unwanted commit walk. With an unsaved edit or active review,
verify that only the notice changes. Simulate a delayed or failed read in
tests/desktop/window-controls-window.cjs. A write must proceed immediately
and a stale reply must have no effect. Check dismissal, app-created branches
and the branch and tip recheck at Apply.

Emulate forced colors in both schemes. Selection and keyboard focus must each
stay visible, and marked words need an opaque background. Hold a picker or
confirmation open past five seconds. Neither the taskbar nor the elapsed time
may count it. Drag commits to both ends of a list longer than its pane.

The Electron main process serializes foreground actions. Bounded detail reads, recovery saves and background updates can overlap them. Check that cancellation reaches the active read and its Git subprocesses or the active transfer, never a publication. Cancel a finder read and a refresh after apply, undo or branch creation. Compare the reported outcome with refs and backups. The engine owns Git, GnuPG and OpenSSH child processes. Trace failure messages through framed errors or stderr, the IPC result and the renderer.

Follow payload writes, stdin closure, stdout/stderr draining, child wait/kill paths, and batch framing (OID/type/size/content/separator). Assess early exit, broken pipe, malformed output, large commit payloads, and cancellation without inferring a demonstrated hang from a coding pattern alone. Preserve the parent-first walk and persistent reader; measure process counts, memory and runtime on synthetic histories before recommending optimizations. Planning tracks visited OIDs. Apply stores new OIDs by changed-entry index and reads those commits again. Measure a sparse rewrite as well as a rewrite affecting most of the history.

For GnuPG subprocess signing, sign_payload requires one SIG_CREATED record
confirming a detached binary signature plus ASCII armor. Test textmode and
line-ending changes. Multiple records from inherited local-user entries must
fail before writing that commit. Correlate original commit IDs with failures
during reconstruction, signing, embedding and writing. Distinguish agent
protocol errors from Git fallback status and primary fingerprint records.
One-shot engine errors use stderr and exit code 2. A served request can return
status 2 with an error payload and keep the worker alive. Check the next reply
for leaked output and keep raw diagnostics out of the desktop log.

Use captured stdout/stderr, exit status, raw objects, and ref snapshots together. Verify failures do not print success; printed old/new/backup values must match actual committed refs. Missing output alone does not show that no objects were written. Large-output/hang and pinentry cancellation scenarios require bounded isolated probes; if unavailable, record the unverified boundary. Redact sensitive material from diagnostics and reports.

### Tests, delivery, and guidance

**Anchors:** Cargo.toml (dependency-free, edition 2024, MSRV 1.85, unsafe forbidden, release settings), rust-toolchain.toml (currently 1.97.1), .github/workflows/ci.yml, .github/workflows/release.yml, tests/integration/ scenarios and tests/support/mod.rs TestContext/key/temp cleanup helpers.

CI checks Rust on Windows and Ubuntu plus Ubuntu MSRV. Desktop CI packages on Windows, Linux and macOS and runs real window scenarios on Windows and Linux. Release reuses CI before packaging. Trace .github/workflows/release.yml through scripts/release.cjs and scripts/package.cjs. Check tag and lockfile agreement, scheduled deduplication, manual main-only nightlies, native engine and update helper bytes, renderer scripts and styles, and ASAR channel metadata. Verify the seven installer links and filenames, SHA256SUMS, provenance and latest/prerelease flags against docs/releasing.md. Check that a failed installer helper makes `npm run dist` exit with an error even after builder cleanup. Check that Windows uses the native multi-size build/icon.ico without converting the PNG during packaging. Check OS signing separately. Use `npm run format:check`, `npm test`, `npm run test:ui` with a display and `npm run dist` on the platform under review. On Linux, run `bash scripts/verify-linux-installers.sh` to check runtime dependencies, conflicting RPM build ID links and the DEB and RPM update markers. Manual release dispatch publishes a real nightly and is outside audit scope.

Check the shared Linux installation path for spaces that break the fallback sandbox. Check RPM directory ownership and build/rpm-after-remove.tpl against a same-path reinstall and downgrade, legacy path changes and final removal. Verify launcher targets and preservation of unrelated files. Inspect build/installer.nsh against the pinned NSIS templates. Ensure setup waits for the running app, uninstallation removes the cached installer and shortcuts, and only confirmed app records can be deleted. Include silent removal, upgrade, directory junctions and legacy side-by-side installations. Use disposable environments for authorized package tests.

Verify fixture subprocess environments isolate Git config, keyrings, repository overrides, and identities, and inspect cleanup on Windows/Unix. `tests/support/mod.rs` asserts an isolated `GNUPGHOME` before invoking GnuPG, tracks extra GnuPG homes for `gpgconf --kill all` on drop, and clears Windows read-only attributes during temporary directory removal. Real test keys are temporary. Never substitute personal keys to overcome a failed fixture, and keep cross-OS container `node_modules/` and `target/` directories separate from the host checkout. In tests/desktop/window-fixture.cjs native picker, clipboard and dialog responses are substituted. Exercise scrolled progress, keyboard focus after preview and errors, long paths and backup refs, and failed reads at minimum window size. If AUTOPEN_TEST_SCREENSHOT is set, check the requested PNG contains the painted initial view. Check assertions behind claims about topology, bytes, rollback, SHA-256, and subkeys. An uncovered scenario is a coverage gap unless a concrete defect is established.

Compare README.md setup, preview/apply, safety, recovery and install claims against the renderer’s History guide and private engine operations, effective configuration above, and workflows. Check root/nested AGENTS.md and this skill for stale paths, commands or altered guarantees. In particular, distinguish atomically creating backup plus branch update from descriptions implying separate writes, and distinguish metadata inspection from private-key access. Cite both claim and implementation when they disagree; intended policy may require a code correction rather than rewriting the docs.

## Verification routes

All commands run from the resolved repository root. The following were identified from CI/AGENTS.md and test targets during skill creation; application checks were not executed as part of authoring.

| Scope | Command | Prerequisites/provenance |
| --- | --- | --- |
| Unit behavior | cargo test --lib -- --test-threads=1 | Cargo.toml library and inline test modules; pinned Rust. Narrow with a confirmed test/module name when useful. |
| Complete linear flow | cargo test --test integration preview_apply_and_second_run_cover_complete_linear_history -- --test-threads=1 | tests/integration/; Git and usable GnuPG with disposable key generation. |
| Failure rollback | cargo test --test integration signing_and_ref_transaction_failures_never_move_the_branch -- --test-threads=1 | Same isolated fixture prerequisites; checks key failure and held ref lock. Race/cancellation are separate evidence requirements. |
| Selected writes and graph | cargo test --locked --test integration desktop:: -- --test-threads=1 | TestContext isolates Git, OpenPGP and OpenSSH. Run npm test and npm run test:ui for the app. |
| Full tests | cargo test --all-targets -- --test-threads=1 | .github/workflows/ci.yml; Git, GnuPG, OpenSSH and pinned Rust; run serially. |
| Format | cargo fmt --all -- --check | CI; rustfmt. |
| Lint | cargo clippy --all-targets --all-features -- -D warnings | CI; clippy. |
| Release build | cargo build --release | CI; pinned toolchain. |
| MSRV | cargo +1.85.0 test --all-targets -- --test-threads=1 | CI msrv job on Ubuntu; installed 1.85.0 plus Git/GnuPG. Other-host execution does not replace Ubuntu coverage. |

Inspect CI's --locked variants and desktop installer build when delivery is in scope. Record installation, network and toolchain prerequisites before running additional checks. Do not install dependencies or publish to make a report look complete. Missing compilers, Git/GnuPG, target platforms, remote CI results, hardware keys, and untested race/cancellation scenarios stay explicit gaps. Documentation-only skill maintenance uses frontmatter, reference, command and diff review per AGENTS.md.

## Regression boundaries

Use the modules under `tests/integration/` through the single `integration` harness. A unique substring selects a scenario. With `--exact`, include its module. Keep all subprocesses, config files and key material inside the fixture.

| Boundary | Checks to inspect |
| --- | --- |
| Commit bytes | Use strict Git validation and compare reconstructed bytes. Cover empty historical names and emails in all match modes, an absent message separator, non-UTF-8 messages, folded or valueless unknown headers, mixed-case merge parents and merge tags. Distinguish recognized signature headers from all other `gpgsig` prefixes. Check idempotency after reparenting. |
| Plan and reconstruction memory | Compare preview RSS separately from Git child memory and signing time. Branch signing retains header metadata per batch. Measure full verification bodies separately, including a single message over the 4 MiB grouping threshold. Check that preview discards completed batches and apply retains parent ranges only for changed commits. Inspect fallible reservations, folded signature width and whether the message moves when headers change size. Allocators can have transient peaks. |
| Reader | Exercise repeated batches, pending reads, a mismatched OID, `usize::MAX` size, a 2 MiB valid body, interrupted input, and a short later response after complete headers. Repeat with the body retained, drained and just above its limit. Bound the protocol header and require the final object separator before reusing a reader. For single previews with over 1 MiB unread, check retirement and restart. Reap a child blocked writing on failure. |
| Writer | Check SHA-1 and SHA-256 pack counts, object IDs and trailer checksums. Compare pure Rust object IDs and Git::digest with Git. Verify TreeBuilder merges changes into raw trees in Git's order, stages them in memory and apply streams them before commits into one `git index-pack --stdin --keep` pack. Repack before publication and run `git fsck --strict`. Check that cleanup preserves a competing writer’s marker. Check inline verification before completion and deferred checks after installation. Compare a shorter descendant byte-for-byte. Exercise the writer-fault fixture with inherited `GIT_FLUSH=0`, oversized pipes, malformed or trailing output, a wrong checksum and a late failure. Check refs, cleanup, retry and long Windows temporary roots. |
| Agent sessions | Use tests/integration/signing.rs and tests/integration/desktop/keys.rs to count first and subsequent signing calls, exercise offline-primary subkeys, Ed25519, RSA and ECDSA, and distinguish fallback from refusal. Check SSH agent reuse, file keys, private agent cleanup, single passphrase prompts, stalled agents, malformed replies and disconnects. |
| Verifier | Check the public vectors in src/crypto/vectors.txt and the GnuPG and OpenSSH signatures in src/gpg/vectors.txt and src/ssh/vectors.txt. Cover changed payloads, wrong keys and optional OpenPGP armor checksums. Verify a SHA-224 signature goes directly to Git without a public key export, and that apply does not load the key again after planning. Try signing an unsigned commit merged with its already signed twin. Count Git and OpenSSH fallback calls in tests/integration/signing.rs and tests/integration/desktop/edits.rs. Check that parallel verification launches at most one OpenSSH capability probe. For external checks, use serial groups of 0–3 and groups of 4+ capped by available parallelism and 16 workers. In-process checks add one worker per 16 commits under the same caps. Exercise deduplication and original positions, missing/extra/reordered records, malformed later results, empty input and signed descendants on either side of batch indices 127/128. Check all workers finish after failure. Exercise UTF-16 and UTF-16LE log settings and a 312-character Windows temporary root. Writer and verifier must preserve stored `core.longpaths`. |
| Read workers | Exercise tests/desktop/workspace.test.cjs and tests/integration/desktop/graph.rs. Count child launches on repeated detail reads. Cancel a queued or active read and confirm the active worker exits before reporting cancellation. Check that its descendants also exit. Exceed a frame limit, retarget a linked worktree, switch folders and write. Send a branch request directly to `serve` and verify that only a fresh process can create it. Check worker restart, binding and reader cleanup. |
| Selective walk | In tests/integration/desktop/edits.rs check an unsigned tip over signed ancestors, merge parent order, sibling collapse, structural side children and out-of-branch selections. Check a single tip edit skips reverse traversal and reuses the object reader. Compare inspected IDs and outcomes for bounded and full walks. |
| Repository state | Test bare and linked worktrees, native paths containing newlines or Unicode, commit-ID filenames, untracked submodule files, tracked submodule changes with `ignore=all`, replacement refs, grafts and unfinished operations. Snapshot all objects, including unreachable ones, before and after preview. The promisor test explicitly fetches only after verifying absence. Its Windows fixture clears its own object's read-only bit before removal. |
| Publication | Switch HEAD immediately before the transaction, reject a prepared hook, and exercise normal hook stdout. Before the commit request, verify no tool ref movement or leftover locks and retry. Suppress the acknowledgement of a *real* successful commit to test uncertainty, branch, backup and tips. Test exact LF/CRLF acknowledgement framing, size bounds, malformed input and EOF. |
| Discovery and config | Reject later fallback queries after a usable preferred program. Exercise automatic fallback past an unusable executable, explicit failure with the previous profile intact, native Windows verbatim/device paths and isolated global includes. Test local profile writes and loads under a conflicting `GIT_CONFIG`. |
| Output | For closed pipes, inspect the saved profile or actual refs and confirm exit code 2. A completed rewrite retains new tip and backup together. Check both pre-publication and confirmed-publication diagnostics and best-effort stderr. |
| Isolation | Child-process scenarios exercise alternate templates with a rejecting hook, default hash/ref formats, and inherited graft/shallow paths. Check the external files as well as the child result. Bound cancellation or hung-process probes and record unavailable real hardware or pinentry coverage. |

For example, follow a failed apply from the desktop apply handler through profile loading, signing, verification, final checks and `update_branch_with_backup`. In `signing_and_ref_transaction_failures_never_move_the_branch`, examine the unavailable-key and held-lock cases. Correlate exit code, stderr, original HEAD, backup absence and any unreachable objects. A missing acknowledgement has a different acceptance check, covered by `lost_commit_acknowledgement_reports_uncertain_outcome`.

Run audit-helper path framing and storage traversal tests with `python -B -m unittest discover -s .agents/skills/audit-git-autopen/scripts`. Exercise the native Unix byte/special-file and Windows junction cases on their respective platforms. Use a fresh Cargo target directory when dep-info points into an old packaged copy. Verify that the executed binary was built from the working source.
