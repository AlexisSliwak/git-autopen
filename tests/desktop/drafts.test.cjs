const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { Drafts, decodeDraft } = require('../../desktop/drafts.cjs')
const editor = require('../../desktop/renderer/editor.js')

const project = 'a'.repeat(64)
const other = 'b'.repeat(64)
const id = 'f'.repeat(40)
const row = {
  id,
  flags: [],
  parents: [],
  message: 'Keep the original\n',
  author: 'Lia',
  email: 'lia@example.test',
  date: '1700000000 +0000',
  committer: 'Lia',
  committerEmail: 'lia@example.test',
  committed: '1700000000 +0000',
}
const profile = {
  name: 'Élodie',
  email: 'incomplete@',
  match: 'author',
  fingerprint: '12',
  ssh: false,
}
function draft() {
  const state = {
    data: { branch: 'refs/heads/main', head: id, rows: [row] },
    scope: 'head',
    order: 'topo',
    filter: '',
    query: '',
    editor: editor.create([row]),
  }
  state.editor.dirty = true
  state.editor.common.message = 'New subject\n\nUnfinished ✨'
  state.editor.common.textByMode = { prefix: 'WIP: ' }
  return { profile, history: editor.snapshot(state) }
}

async function folder(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'autopen-drafts-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  return directory
}

test('drafts survive a crash separately from the saved profile and require a matching worktree', async (t) => {
  const dir = await folder(t)
  const first = new Drafts(dir)
  await first.open(project)
  const input = draft()
  await first.save(project, input)
  const [file] = await fs.readdir(dir)
  if (process.platform !== 'win32')
    assert.equal((await fs.stat(path.join(dir, file))).mode & 0o777, 0o600)
  const next = new Drafts(dir)
  await next.open(other)
  assert.equal(next.offer, null)
  await assert.rejects(next.save(project, null), /workspace/)
  await next.open(project)
  assert.deepEqual(next.offer, { profile: true, history: true })
  await assert.rejects(next.save(project, null), /Recover/)
  assert.deepEqual(next.read(), input)
  next.accept()
  assert.equal(next.offer, null)
  const restored = editor.restore(next.read().history, [row])
  assert.equal(restored.common.message, input.history.common.message)
  assert.deepEqual(restored.common.textByMode, { prefix: 'WIP: ' })
  await next.save(project, { profile, history: null })
  const restarted = new Drafts(dir)
  await restarted.open(project)
  assert.deepEqual(restarted.offer, { profile: true, history: false })
  await restarted.discard()
  assert.deepEqual(await fs.readdir(dir), [])
})

test('drafts exclude executable choices, approvals, verification results and untrusted fields', () => {
  const original = draft()
  const input = structuredClone(original)
  input.profile.mode = 'pick'
  input.profile.picked = '/do/not/run'
  input.profile.encodedProgram = 'unix:2F61'
  input.history.review = { token: 'approved' }
  input.history.common.proof = 'verified'
  input.reversal = { backup: 'forged' }
  assert.deepEqual(decodeDraft(input), original)
  for (const change of [
    { tip: 'HEAD' },
    { ids: ['--all'] },
    { ids: [id, id] },
    { order: ['0'.repeat(40)] },
    { operation: 'execute' },
    { operation: 'reorder' },
    { operation: 'squash' },
    { paths: ['a', 'a'] },
    { request: { ...input.history.request, filter: '--exec' } },
    { common: { ...input.history.common, textByMode: [] } },
    { overrides: [['0'.repeat(40), input.history.common]] },
    { paths: ['bad\0path'] },
    { common: { ...input.history.common, mode: 'wrong' } },
  ]) {
    assert.throws(() =>
      decodeDraft({ ...original, history: { ...original.history, ...change } }),
    )
  }
})

