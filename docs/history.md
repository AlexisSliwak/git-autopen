# Explore and edit Git history

Choose a trusted repository in the folder picker, drop one folder into the window or use **Open by path** (Ctrl+L or ⌘L). Enter an absolute path, optionally enclosed in quotes. Confirm a dropped or typed path in the system dialog before the app reads it. **History** shows the checked-out branch, with HEAD marked on the graph. Browsing another source, viewing a snapshot and comparing commits leave your checkout alone. Start with a disposable clone if you are practicing a rewrite.

## Find a change

The window title identifies the repository and the checked-out branch, even when you browse another ref. A detached checkout shows **Detached HEAD**. To locate the open folder in your file manager, choose **Show in folder** from Actions or beside the path in Overview. Right-click selected text to copy it, or right-click an editable field for Cut, Copy, Paste and Select all. Commit rows keep their own menu.

Press F1 on a workspace page to read help for the current task. In quick help, use Ctrl+F to look up another task or shortcut without leaving the editor. Press Enter or Shift+Enter in search to step through matching topics. F3 and Shift+F3 also work in the full guide. Escape clears the quick help search, then returns to the original control. **Open in History guide** takes you to the full guide.

Use **Go to** from any page to search recent folders by name, label or path, jump to Settings or open a workspace page. With a repository open, the same search includes commits and refs. Press Ctrl+P (⌘P on macOS) unless you assigned that shortcut to another command. Click **Actions** or press Ctrl+K to find commands available in the current view. You can also search for a guide topic. In **Refs**, narrow the list by type, search a full ref name or copy it without switching your checkout.

In **Go to** and **Actions**, narrow results by category. Ctrl+Tab and Ctrl+Shift+Tab switch finder tabs, including on macOS. Returning to **Files** brings back the open snapshot, selected lines and Blame page. Press Escape to return to the control you started from.

Use **Browse refs** in the sidebar for quick access to local branches, remotes, tags, the stash and backups. Collapse a group by selecting its heading. The sidebar shows a short list from each group. The source menu above the graph has the full list, including in narrow windows. **Go to → Refs** lets you search by name. Use the comparison button beside a sidebar ref to compare its tip on the left with the focused commit on the right. This keeps your current graph source.

Choose **All branches and tags** to see local branches, remote-tracking refs, tags that resolve to commits and the latest stash. Pick a specific backup or stash to follow that snapshot. Annotated tags point to the commit they ultimately name. Tags on trees or blobs have no commit to display.

Circles are commits and diamonds are merges. Follow each line to a parent. A dashed end or hidden-parent count means an edge leaves the current view. Wide graphs have a lane control in the graph header. **Topology** keeps children above their parents. **Commit date** uses Git’s date order while keeping that constraint. **First parent** follows the primary line through each merge. The inspector retains the original parent order. With the graph focused, press ← to follow a parent or → for a loaded child. Choose a commit when the path forks. Following a hidden relative can reveal the surrounding rows. Escape returns to the matches.

| To find | Use |
| --- | --- |
| A subject, person, displayed ref or ID in the loaded rows | Type in **Search commits** with **Loaded** selected. |
| A message body, author, committer or file across the chosen history | Select the corresponding field, enter the search and press Enter. Text searches use literal case-insensitive matches. File paths are literal and repository-relative. |
| When a particular call or string appeared or disappeared | Choose **Code changes**. Enter a literal, case-sensitive snippet and press Enter. Git finds changes in occurrence counts per file. Moving text within the same file can leave the count unchanged. |
| Earlier names of one file | Choose **With renames** or use **Follow renames** on a path search. **Exact path** switches back. Rename detection depends on content similarity and can miss edits across merges. |
| A commit outside the current page | Open **Go to**, paste seven or more hex characters from its ID and press Enter. Add more digits if Git finds several objects. |
| An old local tip | In **Go to → Reflog**, inspect up to 300 recent HEAD movements. Choose a result to view its history or compare it with HEAD. **Create branch** preserves a commit under a new name without checking it out. |
| A stash, including older entries | Open **Go to → Stashes**. Up to 300 entries are available. Inspect the parents for the base, index and optional untracked snapshot. Opening one leaves the stash list intact. |

