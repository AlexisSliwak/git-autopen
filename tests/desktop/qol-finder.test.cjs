const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  search,
  filterResults,
  matchCursor,
  nearbyFiles,
  followPath,
  sourceLines,
  findLines,
  blameStart,
  pageStart,
  traceable,
} = require('../../desktop/renderer/finder.js')

test('finder ranks exact names, prefixes and field matches without running actions', () => {
  const action = {
    label: 'Switch repository',
    kind: 'Workspace',
    hint: 'Ctrl+O',
    keywords: ['folder', 'open'],
    open: assert.fail,
  }
  const rows = [
    { label: 'origin/main', kind: 'remote', id: 'a'.repeat(40) },
    { label: 'mainline', kind: 'branch' },
    { label: 'main', kind: 'branch' },
    { label: 'main', kind: 'annotated' },
    { label: 'Main release', kind: 'tag' },
    action,
  ]
  assert.deepEqual(search(rows, ' MAIN '), [
    rows[2],
    rows[3],
    rows[1],
    rows[4],
    rows[0],
  ])
  assert.deepEqual(search(rows, 'main', 'tag'), [rows[3], rows[4]])
  assert.deepEqual(search(rows, '', 'branch'), [rows[1], rows[2]])
  assert.deepEqual(search(rows, 'aAa Remote'), [rows[0]])
  assert.deepEqual(search(rows, 'workspace CTRL+O folder repo'), [action])
  assert.deepEqual(search(rows, 'folder tag'), [])
  assert.equal(rows[0].label, 'origin/main')
})

test('large result pages stay bounded even when the chosen row is on the last page', () => {
  const rows = Array.from({ length: 31001 }, (_, i) => ({
    label: 'entry-' + i,
    kind: 'blob',
  }))
  assert.equal(search(rows, 'entry').length, rows.length)
  assert.deepEqual(search(rows, 'entry-30999'), [rows[30999]])
  for (const index of [0, 119, 120, 121, 239, 240, 31000]) {
    const first = pageStart(index)
    assert.equal(first % 120, 0)
    assert.ok(rows.slice(first, first + 120).includes(rows[index]))
  }
})

test('Go to and Actions narrow the same query without invoking a destination', () => {
  const rows = [
    { kind: 'commit', label: 'History search' },
    { kind: 'tag', label: 'history', ref: 'refs/tags/history' },
    { kind: 'annotated', label: 'history-v2', ref: 'refs/tags/history-v2' },
    ...[
      'Recent repository',
      'History',
      'Workspace',
      'Settings',
      'History guide',
    ].map((kind) => ({ kind, label: 'History', open: assert.fail })),
  ]
  const found = search(rows, 'history')
  const scope = (group) => filterResults(found, 'jump', group)
  assert.deepEqual(scope('commit').hits, [rows[0]])
  assert.deepEqual(scope('ref').hits, [rows[1], rows[2]])
  assert.deepEqual(scope('recent').hits, [rows[3]])
  assert.deepEqual(scope('action').hits, [rows[4], rows[5]])
  assert.deepEqual(scope('Settings').hits, [rows[6]])
  assert.deepEqual(scope('History guide').hits, [rows[7]])
  assert.equal(scope('ref').counts.get('action'), 2)
  assert.equal(scope('commit').counts.get(''), rows.length)
  assert.deepEqual(filterResults(found, 'actions', 'History').hits, [rows[4]])
  assert.deepEqual(filterResults(found, 'refs', 'tag').hits, [rows[1], rows[2]])
  assert.equal(scope('').hits, found)
  assert.deepEqual(filterResults([], 'jump', 'commit').hits, [])
  const resolve = { kind: 'ID', prefix: 'abcdef0' }
  assert.deepEqual(filterResults([resolve], 'jump', 'commit').hits, [resolve])
  assert.deepEqual(filterResults([resolve], 'jump', 'ref').hits, [])
})

test('preview navigation skips directories and keeps the filtered order, even for duplicate names', () => {
  const files = [
    folder(0, 'docs'),
    file(1, 'same'),
    { ...file(2, 'module'), kind: 'commit' },
    { ...file(1, 'same'), lossy: true },
    folder(4, 'later'),
    file(5, 'last'),
  ]
  assert.deepEqual(nearbyFiles(files, 1), { previous: -1, next: 3 })
  assert.deepEqual(nearbyFiles(files, 3), { previous: 1, next: 5 })
  assert.deepEqual(nearbyFiles(files, 5), { previous: 3, next: -1 })
  assert.deepEqual(nearbyFiles([files[3]], 0), { previous: -1, next: -1 })
})

const oid = (n) => n.toString(16).padStart(40, '0')
const folder = (n, name) => ({ id: oid(n), name, kind: 'tree' })
const file = (n, name) => ({ id: oid(n), name, kind: 'blob' })
const live = () => true
test('paths traverse only listed object IDs and reuse already open ancestors', async () => {
  const root = { id: oid(0), entries: [folder(1, 'docs')] }
  const nested = { ...folder(1, 'docs'), entries: [folder(2, 'nested')] }
  const stack = [root, nested]
  const target = file(3, '  <script>&[a].md ')
  const requests = []
  const read = async (id) => {
    requests.push(id)
    return { entries: [target] }
  }
  const result = await followPath(
    'docs/nested/' + target.name,
    stack,
    read,
    live,
  )
  assert.deepEqual(requests, [oid(2)])
  assert.equal(result.entry, target)
  assert.deepEqual(
    result.trail.map((row) => row.id),
    [oid(0), oid(1), oid(2)],
  )
  assert.deepEqual(await followPath('docs/', stack, assert.fail, live), {
    trail: stack,
  })
  assert.deepEqual(stack, [root, nested])
})

