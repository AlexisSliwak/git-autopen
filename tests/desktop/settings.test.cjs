const { test } = require('node:test')
const { spawnSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const {
  Preferences,
  defaults,
  decodePreferences,
} = require('../../desktop/preferences.cjs')
const {
  readJSON,
  writeJSON,
  cleanInterruptedWrites,
} = require('../../desktop/storage.cjs')
const { Session, layout, windowBounds } = require('../../desktop/session.cjs')
const { Diagnostics } = require('../../desktop/diagnostics.cjs')
const {
  profileExport,
  profileDraft,
} = require('../../desktop/profile-transfer.cjs')

const project = 'a'.repeat(64)

function legacyDefaults() {
  const global = structuredClone(defaults)
  delete global.spellCheck
  delete global.spellLanguages
  return global
}
async function storage(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'autopen-settings-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return path.join(dir, 'settings.json')
}
async function reopen(file) {
  const settings = new Preferences(file)
  await settings.load()
  return settings
}

test('fresh installs ask once, default to Stable, and persist both update choices', async (t) => {
  const file = await storage(t)
  const store = await reopen(file)
  assert.equal(store.data.global.channel, 'stable')
  assert.equal(store.needsConsent, true)
  assert.equal(store.data.global.autoCheck, false)
  assert.equal(store.data.global.autoDownload, false)
  assert.equal(store.data.global.notify, true)
  await store.change('global', 'channel', 'nightly')
  await store.change('global', 'autoCheck', false)
  const manual = await reopen(file)
  assert.equal(manual.needsConsent, false)
  assert.equal(manual.data.global.autoCheck, false)
  assert.equal(manual.data.global.notify, true)
  await store.change('global', 'autoCheck', true)
  await store.change('global', 'autoDownload', true)
  await store.change('global', 'notify', false)
  const next = await reopen(file)
  assert.equal(next.data.global.channel, 'nightly')
  assert.equal(next.data.global.notify, false)
  assert.equal(next.data.global.autoCheck, true)
  assert.equal(next.data.global.autoDownload, true)
  assert.equal(next.needsConsent, false)
  await next.change('global', 'channel', 'stable')
  assert.equal((await reopen(file)).data.global.channel, 'stable')
  if (process.platform !== 'win32')
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600)
})

test('upgrading keeps the older build’s preferences and a reset in either version isolated', async (t) => {
  const directory = path.dirname(await storage(t))
  const file = path.join(directory, 'preferences.json')
  const global = { ...legacyDefaults(), channel: 'nightly', density: 'compact' }
  delete global.autoDownload
  const legacy = {
    format: 'git-autopen-preferences-v1',
    global,
    projects: { [project]: { dates: 'utc' } },
  }
  await writeJSON(file, legacy)
  const store = Preferences.inDirectory(directory)
  await store.initialize()
  assert.equal(store.needsConsent, false)
  assert.equal(store.view(project).effective.dates, 'utc')
  assert.equal(store.data.global.autoCheck, false)
  assert.equal(store.data.global.autoDownload, false)
  assert.deepEqual(await readJSON(file), legacy)
  const reset = structuredClone(legacy)
  reset.global.channel = 'stable'
  reset.global.autoCheck = true
  await writeJSON(file, reset)
  const fresh = Preferences.inDirectory(directory)
  await fresh.initialize()
  assert.equal(fresh.data.global.channel, 'nightly')
  assert.equal(fresh.needsConsent, false)
  await fresh.reset()
  assert.deepEqual(await readJSON(file), reset)
  await fs.writeFile(fresh.file, '{')
  await fresh.initialize()
  assert.match(fresh.warning, /could not be read/)
  assert.equal(fresh.data.global.autoCheck, false)
})

test('an ambiguous older check setting stays off until an explicit choice in the new build', async (t) => {
  const directory = path.dirname(await storage(t))
  const file = path.join(directory, 'preferences.json')
  const global = { ...legacyDefaults(), autoCheck: true }
  delete global.autoDownload
  await writeJSON(file, {
    format: 'git-autopen-preferences-v1',
    global,
    projects: {},
  })
  const store = Preferences.inDirectory(directory)
  await store.initialize()
  assert.equal(store.needsConsent, true)
  assert.equal(store.data.global.autoCheck, false)
  await store.change('global', 'autoCheck', false)
  await store.initialize()
  assert.equal(store.needsConsent, false)
  assert.equal((await readJSON(file)).global.autoCheck, true)
})

