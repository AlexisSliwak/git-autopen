'use strict'

const guideTopics = [
  {
    title: 'Before you begin',
    key: 'start',
    target: 'checkRepository',
    copy: [
      'Open a trusted local repository with Git 2.45 or newer. Choose Open by path with Ctrl/Cmd+L or drop one folder into the app. Confirm the full path before inspection. Selecting a subfolder opens its containing worktree. Git may use local configuration and hooks. Browsing and unsigned edits need no signing key.',
      'If a folder moves, select it again. Set GIT_AUTOPEN_GIT to the absolute path to Git or leave it unset for automatic discovery.',
    ],
    expanded: true,
  },
  {
    title: 'Find a page or action',
    key: 'navigation',
    target: 'findActions',
    copy: [
      'Press F1 on a workspace page for help with the current task. Search quick help with Ctrl/Cmd+F. Press Enter or Shift+Enter in search to step through matching topics. Escape clears the search, then returns to your work. Open Go to with Ctrl/Cmd+P. Choose Actions or press Ctrl/Cmd+K. Filter by category or search for a task like comparing commits or resuming a draft. Ctrl+Tab and Ctrl+Shift+Tab switch finder tabs and keep your place. Use ↑ and ↓ to move, Enter to choose and Escape to close.',
      'Use Ctrl/Cmd+F to filter recent folders on the opening screen, the guide, backups, settings or history. Custom shortcuts take priority. In this guide, press Enter to focus the first matching topic, ↑ or ↓ to move and Escape to return to search. F3 and Shift+F3 step through topic matches here and in quick help. Your search and open topics stay here while you work in this folder.',
    ],
    expanded: true,
  },
  {
    title: 'Follow a branch or file',
    key: 'history',
    target: 'history',
    copy: [
      'Use Browse refs in the sidebar or the source menu above the graph to explore branches, tags and backups without switching checkouts. The menu stays available in narrow windows. Compare a sidebar ref with the focused commit without changing sources. Diamonds are merges. Dashed edges leave the visible graph. Use ← to follow a parent and → for a loaded child. Choose a commit at a fork.',
      'Search loaded rows or select a field and press Enter to search Git. Code changes finds additions or removals of exact, case-sensitive text. With renames follows one path across detected renames. Show in history finds a result in the first ten unfiltered pages or opens history from that commit. Back and Forward restore selections only when the history snapshot still matches.',
      'Choose Filters to narrow loaded rows by name, email or date. Pick Author or Committer to change both the person and date columns. Dates… offers recent periods, the focused day and the selection’s date range. From and Through include both days in the displayed time zone. Use the filter beside a person in Details to see their commits. In Name or email, use ↑ and ↓ to inspect matches and Enter to focus the graph.',
      'Load more adds up to 240 commits. Choose Load 2,400 or Actions → Load 2,400 more commits to read up to ten pages at once. A narrow commit list hides the button, so use Actions there. If you cancel or a page fails to load, your list, selection and scroll position stay in place.',
      'When you return to the window, History checks the branch, tip and refs. If you see History changed outside Git Autopen, choose Refresh or Dismiss. During an edit or review the notice only offers Dismiss. Your work stays intact. Apply still rechecks the branch and tip.',
      'Find older matches loads up to ten more pages, stopping at the first page with a new match. Show context puts matches back among the surrounding commits. F3 and Shift+F3 move between matches. Select matches and Deselect matches keep other selections intact. Press Escape in the graph to return to Matches only. Refresh keeps your place if the Git snapshot and rows still match.',
      'Go to finds commits, refs, stashes and the local HEAD reflog. In Refs, filter by type or copy a full ref name. Press Shift+Enter on a result that offers comparison to compare it with HEAD.',
    ],
  },
  {
    title: 'Inspect a commit',
    key: 'diff',
    target: 'history',
    copy: [
      'Drag the divider between the graph and inspector, or focus it and press ← or →. Double-click or press Enter to reset the width. Expand inspector hides the graph and filters. Show graph brings them back.',
      'Changes compares the commit with a parent. For merges, choose a parent. Filter files matches either name of a rename. Use ↑ and ↓ in the filter to change files. Filter and sort files narrows by change type or orders by lines changed. Copy matching paths takes the current list. Focus the patch and press [ or ] to reach hunks beyond the visible lines.',
      'Copy file patch copies one file. Copy all takes the available text of the entire comparison, including files hidden by filters. The copy may be incomplete if the comparison was clipped. Binary content and some encodings cannot be represented in text.',
      'In Find in file, search all lines, changed lines, additions or deletions. Press Enter or Shift+Enter to move between matching lines. Context lines count once in Split view. Find earlier and Find later reach beyond the displayed lines within the available patch. Show more lines and Show earlier lines move through a long patch.',
      'Choose Search files or press Alt+Enter in Find in file to search all listed patches. File filters and Hide viewed narrow the search. Enter and Shift+Enter move between results across files. Search skips clipped text. Click an old or new line number to copy its path and line. Shift-click it or press Shift+Enter to open that side in Files at the selected line. Choose Blame there to trace it. Open… shows a whole file before or after the change.',
      'Press J or K in the patch or file list to move between files and F3 or Shift+F3 to move between search hits. Mark a file Viewed with V. N and Shift+N skip viewed files in the current order. Hide viewed narrows the list to files left to review. Changing the compared commits or Ignore spaces resets these marks.',
    ],
  },
  {
    title: 'Browse a snapshot and trace a line',
    target: 'goTo',
    copy: [
      'Use Go to → Files for an exact file or folder, even a name without an extension. Return to up to eight recent locations while the dialog stays open. In a snapshot, filter the current folder or enter an exact path from the snapshot root using slashes and press Enter. For more than 32 levels, open folders one at a time. Escape or Alt+Left goes up a level. Paste a location like src/main.rs:42-48 in Go to or Files. An exact filename takes priority.',
      'In a text preview, select text on one line and press Ctrl/Cmd+F to find it. Try Match case or Whole word. Enter and Shift+Enter or F3 and Shift+F3 move between matching lines. Ctrl/Cmd+G accepts one line or a range like 42-48. Shift-click or hold Shift with ↑ and ↓ to extend a selection, even across Blame pages. Copy the selected lines or their location. Copy preview includes only the displayed part of a clipped file.',
      'Alt+↑ and Alt+↓ switch files in the folder. Blame shows up to 400 lines at a time. Use [ and ] to move between blocks of lines from the same commit on this page. Search covers the whole text preview. Press Enter or Shift+Enter to move to a match and load its page. Copy a line’s originating commit ID or jump to that commit.',
      'In Blame, use Find origins or Ctrl/Cmd+Shift+F to search the current page by author, subject or ID. This commit finds blocks from the same origin. Step between them with Enter or Shift+Enter. The search stays in place across pages.',
    ],
  },
  {
    title: 'Choose commits',
    key: 'selection',
    target: 'history',
    copy: [
      'Click a row to inspect it. Toggle checkboxes or Shift-click for a range. The header checkbox affects only visible commits. Click the selected count or press S in the graph to inspect all selections, including hidden ones. Press S or Escape to return.',
      'Select… can match an author, committer or your unsigned commits. Use Paste commit IDs to add loaded commits, including hidden ones. Enter one ID or copied summary per line. Use at least seven hex digits and enough to identify one loaded commit. With two endpoints, follow a first-parent range or all connecting paths, or choose Compare. Compare commit details highlights changed parts of messages, identities, dates, parents and trees. Copy shown fields includes both sides and marks clipped text. Right-click or press Shift+F10 for more actions. Pin for comparison keeps a starting point while you change views.',
      'With graph focus, press H to jump to HEAD or Shift+D to compare the focused commit with HEAD. Use Page Up and Page Down to move by a screenful. Ctrl/Cmd+C copies the selected IDs or the focused ID. Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z step back and forward through selection changes. These shortcuts leave Git history untouched.',
    ],
  },
  {
    title: 'Edit messages, people and dates',
    key: 'edit',
    target: 'history',
    copy: [
      'Choose Edit commit or Edit selection. Add a trailer, reword a message, replace text or change names, emails and timestamps. Use an explicit UTC offset for a new date. Copy author and Copy author date fill the committer fields.',
      'The message box grows with your text, then scrolls. When you reword one commit, Restore original puts its message back. You can undo this in the message field.',
      'Start typing a name or email to see frequent people from loaded history and your saved signing identity. Use ↑ and ↓, then Enter, or click a person to fill both fields. Escape keeps your text. In Trailer, choosing a person adds a Co-authored-by trailer.',
      'In Apply to, changing a field for one commit overrides group settings for that commit. Use Next override to check exceptions. Choose Manage group or press Ctrl/Cmd+F to find a commit by ID, subject, author, committer or position such as #42. Search includes original and edited subjects. Above 128 commits, use the search box directly.',
      'With Keep message selected for the group, choose Edit subjects for up to eight first lines at a time. Enter and Shift+Enter move between rows and pages. Edit shown subjects works on the current Manage group page. Changed subjects become individual overrides with the current settings and keep the message body. Open the full editor for unusual messages or other message modes.',
      'Filter the group by Using group settings, Individual edits or Skipped edits. Skip leaves a commit’s fields alone. Its ID can still change if a parent is rewritten. Skip shown and Rejoin shown affect only eligible rows on this page. Undo reset restores the last individual override you reset.',
    ],
  },
  {
    title: 'Review selected changes',
    key: 'review',
    target: 'history',
    copy: [
      'Choose Review changes or press Ctrl/Cmd+Enter in the editor. A preview checks your selection and affected descendants on the current branch without writing Git objects or refs.',
      'Check Affected commits. Before only and After only search changed values on one side. Search all text includes IDs and subjects. Filter by change type and page through up to 150 items at a time. Clear filters keeps viewed marks. Applying still covers the entire plan. Branch impact shows the reviewed tip, additional descendants, new commit count and signature actions. Back to edit returns to your draft and requires a new preview.',
      'Press Enter in review search to focus a result. Use J or K to move through cards and V to mark one viewed. First unviewed returns to the first unchecked match. N and Shift+N skip viewed cards across pages. Hide viewed narrows the list for this preview only.',
      'Click a short ID to copy the full original ID. Ctrl/Cmd+C does the same on a focused card when no text is selected. Copy matching IDs includes all listed matches in order. If the list exceeds 2 MiB, use Copy page IDs or narrow the search.',
      'Use Individual overrides to check exceptions and Skipped · parent changed to find skipped commits with a new parent ID. Inspect signature replacements and removals separately. Choose Edit on a selected commit to adjust it, then preview again. Ctrl/Cmd+F finds entries in the review or split file list.',
      'Select up to 10,000 commits for metadata edits or 128 for structural changes. Keep each message within 1 MiB of UTF-8 text. If the encoded request exceeds 8 MiB, split your work into smaller batches.',
    ],
  },
  {
    title: 'Reorganize a series',
    key: 'structure',
    target: 'history',
    copy: [
      'Select consecutive unsigned commits without merges or dependent side children. Squash joins messages. Fix up keeps the oldest message. To reorder independent changes, drag a numbered handle, click it to choose a position or press Alt+↑ or Alt+↓ on a row button. Drag near the edge to scroll. Escape cancels a drag. Undo reverses one drop. You can also remove empty commits after the root.',
      'Leave the squash message empty to preview the originals joined in order. Edit combined message starts a new draft from the complete text if it fits within 128 KiB. Review again after editing.',
      'To split a commit, filter by either path of a rename. First commit only and Second commit only let you check each side and move paths between them. Moving, selecting, clearing or inverting shown paths affects only this page of up to 200 files. A rename counts as two of the 4,096 paths allowed in the first commit.',
      'Click the diff icon beside a file to inspect its changes. J and K browse the files that matched when the preview opened. Press 1 or 2 to place the file in the first or second commit. You can inspect each group’s patches again in the read-only review.',
      'In a split preview, press Ctrl/Cmd+F and type a phrase. Enter or F3 finds the next matching line across pages. Hold Shift to go back. Escape clears a query in the search field or closes the preview with your file choices intact.',
      'Use Undo and Redo to revisit up to 20 changes to the split paths or commit order. Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z work in these lists. Run structural operations separately from signing. The final file tree stays identical.',
    ],
  },
  {
    title: 'Choose a signing identity',
    key: 'profile',
    target: 'profile',
    copy: [
      'Open Signing profile. Fill identity from… offers Git settings, history and OpenPGP user IDs. Search by name, email and source in any order or filter by source. Paste identity… lets you check a Name <email> line and match counts before using it. Copy identity takes the exact pair. These actions leave the key alone. Both name and email must match the same author or committer. Counts reflect the match rule and loaded history.',
      'Inspect matches groups examples by author only, committer only and both roles. Use this rule updates the draft. Compare similar identities can reveal a different spelling or capitalization even when some commits already match.',
      'Compare Author, Committer and Either counts before choosing a rule. Either counts a matching commit once. Trim extra whitespace removes spaces around a name or email. Review identity edits compares a new profile with its starting values. Review profile edits lets you restore saved fields. Restoring the key also restores its saved source. Test the signer again after edits.',
      'Search keys by fingerprint, user ID, SSH comment or source. Filter across both signing methods by availability, source, Git default or email on an OpenPGP key. Use Find by fingerprint before choosing a key or Compare fingerprint to highlight differences. Show key details reveals additional user IDs and fingerprint differences. You can copy the full public fingerprint. OpenPGP digits can include spaces. SSH fingerprints are case-sensitive. Select a matching local key explicitly. Switching methods remembers each choice for this draft. Test signing signs and verifies a fixed message locally.',
      'Save signing profile updates this repository only. Worktrees and app channels share the profile. If it changes elsewhere, compare the saved values with your draft. Choose Keep my edits to continue or Reload profile to replace the draft. Check your local signer again.',
    ],
  },
  {
    title: 'Find a missing key',
    target: 'profile',
    copy: [
      'For OpenPGP, choose the primary fingerprint. A usable signing subkey can sign with an offline primary. Browse for another GnuPG installation and check graphical pinentry if the prompt is missing.',
      'For SSH, choose a .pub file that matches an agent key or a local pair. OpenSSH and agent status shows the selected client. Check the desktop agent connection, unlock the agent and choose Find local keys. Private key operations stay with the signing tool.',
      'If a key pair moved, choose its new location explicitly. Check the full fingerprint and source, test signing and save the profile again.',
    ],
  },
  {
    title: 'Verify and register a public key',
    target: 'profile',
    copy: [
      'An icon means a signature is present. Verify checks it against the saved key. For SSH commits it also honors the Git revocation file, even if Test signing succeeds.',
      'Copy public key copies the public block or SSH line to register with your Git host. GitHub requires SSH signing registration even for an authentication key. For GPG, check the committer email against the key and your verified GitHub addresses. Local verification does not guarantee a host badge.',
    ],
  },
  {
    title: 'Move a signing profile',
    target: 'profile',
    copy: [
      'Export saved profile writes the identity, fingerprint and matching rule to JSON. Keep the file private. A GPG export includes a program hint. An SSH export omits paths and key bytes.',
      'Import profile opens a draft. Choose a trusted local signer, test it and review the settings before saving. Existing v1 and v2 OpenPGP profiles are supported. Older builds may not read v3 SSH profiles.',
    ],
  },
  {
    title: 'Review signatures',
    key: 'signatures',
    target: 'workspace',
    copy: [
      'Use Select… to verify visible or selected signatures. Verified shows matches. Needs review shows checked signatures that did not verify with the saved key. Use Sign on a commit or choose a signature action in the editor.',
      'To sign the entire current branch, finish profile changes and close the selective editor. Choose Preview history signing. Review the saved identity, fingerprint, replacements and renewals. Copy summary includes the identity and fingerprint.',
      'Inspect commits lists original IDs by first signature, replacement, re-signing or parent change alone. Inspect replacements goes straight to signatures at risk. Filter by ID prefix or press Enter to search Git by message, author or committer from the original tip. Find more reads the next page. Only listed originals appear. Inspect a row to check Profile match or copy an identity.',
      'Enter a match number or copy the matching IDs. With the list focused, use J and K to move and V to mark a loaded entry Viewed. N and Shift+N step through unviewed entries. Hide viewed keeps your place in this preview. The list shows up to 10,000 IDs per action. Totals and the check at Apply cover all commits.',
      'A signature from a different key may still be valid. Leave the plan unapplied to preserve it. Removing a signature requires a matching identity and verification with the saved key.',
    ],
  },
  {
    title: 'Apply the reviewed plan',
    copy: [
      'Editing a commit changes its ID and affected descendant IDs. Coordinate before rewriting a shared branch. Keep the app open and check for a signing prompt.',
      'Git Autopen uses the reviewed signing profile and verifies new signatures. It stops if a rewrite would accidentally collapse distinct commits across a merge. If the saved profile or any planned signing action changes, review a fresh preview. The backup and branch update happen in one transaction. Pushing is a separate action.',
    ],
  },
  {
    title: 'When a preview is blocked',
    key: 'blocked',
    target: 'checkRepository',
    copy: [
      'Use Check repository on Overview before you start an edit. It checks the current branch, tracked changes, Git operations and repository state without requiring a signing profile. It reports the first blocker. For tracked changes, check the first six entries for staged, unstaged or conflicted paths. For more detail, open Tracked changes. Filter the first 1,000 paths by name or status. Check rows, Shift-click a range or Select matches across pages. Copy selected includes checked rows outside the filter. A successful refresh clears the selection. Long names may be shortened. The list and copied errors can include private paths. Fix the issue in Git and choose Check again. A preview still checks your specific changes.',
      'Finish pending Git operations, commit or stash tracked changes and use a complete branch checkout. Signed nonmatching descendants, affected signed merge tags, replacement objects and grafts can prevent safe rewriting.',
    ],
  },
  {
    title: 'Recover an original tip',
    key: 'backups',
    target: 'backups',
    copy: [
      'In Backups, filter by branch, ref, commit ID or date. Compare with HEAD checks a saved tip against the current commit and keeps an open draft or review intact. Identical files can have different histories. Browse shows the old commits.',
      'Latest per branch shows the newest matching dated backup on each branch. Distinct tips hides repeated saves of one tip on a branch. Date filters include both days and skip undated backups. Show backup, Show source and Show pin locate the exact entry. Use ↑ and ↓ to move between rows, Enter on Details to inspect a tip and Escape to return to search.',
      'In Details, Older tip and Newer tip step through distinct saves on this branch when the dates are clear. Back to results restores your filters and page. Compare previous tip compares with the preceding distinct save. Compare commit details shows differences even when the files match. Signature headers alone cannot prove validity. Choose Pin for comparison, then Compare with pin on another backup. The pin stays available across filters and pages until you clear it, the backup changes or you switch folders.',
      'Undo rewrite and Redo rewrite work on the last confirmed rewrite until you leave the repository. Overview → Show saved tip opens the source backup. Both actions require an unchanged branch tip and file tree, verify the source backup and save another backup.',
      'Choose Create recovery branch to keep an older tip under a new name without changing your checkout. If the reply is interrupted, the app checks the requested branch. Use Refresh if the backup list is unavailable.',
    ],
  },
  {
    title: 'Inspect an interrupted rewrite',
    key: 'pending',
    target: 'backups',
    copy: [
      'Git may already have finished. Reopen the same folder in the same installation and choose Inspect outcome before retrying. Copy refs and tips puts both ref names and expected commit IDs on the clipboard. Compare them with the branch and backup.',
      'Keep the local record until you have checked the result, even if Git confirmed the rewrite and only cleanup failed. Dismiss record clears the notice without changing Git history.',
    ],
  },
  {
    title: 'Resume a workspace',
    target: 'repositories',
    copy: [
      'Press Ctrl/Cmd+Shift+O or select the repository name in the top bar to switch folders, remove a recent entry or close the repository. Use the pencil or press F2 on a recent folder to give it a label. Search by name, label or path. The path stays visible and the folder name on disk stays the same. Git Autopen remembers eight folders. Pin up to seven at the top, leaving space for a new one. Choose a pin number to set the order. Removing or clearing entries removes their labels and pins.',
      'The window title shows the current repository label and branch, or Detached HEAD. Choose Show in folder from Overview or Actions to locate the repository in your file manager. Right-click a field to edit text or a text selection to copy it. Commit rows have their own menu.',
      'Overview → Last history view shows loaded and selected counts. Return via the focused commit or choose Copy view summary to copy the IDs, subject and counts.',
      'Settings → General can reopen your last trusted worktree after checking the folder and Git directories. Removing that folder prevents automatic reopening. A matching history snapshot restores up to ten pages with your search, selection and comparison pin. For larger views the focus, selection and scroll position must fit in the first 2,400 commits. Window position, zoom, sidebar, inspector width and diff layout are saved separately.',
      'When Reopen last workspace is on, this window also remembers history views for recent folders as you switch. In Actions, choose Previous repository to go back. Only the last workspace can reopen after you quit. Edits, reviews and undo permissions never travel with a view.',
    ],
  },
  {
    title: 'Recover unfinished edits',
    key: 'draft',
    target: 'workspace',
    copy: [
      'Choose Keep draft when closing or switching repositories. Overview and the History guide show save status and offer Import draft and Export draft. If saving fails, keep the app open and retry or export a private copy.',
      'View draft shows the saved branch, tip, selected IDs, edits and any signing profile. Unused text comes from a message mode you left. You can look through individual overrides or copy saved text even when the checkout has changed. View current draft inspects your unsaved work.',
      'Press Ctrl/Cmd+F to find individual overrides by ID or text, including unused messages. Enter and Shift+Enter move between matches. Escape clears the search. Group settings returns to the shared fields. View inactive edits reveals metadata excluded from a structural operation. Inactive structural edits lists any unused paths, messages or commit order.',
      'Press Ctrl/Cmd+Shift+F to find text in the current entry, including long fields, paths and profile details. If there are no overrides, Ctrl/Cmd+F works too. Enter or Shift+Enter opens the relevant part of a long field. Copy takes the full value unless it exceeds the clipboard limit. For larger fields, copy a part at a time or export the draft. Viewing a draft leaves the recovery copy intact.',
      'Reopen the same worktree and choose Recover draft. Check any interrupted rewrite first. Recovery checks the branch, tip and commits. If the branch moved, export the draft to keep your text. For a combined draft, save a complete copy to recover just the profile. Always review a fresh preview.',
      'Discarding a draft leaves the saved profile and Git history intact. If the app cannot remove the recovery copy when closing, it may appear again.',
    ],
  },
  {
    title: 'Locate an unreadable draft',
    key: 'unreadable',
    copy: [
      'Choose Show in folder and save a private copy before making changes. Restore access or use the version that saved the draft. Check again reads the same worktree’s copy. A missing, damaged or mismatched copy stays protected from autosave.',
      'After a successful check, choose Recover draft and review the edits. Discard permanently removes the local copy after confirmation.',
    ],
  },
  {
    title: 'Cancel a slow read',
    copy: [
      'Long operations can show activity on the taskbar or Dock. Elapsed time appears after five seconds. If a preview, signing run or rewrite takes over ten seconds and finishes in the background, the window can flash until you return. Hover over a temporary notice to pause its timer, or click to close it.',
      'Press Escape while Cancel is available to stop a slow read or preview and keep editing. Let writes finish. Canceling a refresh after a write leaves the completed change and its backup in place.',
    ],
  },
  {
    title: 'Customize the app',
    key: 'settings',
    target: 'general',
    copy: [
      'Press F5 to refresh History, Backups, Tracked changes or diagnostics, or check the repository from Overview. The same confirmation prompts apply.',
      'Change Zoom in Settings → General or choose Zoom in, Zoom out or Reset zoom in Actions. Press Ctrl++ or Ctrl+= to zoom in, Ctrl+- to zoom out and Ctrl+0 for 100%. The number pad works too. Use ⌘ on macOS. Custom shortcuts take priority. Zoom ranges from 80% to 150% and stays with the window layout.',
      'The workspace follows your system’s light, dark or high contrast appearance. Set spacing, the time zone for commits and backups, and defaults for new profiles globally or for this worktree. Choose Use global to remove an override.',
      'Search Settings by task or shortcut and press Enter to focus a control. Use F3 and Shift+F3 to step between matches. Choose Back to results or press Alt+Left to return to your search. Customized shows global changes, changed shortcuts and explicit worktree overrides. Search for “customized global” or “customized project” to narrow the list. In General you can restore one global choice at a time.',
      'In Shortcuts, choose Find by key and press a shortcut to locate its command. The command and its binding stay unchanged. Escape cancels lookup. Filter by Unassigned to find commands without keys or Replaces built-in to see which shortcuts take priority. Copy shown shortcuts takes the filtered list. Use ↑, ↓, Home or End to navigate. If keys conflict, Show command takes you to the current binding. Swap shortcuts exchanges two keys. Move shortcut here leaves the previous command unassigned. Clear or Restore affects one command. Restore shortcuts resets all bindings.',
      'Both channels share the new preferences format. Settings are copied once from older builds. Version 0.4.0 keeps its own settings and update permissions. If another window changed them, reopen Settings before retrying. Export or import them in General. Restore defaults keeps recent folders, signing profiles, Git history and recovery records.',
    ],
  },
  {
    title: 'Check spelling in several languages',
    key: 'editor',
    target: 'editor',
    copy: [
      'Spell checking is on by default and runs locally. Turn it on or off in Settings → Editor. On macOS, choose spelling languages in System Settings → Keyboard.',
      'On Windows and Linux, the default follows your system language at launch, with US English as a fallback. Select Choose languages… to search and select one or more dictionaries. Filtering keeps your selections. Choose Save languages to keep this list even if your system language changes. Select Use system language to restore the default.',
      'Sizes cover full dictionaries. While checking is on, missing dictionaries download automatically from Google. Installed languages may need no download. If a download fails, reconnect and select Retry download. Turning checking off keeps your choices and cached dictionaries.',
    ],
  },
  {
    title: 'Get updates',
    key: 'updates',
    target: 'updates',
    copy: [
      'Choose manual checks or allow GitHub checks at startup and every six hours. Stable is the default. Select View update or open Settings → Updates for What’s New, channel selection and manual checks.',
      'In What’s New, switch between running and offered notes. Use Ctrl/Cmd+F and F3 or Shift+F3 to find text. Returning to unchanged notes restores your place until you close What’s New. A background check leaves open notes in place. Notifications and automatic installer downloads have separate switches. Paused means a preference needs automatic checks to take effect. Importing preferences asks separately before enabling new automatic checks or downloads. Turn off automatic checks or downloads to stop an automatic transfer. Keep your build if compatibility is uncertain.',
    ],
  },
  {
    title: 'Install or remove a build',
    target: 'updates',
    copy: [
      'Choose Download and verify or use a verified background download. Later keeps the file in Downloads. Check again after reopening to reuse it. Show in folder locates the verified file without interrupting edits. Older installers stay in Downloads until you remove them.',
      'Finish edits and resolve pending rewrites before choosing Update and Restart. Git Autopen checks the installation, downloads the current version from GitHub for recovery and verifies both packages. You can cancel until the app closes.',
      'Stable and Nightly use the same app, shortcuts, settings and workspace data. You can switch back to a lower Stable version. Linux needs pkexec and a desktop authorization agent. Linux and macOS may ask for permission to install or restore the app.',
      'If the new version cannot start, Git Autopen tries to restore the previous version. After an interruption, check the running version in Settings → Updates before retrying. If neither version starts, repair it with the matching installer from Releases and keep your app data.',
      'Removing the app keeps local data by default. On Windows you can separately confirm deletion of this installation’s records and drafts. Repositories, keys and shared preferences stay in place.',
    ],
  },
  {
    title: 'Get help',
    key: 'support',
    target: 'support',
    copy: [
      'Use Settings → Support to report a bug or suggest an improvement on GitHub. The local diagnostic log contains only times, actions and outcomes for the last 80 events.',
      'Search by time, action or outcome. View update activity in Updates shows related events. Latest failure shows all failures for the most recent failed action. This launch limits events to the current session. Follow a failed update to Support and choose Show all outcomes to check for a later success. Review the result before sharing. Copy support summary includes the version, channels and visible events. Nothing is attached automatically.',
    ],
  },
].map((topic) => ({ ...topic, keywords: guideKeywords(topic.copy.join(' ')) }))