test('batch overrides, reordering and split paths round trip without storing commit objects', () => {
  const second = { ...row, id: 'b'.repeat(40), message: 'Another subject' }
  const rows = [row, second]
  const state = {
    data: { branch: 'refs/heads/main', head: id, rows },
    scope: 'head',
    order: 'topo',
    filter: '',
    query: '',
    editor: editor.create(rows),
  }
  const d = state.editor
  d.dirty = true
  d.overrides.set(id, { ...d.common, mode: 'reword', message: 'Only this one' })
  d.scope = id
  d.order.reverse()
  d.groupMessage = 'Combined'
  for (const operation of ['edit', 'reorder', 'squash']) {
    d.operation = operation
    const copy = decodeDraft({ profile: null, history: editor.snapshot(state) })
    assert.doesNotMatch(
      JSON.stringify(copy),
      /Another subject|Keep the original/,
    )
    const restored = editor.restore(copy.history, rows)
    assert.deepEqual(
      editor.request({ ...state, editor: restored }),
      editor.request(state),
    )
    assert.equal(restored.scope, id)
  }
  const split = draft()
  split.history.operation = 'split'
  split.history.paths = ['a', '長い.ts']
  const restored = editor.restore(decodeDraft(split).history, [row])
  assert.deepEqual([...restored.paths], split.history.paths)
})

test('failed or concurrent saves keep the last complete draft, including messages over 256 KiB', async (t) => {
  const dir = await folder(t)
  const store = new Drafts(dir)
  await store.open(project)
  const large = draft()
  large.history.common.message = 'a'.repeat(300000)
  await Promise.all([store.save(project, draft()), store.save(project, large)])
  const bad = draft()
  bad.history.common.message = 'x'.repeat(1048577)
  await assert.rejects(store.save(project, bad))
  const reopened = new Drafts(dir)
  await reopened.open(project)
  assert.deepEqual(reopened.read(), large)
  const [file] = await fs.readdir(dir)
  await fs.writeFile(path.join(dir, file), 'truncated')
  await reopened.open(project)
  assert.ok(reopened.offer.unreadable)
  await assert.rejects(reopened.save(project, draft()), /Recover/)
  assert.equal(await fs.readFile(path.join(dir, file), 'utf8'), 'truncated')
})

test('retry an unreadable draft only for the open worktree and keep it pending until accepted', async (t) => {
  const store = new Drafts(await folder(t))
  await store.open(project)
  await assert.rejects(store.recheck(project), /unreadable/)
  const input = draft()
  await store.save(project, input)
  const original = await fs.readFile(store.file)
  await fs.writeFile(store.file, 'partial')
  await store.open(project)
  assert.ok(store.offer.unreadable)
  await assert.rejects(store.recheck(other), /workspace/)
  await assert.rejects(store.unreadableFile(other), /workspace/)
  assert.equal(await store.unreadableFile(project), store.file)
  await assert.rejects(store.recheck(project), /still unreadable/)
  assert.equal(await fs.readFile(store.file, 'utf8'), 'partial')
  await fs.unlink(store.file)
  await assert.rejects(store.unreadableFile(project), /could not be located/)
  await assert.rejects(store.recheck(project), /still unreadable/)
  await fs.mkdir(store.file)
  await assert.rejects(store.unreadableFile(project), /could not be located/)
  await assert.rejects(store.recheck(project), /still unreadable/)
  await fs.rmdir(store.file)
  await fs.writeFile(
    store.file,
    JSON.stringify({ ...JSON.parse(original), project: other }),
  )
  await assert.rejects(store.recheck(project), /still unreadable/)
  await assert.rejects(store.save(project, null), /Recover/)
  assert.throws(() => store.read())
  await fs.writeFile(store.file, original)
  assert.deepEqual(await store.recheck(project), {
    profile: true,
    history: true,
  })
  await assert.rejects(store.recheck(project), /unreadable/)
  await assert.rejects(store.unreadableFile(project), /unreadable/)
  assert.deepEqual(store.read(), input)
  await assert.rejects(store.save(project, null), /Recover/)
  assert.deepEqual(await fs.readFile(store.file), original)
  store.accept()
  await assert.rejects(store.recheck(project), /unreadable/)
})