test('legacy default-on checks need consent, while a prior opt-out is remembered', async (t) => {
  const file = await storage(t)
  for (const autoCheck of [true, false]) {
    const global = {
      ...legacyDefaults(),
      autoCheck,
      notify: false,
      channel: 'nightly',
    }
    assert.throws(
      () =>
        decodePreferences({
          format: 'git-autopen-preferences-v1',
          global,
          projects: {},
        }),
      /Invalid/,
    )
    delete global.autoDownload
    await writeJSON(file, {
      format: 'git-autopen-preferences-v1',
      global,
      projects: { [project]: { dates: 'utc' } },
    })
    const saved = await reopen(file)
    assert.equal(saved.needsConsent, autoCheck)
    assert.equal(saved.data.global.autoCheck, false)
    assert.equal(saved.data.global.autoDownload, false)
    assert.equal(saved.data.global.channel, 'nightly')
    assert.equal(saved.data.global.notify, false)
    assert.equal(saved.view(project).effective.dates, 'utc')
    await saved.change('global', 'autoCheck', false)
    assert.equal((await reopen(file)).needsConsent, false)
  }
})

test('project choices override global values only in that worktree and inherit future changes again', async (t) => {
  const file = await storage(t)
  const store = await reopen(file)
  await store.change('global', 'match', 'committer')
  await store.change('project', 'match', 'either', project)
  await store.change('project', 'density', 'compact', project)
  await store.change('project', 'dates', 'utc', project)
  const next = await reopen(file)
  assert.equal(next.view(project).effective.match, 'either')
  assert.equal(next.view(project).effective.density, 'compact')
  assert.equal(next.view(project).effective.dates, 'utc')
  assert.equal(next.view('b'.repeat(64)).effective.match, 'committer')
  assert.equal(next.view(null).effective.density, 'comfortable')
  await next.change('project', 'match', null, project)
  assert.equal(next.view(project).effective.match, 'committer')
  await next.change('global', 'match', 'author')
  assert.equal(next.view(project).effective.match, 'author')
  await assert.rejects(next.change('project', 'channel', 'nightly', project))
  await assert.rejects(next.change('project', 'match', 'either', null))
})

test('remapped and unassigned shortcuts persist while reserved, duplicate and unknown commands are rejected', async (t) => {
  const file = await storage(t)
  const store = await reopen(file)
  await store.change('shortcut', 'preview', 'K')
  await store.change('shortcut', 'pick', '')
  for (const key of ['K', 'X', 'Shift+Q', 'Ctrl+P', '?', '💾', 'Shift+I']) {
    await assert.rejects(store.change('shortcut', 'profile', key), /shortcut/)
  }
  await assert.rejects(store.change('shortcut', 'apply', 'G'))
  const next = await reopen(file)
  const view = next.view(null)
  assert.deepEqual(view.defaultGlobal, defaults)
  assert.equal(Object.hasOwn(next.data, 'defaultGlobal'), false)
  view.defaultGlobal.shortcuts.pick = 'P'
  assert.equal(next.view(null).defaultGlobal.shortcuts.pick, 'O')
  assert.equal(view.defaultShortcuts.preview, 'Shift+P')
  assert.equal(view.defaultShortcuts.pick, 'O')
  assert.equal(Object.hasOwn(next.data, 'defaultShortcuts'), false)
  assert.equal(next.data.global.shortcuts.preview, 'K')
  assert.equal(next.data.global.shortcuts.pick, '')
  assert.equal(next.data.global.shortcuts.profile, '2')
})

