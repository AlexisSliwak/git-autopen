'use strict'

function commandHint(action) {
  const key = model.preferences.global.shortcuts[action]
  return [commandNames[action], key && shortcutLabel(key)]
    .filter(Boolean)
    .join(' · ')
}

// Keep the MRU index used by the main process even when pins change display order.
function recentEntries() {
  return model.recent
    .map((entry, index) => ({ ...entry, index }))
    .sort((a, b) =>
      a.pinned && b.pinned
        ? a.pinPosition - b.pinPosition
        : Number(!!b.pinned) - Number(!!a.pinned),
    )
}

function destinations() {
  return [
    ...recentEntries()
      .filter((r) => r.dir !== model.repo?.dir)
      .map(({ dir, label, name, index, pinned }) => ({
        label: label || name,
        hint: dir,
        kind: 'Recent repository',
        graphic: pinned ? 'pin' : 'folder-git-2',
        open: () => actions.recent(index),
      })),
    ...workspaceDestinations(),
    ...contextActions(),
    ...settingsDestinations(),
    ...guideDestinations(),
  ]
}
function actionDestinations() {
  return [
    ...contextActions(),
    ...workspaceDestinations(),
    ...settingsDestinations(),
    ...guideDestinations(),
  ]
}
function workspaceDestinations() {
  const pages = [
    ['pick', 'Open repository', 'folder-open'],
    ...(model.repo
      ? [
          ['workspace', 'Overview', 'panels-top-left'],
          ['history', 'History', 'git-branch'],
          ['profile', 'Signing profile', 'key-round'],
          ['backups', 'Backups', 'archive'],
        ]
      : []),
    ['guide', 'History guide', 'book-open'],
  ]
  return [
    ...pages.map(([action, label, graphic]) => ({
      label,
      graphic,
      kind: 'Workspace',
      hint: commandHint(action),
      open: actions[action],
    })),
    ...Object.entries(sections).map(([section, name]) => ({
      label: section === 'shortcuts' ? 'Keyboard shortcuts' : name,
      hint: {
        general: 'Preferences and project overrides',
        editor: 'Spell checking and languages',
        updates: 'Versions and release channels',
        shortcuts: 'Key bindings',
        support: 'Diagnostics, report a bug or suggest an improvement',
      }[section],
      kind: 'Settings',
      graphic: 'sliders',
      open: () => settingsSection(section),
    })),
  ]
}

