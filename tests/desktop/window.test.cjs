const { test } = require('node:test')
const assert = require('node:assert/strict')
const { textMenu, windowProgress } = require('../../desktop/window.cjs')
const { zoomLevels } = require('../../desktop/session.cjs')
const { defaults } = require('../../desktop/preferences.cjs')
const {
  settingsDestinations,
  shortcutCombination,
  shortcutReference,
} = require('../../desktop/renderer/settings.js')
const {
  title,
  zoomKey,
  zoomLevel,
  refreshSelector,
  elapsed,
  notices,
} = require('../../desktop/renderer/window.js')

test('native text commands use only the actions permitted by the clicked field', () => {
  const params = {
    isEditable: true,
    selectionText: 'secret',
    misspelledWord: 'text',
    editFlags: {
      canCopy: true,
      canSelectAll: true,
      canPaste: false,
      canUndo: true,
    },
  }
  assert.deepEqual(textMenu(params), [
    { role: 'cut', enabled: false },
    { role: 'copy', enabled: true },
    { role: 'paste', enabled: false },
    { role: 'selectAll', enabled: true },
  ])
  params.isEditable = false
  assert.deepEqual(textMenu(params), [{ role: 'copy', enabled: true }])
  params.editFlags.canCopy = false
  assert.deepEqual(textMenu(params), [{ role: 'copy', enabled: false }])
  params.selectionText = ''
  assert.deepEqual(textMenu(params), [])
})

test('zoom steps stop at both ends and use platform modifiers including keypad keys', () => {
  assert.deepEqual(zoomLevels, [80, 90, 100, 110, 125, 150])
  for (const mac of [true, false]) {
    const modifier = mac ? { metaKey: true } : { ctrlKey: true }
    for (const [key, code, change] of [
      ['+', 'Equal', 'in'],
      ['=', 'Equal', 'in'],
      ['+', 'NumpadAdd', 'in'],
      ['-', 'Minus', 'out'],
      ['-', 'NumpadSubtract', 'out'],
      ['0', 'Digit0', 'reset'],
      ['0', 'Numpad0', 'reset'],
    ]) {
      const event = { ...modifier, key, code, shiftKey: key === '+' }
      assert.equal(zoomKey(event, mac), change)
      assert.equal(zoomKey(event, !mac), undefined)
      assert.equal(zoomKey({ ...event, altKey: true }, mac), undefined)
      assert.equal(zoomKey({ ...event, isComposing: true }, mac), undefined)
    }
  }
  for (const [i, level] of zoomLevels.entries()) {
    assert.equal(zoomLevel(zoomLevels, level, 'in'), zoomLevels[i + 1] ?? level)
    assert.equal(
      zoomLevel(zoomLevels, level, 'out'),
      zoomLevels[i - 1] ?? level,
    )
    assert.equal(zoomLevel(zoomLevels, level, 'reset'), 100)
    assert.equal(zoomLevel(zoomLevels, level, 111), level)
  }
})

test('keypad Insert still copies and zero works on layouts that shift digits', () => {
  const press = (key, code, shiftKey = false) => {
    const event = { ctrlKey: true, key, code, shiftKey }
    return [zoomKey(event, false), shortcutCombination(event, false)]
  }
  // Without NumLock, Ctrl+0 on the keypad is Ctrl+Insert.
  assert.deepEqual(press('Insert', 'Numpad0'), [undefined, undefined])
  assert.deepEqual(press('0', 'Numpad0'), ['reset', '0'])
  assert.deepEqual(press('à', 'Digit0'), ['reset', '0'])
  assert.deepEqual(press('0', 'Digit0', true), ['reset', 'Shift+0'])
  assert.deepEqual(press(')', 'Digit0', true), [undefined, 'Shift+0'])
})

test('zoom appears in General and shortcut help yields reset to a custom shortcut', () => {
  const preferences = { global: defaults }
  const options = settingsDestinations({ preferences }, false)
  assert.ok(
    options.find(
      (entry) => entry.section === 'general' && entry.label === 'Zoom',
    ),
  )
  assert.match(shortcutReference(preferences, '', true), /⌘ 0\tReset zoom/)
  assert.deepEqual(
    shortcutReference(preferences, '', false).split('\n').slice(-4),
    [
      'Ctrl +\tZoom in',
      'Ctrl -\tZoom out',
      'Ctrl 0\tReset zoom',
      'F5\tRefresh the current view',
    ],
  )
  const shortcuts = { ...defaults.shortcuts, pick: '0' }
  const custom = { global: { ...defaults, shortcuts } }
  assert.doesNotMatch(shortcutReference(custom, '', false), /Reset zoom/)
  assert.match(shortcutReference(custom, '', false), /Ctrl 0\tOpen repository/)
  assert.match(shortcutReference(custom, '', false), /F5\tRefresh/)
})

test('F5 dispatches only to the current page or the top dialog', () => {
  assert.equal(refreshSelector('workspace'), '[data-action=checkRepository]')
  assert.equal(refreshSelector('history'), '[data-h=reload]')
  assert.equal(refreshSelector('settings'), '[data-action=refreshLog]')
  assert.equal(refreshSelector('backups'), '[data-action=backups]')
  assert.equal(refreshSelector('profile'), undefined)
  assert.equal(refreshSelector('guide'), undefined)
  assert.equal(refreshSelector('history', { id: 'finder' }), null)
  assert.equal(
    refreshSelector('workspace', { id: 'trackedFiles' }),
    '#trackedRefresh',
  )
})

