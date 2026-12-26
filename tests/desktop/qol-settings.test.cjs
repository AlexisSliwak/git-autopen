const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  diagnosticView,
  installerSize,
  matchingSettings,
  settingsDestinations,
  updateCommandResult,
  updatePolicy,
} = require('../../desktop/renderer/settings.js')
const { defaults } = require('../../desktop/preferences.cjs')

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
