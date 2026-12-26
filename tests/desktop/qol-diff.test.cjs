const { test } = require('node:test')
const assert = require('node:assert/strict')
const diff = require('../../desktop/renderer/diff.js')

test('inline line separators cannot shift the next file onto the wrong patch', () => {
  for (const separator of ['\r', '\u2028', '\u2029']) {
    const first = `diff --git a/a b/a\n@@ -1 +1 @@\n-old\n+text${separator}diff --git a/inside b/inside\n`
    const second = 'diff --git a/b b/b\n@@ -1 +1 @@\n-one\n+two\n'
    assert.deepEqual(diff.sections(first + second), [first, second])
  }
})

test('file filtering matches literal paths and both sides of a rename in patch order', () => {
  const files = [
    { path: 'src/Queue[0].ts', from: 'OLD/queue.ts' },
    { path: 'test/queue.ts', from: '' },
    { path: 'icons/<new>.png', from: '', added: null },
    { path: 'a\nb\tc.js', from: '' },
  ]
  assert.deepEqual(diff.matchingFiles(files, ''), [0, 1, 2, 3])
  assert.deepEqual(diff.matchingFiles(files, 'Queue'), [0, 1])
  assert.deepEqual(diff.matchingFiles(files, 'old/QUEUE'), [0])
  assert.deepEqual(diff.matchingFiles(files, '[0]'), [0])
  assert.deepEqual(diff.matchingFiles(files, '<NEW>'), [2])
  assert.deepEqual(diff.matchingFiles(files, '\nb\t'), [3])
  assert.deepEqual(diff.matchingFiles(files, '.*'), [])
  assert.deepEqual(diff.matchingFiles([], ''), [])
})

test('changed file pages stay bounded and keep original patch indices after filtering', () => {
  const indices = Array.from({ length: 803 }, (_, i) => 2 * i + 1)
  let page = diff.filePage(indices, indices[0])
  assert.equal(page.previous, undefined)
  assert.ok(page.next !== undefined)
  assert.ok(page.indices.length <= 200)
  const visited = []
  for (;;) {
    assert.equal(page.previous, visited.at(-1))
    visited.push(...page.indices)
    if (page.next === undefined) break
    const next = diff.filePage(indices, page.next)
    assert.equal(next.indices[0], page.next)
    page = next
  }
  assert.deepEqual(visited, indices)
  assert.deepEqual(diff.filePage([], -1).indices, [])
  assert.deepEqual(diff.filePage([0], 0).indices, [0])
  assert.equal(diff.filePage([0, 1], 1).position, 1)
})

test('paired line accents isolate replacements, insertions and removals without splitting Unicode', () => {
  const changed = (a, b) => {
    const span = diff.changedSpan(a, b)
    return (
      span && [
        a.slice(span.start, span.leftEnd),
        b.slice(span.start, span.rightEnd),
      ]
    )
  }
  assert.deepEqual(changed('return v1()', 'return v23()'), ['1', '23'])
  assert.deepEqual(changed('a = z', 'a = 1 + z'), ['', '1 + '])
  assert.deepEqual(changed('a = 1 + z', 'a = z'), ['1 + ', ''])
  assert.deepEqual(changed('from 😀', 'from 😃'), ['😀', '😃'])
  assert.deepEqual(changed('😀!', '\u{1FA00}!'), ['😀', '\u{1FA00}'])
  assert.equal(changed('same', 'same'), null)
  assert.equal(changed('  left', '  right!'), null)
  assert.equal(changed('x'.repeat(8100), 'x'.repeat(8100) + 'y'), null)
})

test('reversing a comparison keeps the selected rename, path filter and patch search', async (t) => {
  const from = 'lib/earlier.js'
  const path = 'src/later.js'
  const base = 'a'.repeat(40)
  const target = 'b'.repeat(40)
  const relation = { ahead: 2, behind: 1, bases: [base] }
  const calls = []
  t.after(() => {
    delete global.api
  })
  global.api = {
    diff: async (options) => {
      calls.push(options)
      return {
        files: [
          { path: 'notes.md', from: '' },
          { path: from, from: path },
        ],
        patch: 'diff --git a/notes.md b/notes.md\n',
        clipped: true,
      }
    },
  }
  const comparison = {
    base,
    target,
    relation,
    comparing: true,
    split: true,
    files: [{ path, from }],
    index: 0,
    fileFilter: 'SRC/',
    search: 'old()',
    context: 3,
    ignore: false,
  }
  const result = await diff.load(
    { comparison, byId: new Map() },
    { id: target, parents: [base] },
    null,
    { base: target, target: base },
  )
  assert.deepEqual(calls, [
    { base: target, target: base, context: 3, ignore: false },
  ])
  assert.equal(result.index, 1)
  assert.equal(result.fileFilter, 'SRC/')
  assert.deepEqual(result.visibleFiles, [1])
  assert.equal(result.search, 'old()')
  assert.equal(result.clipped, true)
  assert.equal(result.parts[1], undefined)
  assert.deepEqual(result.relation, { ahead: 1, behind: 2, bases: [base] })
})