test('a shortcut conflict can be swapped or moved in one preferences revision', async (t) => {
  const file = await storage(t)
  const store = await reopen(file)
  await store.change('global', 'channel', 'nightly')
  await store.change('global', 'autoCheck', true)
  await store.change('project', 'dates', 'utc', project)
  await store.change('shortcut', 'pick', 'K')
  const before = structuredClone(store.data)
  const swap = (current, requested) =>
    store.change('swapShortcuts', 'pick', {
      owner: 'settings',
      current,
      requested,
    })
  await swap('K', ',')
  const exchanged = structuredClone(before)
  Object.assign(exchanged.global.shortcuts, { pick: ',', settings: 'K' })
  assert.deepEqual((await reopen(file)).data, exchanged)
  await swap(',', 'K')
  assert.deepEqual((await reopen(file)).data, before)
  await store.change('shortcut', 'pick', '')
  await swap('', ',')
  assert.deepEqual((await reopen(file)).data.global.shortcuts, {
    ...before.global.shortcuts,
    pick: ',',
    settings: '',
  })
})

test('invalid, stale or blocked shortcut swaps never leave one binding changed', async (t) => {
  const file = await storage(t)
  const store = await reopen(file)
  await store.change('shortcut', 'pick', 'K')
  const before = structuredClone(store.data)
  const exchange = { owner: 'settings', current: 'K', requested: ',' }
  const swap = (action, value) => store.change('swapShortcuts', action, value)
  for (const [action, change] of [
    ['unknown', exchange],
    [['pick'], exchange],
    ['pick', null],
    ['pick', { ...exchange, owner: '__proto__' }],
    ['pick', { ...exchange, owner: 'pick', requested: 'K' }],
    ['pick', { ...exchange, current: '' }],
    ['pick', { ...exchange, requested: 'K' }],
    ['pick', { ...exchange, requested: '' }],
    ['pick', { ...exchange, requested: 'X' }],
    ['pick', { ...exchange, owner: ['settings'] }],
    ['pick', { ...exchange, channel: 'nightly' }],
  ])
    await assert.rejects(swap(action, change))
  assert.deepEqual(store.data, before)
  assert.deepEqual((await reopen(file)).data, before)

  // A live writer must not observe an intermediate clear-and-reassign.
  await fs.mkdir(file + '.lock')
  await fs.writeFile(
    path.join(file + '.lock', process.pid + '-' + randomUUID()),
    '',
  )
  await assert.rejects(swap('pick', exchange), /Another window/)
  assert.deepEqual(store.data, before)
  assert.deepEqual((await reopen(file)).data, before)
  await fs.rm(file + '.lock', { recursive: true })

  const other = await reopen(file)
  await other.change('shortcut', 'settings', 'N')
  await assert.rejects(swap('pick', exchange), /changed in another window/)
  assert.deepEqual((await reopen(file)).data, other.data)
  assert.deepEqual(store.data, other.data)
  await assert.rejects(swap('pick', exchange), /changed/)
  assert.deepEqual((await reopen(file)).data, other.data)
})

test('restoring shortcuts alone preserves channel, consent, and worktree preferences', async (t) => {
  const file = await storage(t)
  const store = await reopen(file)
  await store.change('global', 'channel', 'nightly')
  await store.change('global', 'autoCheck', true)
  await store.change('project', 'density', 'compact', 'f'.repeat(64))
  const original = structuredClone(store.data)
  await store.change('shortcut', 'pick', 'P')
  await store.change('shortcut', 'history', '')
  await store.resetShortcuts()
  assert.deepEqual((await reopen(file)).data, original)
})

test('a preferences archive round-trips global and project settings and reset leaves adjacent user data intact', async (t) => {
  const file = await storage(t)
  const store = await reopen(file)
  const neighbors = [
    'recent-repositories.json',
    'pending-123',
    'session.json',
    'diagnostics.json',
  ]
  for (const name of neighbors)
    await fs.writeFile(
      path.join(path.dirname(file), name),
      'private user content',
    )
  await store.change('global', 'channel', 'nightly')
  await store.change('global', 'restore', false)
  await store.change('shortcut', 'settings', 'Shift+S')
  await store.change('project', 'density', 'compact', project)
  const backup = await readJSON(file)
  await store.reset()
  const fresh = await reopen(file)
  assert.deepEqual(fresh.data.global, defaults)
  assert.deepEqual(fresh.data.projects, {})
  for (const name of neighbors)
    assert.equal(
      await fs.readFile(path.join(path.dirname(file), name), 'utf8'),
      'private user content',
    )
  await fresh.replace(backup)
  assert.deepEqual((await reopen(file)).data, backup)
})