test('plain window titles preserve the application and channel and limit untrusted text', () => {
  assert.equal(title(null, '', 'Stable', 'v1'), 'Git Autopen · Stable v1')
  assert.equal(
    title('Work', '', 'Nightly'),
    'Work · Detached HEAD · Git Autopen Nightly',
  )
  assert.equal(
    title('A\n\u202eB\u0085', 'ma\u2066in\u2029', 'Stable'),
    'AB · main · Git Autopen',
  )
  const result = title(
    'a'.repeat(62) + '🌲'.repeat(9),
    'b'.repeat(1000),
    'Nightly',
  )
  assert.ok(result.length < 160 && result.isWellFormed())
  assert.match(result, /… · b+… · Git Autopen Nightly$/)
})

function clock(t) {
  let now = 0
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(performance, 'now', () => now)
  return (ms) => {
    now += ms
    t.mock.timers.tick(ms)
  }
}

test('quick reads share a delayed progress indicator and only long unfocused work flashes', (t) => {
  const tick = clock(t)
  const bars = [],
    flashes = []
  let focused = false
  const progress = windowProgress({
    isDestroyed: () => false,
    isFocused: () => focused,
    setProgressBar: (value) => bars.push(value),
    flashFrame: (value) => flashes.push(value),
  })
  for (let i = 0; i < 4; i++) {
    const end = progress.start('graph')
    tick(480)
    end()
    tick(10)
  }
  assert.deepEqual(bars, [])
  const end = progress.start('graph')
  tick(40)
  assert.deepEqual(bars, [2])
  tick(10001)
  end()
  tick(200)
  assert.deepEqual(bars, [2, -1])
  assert.deepEqual(flashes, [])
  for (const channel of [
    'preview',
    'previewEdits',
    'apply',
    'applyEdits',
    'testSign',
    'reverse',
  ]) {
    for (const scenario of ['focused', 'canceled', 'background']) {
      focused = scenario === 'focused'
      const done = progress.start(channel)
      tick(10001)
      done(scenario === 'canceled')
      tick(200)
      progress.focus()
      assert.deepEqual(
        flashes.splice(0),
        scenario === 'background' ? [true, false] : [],
      )
      assert.deepEqual(bars.slice(-2), [2, -1])
    }
  }
  const crashed = progress.start('apply')
  tick(11000)
  progress.reset()
  crashed()
  tick(200)
  assert.deepEqual(flashes, [])
  assert.deepEqual(bars.slice(-2), [2, -1])
  const count = bars.length
  progress.start('graph')()
  tick(2500)
  assert.equal(bars.length, count)
})

test('time spent answering a native dialog does not count as work', (t) => {
  const tick = clock(t)
  const bars = [],
    flashes = []
  const progress = windowProgress({
    isDestroyed: () => false,
    isFocused: () => false,
    setProgressBar: (value) => bars.push(value),
    flashFrame: (value) => flashes.push(value),
  })
  // A dialog without an operation, such as closing the window, changes nothing.
  assert.equal(progress.pause(true), false)
  assert.equal(progress.pause(false), false)
  tick(5000)
  assert.deepEqual(bars, [])

  let end = progress.start('apply')
  tick(2000)
  assert.deepEqual(bars, [2])
  assert.equal(progress.pause(true), true)
  tick(60000)
  assert.deepEqual(bars, [2, -1])
  assert.equal(progress.pause(false), true)
  tick(1999)
  assert.deepEqual(bars, [2, -1])
  tick(1)
  assert.deepEqual(bars, [2, -1, 2])
  tick(8000)
  end()
  tick(200)
  assert.deepEqual(bars, [2, -1, 2, -1])
  assert.deepEqual(flashes, [], 'only ten seconds passed since the answer')

  end = progress.start('apply')
  progress.pause(true)
  tick(60000)
  progress.pause(false)
  tick(10001)
  end()
  assert.deepEqual(flashes, [true])
  tick(200)

  // The window can stop responding while its confirmation is still open.
  const count = bars.length
  end = progress.start('apply')
  progress.pause(true)
  progress.reset()
  assert.equal(progress.pause(false), false)
  tick(20000)
  end()
  tick(200)
  assert.equal(bars.length, count)
})

test('elapsed text updates once a second after five seconds and clears on completion', (t) => {
  const tick = clock(t)
  const line = { textContent: '' }
  const { start, stop } = elapsed(line)
  start()
  tick(4999)
  assert.equal(line.textContent, '')
  tick(1)
  assert.equal(line.textContent, '0:05')
  tick(56000)
  assert.equal(line.textContent, '1:01')
  start()
  assert.equal(line.textContent, '')
  tick(5000)
  assert.equal(line.textContent, '0:05')
  stop()
  tick(9000)
  assert.equal(line.textContent, '')
})

test('notices pause, replace a paused message, and stay between 3.5 and 10 seconds', (t) => {
  const tick = clock(t)
  const events = {}
  let hovering = false
  const el = {
    addEventListener: (name, fn) => (events[name] = fn),
    matches: () => hovering,
  }
  const toast = notices(el)
  toast.show('Saved')
  tick(3499)
  assert.equal(el.hidden, false)
  events.pointerenter()
  tick(20000)
  assert.equal(el.hidden, false)
  events.pointerleave()
  tick(1)
  assert.equal(el.hidden, true)
  toast.show('x'.repeat(90))
  tick(4000)
  assert.equal(el.hidden, false)
  hovering = true
  events.pointerenter()
  toast.show('x'.repeat(1000))
  tick(15000)
  assert.equal(el.hidden, false)
  hovering = false
  events.pointerleave()
  tick(9999)
  assert.equal(el.hidden, false)
  tick(1)
  assert.equal(el.hidden, true)
  toast.show('a')
  toast.hide()
  assert.equal(el.hidden, true)
  toast.show('a')
  let kept = false
  events.mousedown({ preventDefault: () => (kept = true) })
  assert.ok(kept, 'closing a notice must not move focus')
  events.click()
  assert.equal(el.hidden, true)
})