// Index common shortcut spellings without repeating them in each topic.
function guideKeywords(copy) {
  return copy.replace(/Ctrl\/Cmd\+([\w+]+)/g, (shortcut, key) =>
    [
      shortcut,
      'Ctrl+' + key,
      'Cmd+' + key,
      '⌘' + key.replace('Shift+', '⇧'),
    ].join(' '),
  )
}

function helpTopic() {
  if (model.error && model.checkFailed) return 'blocked'
  if (model.pending) return 'pending'
  if (model.recoveryDraft)
    return model.recoveryDraft.unreadable ? 'unreadable' : 'draft'
  if (model.page === 'settings')
    return ['editor', 'updates', 'support'].includes(model.section)
      ? model.section
      : 'settings'
  if (model.page === 'workspace') {
    if (model.review || model.result) return 'signatures'
    return hasDraft() ? 'draft' : 'start'
  }
  if (model.page === 'history') {
    if (content.querySelector('.edit-review')) return 'review'
    if (content.querySelector('.subject-list')) return 'edit'
    const operation = content.querySelector('#edit-operation')
    if (operation) return operation.value === 'edit' ? 'edit' : 'structure'
    if (content.querySelector('#patchView')) return 'diff'
    if (
      document.activeElement?.matches(
        '#selectionTools, [data-h=selection], [data-h=toggleVisible]',
      )
    )
      return 'selection'
  }
  return model.page === 'guide' ? 'navigation' : model.page
}