Choose **Filters** to search loaded rows by name or email and an inclusive **From** and **Through** date range. **Author** and **Committer** switch both the visible person and the date used for filtering. Dates follow the local or UTC setting. **Dates…** fills both fields from the focused day, the earliest and latest selected dates or a preset such as **Last 7 days**. You can adjust either bound afterward. The filter button beside a person in **Details** fills in the search. Use ↑ and ↓ to inspect matching rows in **Loaded**, selected commits or **Name or email**, then Enter to focus the graph. Hidden selections still count.

**Show context** brings back nearby loaded commits while highlighting the matches. Press F3 or Shift+F3 to visit the next or previous match. **Select matches** adds them to your selection. **Deselect matches** keeps other selected rows. With the graph focused, Escape returns to **Matches only** before it clears any selection. A search that finds no loaded commit can offer to search messages across history or look up an ID.

**Load more** adds up to 240 commits. Choose **Load 2,400** or **Actions → Load 2,400 more commits** to read up to ten pages at once. A narrow commit list hides the button, so use Actions there. The counter shows the current page. All new pages appear together. If you cancel or a page fails to load, your list, selection and scroll position stay in place.

While filtering, **Find older matches** reads up to ten more pages and moves to the first new match. Use it again to keep looking. Signature verification filters apply only to commits you checked. **Refresh** keeps loaded pages, position and selections when Git reports the same snapshot and the original rows still match. If a ref changes between reads, refresh the graph. A detached HEAD or shallow history is browsable. Check out a local branch with complete history before editing. An unborn branch has no commits yet. Fetch missing objects separately with Git.

On a Git search result, choose **Show in history** to find it among the original source’s unfiltered commits. If it falls outside the first ten pages, the graph opens from that commit. Use **Back** to return to the results.

When the window regains focus, Git Autopen checks the loaded graph’s branch, tip, refs and shallow boundaries. **History changed outside Git Autopen** leaves your rows, selection and typed text in place. Choose **Refresh** to read the new history or **Dismiss** to hide the notice for that state. During an edit or review the notice offers only **Dismiss**. You can keep working. The branch and tip must still match at Apply. Refreshing manually asks before discarding unsaved edits.

**Overview → Last history view** shows your source, selected count and focused commit. Select the commit to return to History. **Copy view summary** includes commit IDs, the focused subject and counts. Review those details before sharing. A warning identifies a previous view when the app has detected a changed branch or tip.

**Back** and **Forward** revisit up to 12 views as you switch sources, change the ordering or search Git history. The app rereads the loaded pages and restores your selection only if the snapshot still matches. A new branch, tag or change to HEAD can clear the old selection. Press `H` in the graph to return to HEAD, or `Shift+D` to compare the focused commit with HEAD. Navigation keeps no approval to rewrite commits.

With **Settings → General → Reopen last workspace** on, the app saves your current graph view locally when you leave the page or close the window. It can restore up to ten pages (2,400 commits), the source, ordering, search, person and date filters, selection, position, collapsed ref groups and comparison pin. It reloads commits from Git and drops the old selection if the snapshot changed. If you load more than 2,400 commits, Git Autopen saves the first 2,400 only when your focused commit, every selected commit and your scroll position fit in those pages. Otherwise it leaves the view unsaved. Signature verification results and active edits stay out of the saved view. Within one window, switching between recent folders can restore each folder’s view. Use **Actions → Previous repository** to return to the previous folder, even if you pinned another one. Only the last workspace can reopen after quitting. Removing a folder from the recent list forgets its view. Turning off **Reopen last workspace** clears the remembered views.

## Inspect files and signatures

Drag the divider between the graph and the inspector to give either pane more room. Double-click the divider to reset it. **Expand inspector** hides the graph and its filters. **Show graph** brings them back without closing the inspector.

