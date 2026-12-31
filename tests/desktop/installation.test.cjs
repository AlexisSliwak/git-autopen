const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { setTimeout: delay } = require('node:timers/promises')
const {
  applyUpdate,
  startup,
  checkInstallation,
  macReceiptOwnsApp,
  guid,
} = require('../../desktop/installation.cjs')
const { dataMarker } = require('../../desktop/release-info.cjs')
const { repo, installedRelease } = require('../../desktop/releases.cjs')
const { Updater } = require('../../desktop/updater.cjs')
const manifest = require('../../package.json')

const stable = '1.2.3',
  nightly = '1.2.4-nightly.20261212.10'
const device = { platform: 'win32', arch: 'x64' }
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const bytes = (version) => Buffer.from('fixture ' + version)
const filename = (version) => 'git-autopen-' + version + '-win-x64.exe'
const receipt = 'update-pending.json'

function release(version) {
  const name = filename(version)
  return {
    tag_name: 'v' + version,
    prerelease: version === nightly,
    draft: false,
    body: dataMarker,
    assets: [
      {
        name,
        state: 'uploaded',
        size: bytes(version).length,
        digest: 'sha256:' + hash(bytes(version)),
        browser_download_url:
          repo + '/releases/download/v' + version + '/' + name,
      },
    ],
  }
}

async function fixture(t, from = stable) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autopen-update-'))
  t.after(() => fs.rm(root, { force: true, recursive: true, maxRetries: 3 }))
  const data = path.join(root, 'app data')
  const resources = path.join(root, 'resources')
  const executable = path.join(root, 'Git Autopen.exe')
  const runtime = { data, resources, executable, packaged: true }
  const name = 'autopen-update' + (process.platform === 'win32' ? '.exe' : '')
  await fs.mkdir(path.join(resources, 'engine'), { recursive: true })
  await fs.writeFile(path.join(resources, 'engine', name), 'supervisor')
  await fs.mkdir(data)
  await fs.writeFile(path.join(data, 'draft.json'), 'unsaved')
  const to = from === stable ? nightly : stable
  const old = release(from),
    offer = release(to)
  const requests = []
  const fetch = async (url, options) => {
    assert.equal(options.credentials, 'omit')
    requests.push(url)
    if (url.endsWith('/tags/v' + from)) return Response.json(old)
    if (url.endsWith('/latest')) return Response.json(offer)
    if (url.includes('/releases?')) return Response.json([offer])
    for (const version of [from, to])
      if (url.endsWith('/' + filename(version)))
        return new Response(bytes(version))
    assert.fail(url)
  }
  const updater = new Updater({
    version: from,
    device,
    downloads: path.join(root, 'Downloads'),
    fetch,
    changed: () => {},
    record: () => {},
  })
  updater.configure({
    channel: to === nightly ? 'nightly' : 'stable',
    autoCheck: false,
  })
  await updater.check()
  await updater.download()
  assert.equal(updater.view().phase, 'ready')
  await updater.later()
  const { asset, file } = updater
  const controller = new AbortController()
  const events = []
  const input = {
    runtime,
    updater,
    file,
    asset,
    signal: controller.signal,
    progress: (n) => events.push(n),
    checkpoint: async () => events.push('saved'),
    restart: () => events.push('restart'),
  }
  const adapters = {
    inspect: async (actual, kind, version) => {
      assert.deepEqual(actual, runtime)
      assert.equal(kind, 'exe')
      assert.equal(version, from)
      events.push('checked')
    },
    launch: async (tool, args) => {
      const dir = path.dirname(tool)
      assert.equal(path.dirname(dir), data)
      assert.equal(await fs.readFile(tool, 'utf8'), 'supervisor')
      assert.deepEqual(
        await fs.readFile(path.join(dir, 'previous.exe')),
        bytes(from),
      )
      assert.deepEqual(await fs.readFile(path.join(dir, 'next.exe')), bytes(to))
      assert.deepEqual(args, [
        String(process.pid),
        executable,
        'exe',
        from,
        hash(bytes(from)),
        to,
        hash(bytes(to)),
      ])
      events.push('ready')
      return {
        pid: process.pid,
        authorize: async (id) => {
          events.push('apply ' + id + '\n')
          events.push('detached')
        },
        kill: () => events.push('stopped'),
      }
    },
  }
  return {
    data,
    from,
    to,
    old,
    offer,
    controller,
    input,
    adapters,
    requests,
    events,
    apply: () => applyUpdate(input, adapters),
  }
}