// Reuse the guide without navigating away from the editor or rebuilding the page.
function showContextHelp() {
  const dialog = document.querySelector('#contextHelp')
  const select = dialog.querySelector('#helpTopic')
  const body = dialog.querySelector('#helpText')
  const topic = helpTopic()
  const query = dialog.querySelector('#helpQuery')
  const count = dialog.querySelector('#helpCount')
  const previous = dialog.querySelector('#helpPrevious')
  const next = dialog.querySelector('#helpNext')
  const guide = dialog.querySelector('#helpGuide')
  let search
  function showTopic() {
    const total = select.length
    select.disabled = guide.disabled = !total
    previous.disabled = next.disabled = total < 2
    count.textContent = total
      ? `${select.selectedIndex + 1} of ${total}`
      : '0 topics'
    body.innerHTML = total
      ? guideTopics[Number(select.value)].copy
          .map((paragraph) => `<p>${search.highlight(paragraph)}</p>`)
          .join('')
      : '<p>No matching help topics. Try a shorter search or clear the filter.</p>'
    body.scrollTop = 0
  }
  function filterTopics() {
    search = guideSearch(query.value)
    select.innerHTML = guideTopics
      .map((item, index) =>
        search.matches(item)
          ? `<option value="${index}" ${item.key === topic ? 'selected' : ''}>${escape(item.title)}</option>`
          : '',
      )
      .join('')
    showTopic()
  }
  function step(direction) {
    if (!select.length) return
    select.selectedIndex =
      (select.selectedIndex + direction + select.length) % select.length
    showTopic()
  }
  query.value = ''
  query.oninput = filterTopics
  select.onchange = showTopic
  previous.onclick = () => step(-1)
  next.onclick = () => step(1)
  dialog.onkeydown = (event) => {
    if (event.isComposing) return
    if (shortcutCombination(event) === 'F') {
      event.preventDefault()
      query.focus()
      query.select()
    } else if (event.key === 'Escape' && query.value) {
      event.preventDefault()
      query.value = ''
      filterTopics()
      query.focus()
    } else if (
      (event.key === 'Enter' && event.target === query) ||
      event.key === 'F3'
    ) {
      event.preventDefault()
      step(event.shiftKey ? -1 : 1)
    }
  }
  filterTopics()
  dialog.querySelector('#helpClose').onclick = dialog.querySelector(
    '#helpReturn',
  ).onclick = () => dialog.close()
  guide.onclick = () => {
    const index = Number(select.value)
    dialog.close()
    openGuideTopic(index)
  }
  showWorkspaceDialog(dialog)
}