// A match is never a command name. Keep write actions and confirmations out
// of search results. For those workflows, reveal the relevant controls.
function contextActions() {
  const items = []
  const foldersHint = shortcutOwner('Shift+O')
    ? 'Manage pinned and recent folders'
    : 'Manage recent folders · ' + shortcutLabel('Shift+O')
  const add = (label, graphic, hint, open, kind = 'Workspace', keywords = '') =>
    items.push({ label, graphic, hint, open, kind, keywords })

  add('Zoom in', 'plus', shortcutLabel('+'), () => zoom('in'))
  add('Zoom out', 'minus', shortcutLabel('−'), () => zoom('out'))
  add(
    'Reset zoom',
    'refresh-cw',
    shortcutOwner('0') ? '100%' : shortcutLabel('0'),
    () => zoom('reset'),
  )
  add(
    'Open by path',
    'folder-open',
    shortcutOwner('L') ? 'Enter a folder path' : shortcutLabel('L'),
    actions.location,
    'Workspace',
    'paste repository folder directory',
  )
  add(
    'Help for this view',
    'book-open',
    'F1',
    actions.contextHelp,
    'Workspace',
    'guide instructions quick help',
  )
  if (model.page === 'history') {
    if (content.querySelector('#selectionTools:enabled option[value=paste]'))
      add(
        'Paste commit IDs',
        'list-checks',
        'Add loaded commits by ID or copied summary',
        historyWorkspace.pasteSelection,
        'History',
      )
    const controls = [
      ['morePages', 'Load 2,400 more commits', 'down', 'Load up to ten pages'],
      [
        'filters',
        'Filter loaded commits',
        'filter',
        'Search by author, committer and date',
      ],
      [
        'selection',
        'Show selected commits',
        'filter',
        'Include hidden selections',
      ],
      ['resumeGraph', 'Back to graph', 'previous', 'Restore previous filters'],
      [
        'showNeighbors',
        'Show context around matches',
        'history',
        'See nearby commits',
      ],
      [
        'revealResult',
        'Show in history',
        'git-branch',
        'Find the focused result in the unfiltered graph',
      ],
      [
        'matchOnly',
        'Show matching commits only',
        'filter',
        'Hide nonmatching rows',
      ],
      ['previousMatch', 'Previous matching commit', 'up', 'Shift+F3'],
      ['nextMatch', 'Next matching commit', 'down', 'F3'],
      [
        'findOlder',
        'Find older matches',
        'down',
        'Search up to ten more pages',
      ],
      [
        'selectMatches',
        'Select matching commits',
        'list-checks',
        'Add matches to the selection',
      ],
      [
        'deselectMatches',
        'Deselect matching commits',
        'list-checks',
        'Keep other selections',
      ],
      [
        'undoSelection',
        'Undo selection change',
        'undo',
        'Restore last selection',
      ],
      [
        'redoSelection',
        'Redo selection change',
        'redo',
        'Reapply last selection',
      ],
      ['copySelection', 'Copy selected commit IDs', 'copy', 'Full IDs'],
      ['compare', 'Compare selected commits', 'diff', 'Open changes'],
      ['comparePin', 'Compare with pinned commit', 'diff', 'Open changes'],
      [
        'compareDetails',
        'Compare commit details',
        'commit',
        'Inspect messages, people, dates and trees',
      ],
      ['files', 'Show commit changes', 'diff', 'Inspect patch'],
      ['copyId', 'Copy commit ID', 'copy', 'Full ID of focused commit'],
      ['copyMessage', 'Copy commit message', 'copy', 'Full message'],
      ['help', 'History keyboard shortcuts', 'keyboard', 'Show or hide hints'],
    ]
    for (const [id, label, graphic, hint] of controls) {
      const enabled = () =>
        content.querySelector(
          `[data-h="${id}"]:not(:disabled):not([hidden]):not([aria-disabled=true])`,
        )
      if (enabled())
        add(
          label,
          graphic,
          hint,
          () => {
            const input =
              id === 'filters' && content.querySelector('#historyPerson')
            if (input && input.offsetWidth) input.focus()
            else enabled()?.click()
          },
          'History',
        )
    }
    for (const [tab, label, graphic] of [
      ['refs', 'Browse branches, tags and backups', 'git-branch'],
      ['events', 'Search HEAD reflog', 'history'],
      ['stashes', 'Browse stashes', 'archive'],
    ])
      if (model.repo && content.querySelector('#historyScope'))
        add(
          label,
          graphic,
          'Go to',
          () => historyWorkspace.finder(tab),
          'History',
        )
  }
  if (model.repo) {
    add(
      'Tracked changes',
      'list-checks',
      'Inspect staged, unstaged and conflicted paths',
      actions.trackedFiles,
      'Workspace',
      'index unmerged status worktree modified files',
    )
    add(
      'Check repository',
      'list-checks',
      'Check the current branch, unfinished operations and tracked changes',
      actions.checkRepository,
      'Workspace',
      'rewrite ready safety status',
    )
    if (historyWorkspace.hasEditor())
      add(
        'Resume history edits',
        'edit',
        'Open the current editor',
        resumeEditor,
        'Drafts',
      )
    if (model.draft?.dirty)
      add(
        'Resume signing profile',
        'key-round',
        'Review unsaved changes',
        actions.profile,
        'Drafts',
      )
    if (model.pending)
      add(
        'Inspect interrupted rewrite',
        'scan-line',
        'Review branch and backup',
        () => revealControl('[data-action=acknowledge]'),
        'Recovery',
      )
    if (model.recoveryDraft)
      add(
        model.recoveryDraft.unreadable
          ? 'Review unreadable draft'
          : 'Recover unfinished work',
        'history',
        'Review local draft',
        revealDraftNotice,
        'Recovery',
        model.recoveryDraft.unreadable
          ? 'check again show in folder'
          : 'export',
      )
    else if (hasDraft()) {
      add(
        'View current draft',
        'edit',
        'Check or copy unsaved edits',
        actions.viewCurrentDraft,
        'Drafts',
      )
      add(
        'Export draft',
        'download',
        'Open draft tools',
        () => showDraftTools('exportDraft'),
        'Drafts',
      )
    } else if (!historyWorkspace.hasEditor() && !model.pending)
      add(
        'Import draft',
        'folder-open',
        'Open draft tools',
        () => showDraftTools('importDraft'),
        'Drafts',
      )
    if (model.reversal)
      add(
        model.reversal.redo ? 'Review redo rewrite' : 'Review undo rewrite',
        'history',
        'Open Backups',
        actions.backups,
        'Recovery',
      )
    if (!model.pending && !model.recoveryDraft)
      add(
        'Preview history signing',
        'scan-line',
        model.draft?.dirty
          ? 'Review profile first'
          : historyWorkspace.hasEditor()
            ? 'Resume history edits'
            : model.repo.profile
              ? commandHint('preview')
              : 'Choose a signing profile',
        actions.preview,
        'Signing',
      )
    const signingPlan = model.result || model.review
    if (signingPlan?.changes.length) {
      add(
        model.result ? 'Inspect original commits' : 'Inspect commits to sign',
        'scan-line',
        'Find by action or original ID',
        actions.inspectSigning,
        'Signing',
        'affected descendants',
      )
      if (signingPlan.replacements)
        add(
          'Inspect replacements',
          'fingerprint',
          'Check existing signatures',
          actions.inspectReplacements,
          'Signing',
        )
    }
    add('Copy repository path', 'copy', model.repo.dir, actions.copyPath)
    add('Show in folder', 'folder-open', model.repo.dir, actions.showInFolder)
    if (model.repo.branch)
      add(
        'Copy branch name',
        'git-branch',
        model.repo.branch,
        actions.copyBranch,
      )
    add(
      'Switch or close repository',
      'folder-git-2',
      foldersHint,
      actions.repositories,
    )
    const previous = model.recent.findIndex(({ dir }) => dir !== model.repo.dir)
    if (previous >= 0) {
      const { name, dir, label } = model.recent[previous]
      add(
        'Previous repository · ' + (label || name),
        'previous',
        dir,
        () => actions.recent(previous),
        'Workspace',
        'switch back',
      )
    }
  }
  if (model.page !== 'workspace' || model.repo)
    add(
      model.collapsed ? 'Show sidebar' : 'Hide sidebar',
      'panel-left',
      commandHint('toggleRail'),
      actions.toggleRail,
    )
  if (!model.repo)
    add(
      'Open repository switcher',
      'folder-open',
      foldersHint,
      actions.repositories,
    )
  return items
}
function revealControl(selector) {
  const target = content.querySelector(selector)
  if (target) {
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest' })
  }
}
function revealDraftNotice() {
  revealControl(
    model.pending
      ? '[data-action=acknowledge]'
      : model.recoveryDraft?.unreadable
        ? '.draft-notice'
        : '[data-action=restoreWork]',
  )
}
async function resumeEditor() {
  if (model.page !== 'history') await actions.history()
  if (model.page !== 'history' || !historyWorkspace.hasEditor()) return
  content.querySelector('#inspector [data-h=edit]')?.click()
  revealControl('#editForm :is(input,textarea,select):enabled, .edit-review h2')
}
async function showDraftTools(action) {
  if (model.page !== 'workspace' && model.page !== 'guide')
    await actions.workspace()
  revealControl(`[data-action="${action}"]`)
}
