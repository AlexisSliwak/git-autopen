const { test } = require('node:test')
const assert = require('node:assert/strict')
const graph = require('../../desktop/renderer/graph.js')
const { Session } = require('../../desktop/session.cjs')

const stamp = (time) => time / 1000 + ' +0530'
const id = (n) => String(n).padStart(40, '0')
const person = {
  author: 'Mira Chen',
  email: 'mira@example.org',
  committer: 'Bea',
  committerEmail: 'bea@example.org',
}
const day = '2024-02-29'
const midnight = Date.parse(day + 'T00:00:00Z')
const rows = [-1, 0, 86399, 86400].map((seconds, index) => ({
  id: id(index),
  message: 'Release [v' + index + ']',
  date: stamp(midnight + seconds * 1000),
  committed: stamp(midnight + (seconds + 1) * 1000),
  parents: [],
  signature: index === 2 ? 'SSH' : '',
  ...person,
}))
const refine = {
  role: 'author',
  person: '  MiRA@  ',
  from: day,
  through: day,
}
const find = (filters, query = '', kind = 'all', data = rows) =>
  graph.filter(data, query, kind, new Map(), null, null, {
    utc: true,
    ...filters,
  })

test('loaded searches match literal IDs, metadata and even the last ref on shared tips', () => {
  const hit = {
    ...rows[2],
    id: 'defabc'.repeat(10) + 'defa',
    message: '<mark>.*</mark>',
    author: 'Linh',
    email: 'release@example.org',
    committer: 'Kai',
    committerEmail: 'deploy@example.org',
  }
  const refs = new Map([
    [hit.id, [{ name: 'refs/heads/main' }, { name: 'refs/tags/[rc]' }]],
  ])
  const query = (text) => graph.filter([rows[0], hit], text, 'all', refs)
  for (const text of [
    ' DEFABCD ',
    '<MARK>.*',
    'LINH',
    'release@',
    'KAI',
    'DEPLOY@',
    '[rc]',
  ])
    assert.deepEqual(query(text), [hit])
  assert.deepEqual(query('Linhrelease@'), [])
  assert.deepEqual(query('^.*$'), [])
})

test('next and previous find the nearest loaded match from a result or a neighbor and wrap', () => {
  const listed = [17, 8, 10, 44, 2, 71, 23].map((n) => ({ id: id(n) }))
  const entries = new Map(listed.map((row, index) => [row.id, { index }]))
  const matches = [listed[1], listed[3], listed[5]]
  const cursor = (at, hits = matches) =>
    graph.matchNavigation(hits, entries, id(at))
  for (const [at, previous, position, next] of [
    [17, 71, 0, 8],
    [8, 71, 1, 44],
    [10, 8, 0, 44],
    [44, 8, 2, 71],
    [2, 44, 0, 71],
    [71, 44, 3, 8],
    [23, 71, 0, 8],
    [99, 71, 0, 8],
  ])
    assert.deepEqual(cursor(at), {
      previous: id(previous),
      position,
      next: id(next),
    })
  assert.deepEqual(cursor(8, matches.slice(0, 1)), {
    previous: id(8),
    position: 1,
    next: id(8),
  })
  assert.deepEqual(cursor(17, []), {
    previous: undefined,
    position: 0,
    next: undefined,
  })
})

test('selection undo retains the newest anchors with a bounded history, even for large sets', () => {
  const stack = []
  const push = (n, selected) =>
    graph.rememberSelection(stack, { anchor: id(n), selected })
  for (let i = 0; i < 40; i++) push(i, new Set([id(i)]))
  assert.equal(stack.length, 32)
  assert.equal(stack[0].anchor, id(8))
  assert.deepEqual(stack.pop(), {
    anchor: id(39),
    selected: new Set([id(39)]),
  })
  const large = new Set(Array.from({ length: 50000 }, (_, n) => id(n)))
  push(40, large)
  push(41, large)
  assert.deepEqual(
    stack.map((step) => step.anchor),
    [id(40), id(41)],
  )
  push(42, new Set([id(9)]))
  assert.deepEqual(
    stack.map((step) => step.anchor),
    [id(41), id(42)],
  )
  const huge = new Set([
    ...large,
    ...Array.from({ length: 50001 }, (_, n) => id(50000 + n)),
  ])
  push(43, huge)
  assert.equal(stack.length, 1)
  assert.equal(stack[0].selected.size, 100001)
  push(44, new Set())
  assert.deepEqual(stack, [{ anchor: id(44), selected: new Set() }])
})

