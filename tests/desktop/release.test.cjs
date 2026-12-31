const { test } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync, spawnSync } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {
  releasePlan,
  packageIdentity,
  expectedAssets,
  installerNotes,
  verifyAssets,
} = require('../../scripts/release.cjs')
const manifest = require('../../package.json')
const { whatsNew, releaseInfo } = require('../../desktop/release-info.cjs')

const main = {
  event: 'schedule',
  ref: 'refs/heads/main',
  run: '82',
  date: new Date('2026-12-11T19:22:15-08:00'),
  versions: Array(4).fill('0.3.0'),
}

test('a failed package still exits with an error after builder cleanup', () => {
  const script = `
    async function build() {
      process.once('beforeExit', () => process.exit(0))
      throw new Error('installer helper failed')
    }
    require.cache[require.resolve('electron-builder')] = {
      loaded: true,
      exports: { build },
    }
    require('./scripts/package.cjs')
  `
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: path.resolve(__dirname, '../..'),
    encoding: 'utf8',
    timeout: 10000,
  })
  assert.ifError(result.error)
  assert.match(result.stderr, /installer helper failed/)
  assert.equal(result.status, 1)
})

test('Windows packaging has a native icon for the taskbar and installer', async () => {
  const file = manifest.build.win.icon
  assert.equal(path.extname(file), '.ico')
  const icon = await fs.readFile(path.resolve(__dirname, '../..', file))
  assert.deepEqual([...icon.subarray(0, 4)], [0, 0, 1, 0])
  const sizes = new Set()
  const count = icon.readUInt16LE(4)
  for (let i = 0; i < count; i++) {
    const entry = 6 + i * 16
    const bytes = icon.readUInt32LE(entry + 8)
    const offset = icon.readUInt32LE(entry + 12)
    assert.ok(offset >= 6 + count * 16)
    assert.ok(bytes > 0 && offset + bytes <= icon.length)
    assert.equal(icon[entry], icon[entry + 1])
    // ICO encodes a 256-pixel dimension as zero.
    sizes.add(icon[entry] || 256)
  }
  for (const size of [16, 32, 48, 256]) assert.ok(sizes.has(size))
})

test('stable publishing requires the exact tag and every version in sync', () => {
  const stable = { ...main, event: 'push', ref: 'refs/tags/v0.3.0' }
  assert.deepEqual(releasePlan(stable), {
    channel: 'stable',
    version: '0.3.0',
    publish: true,
  })
  for (const ref of [
    'refs/heads/main',
    'refs/tags/v0.3.1',
    'refs/tags/v0.3.0-nightly.20261212.1',
    'refs/tags/v0.3.0\n',
  ]) {
    assert.throws(() => releasePlan({ ...stable, ref }), /Stable tag/)
  }
  for (let i = 0; i < main.versions.length; i++) {
    const versions = main.versions.with(i, '0.2.0')
    assert.throws(() => releasePlan({ ...stable, versions }), /must match/)
    assert.throws(() => releasePlan({ ...main, versions }), /must match/)
  }
})

test('nightlies use the next patch, UTC date and unique workflow run', () => {
  assert.deepEqual(releasePlan(main), {
    channel: 'nightly',
    version: '0.3.1-nightly.20261212.82',
    publish: true,
  })
  assert.equal(releasePlan({ ...main, published: true }).publish, false)
  assert.equal(
    releasePlan({ ...main, published: true, event: 'workflow_dispatch' })
      .publish,
    true,
  )
  assert.equal(
    releasePlan({ ...main, versions: ['11.14.99'] }).version,
    '11.14.100-nightly.20261212.82',
  )
  for (const run of ['0', '-3', '3.1', 'x', '01', undefined])
    assert.throws(() => releasePlan({ ...main, run }), /run number/)
  for (const event of ['schedule', 'workflow_dispatch']) {
    assert.throws(
      () => releasePlan({ ...main, event, ref: 'refs/heads/experiment' }),
      /main/,
    )
  }
  assert.throws(() => releasePlan({ ...main, event: 'pull_request' }), /main/)
  assert.throws(
    () => releasePlan({ ...main, versions: ['0.3.0-rc.1'] }),
    /stable/,
  )
})

test('switching channels preserves OS registration, shortcuts, data and Linux window identity', () => {
  const stable = packageIdentity()
  const version = releasePlan({ ...main, versions: [manifest.version] }).version
  const nightly = packageIdentity(version)
  assert.equal(stable.version, manifest.version)
  assert.equal(stable.appId, manifest.build.appId)
  assert.equal(nightly.version, version)
  assert.equal(nightly.productName, 'Git Autopen')
  for (const field of ['name', 'productName', 'desktopName', 'appId'])
    assert.equal(nightly[field], stable[field])
  assert.deepEqual(nightly, { ...stable, version })
  for (const invalid of [
    '',
    'nightly',
    version.replace('20261212', '20260230'),
    version + '/test',
    '9999.0.1-nightly.20261212.82',
  ])
    assert.throws(() => packageIdentity(invalid))
})

