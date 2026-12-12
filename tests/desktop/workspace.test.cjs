const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { Workspace, engineEnvironment } = require('../../desktop/workspace.cjs')

const fingerprint = 'A'.repeat(40)
const tip = 'b'.repeat(40)
const profile = 'v2:416461:614062:' + fingerprint + ':author:unix:00'
const inspect = [
  'main',
  '',
  'Ada',
  'a@b',
  fingerprint,
  'author',
  '/usr/bin/gpg',
]
const preview = [
  'refs/heads/main',
  tip,
  profile,
  '5',
  '3',
  '1',
  '2',
  '1',
  '1',
  '0',
]
const newTip = 'c'.repeat(40)
const backup = 'refs/git-autopen/backups/test/main'
const receipt = ['refs/heads/main', tip, newTip, backup, ''].join('\0')
const binding = 'repository-and-worktree-id'
async function workspace(t, graph = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autopen-window-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const calls = []
  const instance = new Workspace(
    async (dir, action, ...args) => {
      calls.push({ dir, action, args })
      if (action === 'inspect' && !args.length)
        await fs.mkdir(dir, { recursive: true })
      if (action === 'apply' && graph.record)
        await fs.writeFile(args[2], graph.record)
      const response = { inspect, preview, ...graph }[action]
      if (response instanceof Error) throw response
      return action === 'inspect'
        ? [binding, graph.root || dir, ...response]
        : response
    },
    path.join(root, 'recent.json'),
  )
  return { instance, root, calls }
}

test('cancel preserves the reviewed plan and confirmation consumes it once', async (t) => {
  const { instance, root, calls } = await workspace(t, {
    record: receipt,
    apply: [...preview, newTip, backup],
  })
  await instance.open(root)
  const { summary } = await instance.preview()
  assert.equal(summary.toSign, 2)
  assert.equal(summary.replacements, 1)
  assert.equal(summary.resignatures, 0)
  assert.equal(summary.email, 'a@b')
  assert.equal(await instance.apply(() => false), null)
  assert.equal(calls.filter((c) => c.action === 'apply').length, 0)
  const applied = await instance.apply(() => true)
  assert.equal(applied.backup, 'refs/git-autopen/backups/test/main')
  assert.deepEqual(calls.at(-1).args, [
    binding,
    preview.join('\n'),
    instance.receipt,
  ])
  await assert.rejects(fs.stat(instance.receipt), { code: 'ENOENT' })
  assert.equal(instance.state().pending, null)
  await assert.rejects(
    instance.apply(() => true),
    /fresh preview/,
  )
})

test('switching folders or encountering an apply failure invalidates review', async (t) => {
  const { instance, root } = await workspace(t, {
    apply: new Error('outcome uncertain'),
  })
  await instance.open(root)
  await instance.preview()
  await instance.open(path.join(root, 'second'))
  await assert.rejects(
    instance.apply(() => true),
    /fresh preview/,
  )
  await instance.preview()
  await assert.rejects(
    instance.apply(() => true),
    /outcome uncertain/,
  )
  await assert.rejects(
    instance.apply(() => true),
    /fresh preview/,
  )
})

test('a failed or stale preview cannot authorize a rewrite', async (t) => {
  const { instance, root } = await workspace(t, {
    preview: ['refs/heads/other', ...preview.slice(1)],
  })
  await instance.open(root)
  await assert.rejects(instance.preview(), /changed/)
  await assert.rejects(
    instance.apply(() => true),
    /fresh preview/,
  )
})

test('moving a checkout during confirmation invalidates the plan before apply', async (t) => {
  const { instance, root, calls } = await workspace(t)
  const child = path.join(root, 'nested')
  await instance.open(child)
  await instance.preview()
  await assert.rejects(
    instance.apply(async () => {
      await fs.rename(child, path.join(root, 'moved'))
      await fs.mkdir(child)
      return true
    }),
    /folder changed/,
  )
  assert.equal(
    calls.some((c) => c.action === 'apply'),
    false,
  )
  await assert.rejects(
    instance.apply(() => true),
    /fresh preview/,
  )
  await assert.rejects(instance.request('backups'), /folder changed/)
  await assert.rejects(instance.request('keys', 'auto', ''), /folder changed/)
  await assert.rejects(
    instance.request('recover', backup, tip, 'saved'),
    /folder changed/,
  )
})