test('stale preferences cannot silently replace a choice made by the other app', async (t) => {
  const file = await storage(t)
  const first = await reopen(file)
  const other = await reopen(file)
  await first.change('global', 'channel', 'nightly')
  await assert.rejects(
    other.change('global', 'notify', false),
    /changed in another window/,
  )
  assert.equal(other.data.global.channel, 'nightly')
  await other.change('global', 'notify', false)
  assert.equal((await reopen(file)).data.global.channel, 'nightly')
})

test('a preference save survives overlapping permission reads', async (t) => {
  const file = await storage(t)
  const store = await reopen(file)
  await store.change('global', 'notify', false)
  let done = false
  const readers = Array.from({ length: 4 }, async () => {
    do {
      const reader = await reopen(file)
      assert.equal(reader.warning, '')
      assert.equal(reader.needsConsent, false)
      assert.equal(reader.data.global.notify, false)
    } while (!done)
  })
  try {
    await store.change('global', 'channel', 'nightly')
  } finally {
    done = true
    await Promise.all(readers)
  }
  assert.equal((await reopen(file)).data.global.channel, 'nightly')
})

test(
  'Windows readers can release a settings file during a save and a lasting lock preserves the old copy',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const file = await storage(t)
    const store = await reopen(file)
    await store.change('global', 'notify', false)
    const reader = await fs.open(file, 'r')
    try {
      await assert.rejects(
        store.change('global', 'channel', 'nightly'),
        /Could not save preferences/,
      )
      assert.equal(store.data.global.channel, 'stable')
      assert.equal((await readJSON(file)).global.channel, 'stable')
      assert.deepEqual(await fs.readdir(path.dirname(file)), [
        path.basename(file),
      ])
      await Promise.all([
        store.change('global', 'channel', 'nightly'),
        delay(50).then(() => reader.close()),
      ])
    } finally {
      await reader.close()
    }
    assert.equal((await reopen(file)).data.global.channel, 'nightly')
  },
)

test('simultaneous writers cannot report success for a lost preference change', async (t) => {
  const file = await storage(t)
  const [first, second] = await Promise.all([reopen(file), reopen(file)])
  const results = await Promise.allSettled([
    first.change('global', 'autoCheck', true),
    second.change('global', 'density', 'compact'),
  ])
  const rejected = results.filter((item) => item.status === 'rejected')
  assert.equal(rejected.length, 1)
  assert.match(rejected[0].reason.message, /another window/i)
  const saved = await reopen(file)
  const won = results[0].status === 'fulfilled'
  assert.equal(saved.data.global.autoCheck, won)
  assert.equal(saved.data.global.density, won ? 'comfortable' : 'compact')
  if (won) await saved.change('global', 'density', 'compact')
  else await saved.change('global', 'autoCheck', true)
  const updated = await reopen(file)
  assert.equal(updated.data.global.autoCheck, true)
  assert.equal(updated.data.global.density, 'compact')
})

test('an interrupted save can be recovered without breaking a live preferences lock', async (t) => {
  const file = await storage(t)
  const store = await reopen(file)
  const dir = file + '.lock'
  await fs.mkdir(dir)
  const mark = path.join(dir, process.pid + '-' + randomUUID())
  await fs.writeFile(mark, '')
  await assert.rejects(
    store.change('global', 'channel', 'nightly'),
    /another window/i,
  )
  const exited = spawnSync(process.execPath, ['-e', ''])
  assert.equal(exited.status, 0)
  await fs.rename(mark, path.join(dir, exited.pid + '-' + randomUUID()))
  await store.change('global', 'channel', 'nightly')
  assert.equal((await reopen(file)).data.global.channel, 'nightly')
  await assert.rejects(fs.stat(dir), { code: 'ENOENT' })
})

