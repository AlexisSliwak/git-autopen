const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { expectedAssets } = require('../../scripts/release.cjs')
const {
  repo,
  linuxPackageType,
  findRelease,
  selectRelease,
  newer,
} = require('../../desktop/releases.cjs')
const { Updater } = require('../../desktop/updater.cjs')

const bytes = Buffer.from('This is a fixture, not an executable.')
const sha256 = createHash('sha256').update(bytes).digest('hex')
const nightly = '1.2.4-nightly.20261212.10'
const stable = '1.2.3'
const linux = { platform: 'linux', arch: 'x64', packageType: 'deb' }
function release(version) {
  return {
    tag_name: 'v' + version,
    body: '<!-- git-autopen-data:3 -->\n## What’s new\nReview your changes offline.',
    draft: false,
    prerelease: version.includes('nightly'),
    assets: expectedAssets(version).map((name) => ({
      name,
      state: 'uploaded',
      size: bytes.length,
      digest: 'sha256:' + sha256,
      browser_download_url:
        repo + '/releases/download/v' + version + '/' + name,
    })),
  }
}
function feed(url) {
  if (url.endsWith('/latest')) return Response.json(release(stable))
  if (url.includes('/releases?'))
    return Response.json([release(stable), release(nightly)])
  throw new Error('Unexpected request')
}
function setup(t, options = {}) {
  const requests = [],
    changes = [],
    events = []
  const updater = new Updater({
    version: '1.0.0',
    device: linux,
    changed: (state) => changes.push(state),
    record: (...event) => events.push(event),
    fetch: async (url, init) => {
      requests.push(url)
      if (url.startsWith(repo + '/releases/download/'))
        return new Response(bytes)
      assert.equal(init.credentials, 'omit')
      return feed(url)
    },
    ...options,
  })
  t.after(() => updater.cancel())
  const configure = (values = {}) =>
    updater.configure({
      channel: 'stable',
      autoCheck: false,
      notify: true,
      ...values,
    })
  return { updater, configure, requests, changes, events }
}
async function downloads(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'autopen-download-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

test('delivery matches every native installer on both channels', () => {
  const targets = [
    ['win32', 'x64'],
    ['darwin', 'arm64'],
    ['darwin', 'x64'],
    ['linux', 'x64', 'deb'],
    ['linux', 'arm64', 'deb'],
    ['linux', 'x64', 'rpm'],
    ['linux', 'arm64', 'rpm'],
  ]
  for (const version of [stable, nightly]) {
    const channel = version === stable ? 'stable' : 'nightly'
    const names = targets.map(
      ([platform, arch, packageType]) =>
        selectRelease([release(version)], channel, {
          platform,
          arch,
          packageType,
        }).name,
    )
    assert.deepEqual(names, expectedAssets(version))
  }
  assert.throws(
    () =>
      selectRelease([release(stable)], 'stable', {
        platform: 'win32',
        arch: 'arm64',
      }),
    /supported devices/,
  )
})

test('Linux uses its installed package marker and refuses an absent or unknown format', async (t) => {
  const resources = await downloads(t)
  const marker = path.join(resources, 'package-type')
  const select = () =>
    selectRelease([release(stable)], 'stable', {
      ...linux,
      packageType: linuxPackageType(resources),
    })
  assert.throws(select, /installed Linux package/)
  for (const type of ['AppImage', '', 'rpm\n', '../deb']) {
    await fs.writeFile(marker, type)
    assert.throws(select, /installed Linux package/)
  }
  await fs.writeFile(marker, 'rpm')
  assert.equal(select().name, 'git-autopen-1.2.3-linux-x86_64.rpm')
  await fs.writeFile(marker, 'deb')
  assert.equal(select().name, 'git-autopen-1.2.3-linux-amd64.deb')
})

test('older archive and portable names never substitute for a missing installer', () => {
  for (const [device, suffix] of [
    [linux, 'linux-x86_64.AppImage'],
    [{ platform: 'darwin', arch: 'x64' }, 'mac-x64.dmg'],
    [{ platform: 'win32', arch: 'x64' }, 'win-x64-portable.exe'],
  ]) {
    const old = release(stable)
    const name = 'git-autopen-' + stable + '-' + suffix
    old.assets = [
      {
        ...old.assets[0],
        name,
        browser_download_url:
          repo + '/releases/download/v' + stable + '/' + name,
      },
    ]
    assert.throws(
      () => selectRelease([old], 'stable', device),
      /complete release/,
    )
  }
})

test('a channel never substitutes a draft, malformed date, unrelated tag, or wrong prerelease', () => {
  const list = [
    release('1.2.4-nightly.20261212.9'),
    release(nightly),
    release('1.2.4-nightly.20261211.200'),
    { ...release('1.2.4-nightly.20261212.11'), draft: true },
    { ...release('1.2.4-nightly.20261212.12'), prerelease: false },
    release('9.0.0-nightly.20260229.15'),
    release('01.9.0-nightly.20261224.1'),
    release(stable),
    { tag_name: 'arbitrary', draft: false, prerelease: true },
    null,
  ]
  assert.equal(selectRelease(list, 'nightly', linux).version, nightly)
  assert.equal(selectRelease(list, 'stable', linux).version, stable)
  assert.throws(() => selectRelease([release(stable)], 'nightly', linux))
  assert.throws(() => selectRelease([release(nightly)], 'stable', linux))
  assert.equal(newer('1.10.0', '1.9.99'), true)
  assert.equal(newer('1.2.4-nightly.20261212.9', nightly), false)
})

test('missing, ambiguous, redirected, oversized, or unverifiable assets fail closed', () => {
  for (const edits of [
    { size: 0 },
    { size: 2 ** 31 },
    { state: 'new' },
    { digest: null },
    { digest: 'sha256:ff' },
    { name: 'foo.AppImage' },
    { browser_download_url: 'https://example.test/installer' },
  ]) {
    const bad = release(stable)
    Object.assign(
      bad.assets.find((asset) => asset.name.endsWith('amd64.deb')),
      edits,
    )
    assert.throws(
      () => selectRelease([release('1.0.0'), bad], 'stable', linux),
      /complete release/,
    )
  }
  const duplicate = release(stable)
  duplicate.assets.push(
    duplicate.assets.find((asset) => asset.name.endsWith('amd64.deb')),
  )
  assert.throws(
    () => selectRelease([duplicate], 'stable', linux),
    /complete release/,
  )
})

test('nightly checks page past stable history and reject an empty feed', async () => {
  const pages = []
  const selected = await findRelease(
    async (url) => {
      pages.push(url)
      return Response.json(
        pages.length === 1
          ? Array(100).fill(release(stable))
          : [release(nightly)],
      )
    },
    'nightly',
    linux,
  )
  assert.equal(selected.version, nightly)
  assert.match(pages[1], /&page=2$/)
  await assert.rejects(
    findRelease(() => Response.json([]), 'nightly', linux),
    /No published nightly/,
  )
})

test('manual checks survive disabled automatic checks, without announcing an unsolicited update', async (t) => {
  const { updater, requests, configure } = setup(t, { version: stable })
  await configure()
  await updater.check(true)
  assert.deepEqual(requests, [])
  await updater.check()
  assert.equal(updater.view().phase, 'current')
  assert.match(requests[0], /\/releases\/latest$/)
  await configure({ channel: 'nightly', notify: false })
  assert.equal(updater.view().running, 'stable')
  assert.equal(updater.view().phase, 'idle')
  await updater.check()
  assert.match(requests[1], /\/releases\?per_page=100&page=1$/)
  assert.equal(updater.view().available.version, nightly)
  assert.equal(updater.view().announce, false)
  await configure()
  assert.equal(updater.view().available, undefined)
  await updater.check()
  assert.equal(updater.view().phase, 'current')
})

test('a current build needs no installer from an older release format', async (t) => {
  const old = { ...release(stable), body: 'Legacy release', assets: [] }
  const { updater, configure } = setup(t, {
    version: stable,
    fetch: () => Response.json(old),
  })
  await configure({ autoCheck: true })
  assert.equal(updater.view().phase, 'current')
  assert.equal(updater.view().available, undefined)
  const switching = setup(t, {
    version: nightly,
    fetch: () => Response.json(old),
  })
  await switching.configure({ autoCheck: true })
  assert.equal(switching.updater.view().phase, 'blocked')
  assert.match(switching.updater.view().error, /compatible/)
})

test('returning from Nightly can deliver an older stable version, without enabling same-channel downgrades', async (t) => {
  const { updater, configure } = setup(t, { version: nightly })
  await configure({ autoCheck: true })
  assert.equal(updater.view().available.version, stable)
  assert.equal(updater.view().running, 'nightly')
  assert.equal(updater.view().announce, true)
  await configure({ autoCheck: true, notify: false })
  assert.equal(updater.view().announce, false)
  await configure({ channel: 'nightly', autoCheck: true })
  assert.equal(updater.view().phase, 'current')
  const future = setup(t, { version: '2.0.0' })
  await future.configure({ autoCheck: true })
  assert.equal(future.updater.view().phase, 'current')
})

test('automatic checks only announce new releases without download consent and respect either opt-out', async (t) => {
  const { updater, configure, requests } = setup(t)
  await configure({ autoCheck: true })
  assert.equal(updater.view().announce, true)
  await configure({ autoCheck: true })
  assert.equal(requests.length, 1)
  await configure({ autoCheck: false })
  assert.equal(updater.view().announce, false)
  await updater.check(true)
  assert.equal(requests.length, 1)
  await configure({ autoCheck: true, notify: false })
  assert.equal(updater.view().announce, false)
  assert.equal(updater.view().available.version, stable)
  await configure({ autoCheck: true, notify: true })
  assert.equal(updater.view().announce, true)
  assert.equal(requests.length, 2)
  await updater.check(true)
  assert.equal(updater.view().announce, true)
  assert.equal(requests.length, 3)
  assert.ok(requests.every((url) => url.endsWith('/releases/latest')))
})

test('notification changes and canceled rechecks preserve a postponed installer without announcing manual checks', async (t) => {
  const dir = await downloads(t)
  const { updater, configure, requests } = setup(t, {
    downloads: dir,
    receipt: path.join(dir, 'verified.json'),
  })
  await configure({ autoCheck: true, notify: false })
  await updater.check()
  await configure({ autoCheck: true, notify: true })
  assert.equal(updater.view().announce, false)
  await updater.download()
  await updater.later()
  const before = updater.view()
  assert.equal(before.later, true)
  const pending = updater.check(true)
  updater.cancel()
  await pending
  assert.equal(updater.view().phase, 'ready')
  assert.equal(updater.view().later, true)
  const count = requests.length
  await configure({ autoCheck: true, notify: false })
  await configure({ autoCheck: true })
  assert.equal(updater.view().announce, false)
  assert.equal(requests.length, count)
})

test('only consented automatic checks download in the background and keep the alert available', async (t) => {
  const dir = await downloads(t)
  const { updater, configure, requests, changes } = setup(t, { downloads: dir })
  await configure({ autoDownload: true })
  await updater.check(true)
  assert.deepEqual(requests, [])
  await updater.check()
  assert.equal(requests.length, 1)
  assert.equal(updater.view().phase, 'available')
  await configure({ autoCheck: true, autoDownload: true })
  assert.equal(updater.view().phase, 'ready')
  assert.equal(updater.view().announce, true)
  assert.ok(changes.some((s) => s.phase === 'downloading' && s.announce))
  assert.equal(updater.view().available.notes, 'Review your changes offline.')
  await updater.check(true)
  assert.equal(requests.filter((url) => url.startsWith(repo)).length, 1)
  await configure({
    autoCheck: true,
    autoDownload: true,
    notify: false,
    channel: 'nightly',
  })
  assert.equal(updater.view().phase, 'ready')
  assert.equal(updater.view().announce, false)
  assert.equal(updater.view().available.version, nightly)
})

test('automatic requests recheck shared consent at startup and before following redirects', async (t) => {
  const dir = await downloads(t)
  const permissions = {
    channel: 'stable',
    autoCheck: false,
    autoDownload: true,
    notify: true,
  }
  const requests = []
  const { updater, configure } = setup(t, {
    downloads: dir,
    readPermissions: async () => ({ ...permissions }),
    fetch(url) {
      requests.push(url)
      if (url.endsWith('/latest')) return feed(url)
      if (url.startsWith(repo)) {
        permissions.autoDownload = false
        return Response.redirect(
          'https://release-assets.githubusercontent.com/file',
        )
      }
      return new Response(bytes)
    },
  })
  await configure({ autoCheck: true, autoDownload: true })
  assert.deepEqual(requests, [])
  assert.equal(updater.view().permissions.autoCheck, false)
  permissions.autoCheck = true
  await configure(permissions)
  assert.equal(requests.length, 2)
  assert.equal(updater.view().phase, 'available')
  assert.equal(updater.view().permissions.autoDownload, false)
  assert.deepEqual(await fs.readdir(dir), [])
  await updater.download()
  assert.equal(updater.view().phase, 'ready')
  assert.equal(requests.length, 4)
})

test('withdrawing either permission aborts background transfers but preserves manual downloads', async (t) => {
  for (const key of ['autoCheck', 'autoDownload']) {
    const dir = await downloads(t)
    let releaseStarted
    const started = new Promise((resolve) => {
      releaseStarted = resolve
    })
    let signal
    const { updater, configure } = setup(t, {
      downloads: dir,
      fetch(url, init) {
        if (!url.startsWith(repo)) return feed(url)
        if (signal) return new Response(bytes)
        signal = init.signal
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(bytes.subarray(0, 3))
              signal.addEventListener(
                'abort',
                () => controller.error(signal.reason),
                { once: true },
              )
              releaseStarted()
            },
          }),
        )
      },
    })
    const job = configure({ autoCheck: true, autoDownload: true })
    await Promise.race([started, job])
    assert.ok(signal)
    await configure({ autoCheck: true, autoDownload: true, [key]: false })
    await job
    assert.equal(signal.aborted, true)
    assert.equal(updater.view().phase, 'available')
    assert.deepEqual(await fs.readdir(dir), [])
    await updater.download()
    assert.equal(updater.view().phase, 'ready')
  }
})

