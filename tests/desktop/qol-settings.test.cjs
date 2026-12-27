const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  diagnosticView,
  installerSize,
  matchingSettings,
  settingNeighbors,
  settingsDestinations,
  releaseNoteMatch,
  releaseNoteSource,
  shortcutCombination,
  shortcutReference,
  supportSummary,
  updateCommandResult,
  updateFailureAction,
  updatePolicy,
} = require('../../desktop/renderer/settings.js')
const { Preferences, defaults } = require('../../desktop/preferences.cjs')

function settings(repo, mac = false) {
  return settingsDestinations(
    {
      repo,
      preferences: {
        global: defaults,
        defaultShortcuts: defaults.shortcuts,
        overrides: {},
      },
    },
    mac,
  )
}

test('customizations include cleared shortcuts and explicit overrides, even when they match global values', () => {
  const preferences = {
    global: {
      ...defaults,
      shortcuts: { ...defaults.shortcuts, pick: 'K', preview: '' },
    },
    defaultShortcuts: defaults.shortcuts,
    overrides: { dates: 'local', density: 'compact' },
  }
  const choices = settingsDestinations(
    { repo: { name: 'hidden' }, preferences },
    false,
  )
  const custom = matchingSettings('customized', choices)
  assert.deepEqual(
    custom.map((entry) => entry.label),
    [
      'Project · Interface density',
      'Project · History and backup dates',
      'Shortcut · Open repository',
      'Shortcut · Preview history',
    ],
  )
  assert.match(custom[0].hint, /Compact.*global.*Comfortable/i)
  assert.match(custom[1].hint, /override.*Local time/i)
  assert.match(custom[2].hint, /Ctrl K.*default.*Ctrl O/i)
  assert.match(custom[3].hint, /Unassigned.*default.*Ctrl Shift P/i)
  assert.deepEqual(
    matchingSettings('customized shortcut', choices),
    custom.slice(2),
  )
  assert.deepEqual(
    matchingSettings('inherited project', choices).map((entry) => entry.label),
    ['Project · New profile default'],
  )
  assert.deepEqual(matchingSettings('customized', settings({})), [])
  assert.deepEqual(
    matchingSettings(
      'customized',
      settingsDestinations({ repo: null, preferences }, false),
    ).map((entry) => entry.label),
    custom.slice(2).map((entry) => entry.label),
  )
  assert.deepEqual(matchingSettings('Ctrl+O', choices), [])
  assert.deepEqual(matchingSettings('shortcut Ctrl+O', choices), [])
  assert.deepEqual(matchingSettings('customizations', choices), custom)
  assert.deepEqual(
    matchingSettings('customized overrides', choices),
    custom.slice(0, 2),
  )
  assert.deepEqual(matchingSettings('worktree compact', choices), [custom[0]])
  assert.deepEqual(matchingSettings('Ctrl+K shortcut', choices), [custom[2]])
})

test('Customized compares global workspace and update settings with their own defaults', () => {
  const store = new Preferences()
  const preferences = {
    ...store.view(),
    global: {
      ...defaults,
      restore: false,
      match: 'either',
      dates: 'utc',
      density: 'compact',
      channel: 'nightly',
      autoCheck: true,
      autoDownload: true,
      notify: false,
    },
    overrides: { density: 'comfortable' },
  }
  assert.equal(Object.hasOwn(store.data, 'defaultGlobal'), false)
  const entries = settingsDestinations({ repo: {}, preferences }, false)
  const changed = matchingSettings('customized global', entries)
  assert.deepEqual(
    changed.map(({ label }) => label),
    [
      'Reopen last workspace',
      'Global · New profile default',
      'Global · Interface density',
      'Global · History and backup dates',
      'Release channel',
      'Check automatically',
      'Download automatically',
      'Update notifications',
    ],
  )
  for (const [index, pattern] of [
    [0, /Off.*Default On/],
    [1, /Author or committer.*Default Author/],
    [2, /Compact.*Default Comfortable.*worktree uses Comfortable/],
    [3, /UTC.*Default Local time/],
    [4, /Nightly.*Default Stable/],
    [5, /On.*Default Off/],
    [6, /On.*Default Off/],
    [7, /Off.*Default On/],
  ])
    assert.match(changed[index].hint, pattern)
  assert.deepEqual(
    matchingSettings('customized updates', entries),
    changed.slice(4),
  )
  assert.deepEqual(matchingSettings('changed global', entries), changed)
  assert.deepEqual(matchingSettings('paused', entries), [])
  assert.deepEqual(
    matchingSettings('customized project', entries).map((entry) => entry.label),
    ['Project · Interface density'],
  )
  assert.deepEqual(
    matchingSettings(
      'customized',
      settingsDestinations({ preferences }, false),
    ).map(({ label }) => label),
    changed.map(({ label }) => label),
  )
  assert.deepEqual(
    matchingSettings(
      'customized',
      settingsDestinations(
        { preferences: { ...preferences, global: defaults } },
        false,
      ),
    ),
    [],
  )
})