test('invalid paths never reinterpret untrusted names, traverse links or enter submodules', async () => {
  const root = {
    entries: [
      folder(1, 'Docs'),
      { ...folder(2, 'lossy�'), lossy: true },
      { ...file(3, 'link'), mode: '120000' },
      { id: oid(4), name: 'module', kind: 'commit' },
    ],
  }
  for (const path of [
    '/Docs',
    'Docs//file',
    'Docs/../file',
    'Docs/./file',
    'Docs/\nfoo',
    'Docs/\0',
    'folder/'.repeat(33),
  ]) {
    await assert.rejects(
      followPath(path, [root], assert.fail, live),
      /snapshot root|32 levels/,
    )
  }
  for (const path of [
    'docs/file',
    'lossy�/file',
    'link/file',
    'link/',
    'module/file',
  ])
    await assert.rejects(
      followPath(path, [root], assert.fail, live),
      /Path not found|not a directory/,
    )
  await assert.rejects(
    followPath('missing/name', [{ ...root, clipped: true }], assert.fail, live),
    /listing/,
  )
})
test('cancellation and read errors preserve the previously open folder', async () => {
  const stack = [{ id: oid(0), entries: [folder(1, 'docs')] }]
  const before = structuredClone(stack)
  const requests = []
  let active = true
  const read = async (id) => {
    requests.push(id)
    active = false
    return { entries: [folder(2, 'nested')] }
  }
  assert.equal(
    await followPath('docs/nested/file', stack, read, () => active),
    undefined,
  )
  assert.deepEqual(requests, [oid(1)])
  await assert.rejects(
    followPath(
      'docs/nested/',
      stack,
      async () => {
        throw new Error('Read canceled')
      },
      live,
    ),
    /Read canceled/,
  )
  assert.deepEqual(stack, before)
})

test('file actions require a literal, lossless Git path within the engine byte limit', () => {
  const stack = [folder(0, 'hash'), folder(1, 'docs')]
  assert.ok(traceable(stack, file(2, 'a [file] with spaces')))
  assert.ok(traceable(stack, file(2, 'x'.repeat(4091))))
  for (const entry of [
    { ...file(2, 'input'), lossy: true },
    file(2, 'a\nb'),
    file(2, 'x�'),
    file(2, '..'),
    file(2, 'directory/file'),
    file(2, ''),
    file(2, 'folder\\..\\name'),
    file(2, 'é'.repeat(2046)),
    { ...file(2, 'repo'), kind: 'commit' },
  ])
    assert.equal(traceable(stack, entry), false)
  assert.equal(
    traceable([...stack, { ...folder(3, 'a'), lossy: true }], file(2, 'x')),
    false,
  )
})

test('source offsets preserve blank lines, trailing newlines, CRLF and Unicode', () => {
  assert.deepEqual(sourceLines(''), { lines: [], offsets: [] })
  assert.deepEqual(sourceLines('\n\n'), { lines: ['', ''], offsets: [0, 1] })
  const text = '\nİ𝌆\r\n\n\nlast line'
  const { lines, offsets } = sourceLines(text)
  assert.deepEqual(lines, ['', 'İ𝌆\r', '', '', 'last line'])
  assert.equal(text.slice(offsets[1], offsets[3]), 'İ𝌆\r\n\n')
  assert.equal(text.slice(offsets.at(-1)), 'last line')
  assert.equal(sourceLines(text + '\n').lines.length, 5)
})

test('preview search treats code literally, matches lines once and honors page boundaries', () => {
  const lines = ['[a].* [a].*', 'A', '[A].*', '𝌆 ${x} \\^|', 'İthen KEY']
  assert.deepEqual(findLines(lines, '[a].*').matches, [1, 3])
  assert.deepEqual(findLines(lines, '[a].*', 2, 3).matches, [3])
  assert.deepEqual(findLines(lines, '${x} \\^|').matches, [4])
  assert.deepEqual(findLines(lines, '').matches, [])
  assert.deepEqual(findLines(lines, '  ').matches, [])
  assert.equal(findLines(lines, 'key').pattern.exec(lines[4]).index, 6)
  const many = sourceLines('x\n'.repeat(131072))
  assert.equal(findLines(many.lines, 'x').matches.length, 131072)
  assert.equal(many.offsets.at(-1), 262142)
  assert.equal(sourceLines('\n'.repeat(262144)).lines.length, 262144)
  assert.equal(blameStart(1), 1)
  assert.equal(blameStart(400), 1)
  assert.equal(blameStart(401), 401)
  assert.equal(blameStart(262144), 262001)
})

test('matching line navigation crosses blame pages, wraps and handles a single off-page match', () => {
  const matches = [7, 400, 401, 804]
  assert.deepEqual(matchCursor(matches, 400), {
    index: 1,
    next: 401,
    previous: 7,
  })
  assert.deepEqual(matchCursor(matches, 402), {
    index: -1,
    next: 804,
    previous: 401,
  })
  assert.deepEqual(matchCursor(matches, 1), {
    index: -1,
    next: 7,
    previous: 804,
  })
  assert.deepEqual(matchCursor(matches, 804), {
    index: 3,
    next: 7,
    previous: 401,
  })
  assert.deepEqual(matchCursor(matches, 805), {
    index: -1,
    next: 7,
    previous: 804,
  })
  assert.deepEqual(matchCursor([805], 1), {
    index: -1,
    next: 805,
    previous: 805,
  })
  assert.deepEqual(matchCursor([], 1), {
    index: -1,
    next: undefined,
    previous: undefined,
  })
  const everyLine = Array.from({ length: 262144 }, (_, i) => i + 1)
  assert.deepEqual(matchCursor(everyLine, 262144), {
    index: 262143,
    next: 1,
    previous: 262143,
  })
})