test('a release with missing, conflicting or incompatible data support can be reviewed but never installed', async (t) => {
  for (const body of [
    undefined,
    '',
    '<!-- git-autopen-data:2 -->',
    '<!-- git-autopen-data:4 -->',
    '<!-- git-autopen-data:3 -->\n<!-- git-autopen-data:1 -->',
  ]) {
    const { updater, configure, requests } = setup(t, {
      downloads: await downloads(t),
      fetch(url) {
        requests.push(url)
        return Response.json({ ...release(stable), body })
      },
    })
    await configure({ autoCheck: true, autoDownload: true })
    assert.equal(updater.view().phase, 'blocked')
    assert.equal(updater.view().available.version, stable)
    assert.match(updater.view().error, /compatible/)
    await updater.download()
    assert.equal(requests.length, 1)
    await assert.rejects(
      updater.open(assert.fail, assert.fail, assert.fail),
      /verified package/,
    )
  }
})

test('a postponed installer survives restart only after fresh release and file verification', async (t) => {
  const dir = await downloads(t)
  const receipt = path.join(dir, 'verified.json')
  const first = setup(t, { downloads: dir, receipt })
  await first.configure()
  await first.updater.check()
  await first.updater.download()
  await first.updater.later()
  const again = setup(t, { downloads: dir, receipt })
  await again.configure()
  assert.deepEqual(again.requests, [])
  await assert.rejects(
    again.updater.open(assert.fail, assert.fail, assert.fail),
    /verified package/,
  )
  await again.updater.check()
  assert.equal(again.updater.view().phase, 'ready')
  assert.equal(again.updater.view().later, true)
  assert.equal(again.requests.length, 1)
  let file
  await again.updater.open(
    assert.fail,
    assert.fail,
    (p) => {
      file = p
    },
    true,
  )
  await fs.writeFile(file, Buffer.alloc(bytes.length))
  const last = setup(t, { downloads: dir, receipt })
  await last.configure()
  await last.updater.check()
  assert.equal(last.updater.view().phase, 'available')
  await fs.writeFile(
    receipt,
    JSON.stringify({ version: stable, directory: '../escape' }),
  )
  await last.updater.check()
  assert.equal(last.updater.view().phase, 'available')
})