test('native settings allow a downgrade in place and reject development copies', async () => {
  assert.equal(manifest.build.nsis.guid, guid)
  assert.equal(manifest.build.pkg.isVersionChecked, false)
  assert.equal(manifest.build.pkg.isRelocatable, false)
  assert.equal(manifest.build.pkg.hasStrictIdentifier, true)
  await assert.rejects(
    checkInstallation({ packaged: false }, 'exe', stable),
    /installed copy/,
  )
  await assert.rejects(
    checkInstallation(
      { packaged: true, executable: process.execPath, resources: os.tmpdir() },
      'exe',
      stable,
    ),
    /original shortcut/,
  )
})

test('a macOS receipt must own the exact executable in Applications on the startup volume', () => {
  const info = [
    'package-id: ' + manifest.build.appId,
    'version: 0.5.0',
    'volume: /',
    'location: Applications',
    'install-time: 1798729103',
  ].join('\n')
  const binary = 'Git Autopen.app/Contents/MacOS/Git Autopen'
  const files = [
    'Git Autopen.app',
    'Git Autopen.app/Contents',
    binary,
    binary + ' Helper',
  ].join('\n')
  assert.equal(macReceiptOwnsApp(info, files), true)
  assert.equal(
    macReceiptOwnsApp(
      info.replace('Applications', '/Applications'),
      './' + binary,
    ),
    true,
  )
  for (const [receipt, entries] of [
    [
      info.replace(manifest.build.appId, manifest.build.appId + '.nightly'),
      files,
    ],
    [info.replace('volume: /', 'volume: /Volumes/Other'), files],
    [info.replace('Applications', 'Users/Other/Applications'), files],
    [info.replace('location:', 'unknown:'), files],
    [info, 'Git Autopen.app'],
    [info, binary + ' Helper'],
    [info, 'Other/' + binary],
    ['', files],
  ])
    assert.equal(macReceiptOwnsApp(receipt, entries), false)
})

test('the recovery tag must be exact, published, compatible and complete', async () => {
  for (const mutate of [
    (r) => Object.assign(r, release('1.2.2')),
    (r) => (r.draft = true),
    (r) => (r.body = ''),
    (r) => (r.body += ' \n' + dataMarker),
    (r) => (r.assets = []),
    (r) => (r.assets[0].digest = ''),
  ]) {
    const old = release(stable)
    mutate(old)
    await assert.rejects(
      installedRelease(async () => Response.json(old), stable, device),
    )
  }
  await assert.rejects(installedRelease(assert.fail, '../1.2.3', device))
})

for (const [from, phase] of [
  [stable, 'updated'],
  [nightly, 'updated'],
  [stable, 'restored'],
]) {
  test(
    'a postponed update from ' +
      from +
      ' protects the original until ' +
      phase +
      ' startup is confirmed',
    async (t) => {
      const { data, to, apply, events, requests } = await fixture(t, from)
      await apply()
      const { id } = JSON.parse(await fs.readFile(path.join(data, receipt)))
      assert.match(id, /^[a-f0-9]{32}$/)
      assert.deepEqual(events, [
        'checked',
        100,
        'ready',
        'checked',
        'saved',
        'apply ' + id + '\n',
        'detached',
        'restart',
      ])
      assert.ok(requests.some((url) => url.endsWith('/tags/v' + from)))
      const stage = path.join(data, '.update-' + id)
      const version = phase === 'updated' ? to : from
      const env = { GIT_AUTOPEN_UPDATE: id, GIT_AUTOPEN_PHASE: phase }
      assert.deepEqual(await startup(data, version, {}), { quit: true })
      assert.deepEqual(
        await startup(data, version, {
          ...env,
          GIT_AUTOPEN_UPDATE: 'f'.repeat(32),
        }),
        { quit: true },
      )
      assert.deepEqual(await startup(data, '9.9.9', { ...env }), { quit: true })
      const boot = await startup(data, version, env)
      assert.deepEqual(env, {})
      assert.equal(boot.restored, phase === 'restored')
      await fs.writeFile(path.join(stage, 'unrelated.txt'), 'mine')
      const ready = boot.accept()
      const started = path.join(stage, phase + '.ready')
      for (
        let i = 0;
        i < 100 && !(await fs.stat(started).catch(() => null))?.size;
        i++
      )
        await delay(10)
      assert.equal(await fs.readFile(started, 'utf8'), version)
      assert.deepEqual(
        await fs.readFile(path.join(stage, 'previous.exe')),
        bytes(from),
      )
      await fs.writeFile(path.join(stage, phase + '.accepted'), '')
      assert.equal(await ready, true)
      assert.deepEqual(await fs.readdir(stage), ['unrelated.txt'])
      assert.equal(
        await fs.readFile(path.join(data, 'draft.json'), 'utf8'),
        'unsaved',
      )
      assert.deepEqual(await startup(data, version, {}), {})
    },
  )
}

