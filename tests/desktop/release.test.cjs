const { test } = require('node:test')
const assert = require('node:assert/strict')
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

const main = {
  event: 'schedule',
  ref: 'refs/heads/main',
  run: '82',
  date: new Date('2026-12-11T19:22:15-08:00'),
  versions: Array(4).fill('0.3.0'),
}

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

test('nightly metadata isolates OS registration, app data and Linux window identity', () => {
  const stable = packageIdentity()
  const version = releasePlan({ ...main, versions: [manifest.version] }).version
  const nightly = packageIdentity(version)
  assert.equal(stable.version, manifest.version)
  assert.equal(stable.appId, manifest.build.appId)
  assert.equal(nightly.version, version)
  assert.equal(nightly.productName, 'Git Autopen Nightly')
  for (const field of ['name', 'productName', 'desktopName', 'appId'])
    assert.notEqual(nightly[field], stable[field])
  for (const invalid of [
    '',
    'nightly',
    version.replace('20261212', '20260230'),
    version + '/test',
    '9999.0.1-nightly.20261212.82',
  ])
    assert.throws(() => packageIdentity(invalid))
})

test('both channels link directly to exactly the published installers and checksums', () => {
  const repository = 'https://github.com/example/git-autopen'
  const nightly = releasePlan({ ...main, versions: [manifest.version] }).version
  for (const version of [manifest.version, nightly]) {
    const notes = installerNotes(version, repository)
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