test('invalid imports, oversized files and interrupted writes do not replace existing settings', async (t) => {
  const file = await storage(t)
  const store = await reopen(file)
  await store.change('global', 'restore', false)
  const saved = await readJSON(file)
  for (const malformed of [
    null,
    {},
    { ...saved, format: 'v4' },
    { ...saved, projects: { '/path': { match: 'author' } } },
    { ...saved, global: { ...saved.global, autoCheck: 'yes' } },
    { ...saved, global: { ...saved.global, channel: 'beta' } },
    { ...saved, global: { ...saved.global, shortcuts: { apply: 'X' } } },
    { ...saved, global: { ...saved.global, feed: 'https://example.test' } },
    { ...saved, projects: { [project]: { notify: false } } },
  ])
    assert.throws(() => decodePreferences(malformed))
  await assert.rejects(
    store.replace({ ...saved, global: { ...saved.global, notify: 1 } }),
  )
  await assert.rejects(writeJSON(file, 'x'.repeat(262145)))
  await assert.rejects(readJSON(file, 16))
  assert.deepEqual(await readJSON(file), saved)
  await fs.writeFile(file, 'not valid JSON')
  const broken = await reopen(file)
  assert.match(broken.warning, /restore defaults/)
  assert.equal(broken.data.global.autoCheck, false)
  assert.equal(broken.data.global.restore, false)
  await assert.rejects(broken.change('global', 'notify', false))
  assert.equal(await fs.readFile(file, 'utf8'), 'not valid JSON')
  await broken.reset()
  const restored = await reopen(file)
  assert.equal(restored.warning, '')
  assert.equal(restored.data.global.autoCheck, false)
  assert.equal(restored.needsConsent, false)
  assert.equal(restored.data.global.notify, true)
})

test('a newer preferences format cannot be replaced by a reset or import', async (t) => {
  const file = await storage(t)
  const newer = { format: 'git-autopen-preferences-v4', projects: { extra: 1 } }
  await writeJSON(file, newer)
  const store = await reopen(file)
  assert.match(store.warning, /newer version/)
  assert.equal(store.needsConsent, false)
  assert.equal(store.data.global.autoCheck, false)
  await assert.rejects(store.reset(), /newer version/)
  await assert.rejects(store.replace(store.data), /newer version/)
  assert.deepEqual(await readJSON(file), newer)
})

test('startup cleanup only removes this installation’s exact temporary files', async (t) => {
  const dir = path.dirname(await storage(t))
  const temp = () => '.autopen-' + randomUUID() + '.tmp'
  const stale = temp()
  const foreign = [
    '.autopen-notes.tmp',
    stale.replace('-4', '-g'),
    'draft.json',
  ]
  const nested = path.join(dir, temp())
  await fs.mkdir(nested)
  for (const name of [stale, ...foreign])
    await fs.writeFile(path.join(dir, name), 'draft')
  await fs.writeFile(path.join(nested, stale), 'keep')
  const alias = path.join(dir, 'alias')
  await fs.symlink(nested, alias, 'junction')
  await assert.rejects(cleanInterruptedWrites(alias))
  await cleanInterruptedWrites(dir)
  await assert.rejects(fs.stat(path.join(dir, stale)), { code: 'ENOENT' })
  for (const name of foreign)
    assert.equal(await fs.readFile(path.join(dir, name), 'utf8'), 'draft')
  assert.equal(await fs.readFile(path.join(nested, stale), 'utf8'), 'keep')
})

test('imports reject directories, malformed UTF-8 and links to unrelated files', async (t) => {
  const file = await storage(t)
  await assert.rejects(readJSON(path.dirname(file)), /Invalid file/)
  await fs.writeFile(file, Buffer.from([34, 0xff, 34]))
  await assert.rejects(readJSON(file))
  if (process.platform !== 'win32') {
    await writeJSON(file, { source: 'external' })
    await fs.symlink(file, file + '.link')
    await assert.rejects(readJSON(file + '.link'), /Invalid file/)
  }
})