test('person and inclusive calendar days narrow loaded matches without changing the Git query', () => {
  assert.deepEqual(find(refine), rows.slice(1, 3))
  assert.deepEqual(find(refine, '[v1]'), [rows[1]])
  assert.deepEqual(find(refine, '', 'signed'), [rows[2]])
  assert.deepEqual(find({ ...refine, person: 'ira Ch' }), rows.slice(1, 3))
  assert.deepEqual(find({ ...refine, person: '.*' }), [])
  assert.deepEqual(find({ ...refine, role: 'committer' }), [])
  assert.deepEqual(
    find({ ...refine, role: 'committer', person: 'BEA' }),
    rows.slice(0, 2),
  )
  assert.deepEqual(find({ from: day }), rows.slice(1))
  assert.deepEqual(find({ through: day }), rows.slice(0, 3))
  assert.deepEqual(find({ from: '2024-03-01', through: day }), [])
  const unknown = [{ ...rows[1], date: 'bad date' }]
  assert.deepEqual(find({ from: day }, '', 'all', unknown), [])
  assert.deepEqual(find({ person: 'Chen' }, '', 'all', unknown), unknown)
})

test('local date filters use the displayed calendar day including daylight-saving transitions', () => {
  for (const date of ['2024-03-10', '2024-11-03']) {
    const start = new Date(date + 'T00:00:00')
    const end = new Date(start)
    end.setDate(end.getDate() + 1)
    const local = [+start - 1000, +start, +end - 1000, +end].map((time, i) => ({
      ...rows[i],
      date: stamp(time),
    }))
    assert.deepEqual(
      find({ utc: false, from: date, through: date }, '', 'all', local),
      local.slice(1, 3),
    )
  }
  // Pacific/Apia skipped Dec 30 entirely when its time zone changed.
  const nextDay = [{ ...rows[0], date: stamp(new Date('2011-12-31T00:00:00')) }]
  assert.deepEqual(
    find({ utc: false, through: '2011-12-30' }, '', 'all', nextDay),
    [],
  )
})

test('saved filters follow their graph view and never become part of the Git request', async () => {
  const state = {
    scope: 'head',
    sourceName: '',
    order: 'topo',
    filter: 'path',
    query: 'src/index.js',
    type: 'all',
    data: { rows, snapshot: id(99) },
    focus: id(1),
    anchor: id(0),
    scroll: 0,
    laneStart: 0,
    selected: new Set([id(0), id(1)]),
    refine: { ...refine },
  }
  const saved = graph.bookmark(state)
  state.refine.person = 'New search'
  assert.deepEqual(saved.position.refine, refine)
  assert.deepEqual(saved.request, {
    scope: 'head',
    order: 'topo',
    filter: 'path',
    query: 'src/index.js',
  })
  const view = {
    ...saved,
    pin: '',
    folded: [],
    position: { ...saved.position, selected: [...saved.position.selected] },
  }
  const session = new Session()
  const restore = (position) => {
    session.rememberHistory({ ...view, position })
    return session.history
  }
  const legacy = { ...view.position }
  delete legacy.refine
  assert.deepEqual(restore(legacy).position, legacy)
  assert.deepEqual(
    restore({ ...legacy, refine: { ...refine, review: 'forged' } }),
    view,
  )
  const focus = restore({ ...view.position, returnFocus: id(3) })
  assert.equal(focus.position.returnFocus, id(3))
  assert.equal(restore({ ...view.position, returnFocus: 'HEAD' }), null)
  assert.equal(
    await graph.restorePages(
      focus,
      { ...state.data, rows: [...rows.slice(0, 3), { id: id(4) }] },
      assert.fail,
    ),
    false,
  )
  for (const invalid of [
    null,
    false,
    {},
    { ...refine, role: 'unknown' },
    { ...refine, person: 'line\nbreak' },
    { ...refine, person: 'a'.repeat(4097) },
    { ...refine, person: 42 },
    { ...refine, from: '2023-02-29' },
    { ...refine, through: '2024-01-01' },
    { ...refine, from: '2024-01-01T02:00:00' },
    { ...refine, from: null },
    { ...refine, from: '0000-01-01' },
  ])
    assert.equal(restore({ ...legacy, refine: invalid }), null)
})