test('a local download receipt cannot traverse directories or launch a file chosen by local state', async (t) => {
  const dir = await downloads(t)
  const receipt = path.join(dir, 'receipt.json')
  const { updater, configure } = setup(t, { downloads: dir, receipt })
  await configure()
  for (const version of [
    '../1.2.3',
    '1.2.3/..',
    '1.2.3-nightly.20260230.1',
    stable,
  ]) {
    await fs.writeFile(
      receipt,
      JSON.stringify({
        version,
        directory: 'Git Autopen ' + version + '-../xxx',
        file: '/do/not/open',
      }),
    )
    await updater.load()
    assert.equal(updater.view().previous, undefined)
    await updater.check()
    assert.equal(updater.view().phase, 'available')
    await assert.rejects(
      updater.open(assert.fail, assert.fail, assert.fail),
      /verified package/,
    )
  }
})

test('turning checks off cancels the automatic request and late results cannot replace the selected channel', async (t) => {
  let respond, signal
  const { updater, configure } = setup(t, {
    fetch: (url, init) => {
      if (url.endsWith('/latest')) {
        signal = init.signal
        return new Promise((resolve) => {
          respond = resolve
        })
      }
      return feed(url)
    },
  })
  const old = configure({ autoCheck: true })
  await configure({ notify: true })
  assert.equal(signal.aborted, true)
  await configure({ channel: 'nightly', autoCheck: true, notify: false })
  respond(Response.json(release(stable)))
  await old
  assert.equal(updater.view().available.version, nightly)
  assert.equal(updater.view().announce, false)
})