test('lossless profile transfer preserves Unicode, matching and the original native path while requiring local trust', async (t) => {
  const file = await storage(t)
  const data = {
    name: 'Zoë 山',
    email: 'a+ü@example.test',
    fingerprint: '01'.repeat(32),
    match: 'either',
    encodedProgram: 'unix:2F6F70742FFF677067',
    program: '/opt/�gpg',
  }
  await writeJSON(file, profileExport(data))
  const saved = await readJSON(file)
  assert.equal(saved.encodedProgram, data.encodedProgram)
  assert.deepEqual(profileDraft(saved, data), {
    name: data.name,
    email: data.email,
    match: data.match,
    fingerprint: data.fingerprint,
    mode: 'keep',
    importedProgram: data.program,
  })
  assert.equal(profileDraft(saved, null).mode, 'select')
  assert.equal(
    profileDraft(saved, { ...data, encodedProgram: 'unix:2F61' }).mode,
    'select',
  )
  const windows = Buffer.from('C:\\Program Files\\gpg.exe', 'utf16le')
    .toString('hex')
    .toUpperCase()
  assert.equal(
    profileDraft({ ...saved, encodedProgram: 'windows:' + windows })
      .importedProgram,
    'C:\\Program Files\\gpg.exe',
  )
  for (const bad of [
    { match: 'both' },
    { name: '\nA' },
    { email: 'missing-at' },
    { fingerprint: 'AB' },
    { encodedProgram: 'unix:00' },
    { encodedProgram: 'windows:2F' },
    { mode: 'pick' },
    { extra: true },
  ]) {
    assert.throws(
      () => profileDraft({ ...saved, ...bad }, data),
      /Invalid signing profile/,
    )
  }
})

test('diagnostics only persist recognized events and drop sensitive input on write and on reload', async (t) => {
  const file = await storage(t)
  const secret = 'access_token=abc /private/repository person@example.test'
  await writeJSON(file, [
    {
      time: new Date().toISOString(),
      action: 'apply',
      result: 'failed',
      detail: secret,
    },
    { time: new Date().toISOString(), action: secret, result: 'complete' },
    { time: secret, action: 'save', result: 'complete' },
  ])
  const log = new Diagnostics(file)
  await log.load()
  assert.match(log.text(), /apply  failed/)
  assert.doesNotMatch(
    JSON.stringify(log.lines),
    /access_token|private|example.test/,
  )
  log.record(secret, 'failed')
  log.record('check', secret)
  for (let i = 0; i < 82; i++) log.record('preview', 'complete')
  log.record('download', 'failed')
  await log.writing
  const next = new Diagnostics(file)
  await next.load()
  assert.equal(next.lines.length, 80)
  assert.equal(next.lines.at(-1).action, 'download')
  assert.doesNotMatch(
    await fs.readFile(file, 'utf8'),
    /access_token|private|example.test|apply/,
  )
})

test('window geometry is bounded to a live work area including negative coordinates and small displays', () => {
  const primary = { x: 0, y: 32, width: 1280, height: 720 }
  const left = { x: -1920, y: 0, width: 1920, height: 1080 }
  const saved = { x: -1600, y: 146, width: 1180, height: 770 }
  const displays = [primary, left]
  assert.deepEqual(windowBounds(saved, primary, displays), {
    ...saved,
    minWidth: 810,
    minHeight: 610,
  })
  const disconnected = windowBounds(saved, primary, [primary])
  assert.deepEqual(disconnected, {
    x: 50,
    y: 32,
    width: 1180,
    height: 720,
    minWidth: 810,
    minHeight: 610,
  })
  const oversized = windowBounds(
    { x: 900, y: 200, width: 4000, height: 1000 },
    primary,
    [primary],
  )
  assert.deepEqual(oversized, { ...primary, minWidth: 810, minHeight: 610 })
  const tiny = { x: 100, y: 20, width: 720, height: 540 }
  assert.deepEqual(windowBounds(null, tiny, [tiny]), {
    ...tiny,
    minWidth: 720,
    minHeight: 540,
  })
  assert.equal(windowBounds({ x: 'NaN' }, primary, [primary]).width, 1240)
})

