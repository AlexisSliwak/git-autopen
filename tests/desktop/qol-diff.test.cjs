const { test } = require('node:test')
const assert = require('node:assert/strict')
const diff = require('../../desktop/renderer/diff.js')

test('blank context with or without a leading space advances both blame line numbers', () => {
  for (const blank of ['', ' ']) {
    const patch = ['@@ -4,3 +9,3 @@', ' same', blank, '-old', '+new', ''].join(
      '\n',
    )
    assert.deepEqual(diff.lines(patch).slice(2), [
      { kind: 'context', left: 5, right: 10, text: '' },
      { kind: 'del', left: 6, right: '', text: 'old' },
      { kind: 'add', left: '', right: 11, text: 'new' },
    ])
  }
})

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

test('unviewed files retain original indices even for indistinguishable display paths', () => {
  const files = [
    { path: 'src/�', from: '' },
    { path: 'src/�', from: '' },
    { path: 'moved', from: 'src/move' },
    { path: 'test', from: '' },
  ]
  const viewed = new Set([0, 3])
  assert.deepEqual(diff.matchingFiles(files, '', viewed), [1, 2])
  assert.deepEqual(diff.matchingFiles(files, 'SRC', viewed), [1, 2])
  assert.deepEqual(diff.matchingFiles(files, 'test', viewed), [])
  assert.deepEqual(diff.matchingFiles(files, 'SRC'), [0, 1, 2])
})

test('file kinds distinguish additions, deletions and type changes without guessing from line counts', () => {
  const head = 'diff --git a/x b/x\n'
  const create = head + 'new file mode 100644\nindex 0..1\n'
  const remove = head + 'deleted file mode 120000\nindex 1..0\n'
  const file = { path: 'x', from: '', added: 0, deleted: 0 }
  const status = (part, clipped = false) =>
    diff.fileKind(file, part, true, clipped)
  assert.equal(status(create), 'added')
  assert.equal(status(remove), 'deleted')
  assert.equal(status(remove + create), 'modified')
  assert.equal(status(head + 'old mode 100644\nnew mode 100755\n'), 'modified')
  assert.equal(
    status(head + 'index 1..2\n@@ -0,0 +1 @@\n+new file mode 100644\n'),
    'modified',
  )
  assert.equal(status(remove, true), '')
  assert.equal(status(remove + head + 'new file mo', true), '')
  assert.equal(status(remove + create, true), 'modified')
  // A clipped header for src/ab is also a prefix of the deleted src/aa.
  const first = remove.replaceAll('/x', '/src/aa')
  const [part] = diff.sections(first + 'diff --git a/src/a')
  assert.equal(status(part, true), '')
  assert.equal(status(head + 'new file mo', true), '')
  assert.equal(status(undefined, true), '')
  assert.equal(diff.fileKind(file, undefined, false, true), 'added')
  assert.equal(
    diff.fileKind({ ...file, from: 'y' }, undefined, true, true),
    'renamed',
  )
})

test('file review order keeps ties in patch order and binary files last in both directions', () => {
  const files = [
    { path: 'src/new', from: 'lib/old', added: 3, deleted: 7 },
    { path: 'src/a.png', added: null, deleted: null },
    { path: 'text', added: 20, deleted: 0 },
    { path: 'src/b', added: 0, deleted: 10 },
    { path: 'src/c.png', from: 'other', added: null, deleted: null },
    { path: 'src/mode', added: 0, deleted: 0 },
  ]
  const kinds = [
    'renamed',
    'added',
    'modified',
    'deleted',
    'renamed',
    'modified',
  ]
  const match = (sort, fileKind = '', term = '', excluded) =>
    diff.matchingFiles(files, term, excluded, {
      kinds,
      fileKind,
      ordered: diff.fileOrder(files, sort),
    })
  assert.deepEqual(match(''), [0, 1, 2, 3, 4, 5])
  assert.deepEqual(match('most'), [2, 0, 3, 5, 1, 4])
  assert.deepEqual(match('least'), [5, 0, 3, 2, 1, 4])
  assert.deepEqual(match('most', 'binary'), [1, 4])
  assert.deepEqual(match('least', 'text'), [5, 0, 3, 2])
  assert.deepEqual(match('most', 'renamed', 'lib/OLD'), [0])
  assert.deepEqual(match('least', 'renamed', 'src/', new Set([0])), [4])
  assert.deepEqual(match('most', 'modified', 'src/'), [5])
  assert.deepEqual(match('most', 'added', '', new Set([1])), [])
  assert.equal(files[0].path, 'src/new')
})