test('backup labels follow the endpoint pair, without leaking into a merge-base comparison', async (t) => {
  const backup = 'a'.repeat(40)
  const head = 'b'.repeat(40)
  const common = 'c'.repeat(40)
  const row = { id: head, parents: [] }
  const state = { byId: new Map() }
  const relations = []
  t.after(() => {
    delete global.api
    delete global.model
  })
  global.model = { diffSplit: false }
  global.api = {
    diff: async () => ({ files: [], patch: '', clipped: false }),
    relation: async (base, target) => {
      relations.push([base, target])
      return { ahead: 2, behind: 3, bases: [common] }
    },
  }
  const compare = async (options) => {
    state.comparison = await diff.load(state, row, null, options)
    return state.comparison.backup
  }
  assert.equal(
    await compare({ backup, base: backup, target: head, comparing: true }),
    backup,
  )
  assert.equal(await compare({ context: 0 }), backup)
  assert.equal(await compare({ base: head, target: backup }), backup)
  assert.equal(await compare({ ignore: true }), backup)
  assert.equal(await compare({ base: common }), null)
  assert.equal(await compare({ base: head }), null)
  assert.equal(
    await compare({ backup, base: backup, target: backup, comparing: true }),
    backup,
  )
  assert.deepEqual(state.comparison.relation, {
    ahead: 0,
    behind: 0,
    bases: [backup],
  })
  assert.deepEqual(relations, [
    [backup, head],
    [common, backup],
    [head, backup],
  ])
})

test('upgrading a parent patch to a comparison loads ancestry exactly once', async (t) => {
  const target = 'b'.repeat(40),
    base = 'a'.repeat(40)
  const state = { byId: new Map() },
    row = { id: target, parents: [base] }
  const calls = []
  const ancestry = { ahead: 1, behind: 0, bases: [base] }
  t.after(() => {
    delete global.api
    delete global.model
  })
  global.model = { diffSplit: false }
  global.api = {
    diff: async () => ({ patch: '', files: [] }),
    relation: async (left, right) => {
      calls.push([left, right])
      return ancestry
    },
  }
  state.comparison = await diff.load(state, row, null, {})
  assert.equal(state.comparison.relation, null)
  assert.equal(calls.length, 0)
  state.comparison = await diff.load(state, row, null, {
    base,
    target,
    comparing: true,
  })
  assert.deepEqual(state.comparison.relation, ancestry)
  const again = await diff.load(state, row, null, { context: 0 })
  assert.deepEqual(again.relation, ancestry)
  assert.deepEqual(calls, [[base, target]])
})

test('a type change keeps both patches on its one numstat row', () => {
  const header = 'diff --git a/a one b/a one\n'
  const deleted =
    header +
    'deleted file mode 120000\nindex 1de5659..0000000\n--- a/a one\t\n+++ /dev/null\n@@ -1 +0,0 @@\n-target\n\\ No newline at end of file\n'
  const created =
    header +
    'new file mode 100644\nindex 0000000..feae347\n--- /dev/null\n+++ b/a one\t\n@@ -0,0 +1 @@\n+replaced\n'
  const next =
    'diff --git a/b b/b\nindex ee2363a..294186e 100644\n--- a/b\n+++ b/b\n@@ -1 +1 @@\n-before\n+after\n'
  assert.deepEqual(diff.sections(deleted + created + next), [
    deleted + created,
    next,
  ])
  assert.deepEqual(
    diff.sections(deleted + created.slice(0, header.length + 2)),
    [deleted + created.slice(0, header.length + 2)],
  )
  const other = created.replace(header, 'diff --git a/new b/new\n')
  assert.deepEqual(diff.sections(deleted + other), [deleted, other])
  assert.deepEqual(
    diff
      .lines(deleted + created)
      .filter((row) => row.kind === 'add' || row.kind === 'del'),
    [
      { kind: 'del', text: 'target', left: 1, right: '' },
      { kind: 'add', text: 'replaced', left: '', right: 1 },
    ],
  )
})
