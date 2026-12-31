const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {
  Preferences,
  defaults,
  decodePreferences,
} = require('../../desktop/preferences.cjs')
const { layout } = require('../../desktop/session.cjs')
const { readJSON, writeJSON } = require('../../desktop/storage.cjs')

async function directory(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'autopen-spelling-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

test('a fresh profile follows the system and can reopen Settings on Editor', () => {
  assert.equal(defaults.spellCheck, true)
  assert.deepEqual(defaults.spellLanguages, [])
  const view = layout({ page: 'settings', section: 'editor', collapsed: false })
  assert.equal(view.section, 'editor')
})

test('migrating v2 prefers the latest choices over v1 without touching either file', async (t) => {
  const dir = await directory(t)
  const v1 = path.join(dir, 'preferences.json')
  const v2 = path.join(dir, 'preferences-v2.json')
  const global = structuredClone(defaults)
  delete global.spellCheck
  delete global.spellLanguages
  const old = { format: 'git-autopen-preferences-v2', global, projects: {} }
  await writeJSON(v1, { ...old, format: 'git-autopen-preferences-v1' })
  Object.assign(global, {
    autoCheck: true,
    autoDownload: true,
    density: 'compact',
  })
  await writeJSON(v2, old)
  const store = Preferences.inDirectory(dir)
  await store.initialize()
  assert.equal(store.warning, '')
  assert.equal(store.needsConsent, false)
  assert.deepEqual(store.data.global, {
    ...global,
    spellCheck: true,
    spellLanguages: [],
  })
  assert.equal(
    (await readJSON(store.file)).format,
    'git-autopen-preferences-v3',
  )
  await store.change('global', 'spellLanguages', ['fr', 'en-GB'])
  await store.change('global', 'spellCheck', false)
  assert.deepEqual(await readJSON(v2), old)
  const reopened = Preferences.inDirectory(dir)
  await reopened.initialize()
  assert.equal(reopened.data.global.spellCheck, false)
  assert.deepEqual(reopened.data.global.spellLanguages, ['fr', 'en-GB'])
  const backup = await readJSON(store.file)
  await reopened.reset()
  assert.deepEqual(reopened.data.global, defaults)
  await reopened.replace(backup)
  assert.deepEqual(reopened.data, backup)
  assert.deepEqual(await readJSON(v2), old)
  assert.equal((await readJSON(v1)).global.autoCheck, false)
})

test('a broken current file cannot silently reactivate a previous dictionary or update preference', async (t) => {
  const dir = await directory(t)
  const store = Preferences.inDirectory(dir)
  const global = structuredClone(defaults)
  const v3 = { format: 'git-autopen-preferences-v3', global, projects: {} }
  const v2 = { ...v3, format: 'git-autopen-preferences-v2' }
  assert.throws(() => decodePreferences(v2), /Invalid/)
  delete global.spellCheck
  delete global.spellLanguages
  global.autoCheck = true
  assert.throws(() => decodePreferences(v3), /Invalid/)
  await writeJSON(path.join(dir, 'preferences-v2.json'), v2)
  await writeJSON(store.file, v3)
  await store.initialize()
  assert.match(store.warning, /spell checking/)
  assert.equal(store.data.global.spellCheck, false)
  assert.equal(store.data.global.autoCheck, false)
  assert.deepEqual(await readJSON(store.file), v3)
  await store.reset()
  assert.deepEqual(store.data.global, defaults)
  assert.deepEqual(await readJSON(path.join(dir, 'preferences-v2.json')), v2)
})

test('invalid or stale selections preserve the saved dictionaries', async (t) => {
  const dir = await directory(t)
  const store = Preferences.inDirectory(dir)
  await store.initialize()
  await store.change('global', 'spellLanguages', ['de', 'en-US'])
  const saved = await readJSON(store.file)
  for (const value of [
    null,
    'fr',
    {},
    ['en'],
    ['fr', 'fr'],
    ['__proto__'],
    [1],
    ['../../dictionary'],
    new Array(48).fill('de'),
  ]) {
    await assert.rejects(
      store.change('global', 'spellLanguages', value),
      /Invalid/,
    )
    assert.throws(
      () =>
        decodePreferences({
          ...saved,
          global: { ...saved.global, spellLanguages: value },
        }),
      /Invalid/,
    )
  }
  await assert.rejects(store.change('global', 'spellCheck', 'yes'), /Invalid/)
  await assert.rejects(
    store.change('project', 'spellCheck', false, 'a'.repeat(64)),
    /Invalid/,
  )
  assert.deepEqual(await readJSON(store.file), saved)
  const other = Preferences.inDirectory(dir)
  await other.initialize()
  await other.change('global', 'spellCheck', false)
  await assert.rejects(
    store.change('global', 'spellLanguages', []),
    /changed in another window/,
  )
  assert.deepEqual(store.data, other.data)
})

const {
  SpellChecker,
  systemLanguage,
  validLanguages,
  dictionaries,
} = require('../../desktop/spellcheck.cjs')
const {
  settingsDestinations,
  matchingSettings,
} = require('../../desktop/renderer/settings.js')

test('sizes correspond to the 47 distinct files for the pinned Electron release', () => {
  assert.equal(
    require('../../package.json').devDependencies.electron,
    '45.7.0',
    'Recheck the dictionary catalog against the new Electron and Chromium versions',
  )
  assert.equal(dictionaries.length, 47)
  assert.equal(new Set(dictionaries.map((item) => item.name)).size, 47)
  assert.equal(validLanguages(dictionaries.map((item) => item.code)), true)
  assert.ok(
    dictionaries.every(({ bytes }) => Number.isSafeInteger(bytes) && bytes > 0),
  )
  assert.equal(
    dictionaries.reduce((sum, item) => sum + item.bytes, 0),
    103630587,
  )
  assert.equal(dictionaries.find((item) => item.code === 'en-US').bytes, 451982)
  assert.equal(dictionaries.find((item) => item.code === 'ko').bytes, 11476456)
  assert.equal(validLanguages(new Array(1)), false)
})

test('the system choice resolves regional dictionaries, shared languages and the US fallback', () => {
  for (const [locale, code] of [
    ['en_CA', 'en-CA'],
    ['en-gb-oxendict', 'en-GB-oxendict'],
    ['en-Latn-AU', 'en-AU'],
    ['es-419', 'es'],
    ['es-MX', 'es'],
    ['fr-CA', 'fr'],
    ['de-DE', 'de'],
    ['it-IT', 'it'],
    ['pt', 'pt-BR'],
    ['pt-PT', 'pt-PT'],
    ['sr-Cyrl-RS', 'sr'],
    ['sr-Latn-RS', 'sh'],
    ['nb-NO', 'nb'],
    ['C', 'en-US'],
    ['ja-JP', 'en-US'],
    ['', 'en-US'],
  ])
    assert.equal(systemLanguage(locale), code, locale)
})

function fixture(platform = 'linux', locale = 'en-GB') {
  const session = new EventEmitter()
  const calls = [],
    events = []
  session.setSpellCheckerLanguages = (values) => calls.push([...values])
  session.setSpellCheckerEnabled = (enabled) => calls.push(enabled)
  const checker = new SpellChecker(session, platform, locale, (view) =>
    events.push(view),
  )
  const send = (kind, language) =>
    session.emit('spellcheck-dictionary-download-' + kind, {}, language)
  return { calls, events, checker, send }
}

test('a disabled start clears the active list and re-enabling restores selected dictionaries exactly once', () => {
  for (const platform of ['linux', 'win32']) {
    const { checker, calls, send, events } = fixture(platform)
    const off = { ...defaults, spellCheck: false, spellLanguages: ['fr', 'es'] }
    checker.configure(off)
    checker.configure({ ...off, spellLanguages: ['fr', 'de'] })
    checker.retry()
    assert.deepEqual(calls, [[]])
    checker.configure({ ...off, spellCheck: true })
    checker.configure(structuredClone({ ...off, spellCheck: true }))
    checker.configure({ ...defaults, spellLanguages: ['en-GB'] })
    checker.configure(defaults)
    assert.deepEqual(calls, [[], ['fr', 'es'], ['en-GB']])
    assert.deepEqual(events.at(-1).spellLanguages, [])
    assert.equal(events.at(-1).system, 'en-GB')
    checker.configure(off)
    send('failure', 'en-GB')
    assert.deepEqual(checker.view().downloads, {})
    assert.deepEqual(calls.at(-1), [])
    assert.deepEqual(checker.view().spellLanguages, ['fr', 'es'])
  }
})

test('download state follows active languages and only failed dictionaries can be retried', () => {
  const { checker, send, events, calls } = fixture()
  const prefs = { ...defaults, spellLanguages: ['fr', 'de'] }
  checker.configure(prefs)
  send('begin', 'fr')
  send('begin', 'de')
  assert.deepEqual(checker.view().downloads, {
    fr: 'downloading',
    de: 'downloading',
  })
  send('success', 'fr')
  send('failure', 'de')
  send('failure', 'unknown')
  checker.configure({ ...prefs, notify: false })
  assert.deepEqual(checker.view().downloads, { de: 'failed' })
  assert.deepEqual(calls, [['fr', 'de']])
  checker.retry()
  send('begin', 'de')
  send('success', 'de')
  checker.retry()
  assert.deepEqual(calls, [['fr', 'de'], ['fr'], ['fr', 'de']])
  assert.deepEqual(checker.view().downloads, {})
  assert.ok(
    events.every(
      (state, index) =>
        index === 0 || state.revision > events[index - 1].revision,
    ),
  )
  assert.match(checker.describe(prefs), /French, German/)
  assert.match(checker.describe(defaults), /System language/)
  assert.match(
    checker.describe({
      ...prefs,
      spellLanguages: dictionaries.map((d) => d.code),
    }),
    /47 languages/,
  )
  assert.equal(checker.describe({ ...prefs, spellCheck: false }), 'Off')
})

test('macOS uses the native toggle only and keeps imported choices for other systems', () => {
  const { checker, send, calls } = fixture('darwin')
  const prefs = { ...defaults, spellLanguages: ['fr', 'de'] }
  checker.configure(prefs)
  send('failure', 'fr')
  checker.configure({ ...prefs, spellCheck: false })
  assert.deepEqual(calls, [true, false])
  assert.deepEqual(checker.view().downloads, {})
  assert.equal(checker.view().system, null)
  assert.deepEqual(checker.view().spellLanguages, ['fr', 'de'])
  assert.match(checker.describe(prefs), /macOS/)
})

test('Settings search covers spelling, language names and both customizations without triggering downloads', () => {
  const preferences = new Preferences().view()
  preferences.global.spellCheck = false
  preferences.global.spellLanguages = ['fr', 'de']
  const options = settingsDestinations({ preferences, dictionaries }, false)
  const custom = matchingSettings('customized editor', options)
  assert.deepEqual(
    custom.map((e) => e.label),
    ['Check spelling as you type', 'Spelling languages'],
  )
  assert.match(custom[0].hint, /Off.*Default On/)
  assert.match(custom[1].hint, /French, German/)
  for (const query of [
    'dictionary',
    'dictionaries',
    'German',
    'Oxford',
    'spelling languages',
  ])
    assert.deepEqual(matchingSettings(query, options), [custom[1]])
  for (const term of [
    'spellcheck',
    'spell checker',
    'spell-check',
    'spellchecker',
  ])
    assert.deepEqual(matchingSettings(term, options), custom, term)
  preferences.global.spellLanguages = dictionaries.map((item) => item.code)
  const all = settingsDestinations({ preferences, dictionaries }, false)
  const [languages] = matchingSettings('Welsh', all)
  assert.match(languages.hint, /47 languages/)
  assert.ok(languages.hint.length < 80)
  const native = settingsDestinations({ preferences, dictionaries: [] }, true)
  assert.deepEqual(
    matchingSettings('customized editor', native).map((e) => e.label),
    ['Check spelling as you type'],
  )
})