test(
  'RPM removal keeps a replacement launcher and unregisters obsolete paths',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'autopen-rpm-'))
    t.after(() => fs.rm(dir, { recursive: true, force: true }))
    const hook = await fs.readFile(
      path.resolve(__dirname, '../..', manifest.build.rpm.afterRemove),
      'utf8',
    )
    // Model the RPM file tree in a temporary directory. Only record cleanup
    // requests. No package manager or host removal commands are available.
    const fixture = hook
      .replaceAll('${sanitizedProductName}', 'app')
      .replaceAll('${executable}', 'launcher')
      .replaceAll('/opt/', './opt/')
      .replaceAll('/etc/', './etc/')
      .replaceAll('/usr/bin/', './usr/bin/')
    const script = [
      'update-alternatives() { echo "$@"; }',
      'rm() { echo "$@"; }',
      fixture,
    ].join('\n')
    const remove = (remaining) =>
      execFileSync('/bin/bash', ['-c', script, 'postun', remaining], {
        cwd: dir,
        env: { PATH: dir, HOME: dir },
        encoding: 'utf8',
      })
    await fs.mkdir(path.join(dir, 'opt/app'), { recursive: true })
    await fs.mkdir(path.join(dir, 'etc/apparmor.d'), { recursive: true })
    const binary = path.join(dir, 'opt/app/launcher')
    await fs.writeFile(binary, 'replacement')
    await fs.writeFile(path.join(dir, 'etc/apparmor.d/launcher'), 'profile')
    assert.equal(remove('1'), '')
    await fs.unlink(binary)
    const unregister = '--remove launcher ./opt/app/launcher\n'
    assert.equal(remove('1'), unregister)
    assert.equal(remove('0'), unregister + '-f ./etc/apparmor.d/launcher\n')
  },
)

test('both channels link directly to exactly the published installers and checksums', () => {
  const repository = 'https://github.com/example/git-autopen'
  const nightly = releasePlan({ ...main, versions: [manifest.version] }).version
  for (const version of [manifest.version, nightly]) {
    const notes = installerNotes(version, repository)
    assert.deepEqual(releaseInfo(notes + '\nMore install details.'), {
      compatible: true,
      notes: whatsNew(version),
    })
    assert.ok(whatsNew(version).length > 100)
    const urls = [...notes.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1])
    assert.deepEqual(
      urls,
      [...expectedAssets(version), 'SHA256SUMS'].map(
        (name) => repository + '/releases/download/v' + version + '/' + name,
      ),
    )
  }
  assert.throws(() => installerNotes('invalid', repository))
})

test('release summaries are bounded plain text and only an unambiguous marker allows installation', () => {
  const marker = '<!-- git-autopen-data:3 -->'
  const text = '<img src=x> stays text.'
  const body = [
    marker,
    "## What's New",
    text,
    '## Release details',
    '## What’s new',
    'Other',
  ].join('\r\n')
  assert.deepEqual(releaseInfo(body), { compatible: true, notes: text })
  for (const extra of [
    marker,
    '<!-- git-autopen-data:2 -->',
    '<!-- git-autopen-data:4 -->',
    'git-autopen-data:invalid',
  ])
    assert.equal(releaseInfo(body + '\n' + extra).compatible, false)
  assert.equal(releaseInfo('inline ' + marker).compatible, false)
  assert.match(releaseInfo(null).notes, /No summary/)
  const long = releaseInfo('x'.repeat(17000))
  assert.match(long.notes, /All releases/)
  assert.ok(long.notes.length < 16100)
  assert.throws(() => whatsNew('9.9.9'), /What’s New/)
})

test('publishing rejects missing, extra, mismatched and empty assets', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'autopen-assets-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const version = manifest.version
  const files = expectedAssets(version)
  assert.equal(files.length, 7)
  assert.equal(files.filter((f) => f.endsWith('.exe')).length, 1)
  for (const extension of ['.pkg', '.deb', '.rpm'])
    assert.equal(files.filter((f) => f.endsWith(extension)).length, 2)
  const verify = () => verifyAssets(dir, version)
  assert.throws(verify, /Incomplete/)
  for (const name of files) await fs.writeFile(path.join(dir, name), 'binary')
  verify()
  const first = path.join(dir, files[0])
  const unknown = path.join(
    dir,
    'git-autopen-' + version + '-win-x64-portable.exe',
  )
  await fs.writeFile(unknown, 'extra')
  assert.throws(verify, /unexpected/)
  await fs.unlink(unknown)
  await fs.rename(first, unknown)
  assert.throws(verify, /unexpected/)
  await fs.rename(unknown, first)
  await fs.truncate(first)
  assert.throws(verify, /Empty/)
})
