const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { Workspace } = require('../../desktop/workspace.cjs')
const { Session } = require('../../desktop/session.cjs')
const { readJSON, writeJSON } = require('../../desktop/storage.cjs')

const win = {
  getNormalBounds: () => ({ x: 0, y: 0, width: 1000, height: 760 }),
  isMinimized: () => false,
  isMaximized: () => false,
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autopen-recent-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const dirs = Array.from({ length: 10 }, (_, i) =>
    path.join(root, 'project-' + i),
  )
  const calls = []
  async function engine(dir, action, ...args) {
    calls.push({ dir, action, args })
    assert.equal(action, 'inspect')
    await fs.mkdir(dir, { recursive: true })
    return ['binding', dir, 'main', '']
  }
  async function restart(channel = 'stable', restore = true) {
    const folder = path.join(root, channel)
    const workspace = new Workspace(
      engine,
      path.join(folder, 'recent-repositories.json'),
    )
    await workspace.load()
    const session = new Session(path.join(folder, 'session.json'), workspace)
    await session.load()
    const save = () => session.save(win, restore ? workspace.session() : null)
    const pin = (dir, pinned) =>
      session.pinRecent(win, restore ? workspace.session() : null, dir, pinned)
    const move = (dir, position) =>
      session.movePin(win, restore ? workspace.session() : null, dir, position)
    const label = (dir, value) =>
      session.labelRecent(win, restore ? workspace.session() : null, dir, value)
    return { workspace, session, save, pin, move, label }
  }
  return { dirs, calls, restart, ...(await restart()) }
}

const pinnedDirs = (state) =>
  state.recent.filter((entry) => entry.pinned).map((entry) => entry.dir)

const pinOrder = (state) =>
  state.recent
    .filter((entry) => entry.pinned)
    .sort((a, b) => a.pinPosition - b.pinPosition)
    .map(({ dir }) => dir)

test('pin positions survive opening, resizing, restarting and removing a folder without changing the restore target', async (t) => {
  const { dirs, workspace, pin, move, session, save, restart, calls } =
    await fixture(t)
  const [a, b, c] = dirs
  for (const dir of [a, b, c]) {
    await workspace.open(dir)
    await pin(dir, true)
  }
  const original = workspace.session()
  assert.deepEqual(pinOrder(workspace.state()), [a, b, c])
  await Promise.all([move(c, 1), save()])
  assert.deepEqual(pinOrder(workspace.state()), [c, a, b])
  assert.deepEqual(pinOrder(await move(a, 3)), [c, b, a])
  assert.deepEqual(workspace.recent, [c, b, a])
  assert.deepEqual(workspace.session(), original)
  assert.equal(calls.length, 3)
  await workspace.open(b, { recent: true })
  await save()
  const next = await restart()
  const restored = await next.workspace.restore(next.session.repository)
  assert.deepEqual(pinOrder(restored), [c, b, a])
  assert.deepEqual(pinnedDirs(restored), [b, c, a])
  assert.deepEqual(
    (await readJSON(session.file)).repository,
    workspace.session(),
  )
  await next.workspace.forget(c)
  await next.save()
  assert.deepEqual(pinOrder((await restart()).workspace.state()), [b, a])
  assert.deepEqual(pinOrder(await next.move(a, 1)), [a, b])
  assert.deepEqual(pinOrder(await next.pin(a, false)), [b])
})

test('moving a pin rejects stale names, invalid positions and failed storage without losing the last saved order', async (t) => {
  const { dirs, workspace, pin, move, session, restart } = await fixture(t)
  const [a, b, unpinned, unknown] = dirs
  for (const dir of [a, b, unpinned]) await workspace.open(dir)
  await pin(a, true)
  const before = await pin(b, true)
  for (const dir of [unknown, unpinned, a + path.sep, null, [a]])
    await assert.rejects(move(dir, 1), /pinned repository/)
  for (const position of [0, -1, 3, '1', 1.5, Infinity, null, true])
    await assert.rejects(move(b, position), /position/)
  await fs.rename(session.file, session.file + '.original')
  await fs.mkdir(session.file)
  assert.deepEqual(await move(b, 2), before)
  await assert.rejects(move(b, 1), /could not be saved/)
  assert.deepEqual(workspace.state(), before)
  await fs.rmdir(session.file)
  await fs.rename(session.file + '.original', session.file)
  assert.deepEqual((await restart()).workspace.state().recent, before.recent)
  assert.deepEqual(pinOrder(await move(b, 1)), [b, a])
})