test('search distinguishes enabled but paused permissions from active downloads', () => {
  const preferences = new Preferences().view()
  preferences.global.autoDownload = true
  const entries = settingsDestinations({ preferences }, false)
  assert.deepEqual(
    matchingSettings('paused', entries).map(({ label }) => label),
    ['Download automatically', 'Update notifications'],
  )
  assert.deepEqual(
    matchingSettings('customized paused', entries).map(({ label }) => label),
    ['Download automatically'],
  )
  assert.equal(matchingSettings('find by key', entries)[0].label, 'Find by key')
  assert.equal(matchingSettings('this launch', entries)[0].label, 'This launch')
  assert.equal(
    matchingSettings('latest failure', entries)[0].label,
    'Diagnostic log',
  )
  preferences.global.autoCheck = true
  assert.deepEqual(
    matchingSettings('paused', settingsDestinations({ preferences }, false)),
    [],
  )
})

test('key lookup and dispatch agree on shifted physical digits, commas and platform modifiers', () => {
  for (const isMac of [true, false]) {
    const primary = { metaKey: isMac, ctrlKey: !isMac }
    const chord = (event) =>
      shortcutCombination({ ...primary, ...event }, isMac)
    assert.equal(chord({ key: 'p' }), 'P')
    assert.equal(chord({ key: 'P', shiftKey: true }), 'Shift+P')
    assert.equal(chord({ key: '!', code: 'Digit1', shiftKey: true }), 'Shift+1')
    assert.equal(chord({ key: '<', code: 'Comma', shiftKey: true }), 'Shift+,')
    assert.equal(chord({ key: ',' }), ',')
    for (const ignored of [
      { key: 'p', ctrlKey: false, metaKey: false },
      { key: 'p', ctrlKey: true, metaKey: true },
      { key: 'p', altKey: true },
      { key: 'p', metaKey: !isMac, ctrlKey: isMac },
      { key: 'F1' },
      { key: 'Shift' },
      { key: 'Dead' },
    ])
      assert.ok(!chord(ignored))
  }
})

test('shortcut lookup finds the effective command, including built-ins, by name or key', () => {
  for (const [mac, modifier] of [
    [false, 'Control'],
    [true, 'Command'],
  ]) {
    const entries = settings(null, mac)
    for (const [key, name] of [
      ['P', 'Go to'],
      ['K', 'Actions'],
      ['F', 'Find'],
      ['Shift+O', 'Switch repository'],
      ['L', 'Open by path'],
    ]) {
      const match = matchingSettings(modifier + '+' + key, entries)
      assert.equal(match.length, 1)
      assert.equal(match[0].label, 'Shortcut · ' + name)
    }
    const shortcuts = { ...defaults.shortcuts, pick: 'K' }
    const custom = settingsDestinations(
      {
        preferences: {
          global: { ...defaults, shortcuts },
          defaultShortcuts: defaults.shortcuts,
          overrides: {},
        },
      },
      mac,
    )
    const owners = matchingSettings(modifier + '+K', custom)
    assert.deepEqual(
      owners.map((entry) => entry.label),
      ['Shortcut · Open repository'],
    )
    assert.match(owners[0].hint, /Actions/)
    assert.deepEqual(matchingSettings('shortcut actions', custom), owners)
    assert.deepEqual(matchingSettings(modifier + '+O', custom), [])
  }
})