test('withdrawal, cancellation, a changed binding and a new draft all stop before replacement', async (t) => {
  for (const scenario of [
    'corrupt',
    'cancel',
    'changed',
    'draft',
    'binding',
    'channel',
    'helper',
    'disconnected',
  ]) {
    const f = await fixture(t)
    const { input, adapters, controller, offer, old, events, data } = f
    if (scenario === 'corrupt')
      old.assets[0].digest = 'sha256:' + '0'.repeat(64)
    if (scenario === 'cancel') input.progress = () => controller.abort()
    if (scenario === 'changed') offer.body = ''
    if (scenario === 'draft')
      input.checkpoint = async () => {
        throw Error('new draft')
      }
    if (scenario === 'binding')
      adapters.inspect = async () => {
        if (events.includes('ready')) throw Error('moved')
      }
    if (scenario === 'channel')
      input.checkpoint = async () =>
        input.updater.configure({ channel: 'stable' })
    if (scenario === 'helper')
      adapters.launch = async () => {
        throw Error('no worker')
      }
    if (scenario === 'disconnected') {
      const launch = adapters.launch
      adapters.launch = async (...args) => ({
        ...(await launch(...args)),
        authorize: async () => {
          throw new Error('helper stopped')
        },
      })
    }
    await assert.rejects(f.apply(), undefined, scenario)
    assert.ok(!events.includes('restart'))
    assert.ok(!events.some((e) => String(e).startsWith('apply ')))
    if (events.includes('ready')) assert.ok(events.includes('stopped'))
    assert.deepEqual(await fs.readdir(data), ['draft.json'])
    assert.deepEqual(await fs.readFile(input.file), bytes(f.to))
  }
})

test('a stale or corrupt update record never authorizes a launch or hides the app', async (t) => {
  const { data } = await fixture(t)
  const file = path.join(data, receipt)
  const record = {
    id: 'a'.repeat(32),
    pid: process.pid,
    from: stable,
    to: nightly,
    kind: 'exe',
  }
  for (const state of [
    record,
    { ...record, id: '../../anything' },
    { ...record, pid: -1 },
    { ...record, kind: '../exe' },
    null,
    'broken',
  ]) {
    await fs.writeFile(file, state === 'broken' ? '{' : JSON.stringify(state))
    const boot = await startup(data, stable, {})
    assert.match(boot.warning, /interrupted/)
    assert.equal(boot.accept, undefined)
    assert.deepEqual(await fs.readdir(data), ['draft.json'])
  }
})

test('an old record with a recycled process ID keeps the recovery copy without suppressing launch', async (t) => {
  const { apply, data, from } = await fixture(t)
  await apply()
  const record = path.join(data, receipt)
  const { id } = JSON.parse(await fs.readFile(record))
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000)
  await fs.utimes(record, old, old)
  const result = await startup(data, from, {})
  assert.match(result.warning, /interrupted/)
  assert.equal(result.quit, undefined)
  assert.deepEqual(
    await fs.readFile(path.join(data, '.update-' + id, 'previous.exe')),
    bytes(from),
  )
  assert.deepEqual(await startup(data, from, {}), {})
})

test('a concurrent receipt is never replaced or deleted during handoff', async (t) => {
  const { data, apply, events } = await fixture(t)
  const record = path.join(data, receipt)
  await fs.writeFile(record, JSON.stringify({ id: 'existing' }))
  await assert.rejects(apply(), { code: 'EEXIST' })
  assert.equal(JSON.parse(await fs.readFile(record)).id, 'existing')
  assert.ok(events.includes('stopped'))
  assert.ok(!events.includes('restart'))
  assert.deepEqual((await fs.readdir(data)).sort(), ['draft.json', receipt])
})
