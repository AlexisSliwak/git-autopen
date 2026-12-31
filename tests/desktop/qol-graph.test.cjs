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

test('pasted IDs and copied summaries resolve only against the loaded graph', () => {
  const a = 'abcd1234' + '0'.repeat(32)
  const b = 'abcd1235' + '1'.repeat(32)
  const c = 'fffffff' + '2'.repeat(33)
  const parse = graph.selectionParser(
    new Map([b, c, a].map((oid) => [oid, {}])),
  )
  assert.deepEqual(parse('   \n'), new Set())
  assert.deepEqual(
    parse(
      ' ABCD1234  ignored [subject] \r\n' + b + '\n\n' + a + '\nfffffff\t<tag>',
    ),
    new Set([a, b, c]),
  )
  for (const [line, error] of [
    ['abcd123', /Line 3.*more than one/],
    ['abcd1233', /Line 3.*loaded/],
    ['ffffffff', /Line 3.*loaded/],
    ['abcd12', /Line 3.*ID/],
    ['<b>abcd1234</b>', /Line 3.*ID/],
    ['abcd1234g', /Line 3.*ID/],
    ['f'.repeat(65), /Line 3.*ID/],
  ])
    assert.throws(() => parse(a + '\n\n' + line), error)
  const long = 'f'.repeat(64)
  const sha256 = graph.selectionParser(new Map([[long, {}]]))
  assert.deepEqual(
    sha256(long.toUpperCase() + '\n' + long.slice(0, 62)),
    new Set([long]),
  )
})

test('copied summaries remain reusable when a hidden row shares the prefix', () => {
  for (const size of [40, 64]) {
    const first = 'a'.repeat(size)
    const peer = first.slice(0, -1) + 'b'
    const unique = 'b'.repeat(size)
    const rows = new Map([unique, first, peer].map((id) => [id, {}]))
    const summarize = graph.summaryIds(rows, [{ id: first }, { id: unique }])
    assert.equal(summarize(unique), unique.slice(0, 8))
    const text = summarize(first) + ' a\n' + summarize(unique) + ' b'
    assert.deepEqual(
      graph.selectionParser(rows)(text),
      new Set([first, unique]),
    )
  }
})

test('a copied subject cannot supply another ID when pasted as a selection', () => {
  const ids = ['a', 'b', 'c'].map((digit) => digit.repeat(40))
  const parse = graph.selectionParser(new Map(ids.map((oid) => [oid, {}])))
  const title = graph.subject('  Title\rbbbbbbbb extra\r' + ids[2] + '\r\nBody')
  const line = ids[0].slice(0, 8) + ' ' + title
  assert.deepEqual(parse(line), new Set([ids[0]]))
  assert.deepEqual(parse(line + '\r\n' + ids[2]), new Set([ids[0], ids[2]]))
  assert.equal(title, 'Title bbbbbbbb extra ' + ids[2])
  assert.equal(graph.subject(' \r\n '), '(no subject)')
})

test('pasted selections bound input before matching without silently truncating IDs', () => {
  const oid = 'a'.repeat(40)
  const parse = graph.selectionParser(new Map([[oid, {}]]))
  const lines = 'aaaaaaa\n'.repeat(10000)
  assert.deepEqual(parse(lines), new Set([oid]))
  assert.throws(() => parse(lines + oid), /10,000/)
  const limit = (oid + ' ').padEnd(2 * 1024 * 1024, 'z')
  assert.deepEqual(parse(limit), new Set([oid]))
  assert.throws(() => parse(limit + 'x'), /too long/i)
})

test('finding older matches stops on the first matching page and keeps the original graph intact', async () => {
  const request = { scope: 'all', order: 'topo', filter: 'path', query: 'file' }
  const data = { snapshot: id(99), rows: rows.slice(0, 1), more: true }
  const read = async (options) => {
    const { offset } = options
    assert.deepEqual(options, { ...request, offset, snapshot: data.snapshot })
    return { ...data, rows: [rows[offset]], more: offset < 3 }
  }
  assert.deepEqual(
    (await graph.morePages(data, request, read)).rows,
    rows.slice(0, 2),
  )
  const result = await graph.morePages(data, request, read, (page) =>
    page.some((row) => row.signature),
  )
  assert.deepEqual(result.rows, rows.slice(0, 3))
  assert.equal(result.more, true)
  const end = await graph.morePages(result, request, read, () => false)
  assert.deepEqual(end.rows, rows)
  assert.equal(end.more, false)
  assert.deepEqual(data.rows, rows.slice(0, 1))
  assert.deepEqual(result.rows, rows.slice(0, 3))
})