test('setting search separates scopes, respects assigned keys and never indexes a repository name', () => {
  const choices = settings({ name: 'private-folder' })
  const matches = (query) =>
    matchingSettings(query, choices).map((item) => item.label)
  assert.deepEqual(matches('  utc  PROJECT '), [
    'Project · History and backup dates',
  ])
  assert.deepEqual(matches('global utc'), ['Global · History and backup dates'])
  assert.deepEqual(matches('UTC'), [
    'Global · History and backup dates',
    'Project · History and backup dates',
  ])
  assert.equal(matches('CoMPact').length, 2)
  assert.equal(matches('private-folder').length, 0)
  assert.equal(matches('<script>').length, 0)
  assert.deepEqual(matches('Ctrl+Shift+P'), ['Shortcut · Preview history'])
  assert.equal(
    matchingSettings('⌘ ⇧ P', settings(null, true))[0].label,
    'Shortcut · Preview history',
  )
  assert.equal(
    matchingSettings('Cmd+Shift+P', settings(null, true))[0].label,
    'Shortcut · Preview history',
  )
  assert.deepEqual(matches('diagnostics'), ['Diagnostic log'])
  assert.deepEqual(matchingSettings('project utc', settings(null)), [])
  assert.equal(new Set(choices.map((item) => item.label)).size, choices.length)
  assert.ok(
    choices.every((item) => typeof item.open === 'function' && !item.id),
  )
})

test('search follows custom shortcuts and removes a cleared binding from key searches', () => {
  const shortcuts = { ...defaults.shortcuts, pick: 'K', preview: '' }
  const entries = settingsDestinations(
    { repo: null, preferences: { global: { shortcuts } } },
    false,
  )
  assert.equal(
    matchingSettings('Ctrl+K', entries)[0].label,
    'Shortcut · Open repository',
  )
  assert.equal(matchingSettings('Ctrl+O', entries).length, 0)
  assert.equal(matchingSettings('Ctrl Shift P', entries).length, 0)
  assert.equal(
    matchingSettings('unassigned', entries)[0].label,
    'Shortcut · Preview history',
  )
  assert.deepEqual(matchingSettings(' + ', entries), [])
})

test('an exact control name outranks words in another setting’s description', () => {
  const choices = settings({})
  for (const label of [
    'Filter events',
    'Check for updates',
    'Copy shortcuts',
    'View update activity',
  ]) {
    const hits = matchingSettings('  ' + label.toUpperCase() + '  ', choices)
    assert.equal(hits[0].label, label)
  }
  assert.deepEqual(
    matchingSettings('filter events', choices).map((entry) => entry.label),
    ['Filter events', 'Diagnostic log'],
  )
  for (const query of ["what's new", 'what’s new', 'whats new'])
    assert.equal(matchingSettings(query, choices)[0].label, 'What’s New')
})

test('release notes switch only between the running build and the current channel’s offer', () => {
  const state = {
    runningNotes: 'Local notes',
    update: {
      running: 'stable',
      version: '0.4.0',
      channel: 'nightly',
      available: { version: '0.5.0-nightly.42', notes: '<b>Nightly</b>' },
    },
  }
  assert.equal(releaseNoteSource(state, false).text, 'Local notes')
  assert.match(releaseNoteSource(state, false).other, /0\.5\.0-nightly\.42/)
  assert.deepEqual(releaseNoteSource(state, true), {
    title: 'Git Autopen Nightly · v0.5.0-nightly.42',
    text: '<b>Nightly</b>',
    other: 'View running v0.4.0',
  })
  state.update.channel = 'stable'
  assert.equal(releaseNoteSource(state, true), null)
  assert.equal(releaseNoteSource(state, false).other, '')
  state.update.available = { version: '0.5.0', notes: 'Stable' }
  assert.equal(releaseNoteSource(state, true).text, 'Stable')
  delete state.update.available
  assert.equal(releaseNoteSource(state, true), null)
})

test('release note search keeps literal Unicode offsets and wraps in either direction', () => {
  const text = 'İ 📝 TEST.* <img> test.* fin'
  const at = (index) => releaseNoteMatch(text, 'Test.*', index)
  assert.deepEqual(at(0), { count: 2, index: 0, start: 5, end: 11 })
  assert.equal(text.slice(at(-1).start, at(-1).end), 'test.*')
  assert.deepEqual(at(2), at(0))
  assert.deepEqual(at(-1), at(1))
  assert.equal(releaseNoteMatch(text, '<IMG>').count, 1)
  assert.equal(releaseNoteMatch(text, '\\w+').count, 0)
  assert.equal(releaseNoteMatch(text, ' ').count, 0)
  assert.equal(releaseNoteMatch('a'.repeat(16000), 'a', -1).start, 15999)
})

