# Git Autopen

[![CI](https://github.com/AlexisSliwak/git-autopen/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/AlexisSliwak/git-autopen/actions/workflows/ci.yml)
[Download stable](https://github.com/AlexisSliwak/git-autopen/releases/latest) · [Nightly builds](https://github.com/AlexisSliwak/git-autopen/releases) · [Release guide](docs/releasing.md)

Git Autopen is a local desktop editor for Git history. Follow a change through branches and merges, compare snapshots, correct a message or identity, reorganize a series of commits, or sign with OpenPGP or SSH. Review the affected commits before moving a branch. Every successful rewrite saves the original tip.

![Git Autopen showing branches and tags beside the commit graph and the selected commit’s details](docs/history.png)

New to the history editor? [Follow a change through a repository](docs/history.md#find-a-change) or [find and test a signing key](docs/signing.md).

## Install

Install Git 2.45 or newer on the machine running Git Autopen. Browsing a repository and editing unsigned history require no signing key. To sign, install GnuPG with a usable secret signing key or a modern OpenSSH client with SSH signature support. You can use a signing subkey with an offline GPG primary or a key held by an SSH agent. See [key setup and troubleshooting](docs/signing.md).

Choose your installer from the [latest stable release](https://github.com/AlexisSliwak/git-autopen/releases/latest). GitHub also lists source code archives for developers. You can install the app without extracting an archive. Finish any pending recovery in the installation that created it before switching builds.

| Platform | Installer |
| --- | --- |
| Windows x64 | Run `win-x64.exe`. |
| macOS | Open `mac-arm64.pkg` for Apple silicon or `mac-x64.pkg` for Intel. Follow the Installer prompts. |
| Debian or Ubuntu | Open `linux-amd64.deb` for x64 or `linux-arm64.deb` for ARM64 with your package installer. |
| Fedora or another compatible RPM distribution | Open `linux-x86_64.rpm` for x64 or `linux-aarch64.rpm` for ARM64 with your package installer. |

The table shows the end of each filename. If you use [0.4.0](docs/releases/v0.4.0.md) or an earlier build, install [0.5.0](docs/releases/v0.5.0.md) once from Releases. Older builds use different download formats or recovery records. Finish pending rewrites in the original app first. The old separate **Git Autopen Nightly** installation keeps its own drafts and session. Export any drafts you need before removing it.

Each release includes `SHA256SUMS` and [GitHub build provenance](docs/releasing.md#verify-a-download). Windows may warn about an unknown publisher. macOS may block an app without Developer ID signing and notarization. Check the release notes and verify your download before opening it. You can also [run a checkout](#build-and-test).

### Update or switch channels

Open **Settings → Updates** to see the running version, channel and **What’s New**. New installations target **Stable**. **Nightly** offers dated prereleases from `main`. Try new editing features in a disposable clone first. The selected channel takes effect when you update. Both channels use the same installation, shortcuts, preferences and workspace data. Switching back to Stable can install a lower version.

At first launch, choose **Manual checks only** or allow Git Autopen to check GitHub at startup and every six hours while open. If an older build enabled checks by default, the app asks for consent once. An earlier opt-out stays in effect. The new format copies your previous settings once. Version 0.4.0 keeps its own settings, so review automatic checks in that version separately. **Check for updates** works on demand. Signing works offline.

**Check automatically**, **Download automatically** and **Update notifications** have separate switches. Background installer downloads require both automatic checks and download permission. Turn either off to stop an automatic transfer. **Paused** marks a dependent preference that cannot take effect while automatic checks are off. **View update** opens the release summary and installer controls. You can dismiss the banner for that version in the current window.

In **What’s New**, switch between running and offered versions. Use `Ctrl+F` (`⌘F` on macOS) to search and `F3` or `Shift+F3` to step through matches. Switching back to unchanged notes restores your place until you close **What’s New**. A background check leaves the notes you’re reading in place. If the release cannot confirm compatibility with your settings and recovery data, keep your current build and check again later. Choose **Download and verify** for a manual download. Git Autopen checks the native installer’s size and SHA-256 against GitHub. **Later** leaves it in Downloads. After reopening, check again to verify and reuse it. Older installers stay in Downloads until you remove them.

Finish your edits and resolve any pending rewrite, then choose **Update and Restart**. Git Autopen checks the installed copy, downloads the exact running version from GitHub for recovery and verifies both packages. You can cancel before the app closes. If either release is unavailable or incompatible, keep your current build and try again later. **Show in folder** locates the verified download without interrupting edits.

The app restarts at the same location. On Linux, keep `pkexec` and a desktop authorization agent available. Linux and macOS may ask for permission to install or restore the package. If startup fails, Git Autopen tries to restore the previous version. After an interruption, check the running version in **Settings → Updates** before retrying. If neither version can open, use the matching installer from [Releases](https://github.com/AlexisSliwak/git-autopen/releases) to repair the installation. Keep your app data for recovery.

### Uninstall

Use **Installed apps** on Windows, move Git Autopen from Applications to the Trash on macOS, or remove `git-autopen-desktop` with your Linux package manager. Local data stays by default. The interactive Windows uninstaller can also remove recent folders, session state, diagnostics, download and update records, drafts and pending rewrite records. Review any interrupted rewrite first. Deletion requires a second confirmation. Preferences, repositories, keys, downloaded installers and older separate installations stay in place.

## Explore a repository

Select **Open repository** on the [opening screen](docs/workspace.png) and choose a trusted local folder. You can also drop one folder into the window or choose **Open by path** with `Ctrl+L` (`⌘L` on macOS). Confirm the full path before Git Autopen inspects it. A subfolder opens its containing worktree. Git may honor repository configuration and hooks. Press `Ctrl+Shift+O` (`⌘⇧O` on macOS) or select the repository name in the top bar to switch folders, manage the recent list or choose **Close repository**. On the opening screen, press `Ctrl+F` (`⌘F`) to filter recent folders by name, label or path when at least two are listed. Use ↑, ↓ and Enter to open one. Pin up to seven folders to keep them at the top. With two or more pins, choose a position beside a folder to move it without changing which repository counts as previous. Closing a repository returns to the opening screen without quitting the app.

To distinguish similarly named folders, select the pencil beside a recent folder or focus its row and press `F2`. Enter a label of up to 64 characters. The label is local to this installation. Git Autopen still shows and opens the original path. Save a blank label to restore the folder name. The window title shows that label and the checked-out branch, or **Detached HEAD**. Choose **Show in folder** beside the path in Overview or from Actions to locate the repository in your file manager.

Press `F1` on a workspace page for help with the current task. Search for a task or shortcut in quick help. Use `F3` and `Shift+F3` to move between matching topics. Escape clears the search, then returns to your work. Press `F5` to use the current view’s refresh control, including its confirmation prompt. Right-click to edit text or copy a selection. Commit rows have their own menu.

**History** opens on the current branch. Use **Browse refs** in the sidebar or the source menu above the graph to explore branches, remote-tracking refs, tags, a stash or a backup without changing your checkout. Compare a ref with the focused commit from the sidebar. The source menu stays available when the sidebar collapses. **Overview → Last history view** lets you return to the focused commit or copy the view’s IDs, subject and counts.

- Click a commit to inspect its parents, children, message, author, committer, dates and signature. Drag the divider to resize the inspector or double-click it to reset. Choose **Changes** for a unified or split diff, or **Files** to inspect a snapshot and trace lines with **Blame**.
- Open **Filters** to narrow loaded commits by author, committer or date. Click the filter beside a person in **Details** to find more of their commits. Use **Dates…** for the focused day, the selected commits’ date range or a recent period. In the graph, press `←` for a parent, `→` for a loaded child, `H` for HEAD or `Shift+D` to compare with HEAD.
- **Load more** adds up to 240 commits. **Load 2,400**, also in **Actions**, reads up to ten pages at once. If you cancel or a page fails to load, your list, selection and scroll position stay in place.
- When you return to the window, History checks the branch, tip and refs. Choose **Refresh** to see outside changes or **Dismiss** to keep your view. An open edit or review stays intact. Git Autopen still rechecks the branch and tip before applying changes.
- **Find older matches** checks up to ten more pages for a match. **Show context** shows neighboring rows. Use `F3` or `Shift+F3` to move between matches. **Select matches** and **Deselect matches** leave your other selections alone. Refresh keeps your place and selections when the snapshot and loaded commits still match.
- Choose **Code changes** to find when a piece of text was added or removed. **With renames** follows a single file back through detected renames. Use **Show in history** to see a Git search result among its neighbors, then **Back** to return.
- Click **Actions** or press `Ctrl+K` (`⌘K` on macOS). Search for a task such as copying the branch name, comparing commits or resuming a draft. Filter by category. The list follows what you have open. Search the **History guide** for a shortcut or open a workspace page directly from a topic.
- Open **Go to** from any page with `Ctrl+P` (`⌘P` on macOS) to find a recent folder, page or setting. In a repository you can also find commits, refs, reflog entries and stashes. Use **Create branch** on an old commit to keep it under a new name.
- In **Changes**, filter by change type, sort by lines changed or copy the matching paths. **Copy all** copies the available comparison text, including hidden files. Clipping, binary files and text encodings can make the copy incomplete. Press `J` or `K` in the patch to switch files. Mark reviewed files with `V`. Use `N` and `Shift+N` to skip them or choose **Hide viewed**. Search all lines, changed lines, additions or deletions in one patch or across files. Click an old or new line number to copy its location. Shift-click to open that line in **Files** or use **Open…** to inspect the file before or after the change.
- Use **Go to → Files** to open an exact path, paste a location such as `src/main.rs:38-45` or revisit a file in this dialog. Search the preview by word or case. In **Blame**, search the current page by author, subject or original ID.
- Use the checkboxes, Shift-click for a range or choose **Select… → Paste commit IDs…** to add loaded commits from a list of IDs or copied summaries. Click the selection count to inspect hidden selections. With the graph focused, `Ctrl+Z` undoes the last selection change and `Ctrl+Shift+Z` redoes it. With two commits selected, **Compare** shows file changes and divergence. **Compare commit details** puts both messages, identities and dates side by side. **Select…** can follow only the first parents, or all paths connecting the endpoints.
- Right-click a row to edit it separately, extend a selection or **Pin for comparison**. Keep the pin while switching branches or searching. Back and Forward return to earlier views and recheck Git before restoring a selection.
- With a saved key, use **Select…** to verify visible or selected signatures. **Verified** and **Needs review** filter checked commits by their local results.
- Choose **Edit commit** or **Edit selection**. **Edit subjects** lets you reword several first lines while keeping the message bodies. Review message, identity, date and signature changes together. For a consecutive unsigned series, you can squash, fix up, reorder independent changes or remove empty commits.
- Message fields grow as you type. **Restore original** restores one commit’s message and supports Undo. In author, committer and trailer fields, type to narrow the suggestions from loaded history and your saved profile. Choose a person to fill both identity fields or add a `Co-authored-by` trailer.
- In **Reorder commits**, drag a numbered handle, choose a position or press `Alt+↑` or `Alt+↓` on a row button. Escape cancels a drag. Undo reverses one drop.
- **Split by file** divides one commit into two. Click the diff icon beside a file to inspect its changes. **Find in file** searches across pages when you press Enter. Use `J` and `K` to browse matching files and `1` or `2` to place the current file in either commit. You can inspect the patches again in the read-only review.

See [the history guide](docs/history.md) for search, keyboard navigation, per-commit overrides, structural limits and recovery.

## Configure a repository

1. Open **Signing profile**. Git Autopen looks for local keys automatically. **Fill identity from…** offers Git’s configured identity, names and emails in the loaded graph, and available OpenPGP user IDs. Filter by source or use **Paste identity…** to preview an exact `Name <email>` pair. **Compare similar identities** can reveal variants even if some commits match. **Search keys** filters both methods by source or availability. **Find by fingerprint** works before choosing a key. **Compare fingerprint** highlights differences. Use **Show key details** and compare the full fingerprint with a trusted copy before choosing a key.
2. Choose **Author**, **Committer**, or **Author or committer**. Both name and email must match the same field exactly. Use **Inspect matches** to compare counts and examples for all three rules in the loaded graph. **Use this rule** changes your draft. A commit matching both roles counts once under **Either**. New profiles default to Author unless you change the setting. An empty name or email cannot match. Use **Trim extra whitespace** to remove spaces around the name and email.
3. Review the suggested key and fingerprint. **Find local keys** refreshes GnuPG, the SSH agent and local public keys. Choose **Browse** for another GnuPG executable or **Choose .pub…** for an SSH public key backed by an agent or local pair. **OpenSSH and agent status** shows which signing client the app found. **Test signing** signs and verifies a fixed local message without changing the repository.
4. **Review identity edits** compares a new profile with its starting identity. For an existing profile, open **Review profile edits** to compare and restore individual values. Restoring a saved key also restores its local source. Test the signer again after changes, then choose **Save signing profile**. The app validates the selection and stores one `autopen.profile` in local Git configuration. Linked worktrees and both channels share that profile. Global settings and signing for future commits stay unchanged. If the saved profile changes, compare it with your draft. Choose **Keep my edits** to continue editing or **Reload profile** to use the saved values. Check the local signer again before saving.

**Copy public key** puts the public OpenPGP block or SSH public line on your clipboard for registration with your Git host. **Export saved profile** saves the identity, fingerprint and match rule to JSON. OpenPGP exports include a native program hint. SSH exports omit key material and paths. **Import profile** opens a draft to review against a trusted local signer. Store exports privately.

The app reads v1 profiles with their original committer rule, v2 OpenPGP profiles and v3 SSH profiles. Earlier builds may not understand v3. Export the existing profile before switching formats if you need to go back.

If you set `GIT_AUTOPEN_GIT`, use the absolute path to the Git executable. Unset it to restore automatic discovery.

## Customize your workspace

The workspace follows your system’s light, dark or high contrast appearance. Open **Settings** from the opening screen or sidebar, or press `Ctrl+,` (`⌘,` on macOS). Search by task, setting or shortcut. Press Enter to focus a match, then `F3` or `Shift+F3` to move through the results. **Back to results** or `Alt+Left` returns to the same search. **Customized** lists changed global settings, shortcuts and all explicit overrides for this worktree, including overrides equal to the global value. Search for `customized project` or `customized global` to narrow that list.

- Set **General → Zoom** from 80% to 150%, or use **Zoom in**, **Zoom out** and **Reset zoom** in Actions. Press `Ctrl++` or `Ctrl+=` to zoom in, `Ctrl+-` to zoom out and `Ctrl+0` for 100%. Use ⌘ on macOS. Zoom stays with the window layout, outside exported preferences.
- **General** sets spacing, the time zone for commits and backups, and the match field for new profiles. **Project overrides** apply to the open worktree. Restore one global selector to its default or choose **Use global** to clear one worktree override. Changing a default leaves saved signing profiles alone.
- **Reopen last workspace** checks the worktree and Git directories before reopening a trusted folder. A matching history snapshot restores up to ten pages of [graph context](docs/history.md#find-a-change), including the search, selection and comparison pin. A larger graph can restore the first 2,400 commits if your focus, selection and scroll position fit there. While the window stays open, **Actions → Previous repository** returns to the last folder. With reopening enabled, the app can also restore recent folders’ graph views as you switch. A moved or replaced folder needs a fresh selection. The window, sidebar, inspector width and diff layout are remembered separately.
- Remove the current folder from the recent list to prevent automatic reopening. **History guide → Clear recent list** removes all remembered paths (up to eight), labels and pins. Both actions leave the open repository and drafts intact.
- When leaving a repository with unfinished work, choose **Keep draft** to save the latest profile and history edits locally. **Overview** and the **History guide** show the draft status and let you resume, export or import edits. Keep these JSON files private. After a crash, reopen the same worktree in Git Autopen. **View draft** lets you read or copy saved text even if the branch moved. **View current draft** inspects unsaved edits. Both views let you search individual overrides. **Find in this entry** searches the current entry, including long fields and profile details. **View inactive edits** shows retained metadata excluded from a structural operation. The viewer also identifies inactive split, squash and reorder settings. Choose **Recover draft** to resume editing. Recovery checks the branch, tip and selected commits and requires a fresh review. If the branch moved, you can save a copy of the draft and recover just the signing profile. See [Recover unfinished edits](docs/history.md#recover-unfinished-edits).
- If the local draft is unreadable, choose **Show in folder** and keep a private copy. Restore access and choose **Check again**. A valid copy still needs **Recover draft** and a fresh review.
- **Editor → Spell checking** is on by default. On Windows and Linux, Git Autopen uses your system language at launch, or US English if it has no matching dictionary. Select **Choose languages…** to search, compare dictionary sizes and check several languages at once. **Save languages** keeps that list even if your system language changes. **Use system language** restores the default. On macOS, choose languages in **System Settings → Keyboard**.
- Spell checking runs locally. Windows and Linux download missing dictionaries automatically from Google while checking is on. The sizes shown cover the full dictionaries. Installed languages may need no download. If a download fails, reconnect and select **Retry download**. Turning checking off keeps your choices and cached files.
- In **Shortcuts**, use **Find by key** and press a shortcut to locate its command without running it or changing the binding. Filter by **Customized**, **Unassigned** or **Replaces built-in**. Copy the shown shortcuts for a personal reference. Use ↑, ↓, Home and End to move between commands. If two commands conflict, inspect the assigned command, swap shortcuts or move the key and leave the other command unassigned. Press Backspace to remove a binding or Escape to cancel. Use **Clear** or **Restore** on one command, or **Restore shortcuts** to reset all bindings. A custom binding takes precedence over the built-in shortcut. Signing always requires an explicit review.
- **Manage preferences** exports or imports a JSON backup of shared settings, including spelling choices, shortcuts and worktree overrides. Import asks for separate permission before turning on automatic update checks or installer downloads. If another copy changes preferences while you edit, reopen Settings and review the latest values before retrying. **Restore defaults** keeps signing profiles, recent folders, recovery records and Git history intact.
- **Support** opens a bug report or feature request in your browser. Search the local diagnostic log by time, action or outcome. From **Updates**, choose **View update activity** to inspect related events. **Latest failure** shows failures for the most recent failed action. Use **This launch** to focus on the current session. Failed update operations link to the relevant log entries. **Show all outcomes** includes retries. The log holds the last 80 event times, actions and outcomes. **Copy support summary** includes the app version, channels and visible log entries. No paths, identities, keys, Git output or error text are logged. Nothing is attached to a report automatically.

## Preview and apply

Use **Overview → Check repository** to check the current branch, tracked changes and unfinished Git operations before you edit. The check needs no signing profile. It reports the first blocker and never approves a rewrite. For tracked changes it shows up to six entries. Open **Tracked changes** to filter the first 1,000 by status or path. Select rows across pages and filters, then **Copy selected**. Refreshing successfully starts a new selection. Long names are shortened and unusual bytes are escaped. **Copy error** copies the message, which can include private paths. Review it before sharing. After resolving the problem, choose **Check again**.

In **Manage group**, find commits by original or edited subject, author or committer. Edit the shown subjects, skip or rejoin the shown rows. You can undo a reset of an individual override and undo or redo changes to the split or reorder list.

Choose **Review changes** in the editor or press `Ctrl+Enter` (`⌘Enter` on macOS). Press Escape while **Cancel** is available to stop a slow read or preview and keep editing. Canceling a refresh after a rewrite leaves the completed rewrite and its backup in place.

After two seconds, the taskbar or Dock can show activity. Elapsed time appears after five seconds. If a preview, signing run or rewrite takes over ten seconds and finishes in the background, the app icon can flash until you return. Hover over a temporary notice to pause its timer, or click to close it.

Under **Affected commits**, search **Before only** or **After only** to check which values will change. From a review card, use `J` and `K` to move between commits, `V` to mark one viewed and `N` or `Shift+N` to skip viewed commits. Click a short ID to copy the full original ID. **Copy matching IDs** includes all matching pages of listed commits. **Hide viewed** and other filters leave the full plan in effect.

Filter for **Individual overrides** or skipped commits whose parents changed. Choose **Edit** on a selected commit to adjust it and preview again. Check the branch, tip, additional descendants, signature counts and new commit count under **Branch impact**. **Back to edit** returns to your draft and requires a fresh preview. **Apply edits…** opens the native confirmation. Let a confirmed rewrite finish.

![Read-only review comparing the original and proposed commit messages beside the branch impact, signing key and backup details](docs/review.png)

For branch-wide signing, save or discard profile edits and close the selective editor first. Choose **Preview history signing** in History or **Preview history** in Overview. Check the repository, branch, tip, identity, fingerprint and counts. Both previews write no Git objects or refs. Fetch missing objects explicitly in Git.

Choose **Inspect commits** to [review original IDs by signing action](docs/signing.md#review-a-branch-before-signing). **Inspect replacements** goes straight to signatures at risk. Search by original ID, message, author or committer. Mark inspected commits **Viewed**, jump to the next unviewed entry or copy the matching IDs. The list shows up to 10,000 IDs per action. Counts cover the complete plan. **A signature that does not verify with the selected key may be valid under a different key.** Cancel if you want to keep it. Unchanged verified commits keep their IDs.

**Review and sign** opens a confirmation for the selected repository and key. Applying checks the worktree and Git directories, recomputes the plan, and compares the branch, tip, profile, counts and every planned signing action with the preview. If they change, open the repository again and review a fresh preview. The engine verifies each new signature, repeats the safety checks, locks HEAD and the current branch, and creates the backup in the same transaction that moves the branch. Apply needs writable app data and a system temporary directory.

Keep the app open and check for a GnuPG, SSH agent or hardware prompt. Changing a commit changes its ID and the IDs of affected descendants. Signing by itself preserves trees, messages, identities, timestamps, parent order and unrelated headers. A new signature establishes possession of the key today. Coordinate with collaborators before rewriting a shared branch. Publishing remains a separate Git operation.

## Safety rules

The following conditions stop a rewrite.

- The current branch has tracked worktree or index changes.
- `HEAD` is detached.
- A merge, cherry-pick, revert, rebase, `am`, sequenced operation, or bisect is in progress, even if the worktree is clean.
- The repository is shallow.
- Replacement objects or legacy grafts are active.
- A commit inspected during planning has an unsupported header beginning with `gpgsig`.
- An affected nonmatching descendant already has a commit signature.
- Changing a tagged parent would invalidate an embedded signed merge tag.
- Signing or editing would accidentally collapse distinct commits on different paths through a merge.

A merge tag is preserved unchanged when only its other parents change. Selective editing refuses to invalidate a signature unless it can renew it with the matching profile or you explicitly request replacement on a matching commit. Removing a signature requires a matching identity and successful verification with the saved key. Structural operations require an unsigned range with no merges or dependent side children inside it. The final file tree must stay identical.

An unmatched signed descendant cannot be recreated without invalidating its
existing signature, so the tool fails instead of silently removing or replacing
someone else's signature.

Untracked files are ignored, including inside submodules, because the final tree
is unchanged. Tracked submodule changes and changed submodule commits still block
the rewrite, even when Git configuration normally hides them. Filenames that
coincide with commit IDs do not affect history reads or signature verification.

## Scope and recovery

Use **Backups → Undo rewrite…** to reverse the last confirmed rewrite while the same repository stays open. Review both tips and confirm. **Redo rewrite…** can take you back to the edited history. Both actions reuse the exact commits and signatures, require the same branch, expected tip, intact backup and matching file tree, and create a fresh backup. Reopening a folder clears this shortcut. The backups remain.

A successful apply shows the new tip and confirms the backup. **Backups** reads the repository's actual refs, including backups from older releases. Filter by branch, ref, commit ID or date. Use **Latest per branch** to see the newest dated match on each branch or **Distinct tips** to hide repeated saves of the same tip on a branch. **Show backup**, **Show source** and **Show pin** locate an exact ref and tip across filters and pages. In **Details**, use **Older tip** or **Newer tip** to step between saves on that branch. **Back to results** restores your filters. **Compare previous tip** finds the preceding distinct tip on that branch when the dates are unambiguous. **Compare commit details** shows differences in messages, identities, dates and other fields even if the files are identical. Choose **Pin for comparison** on one backup and **Compare with pin** on another. **Compare with HEAD** shows how a saved tip differs from the current commit without disturbing an open draft or review. If the list is unavailable, fix the reported error and select **Refresh**. **Create recovery branch** gives the original tip a new local branch name and leaves the current checkout in place. If Git’s reply is interrupted, the app checks where the requested branch points before reporting the result. Keep the backup until you have reviewed and published the rewritten history.

Each rewrite affects only the checked-out branch. Other branches, tags, remote-tracking refs and remotes retain their tips. A repeat preview needs no changes when matching commits already verify with the selected key and their parents are unchanged.

A failure before the transaction commit request leaves the branch and backup refs untouched. Unreachable objects may remain. Just before that request, Git Autopen saves the branch, backup ref and both expected tips in the app's local data. The app clears the record after receiving a complete, matching result. If Git confirmed the rewrite but the app could not clear the local record, use **Inspect outcome** to check the tips and dismiss the notice. Do not repeat the rewrite.

If a rewrite was interrupted, Git may already have completed the transaction. Reopen the same folder with the same installation and choose **Inspect outcome**. Use **Copy refs and tips** to keep both ref names and expected commit IDs for comparison. Check the current branch and backup against them. **Keep record** retains the notice. **Dismiss record** clears it without changing any Git refs. If the record is incomplete, inspect the branch and **Backups** manually before retrying.

## Implementation

The desktop runs separate `autopen-engine serve` workers for commit details,
foreground reads and previews, and background checks when the window regains
focus. A worker checks the repository binding before reusing a session and its
object reader. Read workers reject writes. Writes run in fresh processes and
retire the readers. The graph reads bounded pages against a snapshot of the
selected refs and query. A focus check reads that snapshot without walking
commits. It can show a notice but cannot change a review or delay a write.

Branch-wide signing walks the complete history parent first. For selective edits,
the planner can read the tip directly when it is the only commit to edit.
Otherwise it can start at a selected commit or the oldest commit in a structural
range and follow descendants to the tip. For multiple selections it can exclude
history before a common ancestor. It falls back to the full walk when it cannot
safely narrow the range. It checks branch membership and binds the request,
profile, affected IDs and signature actions to the review digest. Apply rechecks
the profile and final tree before publication.

The persistent `git cat-file --batch-command --buffer` reader queues up to 128
requests and checks each object ID, length and separator. Previews read each
commit once. They retain the body only for a signature that needs checking and
drain every other message. A signed commit above 4 MiB is drained and read again
on its own. Edits read full commits for selected transformations. Apply rereads
changed commits.
For a single truncated preview with more than 1 MiB left to read, the engine
closes the reader and starts a new one on demand. This avoids reading the rest
of a large object just to reach the next request.

`src/history/commit.rs` rebuilds headers in the owned commit buffer. It preserves
non-UTF-8 data, folded and valueless unknown headers, unchanged parent spelling,
and commits ending at the final header newline. Inserting a signature reserves
space for its folded lines before moving the message. Git excludes all
`gpgsig`-prefixed headers from its verification payload, so an unrecognized
signature header stops the rewrite.

Commits are signed in parent-first order. GnuPG makes the first OpenPGP
signature and selects the signing key. When supported, subsequent signatures
reuse a `gpg-agent` session through `gpg-connect-agent`. Otherwise GnuPG
continues signing. SSH agent keys can reuse a direct `ssh-agent` connection. A
file key uses that connection too when the agent already holds it. For other
file keys on Unix, `ssh-add` can load the pair into a private `ssh-agent` that
runs only while a batch is signed. Its socket is in a directory that only the
current user can open. The engine uses `ssh-keygen` in all other cases,
including when the private agent cannot start. It never reads a private key
itself. Git Autopen stores signatures under `gpgsig` or, in SHA-256
repositories, `gpgsig-sha256`.

The Rust engine computes object IDs, review digests and SSH fingerprints in
memory. It builds split and reordered trees without writing objects during
preview. Apply streams new trees followed by rewritten commits into one pack
with `git index-pack --stdin --keep`. It checks the pack checksum, process exit
and ownership of the `.keep` file. That file protects the pack from concurrent
repacks until the ref transaction finishes. An interruption can leave a temporary
pack or a `.keep` file in Git’s object directory.

The engine verifies Ed25519, RSA and ECDSA (P-256, P-384 and P-521) signatures
in process using public keys. RSA keys can have 1024 to 8192 bits. OpenPGP
signatures can use SHA-256, SHA-384 or SHA-512 where the key type allows it.
GnuPG supplies valid signing keys for the configured primary fingerprint. Other
OpenPGP signatures, keys and curves go through `git show` and GnuPG. Other SSH
keys and signature encodings use `ssh-keygen -Y verify` with the pinned public
key.
When `gpg.ssh.revocationFile` is set, OpenSSH checks the pinned key against that
file once per operation, using the first signature that is otherwise valid. The
answer applies to every commit, because only that key is accepted. A revoked
key cannot verify a commit or publish a new signature.
Verification batches contain up to 128 distinct IDs. In-process checks add a
worker for every 16 commits. Checks that need GnuPG or OpenSSH use several
workers from four commits up. Both stop at 16 workers and the available CPU
parallelism. Results retain the original request order, including duplicates.

Apply checks new signatures against the rewritten bytes while it signs the next
commits and builds the pack. At most 64 commits and about 4 MiB wait for that
check. A failed check stops the rewrite before the pack is finished. Apply
reuses the public keys and revocation answer from planning in the same process.
Only unresolved checks wait for installation. The writer and Git verification
subprocesses enable Windows long-path support locally. All writes and signature
checks must succeed before the final safety check.

The ref transaction prepares through HEAD, confirms the locked branch, and
aborts unfinished preparations before waiting for Git. After requesting commit
it closes and drains the process. Only a confirmed publication supplies the new
tip and backup for the success summary. See [Scope and recovery](#scope-and-recovery).

## Build and test

From the repository root, use native Node.js 22.12 or newer (CI uses [Node 24](.node-version)), npm, rustup, Git 2.45+, GnuPG and OpenSSH. The tests use `ssh-keygen` and, on Unix, `ssh-agent` and `ssh-add`. The primary Rust toolchain is pinned in [rust-toolchain.toml](rust-toolchain.toml). A desktop display and Electron runtime libraries are required to launch the app or run window tests.

```bash
rustup toolchain install --no-self-update
npm ci
npm start
```

The first start builds the private Rust engine and opens the desktop workspace. The installer includes Electron, the engine and a native update helper. To build installers for the current OS and architecture, run `npm run dist`. On Linux, install the RPM build tools (`rpm` on Ubuntu) and `xz-utils` first. The [installer check](scripts/verify-linux-installers.sh) also uses `dpkg-deb`, `rpm2cpio`, GNU tar and cpio. Artifacts appear in `dist/`. Use `npm run pack` for an unpacked application.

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

On a Linux CI machine with Xvfb, run `xvfb-run -a npm run test:ui`. The window tests use disposable repositories, isolated Git configuration and temporary keys generated by [the integration fixtures](tests/support/mod.rs). They exercise the graph, line history, diffs, review, SSH and OpenPGP signing, a lost acknowledgement, backup inspection, recovery and an idempotent preview. Separate launches check settings, spelling choices, profile transfer, release selection, download integrity and session restoration. The historical command driver under `tests/support/driver/` exercises existing engine regressions. The shipped application contains the desktop UI and private engine.

To capture the initial window during a test, run `AUTOPEN_TEST_SCREENSHOT="$PWD/workspace.png" npm run test:ui` with a fresh output path. Set `AUTOPEN_TEST_SETTINGS_SCREENSHOTS` or `AUTOPEN_TEST_HISTORY_SCREENSHOTS` to existing empty directories for additional captures. The tests wait for painted frames and use the real renderer, preload, IPC, engine, Git, GnuPG and OpenSSH. Native dialogs, clipboard writes, update responses and OS launch actions are simulated.

See [contributor guidance](AGENTS.md) for history guarantees and [the release guide](docs/releasing.md) for CI, channel selection and publication checks.

## License

MIT. Font and icon licenses are included with the [desktop assets](desktop/renderer/assets).