test('offline and rate limit errors offer a retry and never echo raw network errors', async (t) => {
  let attempt = 0
  const { updater, configure } = setup(t, {
    fetch: async (url) => {
      if (++attempt === 1) throw new Error('secret transcript /private/path')
      if (attempt === 2) return new Response(null, { status: 429 })
      if (attempt === 3) return new Response('invalid json')
      return feed(url)
    },
  })
  await configure()
  await updater.check()
  assert.match(updater.view().error, /connection/)
  assert.doesNotMatch(JSON.stringify(updater.view()), /secret|private/)
  await updater.check()
  assert.match(updater.view().error, /Wait an hour/)
  await updater.check()
  assert.match(updater.view().error, /later/)
  await updater.check()
  assert.equal(updater.view().phase, 'available')
})

test('a verified installer requires consent, is checked again before use, and cannot outlive a channel change', async (t) => {
  const dir = await downloads(t)
  const { updater, configure, changes } = setup(t, {
    downloads: dir,
    device: { platform: 'win32', arch: 'x64' },
  })
  await configure()
  await updater.check()
  await updater.download()
  assert.equal(updater.view().phase, 'ready')
  assert.ok(
    changes.some(
      (step) => step.phase === 'downloading' && step.percent === 100,
    ),
  )
  assert.equal(await updater.open(() => false, assert.fail, assert.fail), null)
  let opened
  await updater.open(
    () => true,
    async (file) => {
      opened = file
      return ''
    },
    assert.fail,
  )
  assert.equal(path.basename(opened), 'git-autopen-1.2.3-win-x64.exe')
  assert.deepEqual(await fs.readFile(opened), bytes)
  await fs.writeFile(opened, Buffer.alloc(bytes.length))
  await assert.rejects(
    updater.open(() => true, assert.fail, assert.fail),
    /changed/,
  )
  await updater.download()
  assert.equal(updater.view().phase, 'ready')
  await configure({ channel: 'nightly' })
  await assert.rejects(
    updater.open(() => true, assert.fail, assert.fail),
    /download/,
  )
})