test('support summaries add only public build details to the visible log subset', () => {
  const update = {
    running: 'stable',
    channel: 'nightly',
    version: '0.4.0',
    error: 'Private path or identity',
    available: { notes: 'Untrusted text' },
    permissions: { autoCheck: true },
    previous: '1.0.0',
  }
  const log = [
    '2026-12-21T00:00:00.000Z  preview  failed',
    '2026-12-21T01:00:00.000Z  start  complete',
    '2026-12-21T01:00:01.000Z  check  failed',
    '2026-12-21T01:00:02.000Z  check  complete',
  ]
  const failed = diagnosticView(log.join('\n'), 'check', 'failed', true)
  const details = 'Git Autopen Stable v0.4.0 · Update channel Nightly'
  assert.equal(supportSummary(update, failed.text), details + '\n\n' + log[2])
  assert.equal(supportSummary(update, ''), details)
})

test('the automatic update summary distinguishes paused downloads from active transfers', () => {
  assert.equal(
    updatePolicy({ autoCheck: false, autoDownload: false }),
    'Manual checks only',
  )
  assert.match(
    updatePolicy({ autoCheck: false, autoDownload: true }),
    /downloads paused/,
  )
  assert.match(
    updatePolicy({ autoCheck: true, autoDownload: true }),
    /Automatic checks and downloads/,
  )
  assert.match(
    updatePolicy({ autoCheck: true, autoDownload: false }),
    /manual downloads/,
  )
  assert.match(
    updatePolicy({ autoCheck: false, autoDownload: false, notify: true }),
    /notifications paused/,
  )
  assert.match(
    updatePolicy({ autoCheck: true, autoDownload: false, notify: false }),
    /notifications off/,
  )
  assert.doesNotMatch(
    updatePolicy({ autoCheck: true, autoDownload: true, notify: true }),
    /paused|off/,
  )
})

test('installer sizes label binary units and never round small downloads to zero', () => {
  assert.equal(installerSize(1), '1 byte')
  assert.equal(installerSize(1023), '1023 bytes')
  assert.equal(installerSize(1024), '1.0 KiB')
  assert.equal(installerSize(1048576), '1.0 MiB')
  assert.equal(installerSize(3 * 524288), '1.5 MiB')
})

test('update failure links follow recorded actions and exclude compatibility and receipt warnings', () => {
  assert.equal(
    updateFailureAction({ phase: 'failed', error: 'Offline' }),
    'check',
  )
  assert.equal(
    updateFailureAction({ phase: 'available', error: 'Wrong size' }),
    'download',
  )
  for (const status of [
    { phase: 'available' },
    { phase: 'downloading' },
    { phase: 'checking' },
    { phase: 'blocked', error: 'Incompatible' },
    { phase: 'ready', error: 'Could not save receipt' },
  ])
    assert.equal(updateFailureAction(status), undefined)
})

test('a fast update event wins over the command’s older in-progress response', () => {
  const before = { phase: 'idle', channel: 'stable' }
  const preferences = {
    global: defaults,
    overrides: { dates: 'utc' },
    effective: { ...defaults, dates: 'utc' },
  }
  for (const [initial, finished] of [
    ['checking', 'current'],
    ['checking', 'failed'],
    ['downloading', 'ready'],
    ['downloading', 'available'],
  ]) {
    const snapshot = {
      preferences,
      update: { phase: initial, channel: 'stable' },
    }
    const pushed = {
      phase: finished,
      channel: 'stable',
      permissions: { autoCheck: false, autoDownload: false, notify: false },
    }
    assert.equal(updateCommandResult(snapshot, before, before), snapshot)
    const result = updateCommandResult(snapshot, before, pushed)
    assert.equal(result.update, pushed)
    assert.equal(result.preferences.global.notify, false)
    assert.equal(result.preferences.effective.dates, 'utc')
    assert.equal(result.preferences.global.dates, 'local')
    assert.equal(snapshot.update.phase, initial)
    assert.equal(snapshot.preferences.global.notify, true)
    assert.equal(updateCommandResult(result, before, snapshot.update), result)
  }
})