test('older searches bound each request and discard partial results on a failed or stale page', async () => {
  const data = { snapshot: id(99), rows: [rows[0]], more: true }
  const read = async ({ offset }) => ({ ...data, rows: [{ id: id(offset) }] })
  const result = await graph.morePages(data, {}, read, () => false)
  assert.equal(result.rows.length, 11)
  assert.equal(result.more, true)
  for (const broken of [{ snapshot: id(0) }, { rows: [] }, null]) {
    const fail = async (request) => {
      if (request.offset < 3) return read(request)
      if (!broken) throw new Error('Read canceled.')
      return { ...data, ...broken }
    }
    await assert.rejects(
      graph.morePages(data, {}, fail, () => false),
      broken ? /History changed/ : /Read canceled/,
    )
    assert.deepEqual(data.rows, [rows[0]])
    assert.equal(data.more, true)
  }
})

test('revealing a Git search hit restores its source and stops on the exact commit', async () => {
  const request = { scope: id(42), order: 'date', filter: 'grep', query: 'v2' }
  const initial = {
    scope: request.scope,
    order: 'date',
    filter: '',
    query: '',
    offset: 0,
    snapshot: '',
  }
  for (const position of [0, 1, 3]) {
    const offsets = []
    const located = await graph.locateCommit(
      request,
      rows[position].id,
      async (options) => {
        const { offset } = options
        offsets.push(offset)
        assert.deepEqual(options, {
          ...initial,
          offset,
          snapshot: offset ? id(99) : '',
        })
        return { rows: [rows[offset]], more: offset < 3, snapshot: id(99) }
      },
    )
    assert.deepEqual(
      offsets,
      rows.slice(0, position + 1).map((_, index) => index),
    )
    assert.equal(located.scope, request.scope)
    assert.deepEqual(located.data.rows, rows.slice(0, position + 1))
    assert.equal(located.data.more, position < 3)
  }
})

test('an old or unreachable search hit opens by exact ID after a bounded search', async () => {
  const request = { scope: 'all', order: 'first' }
  for (const available of [0, 1, 10, 11, 100]) {
    const target = id(101)
    const calls = []
    const found = await graph.locateCommit(request, target, async (options) => {
      calls.push(options.scope)
      if (options.scope === 'all')
        return {
          rows: available ? [{ id: id(options.offset) }] : [],
          more: options.offset + 1 < available,
          snapshot: id(201),
        }
      assert.deepEqual(options, {
        scope: target,
        order: 'first',
        filter: '',
        query: '',
        offset: 0,
        snapshot: '',
      })
      return { rows: [{ id: target }], more: true, snapshot: id(202) }
    })
    assert.deepEqual(calls, [
      ...Array(Math.max(1, Math.min(available, 10))).fill('all'),
      target,
    ])
    assert.equal(found.scope, target)
    assert.deepEqual(found.data.rows, [{ id: target }])
    assert.equal(found.data.snapshot, id(202))
  }
})