Select **Changes** to see the diff against a parent, or the empty tree for a root. For a merge, choose the parent explicitly. Switch between **Unified** and **Split view**, adjust context or ignore whitespace. **Filter files** matches either name of a rename. Use **Filter and sort files** to isolate additions, deletions, modifications, renames, text or binary files. Sort by most or fewest lines changed, then **Copy matching paths** to take the current list in display order. Use ↑ and ↓ in the filter to change files. With the patch focused, press `[` or `]` to jump between hunks anywhere in the available patch.

**Show more lines** and **Show earlier lines** move through a long patch. **Find in file** searches the displayed lines. Choose **Changed lines**, **Additions** or **Deletions** to narrow the search here and across files. Use **Find earlier** or **Find later** to look beyond them within the available patch. Press Enter or Shift+Enter to move between matching lines. An unchanged line counts once in split view. Changing the layout or context keeps the search text.

In **Find in file**, choose **Search files** or press Alt+Enter to search the available text of every listed patch. **Filter files** and **Hide viewed** narrow that list. **Search all lines** reaches beyond the visible part of one long patch. Enter and Shift+Enter step through matching lines, changing files or pages as needed. Editing the query, **Exit results** or Escape in the field restores local search. Clipped text is outside the search.

Choose **Copy file patch** for the current file or **Copy all** for the available text of the entire comparison, including filtered and viewed files. The copy reflects the selected context and whitespace options. It may be incomplete when the comparison is clipped. Binary content and some encodings cannot be represented in this text.

Click an old or new line number to copy `path:line` from that side of the diff. For a rename, the old side uses the previous path. You can also Tab to a line number, navigate with the arrow keys and press Enter. Shift-click the number or press Shift+Enter to open **Files** at that revision and line. Choose **Blame** there to trace its origin. **Open…** lets you inspect a whole file before or after the change. A deleted file is available on the earlier side.

Press `J` or `K` in the file list or patch to change files and `V` to toggle **Viewed**. Use `N` and `Shift+N` to skip viewed files in either direction. These shortcuts follow the filtered list in its current order and wrap at the ends. **Hide viewed** removes checked files from the list. Changing the endpoints or **Ignore spaces** starts a new checklist.

The file list identifies renames and binary changes. **File history** searches the literal path back from the target commit. Choose **Follow renames** to include earlier names that Git detects.

Select two commits and choose **Compare** to see the file changes and how many commits are unique to each side. Use **Compare commit details** to see the changed parts of messages, identities and other fields highlighted side by side. **Copy shown fields** includes both values for each visible field. Check clipping notices before relying on the copied text. Reverse the comparison or start from a merge base. Criss-cross merges can have several equally good bases. Unrelated histories can still be compared tree to tree.

To compare commits that do not appear together, right-click the first one and choose **Pin for comparison**. Switch to another branch, tag, backup or search result, then click the second commit and choose **Compare to**. The pin follows the original ID even if a branch moves. Click the pin bar’s × to clear it. The commit icon beside **Reverse comparison** goes back to the focused commit’s own patch.

**Go to → Files** accepts exact root-relative files and folders, including names without extensions. Revisit up to eight recent locations and their line ranges until you close the dialog. **Details → Files** shows the committed tree. Filter a folder or enter an exact path from the snapshot root with `/` separators and press Enter. For paths deeper than 32 levels, open the folders one at a time. Copy a path or open a text preview. Use Alt+↑ and Alt+↓ to step through files. Paste `src/main.rs:42` or `src/main.rs:42-48` in **Go to** or **Files**. An exact filename containing a colon takes priority. Select text within one line and press Ctrl+F to search for it. Toggle **Match case** or **Whole word** and step through matching lines with F3 or Shift+F3. Ctrl+G accepts a line or inclusive range such as `42-48`.

Click a line or use ↑ and ↓. Shift-click or Shift+↑/↓ extends the range, including across Blame pages. **Copy lines** preserves line endings. Ctrl+C copies a native text selection first. **path:line** copies the selected location or range. **Copy preview** includes only the displayed text of a clipped file.