test('recent repositories survive restart, deduplicate and clear without changing checkout', async (t) => {
  const { instance, root } = await workspace(t)
  await instance.open(root)
  await instance.open(path.join(root, 'b'))
  await instance.open(root)
  const reopened = new Workspace(null, instance.storage)
  await reopened.load()
  assert.deepEqual(reopened.recent, [root, path.join(root, 'b')])
  await instance.remember([])
  await reopened.load()
  assert.deepEqual(reopened.recent, [])
  assert.equal(instance.directory(), root)
})

test('recent selection refuses parent discovery while a new picker can resolve a subfolder', async (t) => {
  const graph = {}
  const { instance, root } = await workspace(t, graph)
  const child = path.join(root, 'project')
  await instance.open(child)
  graph.root = root
  await assert.rejects(instance.open(child, { recent: true }), /moved/)
  assert.equal(instance.directory(), child)
  await instance.open(child)
  assert.equal(instance.directory(), root)
})

test('an external profile edit blocks a stale save before any configuration write', async (t) => {
  const graph = {}
  const { instance, root, calls } = await workspace(t, graph)
  await instance.open(root)
  const original = instance.state().repo.profile
  graph.inspect = [...inspect.slice(0, -1), '/updated/gpg']
  await assert.rejects(instance.save(original), /changed outside/)
  assert.equal(
    calls.some((c) => c.action === 'configure'),
    false,
  )
  assert.equal((await instance.preview()).repo.profile.program, '/updated/gpg')
})

test('uncertain publication survives restart, folder changes and cancelled inspection', async (t) => {
  const { instance, root } = await workspace(t, {
    record: receipt,
    apply: new Error('lost acknowledgement'),
    outcome: [newTip, tip],
  })
  await instance.open(root)
  await instance.preview()
  await assert.rejects(
    instance.apply(() => true),
    /lost acknowledgement/,
  )
  const expected = { branch: 'refs/heads/main', tip, newTip, backup }
  assert.deepEqual(instance.state().pending, expected)
  await instance.open(path.join(root, 'other'))
  assert.equal(instance.state().pending, null)
  const restarted = new Workspace(instance.engine, instance.storage)
  await restarted.load()
  assert.deepEqual((await restarted.open(root)).pending, expected)
  await restarted.preview()
  await assert.rejects(
    restarted.apply(() => assert.fail()),
    /Inspect/,
  )
  assert.equal(
    await restarted.acknowledge((record, current, saved) => {
      assert.deepEqual(record, expected)
      assert.equal(current, newTip)
      assert.equal(saved, tip)
      return false
    }),
    null,
  )
  assert.equal(await fs.readFile(restarted.receipt, 'utf8'), receipt)
  assert.equal((await restarted.acknowledge(() => true)).pending, null)
  await assert.rejects(
    restarted.apply(() => true),
    /fresh preview/,
  )
  assert.equal((await instance.open(root)).pending, null)
})

test('conflicting or incomplete publication data is never silently dismissed', async (t) => {
  const { instance, root } = await workspace(t, {
    record: receipt,
    apply: [...preview, 'd'.repeat(40), backup],
  })
  await instance.open(root)
  await instance.preview()
  await assert.rejects(
    instance.apply(() => true),
    /did not confirm/,
  )
  assert.equal(instance.state().pending.newTip, newTip)
  await fs.writeFile(instance.receipt, 'partial')
  assert.deepEqual((await instance.open(root)).pending, { incomplete: true })
  await assert.rejects(
    instance.acknowledge(async () => {
      await fs.writeFile(instance.receipt, receipt)
      return true
    }),
    /changed/,
  )
  assert.equal(await fs.readFile(instance.receipt, 'utf8'), receipt)
})

test('an invalid explicit Git path is actionable and never falls back to PATH', async (t) => {
  const previous = process.env.GIT_AUTOPEN_GIT
  t.after(() => {
    if (previous === undefined) delete process.env.GIT_AUTOPEN_GIT
    else process.env.GIT_AUTOPEN_GIT = previous
  })
  for (const invalid of [
    '',
    'git',
    os.tmpdir(),
    path.join(os.tmpdir(), 'missing-git-autopen-binary'),
  ]) {
    process.env.GIT_AUTOPEN_GIT = invalid
    await assert.rejects(engineEnvironment(), /GIT_AUTOPEN_GIT.*absolute path/)
  }
})