async function openGuideTopic(index) {
  if (model.page !== 'guide') await actions.guide()
  const topic = document.getElementById('guide-' + index)
  if (!topic) return
  filterGuide('')
  topic.open = true
  const summary = topic.querySelector('summary')
  summary.focus({ preventScroll: true })
  summary.scrollIntoView({ block: 'start' })
}
function guideDestinations() {
  return guideTopics.map(({ title, keywords }, i) => ({
    label: title,
    kind: 'History guide',
    hint: 'Open topic',
    graphic: 'book-open',
    keywords,
    open: () => openGuideTopic(i),
  }))
}

function guideLink(target) {
  if (!target) return ''
  const section = Object.hasOwn(sections, target)
  const labels = {
    checkRepository: 'Check repository',
    findActions: 'Open Actions',
    goTo: 'Open Go to',
    repositories: 'Switch repository',
  }
  if (!model.repo && !section && !['findActions', 'goTo'].includes(target))
    return ''
  const label = section
    ? sections[target] + ' settings'
    : labels[target] || 'Open ' + pages[target]
  return `<button type="button" class="link guide-link" data-${section ? 'section' : 'action'}="${target}">${label}${glyph('arrow')}</button>`
}

function guideKey(event) {
  if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing)
    return false
  const query = document.querySelector('#guideQuery')
  const { target, key } = event
  if (!query || !(target === query || target.matches?.('.guide-block summary')))
    return false
  if (key === 'Escape') {
    if (target === query) filterGuide('')
    query.focus()
    query.select()
    return true
  }
  const enter = target === query && key === 'Enter'
  const find = key === 'F3' && !!query.value.trim()
  if (!enter && !find && key !== 'ArrowDown' && key !== 'ArrowUp') return false
  const topics = [
    ...content.querySelectorAll('.guide-block:not([hidden]) summary'),
  ]
  const back = key === 'ArrowUp' || ((enter || find) && event.shiftKey)
  const index =
    target === query ? (back ? topics.length : -1) : topics.indexOf(target)
  const next =
    topics[index + (back ? -1 : 1)] || (find && topics.at(back ? -1 : 0))
  if (next) {
    if (enter || find) next.parentElement.open = true
    next.focus({ preventScroll: true })
    next.scrollIntoView({ block: 'start' })
  } else query.focus()
  return true
}