test('a failed installation preparation offers a safe retry without leaking platform errors', async (t) => {
  const { updater, configure } = setup(t, {
    downloads: await downloads(t),
    device: { platform: 'darwin', arch: 'arm64' },
  })
  const failed = async () => {
    throw new Error('/private/username/installer.pkg')
  }
  await configure()
  await updater.check()
  await updater.download()
  await assert.rejects(
    updater.open(() => true, failed, assert.fail),
    /Could not prepare the update.*try again/,
  )
  await assert.rejects(
    updater.open(assert.fail, assert.fail, failed, true),
    /Look for git-autopen-1\.2\.3-mac-arm64\.pkg in Downloads/,
  )
  assert.equal(updater.view().phase, 'ready')
})

test('checking again reuses only an unchanged verified package and drops a moved or altered one', async (t) => {
  const dir = await downloads(t)
  const { updater, configure, requests } = setup(t, { downloads: dir })
  await configure()
  await updater.check()
  await updater.download()
  await updater.check()
  assert.equal(updater.view().phase, 'ready')
  assert.equal(
    requests.filter((url) => url.includes('/releases/download/')).length,
    1,
  )
  let file
  await updater.open(
    assert.fail,
    assert.fail,
    (selected) => {
      file = selected
    },
    true,
  )
  await fs.writeFile(file, Buffer.alloc(bytes.length))
  await updater.check()
  assert.equal(updater.view().phase, 'available')
  await assert.rejects(
    updater.open(assert.fail, assert.fail, assert.fail),
    /verified package/,
  )
})