test('copying matching paths follows the whole filtered order and refuses ambiguous lists', () => {
  const files = Array.from({ length: 402 }, (_, i) => ({ path: 'src/' + i }))
  files[401] = { path: 'src/🥕 [1]:2', from: 'src/old' }
  const visibleFiles = [...files.keys()].reverse().filter((i) => i % 2)
  const paths = () => diff.pathList({ files, visibleFiles })
  const result = paths().split('\n')
  assert.equal(result.length, 201)
  assert.equal(result[0], 'src/🥕 [1]:2')
  assert.equal(result.at(-1), 'src/1')
  for (const path of ['a\nb', 'a\rb', 'a\u2028b', 'a�b']) {
    files[0].path = path
    assert.equal(paths(), result.join('\n'))
    files[1].path = path
    assert.equal(paths(), '')
    files[1].path = 'src/1'
  }
})

test('viewed marks survive context changes only for the same files and comparison', async (t) => {
  const base = 'a'.repeat(40)
  const target = 'b'.repeat(40)
  const files = [
    { path: '�', from: '', added: 4, deleted: 0 },
    { path: '�', from: '', added: 1, deleted: 0 },
    { path: 'moved', from: 'old', added: 0, deleted: 0 },
  ]
  let returned = files
  t.after(() => {
    delete global.api
    delete global.model
  })
  global.model = { diffSplit: false }
  global.api = {
    diff: async () => ({
      files: returned.map((file) => ({ ...file })),
      patch: 'diff --git a/a b/a\n'.repeat(returned.length),
      clipped: false,
    }),
  }
  const state = { byId: new Map() }
  const row = { id: target, parents: [base] }
  const load = (options) => diff.load(state, row, null, options)
  state.comparison = await load({})
  state.comparison.index = 1
  state.comparison.viewed.add(2)
  state.comparison.hideViewed = true
  const more = await load({ context: 10 })
  assert.deepEqual([...more.viewed], [2])
  assert.equal(more.index, 1)
  assert.equal(more.hideViewed, true)
  assert.deepEqual(more.visibleFiles, [0, 1])
  const reset = async (options) => {
    const next = await load(options)
    assert.equal(next.viewed.size, 0)
    assert.equal(next.hideViewed, false)
    assert.deepEqual(next.visibleFiles, [0, 1, 2])
  }
  await reset({ ignore: true })
  await reset({ base: target, target: base })
  await reset({ base: 'c'.repeat(40) })
  returned = files.slice().reverse()
  await reset({ context: 10 })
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

test('split previews keep the same patch rows and clipping without interactive line numbers', () => {
  const file = { path: 'after', from: 'before' }
  const text =
    '@@ -6 +9,2 @@\n-old title\n+new title\n+' + 'x'.repeat(7999) + '📁hidden\n'
  const page = { start: 0, limit: 3, pages: [] }
  const changes = diff.patchRows(text, page, file)
  const preview = diff.patchRows(text, page)
  assert.deepEqual(preview.rows, changes.rows)
  assert.equal(preview.more, true)
  assert.match(changes.content, /data-h="diff-location"/)
  assert.doesNotMatch(preview.content, /<button/)
  assert.match(preview.content, /<span>6<\/span><span><\/span>/)
  assert.match(preview.content, /<mark>new<\/mark>/)
  const end = diff.patchRows(text, { ...page, start: 3 })
  assert.equal(end.more, false)
  assert.equal(end.rows[0].right, 10)
  assert.match(end.content, /data-clipped>x{7999}<\/code>/)
  assert.doesNotMatch(end.content, /hidden/)
  assert.equal(diff.searchFiles([text], 'hidden').size, 0)
  const binary = diff.patchRows(
    'diff --git a/a b/a\nBinary files a/a and b/a differ\n',
    page,
  )
  assert.deepEqual(
    binary.rows.map((row) => row.text),
    ['Binary files a/a and b/a differ'],
  )
  assert.doesNotMatch(binary.content, /<button/)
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
  const backups = async (options) => {
    await compare(options)
    return state.comparison.bothBackups
  }
  const pair = { backup, base: backup, target: head, comparing: true }
  assert.equal(await backups({ ...pair, bothBackups: true }), true)
  assert.equal(await backups({ context: 10 }), true)
  assert.equal(await backups({ ignore: true }), true)
  assert.equal(await backups({ base: head, target: backup }), true)
  assert.equal(await backups({ base: common }), false)
  assert.equal(state.comparison.backup, null)
  assert.equal(await backups({ ...pair, bothBackups: true }), true)
  assert.equal(await backups(pair), false)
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

test('seeking through long patches counts display rows and keeps Git line numbers', () => {
  const section =
    'diff --git a/readme b/readme\nindex aaa..bbb\n--- a/readme\n+++ b/readme\n' +
    '@@ -1,300000 +1,300000 @@\n+Marker [0]\n' +
    ' Same\n'.repeat(300000) +
    '-MARKER [0]\n+After\n@@ -500000 +500001 @@\n again\n'
  const pages = []
  const find = (start, earlier = false) =>
    diff.findBeyond(section, 'marker [0]', start, earlier, pages)
  assert.equal(find(800), 300002)
  assert.equal(find(300002), 300002)
  assert.equal(find(300003), -1)
  assert.equal(find(300002, true), 1)
  assert.equal(find(1, true), -1)
  assert.equal(diff.findBeyond(section, 'readme', 0), -1)
  assert.deepEqual(diff.lines(section, 2, 300002, pages), [
    { kind: 'del', text: 'MARKER [0]', left: 300001, right: '' },
    { kind: 'add', text: 'After', left: '', right: 300002 },
  ])
  assert.deepEqual(diff.lines(section, 2, 300005, pages), [
    { kind: 'context', text: 'again', left: 500000, right: 500001 },
  ])
})

test('batch navigation on type changes skips Git headers and resets both sides at a hunk', () => {
  const first =
    'diff --git a/a b/a\n--- a/a\n+++ /dev/null\n@@ -1,799 +0,0 @@\n' +
    '-old\n'.repeat(799)
  const second =
    'diff --git a/a b/a\nnew file mode 100755\n--- /dev/null\n+++ b/a\n@@ -0,0 +1,1600 @@\n' +
    '+new\n'.repeat(1600)
  const section = first + second
  const pages = []
  const read = (at) => diff.lines(section, 3, at, pages)
  assert.deepEqual(read(1600)[0], {
    kind: 'add',
    text: 'new',
    left: '',
    right: 799,
  })
  assert.deepEqual(read(800), [
    { kind: 'info', text: 'new file mode 100755' },
    { kind: 'hunk', text: '@@ -0,0 +1,1600 @@' },
    { kind: 'add', text: 'new', left: '', right: 1 },
  ])
  assert.deepEqual(read(799)[0], {
    kind: 'del',
    text: 'old',
    left: 799,
    right: '',
  })
  assert.deepEqual(read(2401), [
    { kind: 'add', text: 'new', left: '', right: 1600 },
  ])
  assert.deepEqual(read(2402), [])
  assert.deepEqual(diff.lines(section, 0), [])
})

test('seeking ignores hidden line tails and preserves literal search semantics', () => {
  const patch = '@@ -0,0 +1,2 @@\n+' + 'x'.repeat(7999) + '😀secret\n+Foo.*\n'
  assert.equal(diff.findBeyond(patch, 'secret', 0), -1)
  assert.equal(diff.findBeyond(patch, '😀', 0), -1)
  assert.equal(diff.findBeyond(patch, 'clipped', 0), -1)
  assert.equal(
    diff.findBeyond(patch + '+[long line clipped]\n', 'clipped', 0),
    3,
  )
  assert.equal(diff.findBeyond(patch, ' FoO.* ', 0), 2)
  assert.equal(diff.findBeyond(patch, ' ', 0), -1)
  assert.equal(diff.findBeyond(patch, 'foo.b', 0), -1)
})

test('searching patches counts matching displayed rows, including context only once', () => {
  const parts = [
    'diff --git a/[x] b/[x]\nindex 123..abc\n--- a/[x]\n+++ b/[x]\n@@ -1 +1 @@\n-[X][x]\n+[x]\n [x]\n',
    'diff --git a/b b/b\n@@ -0,0 +1 @@\n+' + 'x'.repeat(8000) + '[x]\n',
    'diff --git a/c b/c\n@@ -9,2 +6,1 @@\n [X]\n-unrelated',
  ]
  const hits = diff.searchFiles(parts, ' [x] ')
  assert.deepEqual([...hits.keys()], [0, 2])
  assert.equal(hits.get(0).count, 3)
  assert.equal(hits.get(2).count, 1)
  assert.equal(diff.searchFiles(parts, '.*').size, 0)
  assert.equal(diff.searchFiles(parts, 'long line clipped').size, 0)
  assert.equal(
    diff.searchFiles(['@@ -0,0 +1 @@\n+long line clipped\n'], 'clipped').size,
    1,
  )
  assert.equal(diff.searchFiles(parts, ' ').size, 0)
  assert.equal(diff.searchFiles([], 'anything').size, 0)
})

test('search can isolate additions, deletions or both without matching context and headers', () => {
  const parts = [
    '@@ -1,2 +1,2 @@ needle\n needle\n-NEEDLE\n+needle\n',
    '@@ -0,0 +1,1 @@\n+needle\n',
    '@@ -1,1 +0,0 @@\n-needle\n',
    '@@ -1,1 +1,1 @@\n needle\n',
    '@@ -0,0 +1,1 @@\n+' + 'x'.repeat(8000) + 'needle\n',
  ]
  const counts = (scope) =>
    [...diff.searchFiles(parts, 'needle', scope)].map(([index, hit]) => [
      index,
      hit.count,
    ])
  assert.deepEqual(counts('add'), [
    [0, 1],
    [1, 1],
  ])
  assert.deepEqual(counts('del'), [
    [0, 1],
    [2, 1],
  ])
  assert.deepEqual(counts('changes'), [
    [0, 2],
    [1, 1],
    [2, 1],
  ])
  assert.deepEqual(counts(''), [
    [0, 4],
    [1, 1],
    [2, 1],
    [3, 1],
  ])
  const patch = parts[0] + ' needle\n'.repeat(2000) + '+needle\n'
  const seek = (scope, boundary, earlier = false) =>
    diff.findBeyond(patch, 'needle', boundary, earlier, [], scope)
  assert.equal(seek('add', 0), 3)
  assert.equal(seek('del', 0), 2)
  assert.equal(seek('changes', 4), 2004)
  assert.equal(seek('del', 4), -1)
  assert.equal(seek('changes', 2004, true), 3)
  assert.equal(seek('del', 2004, true), 2)
})

test('hunk jumps count patch rows across windows, including type changes and inline separators', () => {
  const first =
    'diff --git a/x b/x\nindex 1..2\n--- a/x\n+++ b/x\n' +
    '@@ -1 +1 @@\n-old\n+new\r@@ -1 +1 @@\n' +
    ' text\u2028@@ -1 +1 @@\n'.repeat(5000)
  const second =
    '@@ -8000 +9000 @@\n-before\n+after\n' +
    'diff --git a/x b/x\nnew file mode 100755\n--- /dev/null\n+++ b/x\n' +
    '@@ -0,0 +1 @@\n+fresh\n@@ -8'
  const pages = []
  const patch = first + second
  const rows = diff.hunkRows(patch, pages)
  assert.deepEqual(rows, [0, 5003, 5007])
  for (const row of rows)
    assert.equal(diff.lines(patch, 1, row, pages)[0].kind, 'hunk')
  assert.deepEqual(diff.hunkRows('Binary files differ\n', []), [])
  assert.deepEqual(diff.hunkRows('', []), [])
})

test('file search skips empty batches in both directions and wraps through listed files', () => {
  const parts = [
    '@@ -0,0 +1,6001 @@\n+needle\n' +
      '+other\n'.repeat(3998) +
      '+needle\n+needle\n' +
      '+other\n'.repeat(1999) +
      '+needle\n',
    '@@ -1,2 +1,0 @@\n-needle\n-ignored\n',
    '@@ -0,0 +1,2 @@\n+needle\n+needle\n',
  ]
  const d = {
    hits: diff.searchFiles(parts, 'needle'),
    index: 0,
    visibleFiles: [0, 2],
    start: 0,
    limit: 800,
  }
  const next = () => diff.otherMatch(d, 1)
  const previous = () => diff.otherMatch(d, -1)
  assert.deepEqual(next(), { index: 0, row: 4000 })
  assert.deepEqual(previous(), { index: 2, row: 2 })
  d.start = 3200
  d.limit = 1600
  assert.deepEqual(next(), { index: 0, row: 6001 })
  assert.deepEqual(previous(), { index: 0, row: 1 })
  d.start = 4800
  assert.deepEqual(next(), { index: 2, row: 1 })
  assert.deepEqual(previous(), { index: 0, row: 4001 })
  d.index = 2
  d.start = 0
  assert.deepEqual(next(), { index: 0, row: 1 })
  assert.deepEqual(previous(), { index: 0, row: 6001 })
  d.visibleFiles = [2]
  assert.deepEqual(next(), { index: 2, row: 1 })
  assert.deepEqual(previous(), { index: 2, row: 2 })
})

test('patch locations follow the correct side of a rename and refuse ambiguous display paths', () => {
  const file = { from: 'old name.ts', path: 'lib/新しい.ts' }
  assert.equal(diff.linePath(file, 'old'), 'old name.ts')
  assert.equal(diff.linePath(file, 'new'), 'lib/新しい.ts')
  assert.equal(diff.linePath({ ...file, from: '' }, 'old'), file.path)
  for (const path of ['a\nb', 'a\rb', 'a�b', '']) {
    assert.equal(diff.linePath({ path }, 'new'), '')
    assert.equal(diff.linePath({ path, from: file.from }, 'old'), file.from)
  }
})

test('opening a patch line uses its exact side, including renamed and colon-suffixed files', () => {
  const d = {
    index: 0,
    base: 'a'.repeat(64),
    target: 'b'.repeat(64),
    files: [{ from: 'before:5', path: 'sub/after:123' }],
  }
  assert.deepEqual(diff.snapshotLocation(d, 'old', '500'), {
    id: d.base,
    path: 'before:5',
    line: '500',
  })
  assert.deepEqual(diff.snapshotLocation(d, 'new', '7'), {
    id: d.target,
    path: 'sub/after:123',
    line: '7',
  })
  assert.equal(diff.snapshotLocation({ ...d, base: '' }, 'old', '1'), undefined)
  d.files[0].path = 'lossy�'
  assert.equal(diff.snapshotLocation(d, 'new', '7'), undefined)
})

test('whole-file snapshot choices use literal names and only offer known revisions', () => {
  const d = {
    index: 0,
    base: 'a'.repeat(64),
    target: 'b'.repeat(64),
    files: [{ from: 'before:5', path: 'sub/after:123', added: 0, deleted: 0 }],
    kinds: ['renamed'],
  }
  const old = () => diff.snapshotLocation(d, 'old')
  const next = () => diff.snapshotLocation(d, 'new')
  assert.deepEqual(old(), { id: d.base, path: 'before:5', line: undefined })
  assert.deepEqual(next(), {
    id: d.target,
    path: 'sub/after:123',
    line: undefined,
  })
  d.files[0].from = ''
  d.kinds[0] = 'added'
  assert.equal(old(), undefined)
  assert.equal(next().path, 'sub/after:123')
  d.kinds[0] = 'deleted'
  assert.equal(next(), undefined)
  assert.equal(old().path, 'sub/after:123')
  d.kinds[0] = ''
  assert.equal(old(), undefined)
  assert.equal(next(), undefined)
  d.files[0].deleted = 1
  assert.equal(old().id, d.base)
  assert.equal(next(), undefined)
  d.files[0].path = 'lossy�'
  assert.equal(old(), undefined)
})

test('split pages never pair a partial deletion block with the first additions', () => {
  const patch =
    '@@ -1,803 +1,4 @@\n' +
    '-old\n'.repeat(801) +
    '+first\n+second\n shared\n-before\n+after\n'
  const [previous, ...rows] = diff.lines(patch, 8, 799)
  const sides = diff
    .pairs(rows, previous)
    .map(([left, right]) => [left?.left, right?.right])
  assert.deepEqual(sides, [
    [800, undefined],
    [801, undefined],
    [undefined, 1],
    [undefined, 2],
    [802, 3],
    [803, 4],
  ])
})

test('copy all uses the original comparison, including hidden files and any partial final file', (t) => {
  const copies = []
  global.copyWorkspaceText = (...args) => copies.push(args)
  t.after(() => delete global.copyWorkspaceText)
  const first = 'diff --git a/a b/a\n@@ -1 +1 @@\n-before\n+after\n'
  const last = 'diff --git a/b b/b\nBinary files a/b and b/b differ\n'
  for (const clipped of [false, true]) {
    const patch = first + (clipped ? last.slice(0, 22) : last)
    const comparison = {
      patch,
      parts: diff.sections(patch),
      clipped,
      index: 0,
      visibleFiles: [0],
    }
    diff.command({ comparison }, 'diff-copy-all')
    assert.deepEqual(copies.pop(), [
      patch,
      'All changes',
      clipped ? 'Available changes copied. They may be incomplete.' : undefined,
    ])
    diff.command({ comparison }, 'diff-copy')
    assert.deepEqual(copies.pop(), [first, 'File patch', undefined])
  }
  diff.command({ comparison: { patch: '' } }, 'diff-copy-all')
  assert.deepEqual(copies, [])
})