test('local labels identify recent folders without renaming, reordering or opening them', async (t) => {
  const { dirs, calls, restart } = await fixture(t)
  const { workspace, session, save, pin, label } = await restart(
    'stable',
    false,
  )
  const [first, second] = dirs
  await workspace.open(first)
  await workspace.open(second)
  await pin(first, true)
  const state = workspace.state()
  const [updated] = await Promise.all([
    label(first, '  Parser <test> ✨  '),
    save(),
  ])
  const expected = [
    state.recent[0],
    { ...state.recent[1], label: 'Parser <test> ✨' },
  ]
  assert.deepEqual(updated.recent, expected)
  assert.equal(updated.repo.dir, second)
  assert.deepEqual(await readJSON(workspace.storage), [second, first])
  const data = await readJSON(session.file)
  assert.equal(data.repository, null)
  assert.deepEqual(Object.keys(data.recentLabels), data.pinnedRecent)
  assert.ok(!JSON.stringify(data).includes(first))
  const reopened = await restart()
  assert.deepEqual(reopened.workspace.state().recent, expected)
  assert.equal(calls.length, 2)
  const nightly = await restart('nightly')
  await nightly.workspace.open(first)
  assert.equal(nightly.workspace.state().recent[0].label, undefined)
  await reopened.label(first, '')
  assert.deepEqual((await restart()).workspace.state().recent, state.recent)
})

test('labels require an exact recent path and short, single-line text, including on disk', async (t) => {
  const {
    dirs: [dir, other],
    workspace,
    label,
    session,
    restart,
  } = await fixture(t)
  await workspace.open(dir)
  await assert.rejects(label(other, 'A'), /recent repository/)
  for (const value of [
    null,
    ['test'],
    42,
    'a'.repeat(65),
    '\ud800',
    'a\nb',
    'a\0b',
    'a\u202eb',
    'a\u2028b',
  ]) {
    await assert.rejects(label(dir, value), /label/i)
  }
  const text = '🎨'.repeat(32)
  assert.equal((await label(dir, text)).recent[0].label, text)
  const data = await readJSON(session.file)
  const [hash] = Object.keys(data.recentLabels)
  for (const recentLabels of [
    null,
    [],
    'invalid',
    { [dir]: 'wrong' },
    { [hash]: 'bad\nlabel' },
    { [hash]: 7 },
    { [hash]: 'a'.repeat(65) },
    { ['b'.repeat(64)]: 'other' },
  ]) {
    await writeJSON(session.file, { ...data, recentLabels })
    const next = await restart()
    assert.deepEqual(next.workspace.state().recent, [
      { dir, name: path.basename(dir) },
    ])
    assert.equal(next.session.warning, '')
  }
})

test('a failed label write leaves the old label in place and forgetting or evicting clears it', async (t) => {
  const { dirs, workspace, session, label, save, restart } = await fixture(t)
  const [first, second] = dirs
  await workspace.open(first)
  await label(first, 'Original')
  await fs.rename(session.file, session.file + '.saved')
  await fs.mkdir(session.file)
  await assert.rejects(label(first, 'Changed'), /label.*could not be saved/i)
  assert.equal(workspace.state().recent[0].label, 'Original')
  await fs.rmdir(session.file)
  await label(first, 'Retry')
  assert.equal((await restart()).workspace.state().recent[0].label, 'Retry')
  await workspace.open(second)
  await label(second, 'Other')
  await workspace.forget(second)
  await workspace.open(second)
  for (const dir of dirs.slice(2, 9)) await workspace.open(dir)
  await workspace.open(first)
  await save()
  assert.deepEqual((await readJSON(session.file)).recentLabels, {})
  assert.ok(
    (await restart()).workspace.state().recent.every((entry) => !entry.label),
  )
})