test('diagnostics show newest first, match action and outcome exactly and copy only visible rows', () => {
  const at = '2026-12-21T01:02:03.000Z  '
  const first = at + 'preview  failed'
  const second = at + 'previewEdits  failed'
  const last = at + 'preview  canceled'
  const text = [first, second, last].join('\n')
  assert.equal(diagnosticView(text).text, [last, second, first].join('\n'))
  const filtered = diagnosticView(text, 'preview', 'failed')
  assert.equal(filtered.text, first)
  assert.equal(filtered.total, 3)
  assert.equal(filtered.count, 1)
  assert.deepEqual(filtered.actions, ['preview', 'previewEdits'])
  assert.deepEqual(filtered.counts, { failed: 1, canceled: 1, complete: 0 })
  assert.deepEqual(diagnosticView(text).counts, {
    failed: 2,
    canceled: 1,
    complete: 0,
  })
  assert.equal(diagnosticView(text).latestFailure, 'previewEdits')
  assert.equal(diagnosticView(last).latestFailure, '')
  assert.equal(diagnosticView(text, '', 'canceled').text, last)
  assert.equal(diagnosticView(text, 'previewEdits', 'canceled').text, '')
  assert.equal(diagnosticView('').count, 0)
  // An action may roll out of the last 80 events during a refresh. Keep
  // the filter selected so Copy cannot silently include other actions.
  const stale = diagnosticView(second, 'preview')
  assert.ok(stale.actions.includes('preview'))
  assert.equal(stale.text, '')
  assert.deepEqual(stale.counts, { failed: 0, canceled: 0, complete: 0 })
})

test('This launch scopes actions, failures and clipboard rows to the last start, even on refresh', () => {
  const at = '2026-12-21T01:02:03.000Z  '
  const previous = at + 'previewEdits  failed'
  const started = at + 'start  complete'
  const failed = at + 'preview  failed'
  const canceled = at + 'preview  canceled'
  const completed = at + 'preview  complete'
  const log = [
    started,
    previous,
    failed,
    started,
    completed,
    failed,
    canceled,
    completed,
  ].join('\n')
  const current = diagnosticView(log, '', '', true)
  assert.equal(current.total, 8)
  assert.equal(current.count, 5)
  assert.equal(current.latestFailure, 'preview')
  assert.deepEqual(current.actions, ['preview', 'start'])
  assert.equal(
    current.text,
    [completed, canceled, failed, completed, started].join('\n'),
  )
  const failures = diagnosticView(log, 'preview', 'failed', true)
  assert.deepEqual(failures.counts, { failed: 1, canceled: 1, complete: 2 })
  assert.deepEqual(failures.later, { canceled: 1, complete: 1 })
  assert.equal(failures.text, failed)
  const stale = diagnosticView(log + '\n' + started, 'preview', 'failed', true)
  assert.equal(stale.text, '')
  assert.equal(stale.latestFailure, '')
  assert.ok(stale.actions.includes('preview'))
  assert.equal(stale.later, null)
  assert.equal(diagnosticView(log, 'preview', 'failed').count, 2)
  // The launch marker can roll off the bounded log. All remaining events
  // still belong to this launch.
  const full = Array(80).fill(completed).join('\n')
  assert.equal(diagnosticView(full, '', '', true).text, full)
  assert.equal(diagnosticView('', '', '', true).count, 0)
})

test('a complete shortcut search distinguishes S from Shift on both platforms', () => {
  for (const [mac, query] of [
    [false, 'Ctrl+S'],
    [true, 'Cmd+S'],
    [true, '⌘ S'],
  ]) {
    assert.deepEqual(matchingSettings(query, settings(null, mac)), [])
    assert.deepEqual(
      matchingSettings('shortcut ' + query, settings(null, mac)),
      [],
    )
    const shortcuts = { ...defaults.shortcuts, toggleRail: 'S' }
    const choices = settingsDestinations(
      { preferences: { global: { shortcuts } } },
      mac,
    )
    assert.deepEqual(
      matchingSettings(query, choices).map((item) => item.label),
      ['Shortcut · Toggle sidebar'],
    )
  }
})