// Keep searches in this workspace only. Filtering temporarily opens matches.
let guideMemory
function originalExpansion(topic) {
  return topic?.dataset.original === undefined
    ? topic?.open
    : topic.dataset.original === 'true'
}
function rememberGuide() {
  const input = content.querySelector('#guideQuery')
  if (!input) return
  guideMemory = {
    query: input.value,
    open: Array.from(
      content.querySelectorAll('.guide-block'),
      originalExpansion,
    ),
  }
}
function guideView() {
  const query =
    content.querySelector('#guideQuery')?.value ?? guideMemory?.query ?? ''
  return (
    title('History guide', 'Find a task, keyboard shortcut or recovery step.') +
    `<section class="panel guide-list">
    <div class="list-tools">
      <label class="list-filter">${glyph('search')}<input type="search" id="guideQuery" aria-label="Search history guide" placeholder="Search topics and instructions" value="${escape(query)}" spellcheck="false" maxlength="200" autocomplete="off"></label>
      <span id="guideCount" role="status"></span>
      ${button('toggleGuide', 'Expand all', null, 'mini quiet')}
    </div>
    <p class="list-message" id="noTopics" hidden>No matching topics. Try a shorter search or clear the filter.</p>
    ${guideTopics
      .map(({ title, copy, expanded, target }, i) => {
        const prior = content.querySelector('#guide-' + i)
        const open =
          originalExpansion(prior) ?? guideMemory?.open[i] ?? expanded
        return `<details id="guide-${i}" class="guide-block" ${open ? 'open' : ''}>
        <summary><span>${escape(title)}</span>${glyph('fold')}</summary>${copy.map((paragraph) => `<p>${escape(paragraph)}</p>`).join('')}${guideLink(target)}</details>`
      })
      .join('')}</section>` +
    (model.repo ? draftTools() : '') +
    (model.recent.length
      ? `<div class="panel pad section"><h3>Recent repositories</h3>
      <p class="hint">Clear all recent folders, labels and pins for this installation. Your repositories and drafts stay in place.</p>
      ${button('clearRecent', 'Clear recent list', 'history')}</div>`
      : '')
  )
}