test('session stores the last safe view, sidebar state and normal bounds, excluding any reviewed plan', async (t) => {
  const file = await storage(t)
  const session = new Session(file)
  const normal = { x: 220, y: 80, width: 832, height: 622 }
  const win = {
    getNormalBounds: () => normal,
    isMinimized: () => false,
    isMaximized: () => true,
  }
  const repository = {
    dir: '/work',
    binding: 'worktree',
    folderId: 'dev:inode',
  }
  session.layout = layout({
    page: 'settings',
    section: 'updates',
    collapsed: true,
    inspectorWidth: 455,
    diffSplit: true,
    zoom: 125,
    review: 'forged approval',
  })
  await session.save(win, repository)
  const next = new Session(file)
  await next.load()
  assert.deepEqual(next.bounds, normal)
  assert.equal(next.maximized, true)
  assert.equal(next.layout.collapsed, true)
  assert.equal(next.layout.inspectorWidth, 455)
  assert.equal(next.layout.zoom, 125)
  for (const bad of [undefined, null, '125', 0, 95, 151, 1.5])
    assert.equal(layout({ ...next.layout, zoom: bad }).zoom, 100)
  assert.equal(next.layout.diffSplit, true)
  assert.equal(layout({ ...next.layout, diffSplit: 'false' }).diffSplit, false)
  for (const bad of [0, -1, 1e8, '455', 450.1])
    assert.equal(
      layout({ ...next.layout, inspectorWidth: bad }).inspectorWidth,
      null,
    )
  assert.equal(next.layout.section, 'updates')
  assert.deepEqual(next.repository, repository)
  assert.ok(!(await fs.readFile(file, 'utf8')).includes('forged approval'))
  await next.save(win, null)
  assert.equal((await readJSON(file)).repository, null)
  await writeJSON(file, { layout: { page: 'unknown' } })
  const corrupt = new Session(file)
  await corrupt.load()
  assert.match(corrupt.warning, /previous session/)
  assert.equal(corrupt.layout.page, 'workspace')
})

test('session restores bounded history positions only for a remembered repository and strips authority', async (t) => {
  const file = await storage(t)
  const session = new Session(file)
  const repository = {
    dir: '/work',
    binding: 'worktree',
    folderId: 'dev:inode',
  }
  const win = {
    getNormalBounds: () => ({ x: 0, y: 0, width: 1000, height: 760 }),
    isMinimized: () => false,
    isMaximized: () => false,
  }
  const id = '1'.repeat(40)
  const history = {
    snapshot: 'a'.repeat(40),
    request: { scope: 'all', order: 'first', filter: '', query: '' },
    count: 241,
    position: {
      sourceName: '',
      focus: id,
      anchor: id,
      selected: [id],
      search: 'Feature',
      searchMode: 'loaded',
      type: 'merges',
      scroll: 240,
      laneStart: 0,
    },
    pin: id,
    folded: ['Tags'],
  }
  session.rememberHistory({
    ...history,
    review: 'forged',
    editor: 'forged',
    position: { ...history.position, checks: ['forged'], data: 'forged' },
  })
  await session.save(win, repository)
  const saved = await readJSON(file)
  assert.deepEqual(saved.history, history)
  const next = new Session(file)
  await next.load()
  assert.deepEqual(next.history, history)
  for (const bad of [
    { snapshot: 'HEAD' },
    { count: 2401 },
    { pin: '--all' },
    { folded: ['bad'] },
    { request: { ...history.request, scope: 'main' } },
    { request: { ...history.request, query: 'bad\npath' } },
    ...[
      { selected: ['HEAD'] },
      { selected: [id, id] },
      { focus: 'HEAD' },
      { type: 'verified' },
      { scroll: -20 },
    ].map((patch) => ({ position: { ...history.position, ...patch } })),
  ]) {
    await writeJSON(file, { ...saved, history: { ...history, ...bad } })
    const invalid = new Session(file)
    await invalid.load()
    assert.equal(invalid.history, null)
    assert.deepEqual(invalid.repository, repository)
  }
  await next.save(win, null)
  assert.equal((await readJSON(file)).history, null)
  assert.equal(next.history, null)
})