test('pins preserve MRU order and reopen only the last bound worktree', async (t) => {
  const {
    dirs: [first, current],
    calls,
    restart,
    workspace,
    pin,
    session,
  } = await fixture(t)
  await workspace.open(first)
  const stale = workspace.session()
  const state = await workspace.open(current)
  const saved = workspace.session()
  const pinned = await pin(first, true)
  assert.deepEqual(pinned, {
    ...state,
    recent: [state.recent[0], { ...state.recent[1], pinned: true }],
  })
  assert.deepEqual(await pin(first, true), pinned)
  assert.deepEqual(await readJSON(workspace.storage), [current, first])
  assert.deepEqual(workspace.session(), saved)
  assert.deepEqual((await readJSON(session.file)).repository, saved)
  const next = await restart()
  assert.deepEqual(pinnedDirs(next.workspace.state()), [first])
  await assert.rejects(next.workspace.restore(stale), /workspace changed/)
  assert.equal(calls.length, 2)
  const restored = await next.workspace.restore(next.session.repository)
  assert.deepEqual(restored, pinned)
  await assert.rejects(next.workspace.apply(assert.fail), /fresh preview/)
  assert.deepEqual(calls.at(-1), {
    dir: current,
    action: 'inspect',
    args: ['binding'],
  })
  assert.deepEqual(await next.pin(first, false), state)
  assert.deepEqual(pinnedDirs((await restart()).workspace.state()), [])
})

test('only exact recent paths and boolean pin choices are accepted, even with no open repository', async (t) => {
  const {
    dirs: [dir, unknown],
    workspace,
    pin,
    calls,
    session,
  } = await fixture(t)
  await workspace.open(dir)
  const closed = workspace.close()
  for (const input of [
    unknown,
    dir + path.sep,
    path.basename(dir),
    null,
    [dir],
    { dir },
  ])
    await assert.rejects(pin(input, true), /recent repository/)
  for (const value of [undefined, null, 0, 1, 'false', {}, []])
    await assert.rejects(pin(dir, value), /pin/i)
  assert.deepEqual(workspace.state(), closed)
  await assert.rejects(fs.stat(session.file), { code: 'ENOENT' })
  await fs.rmdir(dir)
  const result = await pin(dir, true)
  assert.equal(result.repo, null)
  assert.deepEqual(pinnedDirs(result), [dir])
  assert.equal(calls.length, 1)
  assert.deepEqual(await readJSON(workspace.storage), [dir])
})

test('seven pins keep one slot free and eviction removes the oldest unpinned entry', async (t) => {
  const { dirs, workspace, pin, restart } = await fixture(t)
  for (const dir of dirs.slice(0, 8)) await workspace.open(dir)
  for (const dir of dirs.slice(0, 7)) await pin(dir, true)
  await pin(dirs[0], true)
  await assert.rejects(pin(dirs[7], true), /7.*unpin/i)
  const next = await restart()
  await next.workspace.open(dirs[8])
  assert.deepEqual(next.workspace.recent, [
    dirs[8],
    ...dirs.slice(0, 7).reverse(),
  ])
  await next.pin(dirs[2], false)
  await next.pin(dirs[8], true)
  await next.workspace.open(dirs[9])
  assert.deepEqual(
    next.workspace.recent,
    [9, 8, 6, 5, 4, 3, 1, 0].map((i) => dirs[i]),
  )
  await next.workspace.open(dirs[0], { recent: true })
  assert.deepEqual(
    next.workspace.recent,
    [0, 9, 8, 6, 5, 4, 3, 1].map((i) => dirs[i]),
  )
  assert.equal(pinnedDirs(next.workspace.state()).length, 7)
})

test('pins stay private to the channel and independent of automatic reopen', async (t) => {
  const {
    dirs: [dir],
    restart,
  } = await fixture(t)
  const { workspace, pin, session, save } = await restart('stable', false)
  await workspace.open(dir)
  await Promise.all([pin(dir, true), save()])
  const data = await readJSON(session.file)
  assert.equal(data.repository, null)
  assert.equal(data.history, null)
  assert.equal(data.pinnedRecent.length, 1)
  assert.match(data.pinnedRecent[0], /^[a-f0-9]{64}$/)
  assert.ok(!JSON.stringify(data).includes(path.basename(dir)))
  assert.deepEqual(await readJSON(workspace.storage), [dir])
  assert.deepEqual(
    pinnedDirs((await restart('stable', false)).workspace.state()),
    [dir],
  )
  const nightly = await restart('nightly', false)
  await nightly.workspace.open(dir)
  assert.deepEqual(pinnedDirs(nightly.workspace.state()), [])
  await Promise.all([pin(dir, false), save()])
  assert.deepEqual((await readJSON(session.file)).pinnedRecent, [])
})