test('moving between settings follows the live match order even when a restored item disappears', () => {
  const preferences = new Preferences().view()
  preferences.global.density = 'compact'
  preferences.global.channel = 'nightly'
  preferences.global.shortcuts.pick = 'K'
  const entries = () => settingsDestinations({ preferences }, false)
  const at = (label, index) =>
    settingNeighbors(entries(), { query: 'customized', label, index })
  const first = 'Global · Interface density'
  const middle = 'Release channel'
  const last = 'Shortcut · Open repository'
  assert.deepEqual(at(middle, 1), { index: 1, count: 3, previous: 0, next: 2 })
  assert.deepEqual(at(first, 0), { index: 0, count: 3, previous: 2, next: 1 })
  assert.deepEqual(at(last, 2), { index: 2, count: 3, previous: 1, next: 0 })
  preferences.global.density = 'comfortable'
  assert.deepEqual(at(middle, 1), { index: 0, count: 2, previous: 1, next: 1 })
  preferences.global.channel = 'stable'
  assert.deepEqual(at(middle, 1), { index: -1, count: 1, previous: 0, next: 0 })
  assert.deepEqual(at(last, 2), { index: 0, count: 1, previous: 0, next: 0 })
  preferences.global.shortcuts.pick = 'O'
  assert.deepEqual(at(last, 2), { index: -1, count: 0, previous: -1, next: -1 })
})

test('shortcut references include only effective keys and the chosen commands', () => {
  const preferences = new Preferences().view()
  preferences.global.shortcuts.pick = 'K'
  preferences.global.shortcuts.preview = ''
  const all = shortcutReference(preferences, '', false)
  assert.match(all, /^Ctrl K\s+Open repository$/m)
  assert.match(all, /^Ctrl P\s+Go to$/m)
  assert.match(all, /^Unassigned\s+Preview history$/m)
  assert.doesNotMatch(all, /Actions|Ctrl O\s|Ctrl Shift P\s/)
  assert.deepEqual(
    shortcutReference(preferences, 'customized', true).split('\n'),
    ['⌘ K\tOpen repository', 'Unassigned\tPreview history'],
  )
  assert.equal(
    shortcutReference(preferences, 'reassigned', false),
    'Ctrl K\tOpen repository',
  )
  assert.equal(
    shortcutReference(preferences, 'unassigned', false),
    'Unassigned\tPreview history',
  )
  assert.equal(
    shortcutReference(new Preferences().view(), 'unassigned', false),
    '',
  )
})

test('Update activity isolates the update workflow across retries, postponement and launch boundaries', () => {
  const time = '2026-12-21T01:02:03.000Z  '
  const rows = [
    'download  failed',
    'start  complete',
    'check  complete',
    'checkRepository  failed',
    'preferences  complete',
    'download  failed',
    'download  complete',
    'later  complete',
    'install  canceled',
  ].map((entry) => time + entry)
  const view = (outcome = '', launch = true) =>
    diagnosticView(rows.join('\n'), '@updates', outcome, launch)
  assert.equal(view().text, [8, 7, 6, 5, 2].map((i) => rows[i]).join('\n'))
  assert.deepEqual(view().counts, { complete: 3, failed: 1, canceled: 1 })
  assert.equal(view().latestFailure, 'download')
  assert.equal(view().later, null)
  assert.equal(view('failed').text, rows[5])
  assert.equal(view('failed', false).count, 2)
  assert.ok(view().actions.includes('checkRepository'))
  assert.ok(!view().actions.includes('@updates'))
  const stale = diagnosticView(rows[3], '@updates')
  assert.equal(stale.text, '')
  assert.equal(stale.latestFailure, '')
})

test('filtering diagnostic text combines literal terms with the active launch, action and outcome', () => {
  const rows = [
    '2026-12-21T00:00:00.000Z  previewEdits  failed',
    '2026-12-21T01:00:00.000Z  start  complete',
    '2026-12-21T01:00:01.001Z  previewEdits  complete',
    '2026-12-21T01:00:02.002Z  preview  failed',
    '2026-12-21T01:00:03.003Z  previewEdits  failed',
    '2026-12-21T02:00:00.004Z  previewEdits  canceled',
  ]
  const view = (query, action = '', outcome = '') =>
    diagnosticView(rows.join('\n'), action, outcome, true, query)
  const shown = view('  ediTS  01:00  ', '', 'failed')
  assert.equal(shown.text, rows[4])
  assert.equal(shown.count, 1)
  assert.deepEqual(shown.counts, { complete: 1, failed: 1, canceled: 0 })
  assert.equal(view('edits', 'preview').text, '')
  assert.equal(view('PREVIEW', 'preview').text, rows[3])
  assert.equal(view('edits failed').text, rows[4])
  assert.equal(view('.*').text, '')
  assert.equal(view('<img>').latestFailure, '')
  assert.equal(view(' ').count, 5)
  assert.equal(view('.003Z').text, rows[4])
  assert.equal(view('preview', 'previewEdits', 'failed').later, null)
})