Choose **Blame** to inspect the page containing the selected line. Search covers the entire displayed text preview. Enter or Shift+Enter moves between matching lines and reads a different page of up to 400 lines only when needed. Typing a query alone leaves the current Blame page in place. Press `[` or `]` to visit the previous or next block of consecutive lines from one commit on this page. Use **Find origins** (Ctrl+Shift+F) to search the current page by author, subject or commit ID. **This commit** narrows the search to the selected line’s origin. Press Enter or Shift+Enter to visit matching blocks. The query stays in place when you change pages. Copy the originating commit ID or choose a line’s author to visit that commit. Symbolic links show the link target as text. Submodules show the recorded commit ID. Git Autopen does not open a linked file or enter a submodule.

A signature icon indicates a signature header. **Verify** checks the selected commit against your [saved signing key](signing.md). A different key may still be valid. A local result cannot establish your Git host’s account verification status.

Under **Select…**, choose **Verify visible signatures** or **Verify selected signatures**. The second option includes selected rows hidden by a filter. Green shields mark matches. **Needs review** shows checked signatures that could not be verified with the saved key. The **Verified** filter shows matches. Refreshing the graph or changing the key clears these results.

## Choose commits and review an edit

Use **Overview → Check repository** to catch a detached or unborn branch, tracked changes, an unfinished Git operation or other blockers before starting an edit. This read-only check needs no signing profile. It reports the first blocker. For tracked changes it lists up to six entries, showing staged, unstaged and conflicted paths. Names longer than 64 bytes show both ends. Unusual bytes and repeated spaces are escaped. **Copy error** can include private paths. Fix the problem in Git and choose **Check again**. A clean result never approves changes or verifies signatures.

**Tracked changes** in Overview, Actions or a blocked check lists up to 1,000 tracked changes. Filter by path or status. A file with both staged and unstaged changes appears in both filters. Renames include both names. **Copy page** takes the visible page of up to 25 entries, including quoted paths. Check individual rows, Shift-click a range or **Select matches** across pages. Filtering keeps previously checked rows, even when hidden. **Copy selected** takes all checked entries. A successful refresh clears the selection and keeps the filters. Filtering and selection never change which tracked files block a rewrite. Untracked files are ignored. A bare repository has no worktree to inspect. Close the dialog to return to the previous check, or choose **Check repository** to check again.

Right-click a row or press Shift+F10 on the graph for commit actions. Use **Select through here** to extend a range from your previous row. **Edit this commit…** works on the focused commit and leaves your existing selection intact. For a group edit, right-click one of the selected rows and choose the action with the selection count.

Click a row to inspect it. Toggle checkboxes or use Ctrl-click (⌘-click on macOS) for individual commits. Shift-click selects the visible rows between two points, including interleaved branches. **Select…** can match an author or committer, invert the visible selection or select your unsigned commits. With two endpoints, **First-parent range** follows the primary line and **All connecting paths** includes the loaded paths joining them. Clear full-history searches before tracing ancestry.

Select a commit or set of commits, then choose **Edit commit** or **Edit selection**. The selected count includes rows hidden by a local filter. The header checkbox changes only visible rows. Click the count or press S in the graph to inspect all selected commits. Press S again to return. **Deselect hidden commits** removes hidden rows from the selection. Ctrl+Z and Ctrl+Shift+Z step through recent selection changes.

To reuse a list, choose **Select… → Paste commit IDs…** or find it in **Actions**. Paste one full ID, unique prefix of at least seven hexadecimal digits, or copied summary per line, up to 10,000 lines. Only loaded commits are eligible, including hidden ones. Copied summaries use a full ID when eight digits would be ambiguous. Check the new and hidden counts before adding. An ambiguous, unknown or invalid ID stops the entire addition. Ctrl+Z undoes it in one step.

In a group edit, **Apply to** chooses between the group settings and an individual override. Inspecting a commit leaves it in the group. Changing one of its fields creates an override that takes priority for that commit. Choose **Skip group edits** to leave one commit’s fields unchanged. Its ID can still change if its parent changes. **Reset this override** returns it to the group. **Copy author** and **Copy author date** fill the corresponding committer fields. Use **Next override** to check exceptions.

