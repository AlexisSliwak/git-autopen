// This test installs real packages. Never run it on a developer's desktop.
const assert = require('node:assert/strict')
const { execFileSync, spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const {
  existsSync,
  mkdtempSync,
  readFileSync,
  createReadStream,
  renameSync,
  mkdirSync,
  writeFileSync,
} = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { version: stable } = require('../../package.json')
const { releasePlan } = require('../../scripts/release.cjs')
const {
  applyUpdate,
  checkInstallation,
  guid,
} = require('../../desktop/installation.cjs')
const { dataMarker } = require('../../desktop/release-info.cjs')
const { repo } = require('../../desktop/releases.cjs')
const { Preferences } = require('../../desktop/preferences.cjs')
const { Updater } = require('../../desktop/updater.cjs')

if (
  process.env.GITHUB_ACTIONS !== 'true' ||
  process.env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
  !['win32', 'darwin'].includes(process.platform)
)
  throw Error('Disposable GitHub-hosted Windows or macOS runner required.')
const windows = process.platform === 'win32'
const kind = windows ? 'exe' : 'pkg'
const target = windows ? 'win-x64' : 'mac-' + process.arch
const appData = windows
  ? process.env.APPDATA
  : path.join(process.env.HOME, 'Library', 'Application Support')
const data = path.join(appData, 'Git Autopen')
const preferences = Preferences.inDirectory(
  path.join(appData, 'Git Autopen Preferences'),
)
const draft = path.join(data, 'draft-' + 'a'.repeat(64) + '.json')
const note = path.join(data, 'unrelated.txt')
const filename = (v) => 'git-autopen-' + v + '-' + target + '.' + kind
const installer = (dir, v) => path.resolve(dir, filename(v))
const run = (program, args) =>
  execFileSync(program, args, {
    stdio: 'inherit',
    windowsHide: true,
    timeout: 180000,
  })
const ui = (...args) =>
  run('python', [path.join(__dirname, 'installed-windows.py'), ...args])

function location() {
  if (!windows)
    return '/Applications/Git Autopen.app/Contents/MacOS/Git Autopen'
  const key = execFileSync(
    'reg.exe',
    ['query', 'HKCU\\Software\\' + guid, '/v', 'InstallLocation', '/reg:64'],
    { encoding: 'utf8', windowsHide: true },
  )
  const folder = key.match(/InstallLocation\s+REG_SZ\s+([^\r\n]+)/)[1]
  const relative = path.relative(process.env.LOCALAPPDATA, folder)
  assert.ok(
    relative && !relative.startsWith('..') && !path.isAbsolute(relative),
  )
  return path.join(folder, 'Git Autopen.exe')
}

function runtime(executable) {
  const resources = windows
    ? path.join(path.dirname(executable), 'resources')
    : path.join(path.dirname(executable), '../Resources')
  return { executable, resources, data, packaged: true }
}

function install(file) {
  if (windows) run(file, ['/S', '/currentuser'])
  else run('sudo', ['-n', '/usr/sbin/installer', '-pkg', file, '-target', '/'])
}

function release(file, version) {
  const contents = readFileSync(file)
  return {
    tag_name: 'v' + version,
    draft: false,
    prerelease: version !== stable,
    body: dataMarker,
    assets: [
      {
        name: filename(version),
        state: 'uploaded',
        size: contents.length,
        digest: 'sha256:' + createHash('sha256').update(contents).digest('hex'),
        browser_download_url:
          repo + '/releases/download/v' + version + '/' + filename(version),
      },
    ],
  }
}

// Use local package bytes with the same metadata contract as GitHub. The
// installed supervisor and the relaunched application are unmodified.
async function update(oldDir, nextDir, from, to) {
  const current = installer(oldDir, from),
    next = installer(nextDir, to)
  const before = release(current, from),
    after = release(next, to)
  const fetch = async (url) => {
    if (url.endsWith('/tags/v' + from)) return Response.json(before)
    if (url.endsWith('/latest')) return Response.json(after)
    if (url.includes('/releases?')) return Response.json([after])
    if (url === before.assets[0].browser_download_url)
      return new Response(createReadStream(current))
    if (url === after.assets[0].browser_download_url)
      return new Response(createReadStream(next))
    throw Error('Unexpected release request')
  }
  await preferences.initialize()
  const channel = to === stable ? 'stable' : 'nightly'
  await preferences.change('global', 'channel', channel)
  const updater = new Updater({
    version: from,
    device: { platform: 'win32', arch: 'x64' },
    fetch,
    downloads: process.env.RUNNER_TEMP,
    changed: () => {},
    record: () => {},
  })
  updater.configure(preferences.data.global)
  await updater.check()
  await updater.download()
  assert.equal(updater.view().phase, 'ready')
  await updater.later()
  assert.equal(updater.view().later, true)
  const result = await updater.open(
    (asset) => asset.version === to,
    (file, asset) =>
      applyUpdate({
        runtime: runtime(location()),
        updater,
        file,
        asset,
        signal: AbortSignal.timeout(90000),
        progress: () => {},
        checkpoint: async () =>
          assert.equal(readFileSync(draft, 'utf8'), 'saved draft'),
        restart: () => console.log('Authorized ' + from + ' → ' + to),
      }),
    assert.fail,
  )
  assert.equal(result, true)
}

async function verify(executable, version) {
  assert.equal(location(), executable)
  await checkInstallation(
    runtime(executable),
    kind,
    version,
    AbortSignal.timeout(20000),
  )
  assert.equal(readFileSync(draft, 'utf8'), 'saved draft')
  assert.equal(readFileSync(note, 'utf8'), 'keep')
  await preferences.load()
  assert.equal(preferences.data.global.density, 'compact')
  assert.equal(preferences.data.global.autoCheck, false)
  console.log('Confirmed ' + version + ' at the original path.')
}

async function removed(executable, link) {
  for (let i = 0; i < 300 && (existsSync(executable) || existsSync(link)); i++)
    await delay(100)
  assert.ok(!existsSync(executable) && !existsSync(link))
}

async function exercise() {
  const work = mkdtempSync(
    path.join(process.env.RUNNER_TEMP, 'autopen-install-'),
  )
  const original = path.join(work, 'stable')
  const nightly = releasePlan({
    event: 'schedule',
    ref: 'refs/heads/main',
    date: new Date(),
    run: '1',
    versions: [stable],
  }).version
  if (windows) {
    const result = spawnSync(
      'reg.exe',
      ['query', 'HKCU\\Software\\' + guid, '/reg:64'],
      { windowsHide: true },
    )
    assert.equal(
      result.status,
      1,
      'An existing installation must be left alone',
    )
  } else assert.ok(!existsSync('/Applications/Git Autopen.app'))
  assert.ok(!existsSync(preferences.file))
  mkdirSync(data, { recursive: true })
  writeFileSync(draft, 'saved draft', { flag: 'wx' })
  writeFileSync(note, 'keep', { flag: 'wx' })
  await preferences.initialize()
  await preferences.change('global', 'autoCheck', false)
  await preferences.change('global', 'spellCheck', false)
  await preferences.change('global', 'density', 'compact')
  renameSync(path.resolve('dist'), original)
  execFileSync(process.execPath, ['scripts/package.cjs'], {
    env: { ...process.env, AUTOPEN_RELEASE_VERSION: nightly },
    stdio: 'inherit',
    windowsHide: true,
  })
  const first = installer(original, stable)
  install(first)
  const executable = location()
  await verify(executable, stable)
  const link = windows
    ? path.join(
        appData,
        'Microsoft/Windows/Start Menu/Programs/Git Autopen.lnk',
      )
    : null
  if (windows) ui('shortcut', executable, stable, link)
  for (const [a, b, from, to] of [
    [original, 'dist', stable, nightly],
    ['dist', original, nightly, stable],
  ]) {
    if (windows) {
      run(process.execPath, [__filename, 'update', a, b, from, to])
      ui('restart', executable, to)
      assert.ok(!existsSync(path.join(data, 'update-pending.json')))
      ui('shortcut', executable, to, link)
    } else install(installer(b, to))
    await verify(executable, to)
  }
  if (!windows) return
  const uninstaller = path.join(
    path.dirname(executable),
    'Uninstall Git Autopen.exe',
  )
  run(uninstaller, ['/S'])
  await removed(executable, link)
  assert.equal(readFileSync(draft, 'utf8'), 'saved draft')
  install(first)
  await verify(executable, stable)
  ui('remove', uninstaller)
  await removed(executable, link)
  assert.ok(!existsSync(draft))
  assert.equal(readFileSync(note, 'utf8'), 'keep')
  assert.ok(existsSync(preferences.file))
  console.log('Confirmed default retention and separately confirmed deletion.')
}

if (process.argv[2] === 'update') {
  update(...process.argv.slice(3)).then(
    () => process.exit(0),
    (err) => {
      console.error(err)
      process.exit(1)
    },
  )
} else
  exercise().catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