test('nightly downloads follow only GitHub asset redirects and a Linux installation starts only with consent', async (t) => {
  const dir = await downloads(t)
  const target = 'https://release-assets.githubusercontent.com/asset?example'
  const { updater, configure } = setup(t, {
    downloads: dir,
    fetch: async (url, init) => {
      assert.equal(init.redirect, 'manual')
      if (url.startsWith(repo)) return Response.redirect(target)
      if (url === target) return new Response(bytes)
      return feed(url)
    },
  })
  await configure({ channel: 'nightly' })
  await updater.check()
  await updater.download()
  assert.equal(await updater.open(() => false, assert.fail, assert.fail), null)
  let shown
  await updater.open(
    assert.fail,
    assert.fail,
    (file) => {
      shown = file
    },
    true,
  )
  assert.equal(
    path.basename(shown),
    'git-autopen-' + nightly + '-linux-amd64.deb',
  )
  assert.equal(path.dirname(path.dirname(shown)), dir)
  assert.deepEqual(await fs.readFile(shown), bytes)
  if (process.platform !== 'win32')
    assert.equal((await fs.stat(shown)).mode & 0o777, 0o600)
  let opened
  await updater.open(
    () => true,
    (file) => {
      opened = file
    },
    assert.fail,
  )
  assert.equal(opened, shown)
})

test('oversized, truncated, corrupt and foreign downloads are discarded, then a safe retry succeeds', async (t) => {
  const dir = await downloads(t)
  const responses = [
    new Response(Buffer.concat([bytes, bytes])),
    new Response('short'),
    new Response(Buffer.alloc(bytes.length)),
    Response.redirect('https://example.test/untrusted'),
    new Response(bytes),
  ]
  const { updater, configure } = setup(t, {
    downloads: dir,
    fetch: (url) => {
      if (url.includes('example.test')) throw new Error('redirect was followed')
      return url.startsWith(repo) ? responses.shift() : feed(url)
    },
  })
  await configure()
  await updater.check()
  for (let i = 0; i < 4; i++) {
    await updater.download()
    assert.equal(updater.view().phase, 'available')
    assert.match(updater.view().error, i < 3 ? /SHA-256/ : /complete release/)
    assert.deepEqual(await fs.readdir(dir), [])
  }
  await updater.download()
  assert.equal(updater.view().phase, 'ready')
})

test('an unavailable Downloads folder is distinguished from a network failure and can be retried', async (t) => {
  const dir = await downloads(t)
  const target = path.join(dir, 'Downloads')
  await fs.writeFile(target, 'keep this file')
  const { updater, configure } = setup(t, { downloads: target })
  await configure()
  await updater.check()
  await updater.download()
  assert.match(updater.view().error, /access to Downloads/)
  assert.equal(await fs.readFile(target, 'utf8'), 'keep this file')
  await fs.unlink(target)
  await updater.download()
  assert.equal(updater.view().phase, 'ready')
})

test('canceling an active transfer does not publish a partial file', async (t) => {
  const dir = await downloads(t)
  const { updater, configure } = setup(t, {
    downloads: dir,
    fetch: (url) => {
      if (!url.startsWith(repo)) return feed(url)
      return new Response(bytes)
    },
    changed: (state) => {
      if (state.phase === 'downloading' && state.percent === 100)
        updater.cancel()
    },
  })
  await configure()
  await updater.check()
  await updater.download()
  assert.equal(updater.view().phase, 'available')
  assert.deepEqual(await fs.readdir(dir), [])
})