Open **Manage group** or press Ctrl+F in a group edit. With more than 128 commits, use the search box directly. Find a commit by ID, original or edited subject, author, committer or position such as `#42`. Filter for **Using group settings**, **Individual edits** or **Skipped edits**. **Skip** and **Rejoin** let you make exceptions from the list. **Skip shown** and **Rejoin shown** affect eligible rows on the current page of up to eight, keeping individual edits and unused text. Inspect an override before resetting it. **Undo reset** restores the last override you reset. These filters leave the selection intact.

With **Keep message** selected for the group, choose **Edit subjects** to change up to eight first lines at a time. Enter and Shift+Enter move between editable rows and pages. **Edit shown subjects** works on just the current page in **Manage group**. A changed subject becomes an individual override using the current settings. Its body and line endings stay in place. Undo a row’s change on that page or open the full editor for skipped commits, unusual messages and other message modes.

| Operation | What changes |
| --- | --- |
| Edit metadata & signatures | Reword one message, prefix subjects, replace literal text, append a paragraph or add a trailer. Correct author and committer identities separately. Set wall times with explicit UTC offsets or shift times by a number of minutes. |
| Sign, renew or remove | Sign a matching commit, explicitly renew a signature, or remove a signature that verifies under your matching profile. Preserving an existing signature on a changed commit requires signing the new bytes again. |
| Squash commits | Combine consecutive commits into the oldest one, retaining its identity and timestamps and the newest tree. Leave the message blank to join the originals in chronological order. In the preview, **Edit combined message** brings the complete joined text back to the editor if it fits within 128 KiB. Review the result again before applying. |
| Fix up into oldest | Keep the oldest message and metadata with the final tree of the selected series. |
| Reorder commits | Move individual commits in the proposed oldest-to-newest order by one step or to a numbered position. Reset the order to start over. The engine replays independent path changes in memory. If a path depends on an earlier change, choose another order. |
| Split by file | Select the changes for the first commit and write its message. The second commit retains the original message and the remaining changes. Filter by either name of a rename. Filter for **First commit only** or **Second commit only** to review each side and move the shown paths to the other commit. Moving, selecting, clearing or inverting shown paths affects only the current page of up to 200 files. At least one file change must remain in each commit. |
| Remove empty commits | Remove commits whose tree is identical to the preceding tree. The root cannot be removed. |

In **Split by file**, click the diff icon beside a path to read its changes. Use J and K to browse the files that matched when you opened the preview, even across pages. Each file keeps its reading position while the preview is open. Press 1 or 2 to place the whole file in the first or second commit. A rename moves both paths together. During **Review changes**, you can inspect each group’s patches read-only.

In the file preview, press Ctrl+F and type a phrase. Enter or F3 searches the file’s changes across pages. Hold Shift to search backwards. Search skips the clipped parts of long lines and resets when you change files. Escape clears a query in the search field or closes the preview with your choices intact.

When rewording one commit, the message box grows to about 40% of the window height, then scrolls. **Restore original** puts the original message back. Use Undo in the text field to recover your previous wording. This also works when editing one commit in a group.

Author and committer fields suggest people from loaded history, most frequent first, plus the saved signing identity. Type a name or email to narrow the list. Select with ↑ or ↓ and press Enter, or click a suggestion. This fills both fields. Escape closes the list without changing the text. You can enter any valid identity. In **Trailer**, choosing a person inserts `Co-authored-by: Name <email>` for the same checks as a typed trailer.

In **Reorder commits**, drag a numbered handle to the insertion line. Hold near an edge to scroll. Escape cancels a drag. Click the number for a position menu or use Alt+↑ and Alt+↓ on a row button to move one place. Each drop takes one undo step.

In a split or reorder list, use the Undo and Redo buttons, Ctrl+Z or Ctrl+Shift+Z to step through up to 20 recent changes. The history belongs to this open editor. Text fields have their own undo history.

Structural edits operate on one consecutive unsigned line of up to 128 commits. They refuse merges, embedded merge tags and intermediate points with other dependent children on the current branch. A separate branch pointing to an old commit stays where it was. Run structural edits separately from metadata edits or signing. The final tree must match the original.

