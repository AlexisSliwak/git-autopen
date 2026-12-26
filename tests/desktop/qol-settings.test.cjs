const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  diagnosticView,
  matchingSettings,
  settingsDestinations,
  updatePolicy,
} = require('../../desktop/renderer/settings.js')
const { defaults } = require('../../desktop/preferences.cjs')

function settings(repo, mac = false) {
  return settingsDestinations({ repo, preferences: { global: defaults } }, mac)
}

test('setting search separates scopes, respects assigned keys and never indexes a repository name', () => {
  const choices = settings({ name: 'private-folder' })
  const matches = (query) =>
    matchingSettings(query, choices).map((item) => item.label)
  assert.deepEqual(matches('  utc  PROJECT '), [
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
  assert.equal(diagnosticView(text, '', 'canceled').text, last)
  assert.equal(diagnosticView(text, 'previewEdits', 'canceled').text, '')
  assert.equal(diagnosticView('').count, 0)
  // An action may roll out of the last 80 events during a refresh. Keep
  // the filter selected so Copy cannot silently include other actions.
  const stale = diagnosticView(second, 'preview')
  assert.ok(stale.actions.includes('preview'))
  assert.equal(stale.text, '')
})

test('a complete shortcut search distinguishes S from Shift on both platforms', () => {
  for (const [mac, query] of [
    [false, 'Ctrl+S'],
    [true, 'Cmd+S'],
    [true, '⌘ S'],
  ]) {
    assert.deepEqual(matchingSettings(query, settings(null, mac)), [])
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