function guideSearch(value) {
  const terms = [
    ...new Set(value.trim().toLowerCase().split(/\s+/).filter(Boolean)),
  ]
  const pattern = terms.length
    ? new RegExp(
        '(' +
          terms
            .flatMap((term) => [
              term
                .replace(/^⌘⇧/, 'ctrl/cmd+shift+')
                .replace(/^(?:ctrl\+|cmd\+|⌘)(?=.)/, 'ctrl/cmd+'),
              term,
            ])
            .map((term) => RegExp.escape(term))
            .join('|') +
          ')',
        'iu',
      )
    : null
  return {
    active: !!pattern,
    matches({ title, keywords }) {
      const text = (title + ' ' + keywords).toLowerCase()
      return terms.every((term) => text.includes(term))
    },
    highlight(original) {
      if (!pattern) return escape(original)
      return original
        .split(pattern)
        .map((part, index) =>
          index % 2 ? '<mark>' + escape(part) + '</mark>' : escape(part),
        )
        .join('')
    },
  }
}

function filterGuide(value) {
  const input = document.querySelector('#guideQuery')
  if (!input) return
  if (input.value !== value) input.value = value
  const search = guideSearch(value)
  const list = content.querySelectorAll('.guide-block')
  for (const [i, el] of list.entries()) {
    el.hidden = !search.matches(guideTopics[i])
    if (search.active) {
      el.dataset.original ??= String(el.open)
      el.open = !el.hidden
    } else if (el.dataset.original !== undefined) {
      el.open = el.dataset.original === 'true'
      delete el.dataset.original
    } else continue
    if (!el.hidden) {
      for (const node of el.querySelectorAll('summary span, p')) {
        node.innerHTML = search.highlight(node.textContent)
      }
    }
  }
  const count = content.querySelectorAll('.guide-block:not([hidden])').length
  content.querySelector('#guideCount').textContent =
    count + (count === 1 ? ' topic' : ' topics')
  content.querySelector('#noTopics').hidden = !!count
  guideLabel()
}
function guideLabel() {
  const button = content.querySelector('[data-action=toggleGuide]')
  if (!button) return
  const shown = content.querySelectorAll('.guide-block:not([hidden])')
  button.hidden = !shown.length
  button.textContent = Array.from(shown).every((el) => el.open)
    ? 'Collapse all'
    : 'Expand all'
}
function toggleGuide() {
  const shown = content.querySelectorAll('.guide-block:not([hidden])')
  const expand = Array.from(shown).some((el) => !el.open)
  for (const topic of shown) topic.open = expand
  guideLabel()
}