**Review changes** or Ctrl+Enter in the editor starts a read-only preview. Inspect the proposed values under **Affected commits**. Choose **Before only** or **After only** to search the changed values on one side. **Search all text** includes IDs and subjects. Filter by change type and page through up to 150 entries at a time. Filters never reduce what will be applied. Choose **Individual overrides** to inspect exceptions or **Skipped · parent changed** to see commits that gain a new parent despite skipping direct edits. Check signature replacements and removals separately. **Edit** beside a selected commit takes you back to its fields. Preview again after editing. If an entry needs correction, the editor takes you to the affected field.

In a multi-commit review, press Enter in search to focus a matching card. Use J and K to move across cards and pages. V toggles **Viewed**. Choose **First unviewed** to resume at the first unchecked match. N and Shift+N skip viewed cards and wrap at the ends. **Hide viewed** removes checked cards from the list until you show them again. **Clear filters** keeps your viewed marks. A new preview starts with none.

Click a card’s short ID to copy the full original commit ID, or press Ctrl+C with the card focused and no text selected. **Copy matching IDs** copies the listed matches across all pages in order, one per line. If the list exceeds 2 MiB, use **Copy page IDs** or narrow the search. Copying and marking commits leave the reviewed plan intact.

**Branch impact** identifies the reviewed branch and tip, counts additional descendants and new commits, and shows any signing or removal actions. A replacement can invalidate another key’s valid signature. **Back to edit** returns to the draft without writing anything. Returning to edit retires the preview. Canceling the confirmation keeps it available. **Apply edits…** asks for confirmation of the exact selection, then recomputes the plan. Stale plans must be reviewed again. The engine refuses edits that would turn two distinct surviving commits into one identical Git object.

After a rewrite, check **Backups**. Choose **Current branch** or filter by branch, ref, tip or date. Both date bounds include the whole day in your chosen time zone. **Latest per branch** keeps the newest matching dated backup for each branch. A date filter or **Latest per branch** excludes undated backups. Choose **Distinct tips** instead to keep just one matching save of each tip on each branch. The newest dated match takes precedence. Copy an ID or ref, **Browse** the old history or **Compare with HEAD** without closing an open review. Identical files can have different histories.

Use ↑ and ↓ to move between backups, even across pages. Press Enter on **Details** to inspect the author, date and message, or Escape in a row to return to search. **Show backup**, **Show source** and **Show pin** locate the exact backup and clear filters if needed. **Overview → Show saved tip** opens the source of the available undo or redo. **Back to results** restores your earlier filters and page. Select **Pin for comparison** on one backup, then **Compare with pin** on another. This pin is independent of the graph pin. It survives filters and pages until you clear it, switch repositories or refresh a changed or missing backup.

In **Details**, use **Older tip** or **Newer tip** to inspect neighboring distinct saves on this branch across filters. **Compare previous tip** looks across filters for the nearest older, distinct tip on the same branch. Repeated saves of the current tip are skipped. If dates are missing or tied between candidates, use a pin to choose the pair. In the comparison, **Compare commit details** shows different fields side by side, including messages, authors, committers, dates, parents and trees. **Show matching fields** reveals the rest. The signature field shows the header type only. Verify signatures separately.