test('canceling or invalidating a reveal never silently falls back to another view', async () => {
  const request = { scope: 'head', order: 'topo' }
  for (const canceled of [false, true]) {
    let reads = 0
    await assert.rejects(
      graph.locateCommit(request, rows[3].id, async ({ offset }) => {
        reads++
        if (offset && canceled) throw new Error('Read canceled.')
        return { rows: [rows[offset]], snapshot: id(100 + offset), more: true }
      }),
      canceled ? /Read canceled/ : /History changed/,
    )
    assert.equal(reads, 2)
  }
  await assert.rejects(
    graph.locateCommit(request, rows[2].id, async () => ({
      rows: [rows[1]],
      more: false,
      snapshot: id(88),
    })),
    /could not find/i,
  )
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

test('date shortcuts fill inclusive calendar days in the display zone, including across leap days', () => {
  const check = (now, utc, key, from, through) =>
    assert.deepEqual(graph.dateRange(key, { now, utc }), { from, through })
  for (const utc of [false, true]) {
    const at = (value) => new Date(value + 'T00:01:00' + (utc ? 'Z' : ''))
    const march = at('2024-03-01')
    check(march, utc, 'today', '2024-03-01', '2024-03-01')
    check(march, utc, 'yesterday', day, day)
    check(march, utc, 'week', '2024-02-24', '2024-03-01')
    check(march, utc, 'month', '2024-02-01', '2024-03-01')
    check(march, utc, 'thisMonth', '2024-03-01', '2024-03-01')
    check(march, utc, 'lastMonth', '2024-02-01', day)
    check(at('2025-01-07'), utc, 'lastMonth', '2024-12-01', '2024-12-31')
    check(at('2024-03-13'), utc, 'week', '2024-03-07', '2024-03-13')
    check(at('2024-11-05'), utc, 'week', '2024-10-30', '2024-11-05')
    check(march, utc, 'clear', '', '')
  }
})

test('commit date shortcuts use the selected role, unordered endpoints and all-or-nothing valid dates', () => {
  const period = (items, role = 'author', utc = true) =>
    graph.dateRange('selection', { rows: items, role, utc })
  assert.deepEqual(period([rows[2], rows[0], rows[1]]), {
    from: '2024-02-28',
    through: day,
  })
  assert.deepEqual(period([rows[2], rows[0], rows[1]], 'committer'), {
    from: day,
    through: '2024-03-01',
  })
  const local = { date: stamp(new Date('2024-11-03T00:01:00')) }
  assert.deepEqual(graph.dateRange('focused', { rows: [local], utc: false }), {
    from: '2024-11-03',
    through: '2024-11-03',
  })
  assert.equal(period([]), undefined)
  for (const invalid of [
    'bad',
    '',
    '253402387200 +0000',
    '8640000000000 +0000',
  ]) {
    assert.equal(period([rows[1], { date: invalid }, rows[2]]), undefined)
  }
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

test('a ten-page load stages every row, including the final partial page, until success', async () => {
  const data = { snapshot: id(10), rows: [{ id: id(0) }], more: true }
  const original = structuredClone(data)
  const pages = []
  const read = async ({ offset, snapshot }) => {
    assert.equal(snapshot, data.snapshot)
    pages.push(offset)
    return { rows: [{ id: id(offset) }], more: offset < 11, snapshot }
  }
  const ten = await graph.morePages(data, {}, read, undefined, 10)
  assert.deepEqual(pages, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  assert.equal(ten.more, true)
  assert.equal(ten.rows.length, 11)
  const last = await graph.morePages(ten, {}, read, undefined, 10)
  assert.equal(last.rows.length, 12)
  assert.equal(last.more, false)
  assert.equal((await graph.morePages(data, {}, read)).rows.length, 2)
  for (const cause of ['canceled', 'failed', 'snapshot']) {
    await assert.rejects(
      graph.morePages(
        data,
        {},
        async (options) => {
          const page = await read(options)
          if (options.offset === 3) {
            if (cause === 'snapshot') page.snapshot = id(11)
            else throw Error(cause)
          }
          return page
        },
        undefined,
        10,
      ),
      cause === 'snapshot' ? /History changed/ : new RegExp(cause),
    )
    assert.deepEqual(data, original)
  }
})

test('large sessions save only restorable focus, selection and filtered scroll positions', () => {
  const rows = Array.from({ length: 2640 }, (_, i) => ({ id: id(i) }))
  const position = {
    focus: id(2399),
    anchor: id(2530),
    returnFocus: id(2450),
    selected: new Set([id(0), id(2399)]),
    scroll: 2399 * 42,
  }
  const view = (changes, count = 2400) =>
    graph.sessionView(
      { count: rows.length, position: { ...position, ...changes } },
      rows,
      42,
      () => count,
    )
  const result = view({})
  assert.equal(result.count, 2400)
  assert.deepEqual(result.position.selected, [id(0), id(2399)])
  assert.equal(result.position.anchor, '')
  assert.equal(result.position.returnFocus, undefined)
  for (const changed of [
    { focus: id(2400) },
    { selected: new Set([id(2400)]) },
    { scroll: 2400 * 42 },
  ])
    assert.equal(view(changed), null)
  assert.equal(view({ scroll: 42 }, 1), null)
  assert.equal(view({ scroll: 41 }, 1).count, 2400)
  assert.equal(view({ focus: '', scroll: 0 }, 0).count, 2400)
  assert.equal(
    graph.sessionView({ position }, rows.slice(0, 2400), 42).count,
    2400,
  )
})

test('a branch added by the app does not hide unrelated external changes', () => {
  const data = { branch: 'refs/heads/test', head: id(8), snapshot: id(4) }
  const current = { ...data, snapshot: id(5), original: id(4) }
  const dismissed = new Set()
  assert.equal(graph.changed(data, current, dismissed), false)
  for (const update of [
    { branch: '' },
    { branch: 'refs/heads/main' },
    { head: id(9) },
    { original: id(7) },
    { original: '' },
  ])
    assert.equal(
      graph.changed(data, { ...current, ...update }, dismissed),
      true,
    )
  dismissed.add(graph.changeKey({ snapshot: id(7), original: id(7) }))
  assert.equal(
    graph.changed(data, { ...current, original: id(7) }, dismissed),
    false,
  )
  assert.equal(
    graph.changed(data, { ...current, original: id(9) }, dismissed),
    true,
  )
  const missing = { ...current, original: '' }
  dismissed.add(graph.changeKey(missing))
  assert.equal(graph.changed(data, missing, dismissed), false)
  assert.equal(
    graph.changed(data, { ...missing, snapshot: id(6) }, dismissed),
    true,
  )
})