test('forget and clear prune pins only once the recent list is saved', async (t) => {
  const {
    dirs: [dir, current],
    workspace,
    session,
    pin,
    save,
    restart,
  } = await fixture(t)
  await workspace.open(dir)
  await workspace.open(current)
  await pin(dir, true)
  await pin(current, true)
  await fs.rename(workspace.storage, workspace.storage + '.original')
  await fs.mkdir(workspace.storage)
  await assert.rejects(workspace.forget(dir), /recent list could not be saved/)
  assert.deepEqual(pinnedDirs(workspace.state()), [current, dir])
  await fs.rmdir(workspace.storage)
  await fs.rename(workspace.storage + '.original', workspace.storage)
  await workspace.forget(dir)
  await save()
  assert.deepEqual(pinnedDirs((await restart()).workspace.state()), [current])
  assert.equal((await readJSON(session.file)).pinnedRecent.length, 1)
  await workspace.open(dir)
  assert.deepEqual(pinnedDirs(workspace.state()), [current])
  await workspace.remember([])
  await save()
  assert.equal(workspace.directory(), dir)
  assert.equal(workspace.session(), null)
  assert.deepEqual(await readJSON(workspace.storage), [])
  assert.deepEqual((await readJSON(session.file)).pinnedRecent, [])
  await assert.rejects(pin(current, true), /recent repository/)
  assert.deepEqual((await restart()).workspace.state().recent, [])
})

test('failed pin writes leave the selection intact and a retry can succeed', async (t) => {
  const {
    dirs: [dir, current],
    workspace,
    session,
    pin,
    restart,
  } = await fixture(t)
  await workspace.open(dir)
  await workspace.open(current)
  const before = await pin(dir, true)
  await fs.rename(session.file, session.file + '.original')
  await fs.mkdir(session.file)
  await assert.rejects(pin(dir, false), /pin.*could not be saved.*try again/i)
  await assert.rejects(pin(current, true), /pin.*could not be saved/i)
  assert.deepEqual(workspace.state(), before)
  await fs.rmdir(session.file)
  await fs.rename(session.file + '.original', session.file)
  assert.deepEqual(pinnedDirs((await restart()).workspace.state()), [dir])
  assert.deepEqual(pinnedDirs(await pin(dir, false)), [])
  assert.equal(session.warning, '')
  assert.deepEqual(pinnedDirs((await restart()).workspace.state()), [])
})

test('missing, corrupt, duplicate and stale pins cannot add paths or block a trusted open', async (t) => {
  const { dirs, workspace, session, pin, restart } = await fixture(t)
  const [dir, current, stale] = dirs
  await workspace.open(stale)
  await pin(stale, true)
  const [staleKey] = (await readJSON(session.file)).pinnedRecent
  await workspace.forget(stale)
  await workspace.open(dir)
  await workspace.open(current)
  await pin(dir, true)
  const saved = await readJSON(session.file)
  const [key] = saved.pinnedRecent
  for (const pinnedRecent of [
    undefined,
    null,
    dir,
    { dir },
    [dir, false, {}, staleKey],
  ]) {
    await writeJSON(session.file, { ...saved, pinnedRecent })
    const next = await restart()
    assert.deepEqual(next.workspace.recent, [current, dir])
    const state = await next.workspace.restore(next.session.repository)
    assert.deepEqual(pinnedDirs(state), [])
    assert.equal(state.repo.dir, current)
  }
  await writeJSON(session.file, {
    ...saved,
    pinnedRecent: [key, staleKey, key, dir, null],
  })
  const next = await restart()
  assert.deepEqual(pinnedDirs(await next.workspace.open(stale)), [dir])
  await next.save()
  assert.deepEqual((await readJSON(session.file)).pinnedRecent, [key])
})

test('an old session with all eight entries pinned still leaves room for a new folder', async (t) => {
  const { dirs, workspace, session, pin, restart } = await fixture(t)
  for (const dir of dirs.slice(0, 8)) await workspace.open(dir)
  await pin(dirs[7], true)
  const [extra] = (await readJSON(session.file)).pinnedRecent
  await pin(dirs[7], false)
  for (const dir of dirs.slice(0, 7)) await pin(dir, true)
  const saved = await readJSON(session.file)
  saved.pinnedRecent.push(extra)
  await writeJSON(session.file, saved)
  const next = await restart()
  const state = await next.workspace.open(dirs[8])
  assert.equal(state.recent.length, 8)
  assert.equal(state.repo.dir, dirs[8])
  assert.equal(next.workspace.session().dir, dirs[8])
  assert.equal(pinnedDirs(state).length, 7)
  await next.save()
  assert.equal((await readJSON(session.file)).pinnedRecent.length, 7)
})