To keep a tip under a new name, create a recovery branch. If a branch already points to the requested commit, the app reports it without moving the branch. If the app closed during publication or could not clear the local record, follow [the recovery steps](../README.md#scope-and-recovery) before retrying. Coordinate with collaborators before changing shared history. Pushing is a separate operation.

## Recover unfinished edits

The taskbar or Dock can show activity after two seconds. The busy line shows elapsed time after five seconds. Time spent in a file picker or confirmation does not count. If a preview, signing run or rewrite takes over ten seconds and finishes while the window is in the background, its icon can flash until you return. Canceled work stays quiet. Longer notices stay visible longer, up to ten seconds. Hover over a notice to pause its timer, or click to close it.

While you edit, Git Autopen saves a private recovery copy for this worktree in the app’s local data directory. You can cancel a slow read or preview without losing the draft, including reads in the history finder. Let an apply, undo or redo finish. Canceling the refresh afterward leaves the completed change in place. Refresh again to see the updated history or backups. If the app stops during a rewrite, inspect the outcome before you try again.

When closing the window, switching folders or choosing **Close repository**, select **Keep draft** to save your latest edits. A failed save leaves the editor open so you can try again or export a copy. **Cancel** keeps working in this folder. **Discard edits** removes the draft when you leave. A failed folder switch preserves your edits.

Reopen the same folder in Git Autopen. **View draft** lets you inspect the saved branch, tip, selected commits, individual overrides, structural changes and profile before deciding what to recover. You can copy text even if the branch has moved. To check unsaved work, choose **View current draft** in Overview or Actions.

In either viewer, press Ctrl+F to search individual overrides by commit ID or text, including unused messages from other modes. Press Enter or Shift+Enter to move between matches, Escape to clear the search or **Group settings** to return to the shared fields. **View inactive edits** shows metadata edits retained after you switched to a structural operation. They are excluded from that operation. **Inactive structural edits** lists any unused split paths, messages or order separately.

**Find in this entry** (Ctrl+Shift+F) searches the open entry, including the selected IDs, split paths, saved profile and unused text. When there are no overrides, Ctrl+F opens this search too. Enter and Shift+Enter move between matches. Escape clears this search first.

Long fields are paged. A match opens the relevant part. **Copy** takes the whole field up to the clipboard limit of 2,097,152 UTF-16 code units. For larger fields, copy one part at a time or export the draft.

Choose **Recover draft** to resume editing. After a crash, keystrokes since the last autosave may be missing. Git Autopen reloads the selected commits and checks the branch and tip. New remote refs can move a selection onto another page. Recovery searches up to 100,000 graph rows in **All branches and tags**. If the branch or tip changed, choose **Export** to keep the text or return to the original branch and tip before recovering. Recovery leaves the saved profile and Git history unchanged. Check the identity, select a trusted local signer if needed and review a fresh preview. **Discard…** permanently removes the recovery copy after confirmation.

If a recovery copy is unreadable, choose **Show in folder** and save a private copy before making changes. Restore access or use the version that saved it. **Check again** reads the same worktree’s copy without closing the repository. A missing, damaged or mismatched copy stays protected from autosave. A successful check offers **Recover draft**. Choose **Discard…** only if you intend to delete the local copy.

If a draft contains both profile and history edits and the branch moved, you can recover just the signing profile. Save a private copy of the complete draft when prompted. An imported draft already has a file you can reuse. Return to the original branch and tip to import the history edits later.

If the app cannot remove a discarded copy during close, it warns you and may offer that copy next time. Check folder permissions before discarding it again.

To transfer unfinished work, use **Overview → Export draft** or the draft controls in the **History guide**. The JSON can contain private names, emails, commit messages and paths. Keep it private. Open the destination repository with no active edit and choose **Import draft…**. History edits need the same branch, tip and commits. Program paths, key access, signing proofs and rewrite approvals never transfer. Drafts can be up to 16 MiB. If saving fails, keep the window open, check free space and folder access, then retry. The last complete copy remains available.

## Undo or redo the last rewrite

While the same repository stays open, go to **Backups** and choose **Undo rewrite…**. Compare the current and restored tips and confirm. The original commit objects and signatures come back exactly as they were. The edited tip is saved under another backup. **Redo rewrite…** restores that edited tip with the same checks. This works for signing and selected edits.

Finish or discard any open edit first. A new commit, branch change, modified backup, tracked changes or different file tree blocks restoration. Use **Create recovery branch** to inspect an earlier backup separately. Only the last confirmed change is available for Undo or Redo. Closing and reopening the repository clears that option.

## Keyboard reference

| Shortcut | Action |
| --- | --- |
| F1 | Open quick help for the current page |
| F5 | Refresh History, Backups, Tracked changes or diagnostics, or check the repository in Overview. Existing prompts still apply. |
| Ctrl++ or Ctrl+= / Ctrl+- / Ctrl+0 | Zoom in, zoom out or reset to 100%, including on the number pad |
| Ctrl+L | Enter a repository folder path |
| Ctrl+4 | Open History with the default bindings |
| Ctrl+Shift+O | Switch repositories or manage recent folders |
| F2 | Edit a focused recent folder’s label |
| Ctrl+P | Open Go to |
| Ctrl+K | Open Actions |
| Ctrl+Tab / Ctrl+Shift+Tab | Change finder tabs, including on macOS |
| Ctrl+F | Search recent folders on the opening screen, the graph, patch, file preview, group editor, split paths, review, draft overrides, Settings, Backups or History guide |
| Ctrl+Shift+F | Find text in the current draft entry or search origins on the current Blame page |
| F3 / Shift+F3 | Visit the next or previous match in the graph, patches, file preview, help, Settings or release notes |
| Alt+Enter | Search listed patches from Find in file |
| Ctrl+G | Go to a line or range in a text preview |
| Alt+↑ / Alt+↓ | Preview the previous or next file in a snapshot, or move a commit earlier or later in Reorder commits |
| `[` / `]` | Move between hunks in the focused patch or between origin blocks on a Blame page |
| Shift+Enter on a diff line number | Open that side of the diff in Files at the selected line |
| K / J / V | Move to the previous or next file, review card or signing entry, or toggle Viewed |
| N / Shift+N | Visit the next or previous unviewed file in Changes, affected commit or signing entry |
| J / K in a split preview | Inspect the next or previous matching file |
| 1 / 2 in a split preview | Place the file in the first or second commit while editing |
| ← / → in the graph | Follow a parent or loaded child |
| Alt+← / Alt+→ | Go back or forward between graph views |
| ← / → with the divider focused | Resize the inspector. Home and End set its minimum and maximum width. Enter resets it. |
| Shift+F10 | Open the focused row’s menu |
| P / C | Pin or unpin the focused row, or compare it with the pin |
| H / Shift+D | In the graph, go to HEAD or compare the focused commit with HEAD |
| ↑ / ↓ or K / J | Inspect adjacent rows |
| Page Up / Page Down | Move through the graph by a screenful |
| Space | Toggle the focused row in the graph |
| S | Show all selected commits or return to the filtered graph |
| Ctrl+C | Copy selected IDs in the graph, including hidden commits, or the focused ID if none are selected. On a review card, copy the original ID when no text is selected |
| Ctrl+Z / Ctrl+Shift+Z | Undo or redo graph selections, split paths or order changes. Git history stays untouched |
| Ctrl+Enter | Preview changes from the editor |
| Shift+↑ / Shift+↓ | Extend the selection of commits or file lines |
| Ctrl+A | Select all visible rows when the graph has focus |
| E / D | Edit or show changes |
| Enter / Shift+Enter | In Go to, open an entry or compare a commit with HEAD. In Find in file, visit the next or previous matching line |
| Escape | Cancel an interruptible read when Cancel is available, leave a file, close the finder, return to the graph or clear the selection |

Use ⌘ in place of Ctrl on macOS except when switching finder tabs. Custom shortcuts take precedence. **Settings → General → Zoom** offers 80%, 90%, 100%, 110%, 125% and 150%. Zoom stays with this window layout. The workspace also follows system high contrast colors. **Settings → Shortcuts** shows the configured commands. **Restore shortcuts** leaves other preferences and worktree overrides alone.

## Display and edit limits

The app reads 64 KiB per graph row and up to 1 MiB for a commit detail. Diffs and individual directory listings are capped at 2 MiB. Text file previews show up to 256 KiB. Blame reads up to 400 lines at a time. Binary files and non-UTF-8 blobs have no text preview. Legacy or damaged commit text may be incomplete on screen. Avoid retyping an incomplete display. The engine preserves untouched raw bytes and rejects unsafe message conversions.

To keep drafts recoverable, narrow the graph to at most 100,000 loaded commits before editing. Select up to 10,000 commits per metadata edit or 128 per structural edit. For a split, the first commit can include up to 4,096 paths, each up to 4,096 characters. A rename contributes both paths. Each message is limited to 1 MiB of UTF-8 text. The encoded request is limited to 8 MiB. Large impact lists and messages can be shortened on screen while the full plan remains bound to the preview. Choose a smaller batch to inspect every change. See the [safety rules](../README.md#safety-rules) for additional refusals.
