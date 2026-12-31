const { test } = require('node:test')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {
  Workspace,
  engineEnvironment,
  nativeEngine,
} = require('../../desktop/workspace.cjs')
const { setTimeout: delay } = require('node:timers/promises')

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
const signingRows = [
  'sign ' + '1'.repeat(40),
  'replace ' + '2'.repeat(40),
  'recreate ' + tip,
]
const signingDigest = createHash('sha256')
  .update(signingRows.join('\n') + '\n')
  .digest('hex')
const signingHeader = [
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
  signingDigest,
  signingDigest,
]
const preview = [...signingHeader, ...signingRows]
const newTip = 'c'.repeat(40)
const backup = 'refs/git-autopen/backups/test/main'
const receipt = ['refs/heads/main', tip, newTip, backup, ''].join('\0')
const binding = 'repository-and-worktree-id'

test('cancelable reads preserve engine framing, refusals and output limits', async (t) => {
  const { root } = await workspace(t)
  const controller = new AbortController()
  const execute = nativeEngine(process.execPath, () => controller.signal)
  const run = (code) => execute(root, '--eval', code)
  assert.deepEqual(await run('process.stdout.write("Zoë\\0東京\\0")'), [
    'Zoë',
    '東京',
  ])
  assert.deepEqual(await run(''), [])
  await assert.rejects(
    run('process.stdout.write("partial")'),
    /incomplete response/,
  )
  await assert.rejects(
    run('console.error("Original refusal"); process.exitCode = 2'),
    { message: 'Original refusal' },
  )
  await assert.rejects(
    run('process.stdout.write(Buffer.alloc(16 * 1024 * 1024 + 1, 97))'),
    /exceeds the read limit/,
  )
  const unavailable = nativeEngine(
    path.join(root, 'absent'),
    () => controller.signal,
  )
  await assert.rejects(unavailable(root, 'graph'), /engine is unavailable/)
  controller.abort()
  await assert.rejects(run('require("node:fs").writeFileSync("ran", "")'))
  assert.deepEqual(await fs.readdir(root), [])
})

// The grandchild owns this connection independently of its parent and stdio.
// Kill latency varies under load. A leaked child keeps the connection open.
async function readProbe(t, root) {
  const endpoint =
    process.platform === 'win32'
      ? path.join('\\\\.\\pipe', path.basename(root))
      : path.join(root, 'live.sock')
  const started = Promise.withResolvers()
  const closed = Promise.withResolvers()
  const server = require('node:net').createServer((socket) => {
    server.close()
    t.after(() => socket.destroy())
    socket.on('error', (error) => {
      if (error.code !== 'ECONNRESET') closed.reject(error)
    })
    socket.once('close', closed.resolve)
    started.resolve()
  })
  t.after(() => {
    if (server.listening) server.close()
  })
  server.listen(endpoint)
  await require('node:events').once(server, 'listening')
  return {
    code: 'require("node:net").connect(' + JSON.stringify(endpoint) + ')',
    started: started.promise,
    closed: closed.promise,
  }
}

test(
  'canceling an engine read also stops the child doing the work',
  { timeout: 20000 },
  async (t) => {
    const { root } = await workspace(t)
    const controller = new AbortController()
    const execute = nativeEngine(process.execPath, () => controller.signal)
    const worker = await readProbe(t, root)
    const running = execute(
      root,
      '--eval',
      `
    require('node:child_process').spawn(process.execPath,
      ['--eval', ${JSON.stringify(worker.code)}], { stdio: 'ignore' })
  `,
    )
    const stopped = assert.rejects(running)
    await worker.started
    controller.abort()
    await stopped
    await worker.closed
    assert.deepEqual(await fs.readdir(root), [])
  },
)

async function workspace(t, graph = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autopen-window-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const calls = []
  const instance = new Workspace(
    async (dir, action, ...args) => {
      calls.push({ dir, action, args })
      if (action === 'inspect' && !args.length)
        await fs.mkdir(dir, { recursive: true })
      if ((action === 'apply' || action === 'edit-apply') && graph.record)
        await fs.writeFile(args[2], graph.record)
      if (action === 'reverse-apply' && graph.reverseRecord)
        await fs.writeFile(args.at(-1), graph.reverseRecord)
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

test('show in folder resolves only the same open directory, including after a rename', async (t) => {
  const { root, instance, calls } = await workspace(t)
  await assert.rejects(instance.checkedDirectory(), /Open a repository/)
  const dir = path.join(root, 'project')
  await instance.open(dir)
  assert.equal(await instance.checkedDirectory(), dir)
  await fs.rename(dir, path.join(root, 'moved'))
  await assert.rejects(instance.checkedDirectory(), /unavailable/)
  await fs.mkdir(dir)
  await assert.rejects(instance.checkedDirectory(), /changed/)
  assert.deepEqual(
    calls.map(({ action }) => action),
    ['inspect'],
  )
})

const editHeader = [
  'd'.repeat(40),
  'refs/heads/main',
  tip,
  'edit',
  fingerprint,
  '5',
  '1',
  '1',
  '0',
  '1',
  '0',
  '0',
  '0',
  '1',
]
const editImpact = [
  tip,
  'edit',
  'sign',
  'Reviewed',
  '',
  '',
  'Original',
  'Reviewed',
  '',
  '',
]
function edits() {
  return {
    branch: 'refs/heads/main',
    tip,
    operation: 'edit',
    edits: [{ id: tip, mode: 'reword', message: 'Reviewed', sign: 'sign' }],
  }
}
function reviewed(overrides = {}) {
  return {
    'edit-preview': [...editHeader, ...editImpact],
    'edit-apply': [...editHeader, newTip, backup],
    record: receipt,
    ...overrides,
  }
}
test('a repository check keeps matching reviews and expires plans for a different branch or tip', async (t) => {
  const branch = 'refs/heads/main'
  for (const edit of [false, true]) {
    const current = [branch, tip]
    const { instance, root, calls } = await workspace(
      t,
      reviewed({ 'check-repository': current }),
    )
    await instance.open(root)
    if (edit) await instance.previewEdits(edits())
    else await instance.preview()
    assert.deepEqual(await instance.checkRepository(), {
      branch,
      tip,
      expired: false,
    })
    assert.deepEqual(calls.at(-1), {
      dir: root,
      action: 'check-repository',
      args: [binding],
    })
    assert.ok(instance.review)
    if (edit) current[0] = 'refs/heads/other'
    else current[1] = newTip
    assert.deepEqual(await instance.checkRepository(), {
      branch: current[0],
      tip: current[1],
      expired: true,
    })
    const unexpected = () => assert.fail('A check never authorizes a rewrite')
    await assert.rejects(
      edit ? instance.applyEdits(unexpected) : instance.apply(unexpected),
      /fresh .*preview/,
    )
    assert.equal(
      instance.state().repo.branch,
      current[0].slice('refs/heads/'.length),
    )
  }
})

test('a repository check rejects incomplete engine replies and needs no profile', async (t) => {
  const reply = ['refs/heads/first', 'd'.repeat(64)]
  const { instance, root } = await workspace(t, {
    inspect: ['first', ''],
    'check-repository': reply,
  })
  await instance.open(root)
  assert.equal((await instance.checkRepository()).tip, reply[1])
  assert.equal(instance.review, null)
  for (const bad of [
    [],
    ['refs/heads/first'],
    ['refs/tags/first', tip],
    ['refs/heads/', tip],
    ['refs/heads/first', tip, 'extra'],
    ['refs/heads/first', 'zz'],
  ]) {
    reply.splice(0, reply.length, ...bad)
    await assert.rejects(instance.checkRepository(), /invalid|incomplete/i)
  }
})

test('edit apply can consume only the immutable reviewed bytes once, with a matching publication record', async (t) => {
  const { instance, root, calls } = await workspace(t, reviewed())
  await instance.open(root)
  const change = edits()
  const { summary } = await instance.previewEdits(change)
  const input = calls.find((call) => call.action === 'edit-preview').args[1]
  assert.equal(summary.impacts[0].newMessage, 'Reviewed')
  change.edits[0].message = 'After preview'
  await assert.rejects(
    instance.apply(() => true),
    /fresh preview/,
  )
  assert.equal(await instance.applyEdits(() => false), null)
  assert.equal(
    calls.some((c) => c.action === 'edit-apply'),
    false,
  )
  const result = await instance.applyEdits((s) => s.token === editHeader[0])
  assert.equal(result.newTip, newTip)
  assert.deepEqual(calls.at(-1).args, [
    binding,
    editHeader[0],
    instance.receipt,
    input,
  ])
  assert.ok(input.includes(Buffer.from('Reviewed').toString('hex')))
  await assert.rejects(fs.stat(instance.receipt), { code: 'ENOENT' })
  await assert.rejects(
    instance.applyEdits(() => true),
    /fresh edit preview/,
  )
  await instance.preview()
  await assert.rejects(
    instance.applyEdits(() => true),
    /fresh edit preview/,
  )
})
test('ending an edit review during confirmation prevents publication', async (t) => {
  const { instance, root, calls } = await workspace(t, reviewed())
  await instance.open(root)
  await instance.previewEdits(edits())
  await assert.rejects(
    instance.applyEdits(() => {
      instance.endEditReview()
      return true
    }),
    /fresh edit preview/,
  )
  assert.ok(!calls.some(({ action }) => action === 'edit-apply'))
  await instance.preview()
  const wholeBranch = instance.review
  instance.endEditReview()
  assert.equal(instance.review, wholeBranch)
  await assert.rejects(
    instance.apply(() => {
      instance.review = null
      return true
    }),
    /fresh preview/,
  )
  assert.ok(!calls.some(({ action }) => action === 'apply'))
})

test('a reviewed edit rejects changed branch, profile, tip, count and operation labels', async (t) => {
  for (const [slot, value] of [
    [1, 'refs/heads/other'],
    [2, newTip],
    [3, 'fixup'],
    [4, 'F'.repeat(40)],
    [6, '2'],
  ]) {
    const { instance, root, calls } = await workspace(
      t,
      reviewed({
        'edit-preview': [...editHeader.with(slot, value), ...editImpact],
      }),
    )
    await instance.open(root)
    await assert.rejects(instance.previewEdits(edits()), /changed/)
    await assert.rejects(
      instance.applyEdits(() => true),
      /fresh edit preview/,
    )
    assert.ok(!calls.some((c) => c.action === 'edit-apply'))
  }
})
test('an interrupted edit or mismatched response keeps its recovery record across restarts', async (t) => {
  for (const response of [
    new Error('acknowledgement lost'),
    [...editHeader, tip, backup],
    [...editHeader.with(5, '6'), newTip, backup],
  ]) {
    const { instance, root } = await workspace(
      t,
      reviewed({ 'edit-apply': response, outcome: [newTip, tip] }),
    )
    await instance.open(root)
    await instance.previewEdits(edits())
    await assert.rejects(
      instance.applyEdits(() => true),
      /lost|did not confirm/,
    )
    assert.equal(instance.state().pending.newTip, newTip)
    assert.equal(await fs.readFile(instance.receipt, 'utf8'), receipt)
    const restarted = new Workspace(instance.engine, instance.storage)
    await restarted.open(root)
    assert.equal(restarted.state().pending.tip, tip)
    await restarted.previewEdits(edits())
    await assert.rejects(
      restarted.applyEdits(() => true),
      /previous outcome/,
    )
    assert.equal(await restarted.acknowledge(() => false), null)
    await restarted.acknowledge(
      (p, actual, old) =>
        p.backup === backup && actual === newTip && old === tip,
    )
    assert.equal(restarted.state().pending, null)
  }
})
test('a record appearing between preview and apply blocks confirmation and a folder switch cancels an edit', async (t) => {
  const { instance, root, calls } = await workspace(t, reviewed())
  await instance.open(root)
  await instance.previewEdits(edits())
  await fs.writeFile(instance.receipt, receipt)
  await assert.rejects(
    instance.applyEdits(() => assert.fail('must not confirm')),
    /previous outcome/,
  )
  await instance.open(path.join(root, 'another'))
  await assert.rejects(
    instance.applyEdits(() => true),
    /fresh edit preview/,
  )
  assert.ok(!calls.some((c) => c.action === 'edit-apply'))
})

test('reversal is session-only and only the last confirmed publication can provide its target', async (t) => {
  const reversed = 'refs/git-autopen/backups/next/main'
  const undo = ['refs/heads/main', newTip, backup, tip]
  const graph = reviewed({
    'reverse-preview': undo,
    'reverse-apply': [...undo, reversed],
    reverseRecord: ['refs/heads/main', newTip, tip, reversed, ''].join('\0'),
  })
  const { instance, root, calls } = await workspace(t, graph)
  await instance.open(root)
  await instance.previewEdits(edits())
  await assert.rejects(
    instance.reverse(() => true),
    /no confirmed rewrite/,
  )
  await instance.applyEdits(() => true)
  assert.equal(await instance.reverse(() => false), null)
  assert.equal(
    calls.some((c) => c.action === 'reverse-apply'),
    false,
  )
  graph['reverse-preview'] = undo.with(3, 'f'.repeat(40))
  await assert.rejects(
    instance.reverse(() => assert.fail('must not confirm')),
    /branch changed/,
  )
  graph['reverse-preview'] = undo
  const state = await instance.reverse((previous) => {
    assert.equal(previous.redo, false)
    previous.tip = 'f'.repeat(40)
    return true
  })
  assert.deepEqual(calls.at(-1).args, [binding, ...undo, instance.receipt])
  assert.deepEqual(state.reversal, {
    branch: undo[0],
    tip: newTip,
    newTip: tip,
    backup: reversed,
    redo: true,
  })
  await assert.rejects(fs.stat(instance.receipt), { code: 'ENOENT' })
  await instance.open(root)
  assert.equal(instance.state().reversal, null)
  await assert.rejects(
    instance.reverse(() => true),
    /no confirmed rewrite/,
  )
})

test('an interrupted reversal keeps its receipt and cannot be replayed or reused in a different worktree', async (t) => {
  const undo = ['refs/heads/main', newTip, backup, tip]
  const other = 'refs/git-autopen/backups/another/main'
  for (const reply of [new Error('no acknowledgement'), [...undo, backup]]) {
    const graph = {
      record: receipt,
      apply: [...signingHeader, newTip, backup],
      'reverse-preview': undo,
      'reverse-apply': reply,
      reverseRecord: [undo[0], newTip, tip, other, ''].join('\0'),
    }
    const { instance, root } = await workspace(t, graph)
    await instance.open(root)
    await instance.preview()
    await instance.apply(() => true)
    await assert.rejects(
      instance.reverse(() => true),
      /acknowledgement|confirm restoration/,
    )
    assert.equal(instance.state().pending.backup, other)
    assert.equal(instance.state().reversal, null)
    await assert.rejects(
      instance.reverse(() => true),
      /no confirmed/,
    )
    assert.equal(
      await fs.readFile(instance.receipt, 'utf8'),
      graph.reverseRecord,
    )
    await instance.open(path.join(root, 'another'))
    assert.equal(instance.state().pending, null)
    assert.equal(instance.state().reversal, null)
    assert.equal((await instance.open(root)).pending.newTip, tip)
  }
})

test('cancel preserves the reviewed plan and confirmation consumes it once', async (t) => {
  const { instance, root, calls } = await workspace(t, {
    record: receipt,
    apply: [...signingHeader, newTip, backup],
  })
  await instance.open(root)
  const { summary } = await instance.preview()
  assert.equal(summary.toSign, 2)
  assert.equal(summary.replacements, 1)
  assert.equal(summary.resignatures, 0)
  assert.equal(summary.email, 'a@b')
  assert.deepEqual(summary.changes, [
    { action: 'sign', id: '1'.repeat(40) },
    { action: 'replace', id: '2'.repeat(40) },
    { action: 'recreate', id: tip },
  ])
  assert.equal(await instance.apply(() => false), null)
  assert.equal(calls.filter((c) => c.action === 'apply').length, 0)
  const applied = await instance.apply(() => true)
  assert.equal(applied.backup, 'refs/git-autopen/backups/test/main')
  assert.deepEqual(calls.at(-1).args, [
    binding,
    signingHeader.join('\n'),
    instance.receipt,
  ])
  await assert.rejects(fs.stat(instance.receipt), { code: 'ENOENT' })
  assert.equal(instance.state().pending, null)
  await assert.rejects(
    instance.apply(() => true),
    /fresh preview/,
  )
})

test('malformed, duplicated or incomplete signing decisions cannot be approved', async (t) => {
  const responses = [
    [
      ...signingHeader,
      'sign ' + '2'.repeat(40),
      'replace ' + '1'.repeat(40),
      'recreate ' + tip,
    ],
    signingHeader,
    preview.slice(0, -1),
    [...preview, 'replace ' + '3'.repeat(40)],
    preview.with(3, '-1'),
    preview.with(4, '5'),
    preview.with(5, '0'),
    preview.with(6, '2.0'),
    preview.with(9, '2'),
    preview.with(10, 'not a digest'),
    preview.with(10, 'f'.repeat(64)),
    preview.with(11, 'f'.repeat(64)),
    preview.with(12, 'sign ' + tip),
    preview.with(12, 'sign ' + '1'.repeat(64)),
    preview.with(13, 'replace ' + tip + ' extra'),
    preview.with(13, 'sign ' + '2'.repeat(40)),
    preview.with(13, 'unknown ' + '2'.repeat(40)),
  ]
  const graph = {}
  const { instance, root } = await workspace(t, graph)
  await instance.open(root)
  for (const response of responses) {
    await instance.preview()
    graph.preview = response
    await assert.rejects(instance.preview(), /signing|count|history/i)
    await assert.rejects(instance.apply(assert.fail), /fresh preview/)
    delete graph.preview
  }
})

test('a changed signing digest leaves the recovery record intact', async (t) => {
  const { instance, root } = await workspace(t, {
    record: receipt,
    apply: [...signingHeader.with(10, 'e'.repeat(64)), newTip, backup],
  })
  await instance.open(root)
  await instance.preview()
  await assert.rejects(
    instance.apply(() => true),
    /did not confirm/,
  )
  assert.equal(await fs.readFile(instance.receipt, 'utf8'), receipt)
  assert.equal(instance.state().pending.newTip, newTip)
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

test('branch creation and backup recovery check interrupted responses against the exact local tip without a second write', async (t) => {
  for (const source of [undefined, backup]) {
    const command = source ? 'recover' : 'branch'
    const graph = { [command]: ['review/topic'], 'branch-tip': [tip] }
    const { instance, root, calls } = await workspace(t, graph)
    await instance.open(root)
    const create = () => instance.createBranch(tip, 'review/topic', source)
    assert.equal(await create(), 'created')
    assert.equal(calls.at(-1).action, command)
    for (const reply of [new Error('The response was lost.'), [], ['other']]) {
      graph[command] = reply
      const before = calls.length
      assert.equal(await create(), 'present')
      assert.deepEqual(
        calls.slice(before).map((c) => c.action),
        [command, 'branch-tip'],
      )
      assert.deepEqual(calls.at(-1).args, [binding, 'review/topic'])
    }
    graph[command] = new Error('Could not create the branch.')
    graph['branch-tip'] = [newTip]
    await assert.rejects(create, /different commit/)
    graph['branch-tip'] = new Error('Missing branch.')
    await assert.rejects(create, /Could not create.*before retrying/)
    assert.equal(instance.directory(), root)
  }
})

test('recent repositories survive restart, deduplicate and clear without changing checkout', async (t) => {
  const { instance, root } = await workspace(t)
  await instance.open(root)
  await instance.open(path.join(root, 'b'))
  await instance.open(root)
  const reopened = new Workspace(null, instance.storage)
  await reopened.load()
  assert.deepEqual(reopened.recent, [root, path.join(root, 'b')])
  await instance.forget(root)
  await reopened.load()
  assert.deepEqual(reopened.recent, [path.join(root, 'b')])
  assert.equal(instance.session(), null)
  await assert.rejects(instance.forget(root), /recent/i)
  await instance.remember([])
  await reopened.load()
  assert.deepEqual(reopened.recent, [])
  assert.equal(instance.directory(), root)
})

test('a broken recent list does not prevent a trusted repository from opening or silently forget an entry', async (t) => {
  const { instance, root } = await workspace(t)
  await fs.mkdir(instance.storage)
  await instance.load()
  assert.match(instance.state().recentWarning, /recent/i)
  const state = await instance.open(root)
  assert.equal(state.repo.dir, root)
  assert.match(state.recentWarning, /recent/i)
  assert.equal(instance.session(), null)
  await fs.rmdir(instance.storage)
  await instance.open(root)
  assert.equal(instance.state().recentWarning, '')
  await fs.unlink(instance.storage)
  await fs.mkdir(instance.storage)
  await assert.rejects(instance.forget(root), /recent/i)
  assert.deepEqual(instance.recent, [root])
  assert.equal(instance.directory(), root)
})

test('reopening a session verifies the worktree binding and never reuses approval', async (t) => {
  const { instance, root, calls } = await workspace(t)
  await instance.open(root)
  await instance.preview()
  const saved = instance.session()
  const next = new Workspace(instance.engine, instance.storage)
  await next.load()
  const state = await next.restore(saved)
  assert.equal(state.repo.dir, root)
  assert.deepEqual(calls.at(-1), {
    dir: root,
    action: 'inspect',
    args: [binding],
  })
  assert.equal(next.projectKey(), instance.projectKey())
  await assert.rejects(next.apply(assert.fail), /fresh preview/)
  assert.equal(next.review, null)
  await next.remember([])
  assert.equal(next.session(), null)
  const previousCalls = calls.length
  await assert.rejects(next.restore(saved), /workspace changed/)
  assert.equal(calls.length, previousCalls)
})

test('automatic restore rejects a replaced folder before discovery, or altered Git directories during inspect', async (t) => {
  const { instance, root, calls } = await workspace(t)
  const dir = path.join(root, 'nested')
  await instance.open(dir)
  const saved = instance.session()
  const next = new Workspace(instance.engine, instance.storage)
  await next.load()
  await assert.rejects(
    next.restore({ ...saved, binding: 'other' }),
    /repository changed/,
  )
  assert.equal(next.repo, null)
  await fs.rename(dir, path.join(root, 'moved'))
  await fs.mkdir(dir)
  const count = calls.length
  await assert.rejects(next.restore(saved), /workspace changed/)
  assert.equal(calls.length, count)
  assert.equal(next.repo, null)
  await instance.open(dir)
  assert.notEqual(instance.session().folderId, saved.folderId)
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
  assert.equal(instance.state().repo.profile.program, '/updated/gpg')
  assert.equal((await instance.preview()).repo.profile.program, '/updated/gpg')
})

test('a profile write with a lost reply is checked against the saved identity before another write', async (t) => {
  const { instance, root } = await workspace(t)
  await instance.open(root)
  const proposed = { ...instance.repo.profile, name: 'New user', mode: 'keep' }
  const engine = instance.engine
  let writes = 0
  instance.engine = async (dir, action, ...args) => {
    if (action === 'configure') {
      writes++
      throw new Error('Lost response.')
    }
    const fields = await engine(dir, action, ...args)
    if (writes && action === 'inspect') fields[4] = proposed.name
    return fields
  }
  const result = await instance.save(proposed)
  assert.equal(result.repo.profile.name, proposed.name)
  assert.match(result.saveNotice, /verified|confirmed/i)
  assert.equal(writes, 1)
})

test('an uncertain profile write never treats a different signing program as a successful save', async (t) => {
  const { instance, root } = await workspace(t)
  await instance.open(root)
  const proposed = { ...instance.repo.profile, name: 'New user', mode: 'keep' }
  const engine = instance.engine
  let changed = false
  instance.engine = async (dir, action, ...args) => {
    if (action === 'configure') {
      changed = true
      throw new Error('Lost response.')
    }
    const fields = await engine(dir, action, ...args)
    if (changed && action === 'inspect') {
      fields[4] = proposed.name
      fields[8] = '/different/gpg'
    }
    return fields
  }
  await assert.rejects(instance.save(proposed), /changed|inspect|confirm/i)
  assert.equal(instance.repo.profile.program, '/different/gpg')
})

test('a failed refresh after saving a profile retains an actionable outcome and blocks a blind retry', async (t) => {
  const { instance, root } = await workspace(t)
  await instance.open(root)
  const proposed = { ...instance.repo.profile, name: 'New user', mode: 'keep' }
  const engine = instance.engine
  let writes = 0
  instance.engine = async (dir, action, ...args) => {
    if (action === 'configure') {
      writes++
      return []
    }
    if (writes && action === 'inspect') throw new Error('Folder unavailable.')
    return engine(dir, action, ...args)
  }
  await assert.rejects(instance.save(proposed), /reload|inspect.*before/i)
  await assert.rejects(instance.save(proposed))
  assert.equal(writes, 1)
})

test('closing a repository leaves recent entries and interrupted outcomes on disk and drops all approval', async (t) => {
  const { instance, root } = await workspace(t)
  await instance.open(root)
  await instance.preview()
  await fs.writeFile(instance.receipt, receipt)
  const state = instance.close()
  assert.deepEqual(
    state.recent.map((row) => row.dir),
    [root],
  )
  assert.equal(instance.session(), null)
  assert.equal(instance.projectKey(), null)
  assert.equal(state.pending, null)
  assert.equal(state.reversal, null)
  await assert.rejects(instance.apply(assert.fail), /fresh preview/)
  await assert.rejects(instance.preview(), /Open a repository/)
  assert.equal((await instance.open(root)).pending.newTip, newTip)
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
    apply: [...signingHeader, 'd'.repeat(40), backup],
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

test(
  'persistent reads serialize frames, isolate detail, and restart after cancellation, limits and writes',
  { timeout: 30000 },
  async (t) => {
    let execute
    t.after(() => execute?.stop())
    const { root } = await workspace(t)
    const repo = path.join(root, 'repo')
    await fs.mkdir(repo)
    // Node runs "serve" in the neutral temporary directory. A one-shot write
    // instead runs its action in the chosen working tree.
    const variable = process.platform === 'win32' ? 'TEMP' : 'TMPDIR'
    const previous = process.env[variable]
    process.env[variable] = root
    t.after(() => {
      if (previous === undefined) delete process.env[variable]
      else process.env[variable] = previous
    })
    await fs.writeFile(
      path.join(repo, 'branch'),
      'process.stdout.write("one-shot\\0")',
    )
    const worker = await readProbe(t, root)
    await fs.writeFile(
      path.join(root, 'serve'),
      String.raw`
    const { spawn } = require('node:child_process')
    let data = Buffer.alloc(0)
    process.stdin.on('data', chunk => {
      data = Buffer.concat([data, chunk])
      if (data.length < 4 || data.length < 4 + data.readUInt32BE()) return
      if (data.length !== 4 + data.readUInt32BE()) process.exit(1)
      let offset = 8
      const parts = []
      for (let i = 0; i <= data.readUInt32BE(4); i++) {
        const n = data.readUInt32BE(offset)
        offset += 4
        parts.push(data.toString('utf8', offset, offset+n))
        offset += n
      }
      data = Buffer.alloc(0)
      const [cwd, action, binding, value] = parts
      if (value === 'stop') {
        spawn(process.execPath, ['--eval',
          ${JSON.stringify(worker.code)}
        ], {cwd, stdio:'ignore'})
        return
      }
      if (value === 'timeout') return
      if (value === 'crash') process.exit(1)
      const header = Buffer.alloc(5)
      const text = value === 'error' ? 'Original refusal' : [process.pid,action,value,''].join('\0')
      header[0] = value === 'error' ? 2 : 0
      header.writeUInt32BE(value === 'large' ? 16777217 : Buffer.byteLength(text),1)
      process.stdout.write(header.subarray(0,2))
      setImmediate(() => {
        process.stdout.write(header.subarray(2))
        if (value !== 'large') process.stdout.write(text)
      })
    })
  `,
    )
    let controller = new AbortController()
    execute = nativeEngine(process.execPath, () => controller.signal, {
      persistent: true,
    })
    const run = (action, value) => execute(repo, action, binding, value)
    const [pid] = await run('graph', 'first')
    const [detail] = await run('detail', 'first')
    assert.notEqual(pid, detail)
    const values = ['Zoë', '東京', 'x'.repeat(128 * 1024)]
    assert.deepEqual(
      await Promise.all(values.map((value) => run('edit-preview', value))),
      values.map((value) => [pid, 'edit-preview', value]),
    )
    await assert.rejects(run('graph', 'error'), { message: 'Original refusal' })
    const stopped = assert.rejects(run('graph', 'stop'), { name: 'AbortError' })
    await worker.started
    assert.deepEqual(await run('detail', 'live'), [detail, 'detail', 'live'])
    controller.abort()
    await stopped
    assert.throws(() => process.kill(Number(pid), 0), { code: 'ESRCH' })
    await worker.closed
    controller = new AbortController()
    const [next] = await run('graph', 'again')
    assert.notEqual(next, pid)
    await assert.rejects(run('graph', 'large'), /exceeds the read limit/)
    assert.notEqual((await run('graph', 'fresh'))[0], next)
    await assert.rejects(run('graph', 'crash'), /could not complete/)
    const [beforeTimeout] = await run('graph', 'new')
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const timedOut = assert.rejects(
      run('discover-keys', 'timeout'),
      /Key discovery timed out/,
    )
    await delay(10)
    t.mock.timers.tick(20000)
    t.mock.timers.reset()
    await timedOut
    const [fresh] = await run('graph', 'new')
    assert.notEqual(fresh, beforeTimeout)
    assert.deepEqual(await run('branch', 'topic'), ['one-shot'])
    assert.notEqual((await run('graph', 'new'))[0], fresh)
    assert.notEqual((await run('detail', 'new'))[0], detail)
    await execute.close()
    const [last] = await run('detail', 'reopened')
    assert.ok(last)
    await execute.stop()
    await assert.rejects(run('detail', 'closed'))
    assert.deepEqual(await fs.readdir(repo), ['branch'])
  },
)

test('engine environment is shared only while Git and the search path match', async (t) => {
  const search = process.env.PATH
  const git = process.env.GIT_AUTOPEN_GIT
  t.after(() => {
    process.env.PATH = search
    if (git === undefined) delete process.env.GIT_AUTOPEN_GIT
    else process.env.GIT_AUTOPEN_GIT = git
  })
  const initial = await engineEnvironment()
  assert.equal(await engineEnvironment(), initial)
  process.env.PATH = search + path.delimiter + os.tmpdir()
  const changed = await engineEnvironment()
  assert.notEqual(initial, changed)
  process.env.GIT_AUTOPEN_GIT = process.execPath
  const explicit = await engineEnvironment()
  assert.notEqual(changed, explicit)
  assert.equal(explicit.GIT_AUTOPEN_GIT, process.execPath)
})
