const { test } = require('node:test')
const assert = require('node:assert/strict')
const editor = require('../../desktop/renderer/editor.js')

function selection(count = 1) {
  const rows = Array.from({ length: count }, (_, index) => ({
    id: (count - index).toString(16).padStart(40, '0'),
    parents: [],
    flags: [],
    message: '\nOriginal ' + index + '\n\nBody\n',
    author: 'A',
    email: 'a@example.test',
    committer: 'C',
    committerEmail: 'c@example.test',
    date: '1700000000 +0000',
    committed: '1700000000 +0000',
  }))
  return {
    data: { rows, head: rows[0].id, branch: 'refs/heads/main' },
    scope: 'head',
    order: 'topo',
    filter: '',
    query: '',
    editor: editor.create(rows),
  }
}

function renderEditor(t, s) {
  const stubs = {
    model: { repo: {} },
    mac: false,
    histButton: (action, name, _, __, extra = '') =>
      `<button data-h="${action}" ${extra}>${name}</button>`,
    histIcon: () => '',
    button: () => '',
    shortBranch: (branch) => branch,
    htmlOptions: (items) =>
      items
        .map(([value, name]) => `<option value="${value}">${name}</option>`)
        .join(''),
    glyph: () => '',
    icon: () => '',
    document: { querySelector: () => null },
  }
  Object.assign(global, stubs)
  t.after(() => {
    for (const key in stubs) delete global[key]
  })
  s.byId = new Map(s.data.rows.map((row) => [row.id, row]))
  return () => editor.view(s)
}

function reviewOf(s, impacts, changes = {}) {
  return Object.freeze({
    branch: s.data.branch,
    tip: s.data.head,
    selected: s.editor.rows.length,
    operation: s.editor.operation,
    affected: impacts.length,
    descendants: 0,
    written: 1,
    signatures: 0,
    renewals: 0,
    replacements: 0,
    removals: 0,
    impacts: impacts.map((item) => ({
      signature: '',
      author: '',
      oldAuthor: '',
      committer: '',
      oldCommitter: '',
      ...item,
    })),
    ...changes,
  })
}

test('split previews use the original zero-context patches and keep them out of requests and drafts', async (t) => {
  const s = selection()
  const d = s.editor
  const row = d.rows[0]
  const renamed =
    'diff --git a/old b/new\nsimilarity index 100%\nrename from old\nrename to new\n'
  const binary = 'diff --git a/bin b/bin\nBinary files a/bin and b/bin differ\n'
  const files = [
    { path: 'new', from: 'old', added: 0, deleted: 0 },
    { path: 'bin', from: '', added: null, deleted: null },
  ]
  const reads = []
  const result = { files, patch: renamed + binary, clipped: false }
  global.api = {
    diff: async (request) => {
      reads.push(request)
      return result
    },
  }
  t.after(() => delete global.api)
  d.operation = 'split'
  d.files = await editor.splitFiles(row)
  assert.deepEqual(
    d.files.map((file) => file.patch),
    [renamed, binary],
  )
  assert.deepEqual(reads, [
    { base: '', target: row.id, ignore: false, context: 0 },
  ])
  d.groupMessage = 'Keep the rename'
  editor.input(s, { dataset: { pathIndex: '0' }, checked: true })
  const draft = editor.snapshot(s)
  const request = editor.request(s)
  assert.deepEqual(request.paths, ['old', 'new'])
  assert.doesNotMatch(JSON.stringify({ draft, request }), /diff --git/)
  const restored = editor.restore(draft, d.rows)
  assert.equal(restored.files, null)
  row.parents = ['a'.repeat(40)]
  restored.files = await editor.splitFiles(row)
  assert.equal(reads[1].base, row.parents[0])
  assert.deepEqual(restored.files, d.files)
  result.patch = binary
  // Never show one file under another name if the patch is ambiguous.
  assert.ok((await editor.splitFiles(row)).every((file) => !file.patch))
  result.clipped = true
  await assert.rejects(editor.splitFiles(row), /truncated/)
  row.parents.push('b'.repeat(40))
  await assert.rejects(editor.splitFiles(row), /Merge/)
  assert.equal(reads.length, 4)
})

test('browsing a filtered split crosses pages, moves a rename as one undo step and leaves review read-only', (t) => {
  const s = selection()
  const render = renderEditor(t, s)
  const d = s.editor
  d.operation = 'split'
  d.groupMessage = 'First'
  d.splitQuery = 'src/'
  d.splitPart = 'second'
  d.files = Array.from({ length: 204 }, (_, i) => ({
    path: i === 0 ? 'other' : i === 201 ? 'renamed' : 'src/' + i,
    from: i === 201 ? 'src/original' : '',
    patch: 'patch ' + i,
    added: 1,
    deleted: 0,
  }))
  d.paths.add('src/203')
  const list = {
    isConnected: true,
    dataset: { part: '1' },
    querySelector: () => null,
    querySelectorAll: () => [],
  }
  const open = (index) =>
    editor.showSplitPatch(s, { dataset: { index }, closest: () => list })
  let preview
  const drafts = []
  global.showSplitFile = (options) => {
    preview = options
  }
  global.scheduleDraft = () => drafts.push(structuredClone(editor.snapshot(s)))
  t.after(() => {
    delete global.showSplitFile
    delete global.scheduleDraft
  })
  open(1)
  assert.equal(preview.position, 0)
  assert.equal(preview.files.length, 202)
  assert.equal(preview.files.at(-1).path, 'src/202')
  preview.close(200)
  assert.match(list.innerHTML, /data-path-index="201"/)
  assert.equal(editor.snapshot(s), null)
  assert.equal(drafts.length, 0)
  open(201)
  assert.equal(preview.position, 200)
  const rename = preview.files[preview.position]
  assert.equal(rename.patch, 'patch 201')
  assert.equal(preview.move(rename, true), '')
  assert.equal(preview.inFirst(rename), true)
  assert.equal(preview.files.length, 202)
  assert.equal(drafts.length, 1)
  assert.deepEqual(drafts[0].paths, ['src/203', 'src/original', 'renamed'])
  assert.doesNotMatch(JSON.stringify(drafts), /patch 201/)
  preview.close(200)
  assert.doesNotMatch(list.innerHTML, /data-path-index="201"/)
  assert.match(list.innerHTML, /data-path-index="202"/)
  global.announce = () => {}
  t.after(() => delete global.announce)
  editor.command(s, 'undoStructure', {}, () => {})
  assert.deepEqual([...d.paths], ['src/203'])
  editor.command(s, 'redoStructure', {}, () => {})
  const before = editor.request(s)
  const stale = preview
  s.review = reviewOf(s, [])
  render()
  assert.match(stale.move(rename, false), /Reopen/)
  open(0)
  assert.equal(preview.move, null)
  assert.equal(preview.files.length, 202)
  assert.equal(preview.files[0].path, 'other')
  preview.close(150)
  assert.match(list.innerHTML, /151–202 of 202/)
  assert.equal(drafts.length, 1)
  assert.deepEqual(editor.request(s), before)
})

test('a failed move in a patch preview preserves the literal paths, undo history and draft', (t) => {
  const s = selection()
  const d = s.editor
  d.operation = 'split'
  d.files = [
    { path: 'new', from: 'old', patch: 'rename' },
    { path: 'unknown\uFFFD', patch: 'lossy' },
    { path: 'long', from: 'x'.repeat(4097), patch: 'long rename' },
    ...Array.from({ length: 4095 }, (_, i) => ({
      path: String(i),
      patch: 'text',
    })),
  ]
  d.paths = new Set(d.files.slice(3).map((file) => file.path))
  const before = [...d.paths]
  let preview
  global.showSplitFile = (options) => {
    preview = options
  }
  t.after(() => delete global.showSplitFile)
  editor.showSplitPatch(s, { dataset: { index: 0 }, closest: () => ({}) })
  assert.match(preview.move(preview.files[0], true), /4,096 paths/)
  assert.match(preview.move(preview.files[1], true), /replacement character/)
  assert.match(preview.move(preview.files[2], true), /too long/)
  assert.deepEqual([...d.paths], before)
  assert.equal(editor.snapshot(s), null)
  assert.equal(d.undoStructure, undefined)
})

test('split checks the message and both partitions, counting a rename as one file', () => {
  const s = selection()
  const d = s.editor
  d.operation = 'split'
  d.files = [
    { from: 'old\nname', path: 'new & <name>' },
    { from: '', path: 'keep' },
  ]
  const toggle = (index, checked) =>
    editor.input(s, { dataset: { pathIndex: String(index) }, checked })
  assert.throws(() => editor.request(s), /file/i)
  toggle(0, true)
  d.groupMessage = ' \t'
  assert.throws(() => editor.request(s), /message/i)
  d.groupMessage = 'First\n\nKeep <these> & these'
  assert.deepEqual(editor.request(s).paths, ['old\nname', 'new & <name>'])
  toggle(1, true)
  assert.throws(() => editor.request(s), /file/i)
  toggle(0, false)
  assert.deepEqual(editor.request(s).paths, ['keep'])
  const saved = editor.snapshot(s)
  s.editor = editor.restore(saved, s.data.rows)
  s.editor.files = d.files
  assert.deepEqual(editor.request(s).paths, ['keep'])
  assert.equal(editor.request(s).message, d.groupMessage)
})

test('split filters page each proposed commit and keep the complete literal path set', (t) => {
  const s = selection()
  const render = renderEditor(t, s)
  const d = s.editor
  d.operation = 'split'
  d.groupMessage = 'First'
  d.dirty = true
  d.files = Array.from({ length: 403 }, (_, i) => ({
    path: 'new-' + i,
    from: i === 402 ? 'old-name' : '',
    added: 1,
    deleted: 0,
  }))
  d.paths = new Set(
    d.files.filter((_, i) => i % 2 === 0).map(({ path }) => path),
  )
  d.paths.add('old-name')
  const original = structuredClone(editor.snapshot(s))
  const request = editor.request(s)
  const shown = () =>
    [...render().matchAll(/data-path-index="(\d+)"/g)].map((item) =>
      Number(item[1]),
    )
  const form = { querySelector: () => ({}) }
  const filter = (id, value) =>
    editor.input(s, { dataset: {}, id, value, form })
  filter('splitPart', 'first')
  assert.deepEqual(
    shown(),
    Array.from({ length: 200 }, (_, i) => 2 * i),
  )
  editor.command(s, 'splitPage', { form, dataset: { index: 400 } })
  assert.deepEqual(shown(), [400, 402])
  filter('splitFind', 'OLD-name')
  assert.deepEqual(shown(), [402])
  filter('splitPart', 'second')
  assert.deepEqual(shown(), [])
  filter('splitFind', '')
  assert.deepEqual(
    shown(),
    Array.from({ length: 200 }, (_, i) => 2 * i + 1),
  )
  editor.command(s, 'splitPage', { form, dataset: { index: 401 } })
  assert.deepEqual(shown(), [401])
  assert.deepEqual(editor.request(s), request)
  assert.deepEqual(editor.snapshot(s), original)

  // Moving the last visible file to the first commit reveals the previous page.
  editor.input(s, { dataset: { pathIndex: 401 }, checked: true })
  assert.equal(shown().length, 200)
  assert.equal(shown().at(-1), 399)
  assert.ok(editor.request(s).paths.includes('new-401'))
})

test('split undo restores the exact page action across filters and keeps later message edits', (t) => {
  const s = selection()
  const d = s.editor
  renderEditor(t, s)
  global.announce = () => {}
  global.toast = () => {}
  t.after(() => {
    delete global.announce
    delete global.toast
  })
  d.operation = 'split'
  d.groupMessage = 'Title'
  d.files = [
    { path: 'a' },
    { from: 'b', path: 'c' },
    { path: 'd' },
    { path: 'e' },
    { path: 'x'.repeat(4097) },
  ]
  const pick = (pathIndex, checked) =>
    editor.input(s, { dataset: { pathIndex }, checked })
  const boxes = [1, 2].map((pathIndex) => ({
    dataset: { pathIndex },
    checked: false,
  }))
  const form = {
    querySelectorAll: () => boxes,
    querySelector: (selector) =>
      selector.startsWith('#editProblem') ? null : {},
  }
  const act = (action) => editor.command(s, action, { form }, () => {})
  pick(0, true)
  act('includePaths')
  assert.deepEqual(editor.request(s).paths, ['a', 'b', 'c', 'd'])
  d.splitQuery = 'missing'
  d.splitPart = 'second'
  editor.input(s, { dataset: { field: 'groupMessage' }, value: 'New title' })
  act('undoStructure')
  assert.deepEqual(editor.request(s).paths, ['a'])
  assert.equal(editor.request(s).message, 'New title')
  assert.equal(d.splitQuery, 'missing')
  assert.equal(pick(4, true), false)
  act('redoStructure')
  assert.deepEqual(editor.request(s).paths, ['a', 'b', 'c', 'd'])
  act('undoStructure')
  pick(3, true)
  act('redoStructure')
  assert.deepEqual(editor.request(s).paths, ['a', 'e'])
  d.operation = 'edit'
  act('undoStructure')
  d.operation = 'split'
  assert.deepEqual(editor.request(s).paths, ['a', 'e'])
  const saved = editor.snapshot(s)
  s.editor = editor.restore(saved, s.data.rows)
  s.editor.files = d.files
  act('undoStructure')
  assert.deepEqual(editor.snapshot(s), saved)
})

test('reorder undo and redo cover position changes and resets with a bounded history', (t) => {
  const s = selection(4)
  const d = s.editor
  renderEditor(t, s)
  global.announce = () => {}
  t.after(() => delete global.announce)
  d.operation = 'reorder'
  const act = (action, index = 0) =>
    editor.command(s, action, { dataset: { index } }, () => {})
  const order = () => editor.request(s).edits.map(({ id }) => id)
  const initial = order()
  const [a, b, c, last] = initial
  editor.change(
    s,
    { id: 'edit-position', value: '3', dataset: { index: '0' } },
    () => {},
  )
  assert.deepEqual(order(), [b, c, last, a])
  act('moveUp', 1)
  act('resetOrder')
  assert.deepEqual(order(), initial)
  act('undoStructure')
  assert.deepEqual(order(), [c, b, last, a])
  act('undoStructure')
  assert.deepEqual(order(), [b, c, last, a])
  act('redoStructure')
  assert.deepEqual(order(), [c, b, last, a])
  act('moveDown')
  act('redoStructure')
  assert.deepEqual(order(), [b, c, last, a])
  const previous = []
  for (let i = 0; i < 25; i++) {
    previous.push(order())
    act('moveDown')
  }
  for (let i = 0; i < 20; i++) {
    act('undoStructure')
    assert.deepEqual(order(), previous.pop())
  }
  const earliest = order()
  act('undoStructure')
  assert.deepEqual(order(), earliest)
})

test('structural edits stop at 128 commits while larger metadata edits stay available', () => {
  const s = selection(129)
  const d = s.editor
  d.operation = 'squash'
  assert.throws(() => editor.request(s), /128/)
  d.operation = 'edit'
  d.common.mode = 'prefix'
  d.common.message = 'Update: '
  assert.equal(editor.request(s).edits.length, 129)
  const smaller = selection(128)
  smaller.editor.operation = 'fixup'
  assert.equal(editor.request(smaller).edits.length, 128)
})

test('switching operations keeps inactive messages and order out of requests', () => {
  const s = selection(3)
  const d = s.editor
  d.order.push(d.order.shift())
  d.groupMessage = 'Squash only'
  d.dirty = true
  d.operation = 'reorder'
  const saved = editor.snapshot(s)
  s.editor = editor.restore(saved, s.data.rows)
  assert.deepEqual(
    editor.request(s).edits,
    d.order.map(({ id }) => ({ id })),
  )
  assert.equal(editor.request(s).message, undefined)
  for (const operation of ['fixup', 'drop', 'squash']) {
    s.editor.operation = operation
    const request = editor.request(s)
    assert.equal(
      request.message,
      operation === 'squash' ? d.groupMessage : undefined,
    )
    assert.deepEqual(
      request.edits,
      d.rows.map(({ id }) => ({ id })),
    )
  }
})

test('structural hints identify known blockers in the original chain without changing the request', (t) => {
  const s = selection(3)
  const render = renderEditor(t, s)
  const d = s.editor
  const [newest, middle, oldest] = d.rows
  for (const [i, row] of d.rows.entries()) {
    row.parents = [d.rows[i + 1]?.id ?? 'a'.repeat(40)]
    row.tree = 'b'.repeat(40)
  }
  d.operation = 'reorder'
  d.order.reverse()
  const order = editor.request(s)
  assert.doesNotMatch(render(), /structure-issue/)
  middle.signature = 'SSH'
  assert.match(render(), /carries a signature/)
  assert.deepEqual(editor.request(s), order)
  middle.signature = ''
  middle.flags = ['mergetag']
  assert.match(render(), /merge tag/)
  middle.flags = []
  middle.parents.push('f'.repeat(40))
  assert.match(render(), /is a merge/)
  middle.parents.pop()
  newest.parents[0] = 'e'.repeat(40)
  assert.match(render(), /consecutive commits/)
  newest.parents[0] = middle.id
  d.operation = 'drop'
  assert.doesNotMatch(render(), /structure-issue/)
  oldest.parents = []
  assert.match(render(), /root commit/)
  oldest.flags = ['truncated']
  assert.doesNotMatch(render(), /structure-issue/)
  newest.tree = 'a'.repeat(40)
  assert.match(render(), /changes files/)
})

test('a complete squash preview becomes editable draft text and requires a new review', (t) => {
  const s = selection(2)
  const render = renderEditor(t, s)
  let retired = 0
  global.api = { endEditReview: () => retired++ }
  t.after(() => {
    delete global.api
  })
  const d = s.editor
  d.operation = 'squash'
  const [newest, oldest] = d.rows
  const preview = (newMessage) =>
    reviewOf(s, [
      { id: oldest.id, role: 'squash', newMessage, subject: 'Oldest' },
      { id: newest.id, role: 'squash', subject: 'Newest' },
    ])
  const edit = () => editor.command(s, 'editSquash', {}, () => {})
  const joined = '\nOldest & <first>\n\nOldest body\n\nNewest\n\nRefs: #1'
  s.review = preview(joined)
  assert.match(render(), /Edit combined message/)
  edit()
  assert.equal(s.review, null)
  assert.equal(retired, 1)
  assert.equal(editor.request(s).message, joined)
  const draft = require('../../desktop/drafts.cjs').decodeDraft({
    history: editor.snapshot(s),
  }).history
  assert.equal(editor.restore(draft, d.rows).groupMessage, joined)

  // The Rust preview's 128 KiB bound applies to UTF-8 bytes. The visible
  // truncation marker can never become part of a proposed commit message.
  const exact = '📝'.repeat(32768)
  d.groupMessage = ''
  const truncated = preview(exact + '\n… [Preview truncated at 128 KiB]')
  s.review = truncated
  assert.doesNotMatch(render(), /Edit combined message/)
  edit()
  assert.equal(d.groupMessage, '')
  assert.equal(s.review, truncated)
  assert.equal(retired, 1)
  s.review = preview(exact)
  edit()
  assert.equal(d.groupMessage, exact)
  assert.equal(s.review, null)
  d.groupMessage = 'My own complete text'
  s.review = preview(joined)
  edit()
  assert.equal(d.groupMessage, 'My own complete text')
  assert.equal(s.review, null)
})

test('preview search reaches hidden pages without changing the reviewed plan', () => {
  const s = selection(351)
  const rows = s.data.rows
  s.byId = new Map(rows.map((row) => [row.id, row]))
  s.review = Object.freeze({
    affected: 500,
    selected: 1,
    impacts: Object.freeze(
      rows.map(({ id }, i) =>
        Object.freeze({
          id,
          role: i === 0 ? 'edit' : 'descendant',
          signature: i % 10 === 0 ? 'renew' : '',
          oldMessage: i ? '' : 'Fix <brackets>',
          newMessage: i ? '' : 'Fix [brackets]',
          author: i === 0 ? 'Zoë <new@example.test>' : '',
          oldAuthor: i === 0 ? 'Zoë <old@example.test>' : '',
          subject: i === 307 ? 'Unique tail' : '',
        }),
      ),
    ),
  })
  let page = editor.impactPage(s)
  const ids = []
  assert.equal(page.previous, null)
  do {
    assert.ok(page.items.length <= 150)
    ids.push(...page.items.map((item) => item.id))
    if (page.next === null) break
    const offset = page.next
    page = editor.impactPage(s, { offset })
    assert.ok(page.previous < offset)
  } while (ids.length < rows.length)
  assert.deepEqual(
    ids,
    rows.map((row) => row.id),
  )
  assert.equal(page.next, null)
  const result = (query, kind) => editor.impactPage(s, { query, kind })
  assert.equal(result('UNIQUE tail').items[0].id, rows[307].id)
  assert.equal(result('unique', 'signatures').total, 0)
  assert.equal(result('unique', 'descendants').total, 1)
  assert.equal(result('old@example.test', 'people').total, 1)
  assert.equal(result('[brackets]', 'messages').total, 1)
  assert.equal(result('<brackets>').total, 1)
  assert.equal(result('', 'selected').total, 1)
  assert.equal(result('', 'signatures').total, 36)
  assert.equal(result(rows[301].id.toUpperCase()).total, 1)
  assert.equal(result('Original 350').total, 1)
  assert.equal(result('.*').total, 0)
  assert.equal(editor.snapshot(s), null)
  assert.equal(s.review.affected, 500)
})

test('selective review jumps across filtered pages and copies only matching original IDs', async (t) => {
  const s = selection(620)
  const render = renderEditor(t, s)
  const rows = s.data.rows
  s.editor.common.sign = 'sign'
  s.editor.dirty = true
  const request = editor.request(s)
  s.review = reviewOf(
    s,
    rows.map(({ id }, i) => ({
      id,
      role: 'edit',
      oldMessage: 'Original',
      newMessage: i % 2 ? 'Keep' : 'Changed',
      signature: i % 3 ? 'sign' : '',
    })),
    { affected: 1000 },
  )
  const plan = structuredClone(s.review)
  const results = {}
  let focused
  const copies = []
  global.copyWorkspaceText = async (text) => copies.push(text)
  t.after(() => delete global.copyWorkspaceText)
  global.document.querySelector = (selector) => {
    if (selector === '#impactResults') return results
    return {
      focus() {
        focused = selector
      },
      scrollIntoView() {},
    }
  }
  const filter = (id, value) =>
    editor.input(s, { id, value, checked: value, dataset: {} })
  const mark = (row) =>
    editor.input(s, { dataset: { viewImpact: row.id }, checked: true })
  const visible = () =>
    [...results.innerHTML.matchAll(/data-view-impact="([\da-f]+)"/g)].map(
      (m) => m[1],
    )
  const act = (name, index) => editor.command(s, name, { dataset: { index } })
  render()
  filter('impactSide', 'after')
  filter('impactFind', 'changed')
  filter('impactKind', 'signatures')
  const matches = rows.filter((row, i) => i % 2 === 0 && i % 3)
  assert.ok(matches.length > 150)
  mark(matches[149])
  await act('copyImpacts')
  assert.equal(copies[0], matches.map((row) => row.id).join('\n'))
  filter('impactHideViewed', true)
  assert.deepEqual(
    visible(),
    matches
      .filter((_, i) => i !== 149)
      .slice(0, 150)
      .map((row) => row.id),
  )
  await act('copyImpacts')
  assert.equal(
    copies[1],
    matches
      .filter((_, i) => i !== 149)
      .map((row) => row.id)
      .join('\n'),
  )
  filter('impactHideViewed', false)
  editor.jumpUnviewed(s, 148, 1)
  assert.equal(visible()[0], matches[150].id)
  assert.match(focused, /nth-child\(1\)/)
  editor.jumpUnviewed(s, 0, -1)
  assert.equal(visible()[148], matches[148].id)
  assert.match(focused, /nth-child\(149\)/)
  editor.jumpUnviewed(s, 0, -1)
  assert.equal(visible().at(-1), matches.at(-1).id)
  assert.match(
    focused,
    new RegExp('nth-child\\(' + (matches.length - 150) + '\\)'),
  )
  editor.jumpUnviewed(s, matches.length - 151, 1)
  assert.equal(visible()[0], matches[0].id)
  assert.match(focused, /nth-child\(1\)/)
  filter('impactFind', 'no such message')
  await act('copyImpacts')
  assert.equal(copies.length, 2)
  assert.deepEqual(editor.request(s), request)
  assert.deepEqual(s.review, plan)
})

test('oversized review ID lists offer page copying instead of a partial match list', async (t) => {
  const s = selection()
  const render = renderEditor(t, s)
  s.review = reviewOf(
    s,
    Array.from({ length: 33000 }, (_, i) => ({
      id: i.toString(16).padStart(64, '0'),
      role: 'descendant',
    })),
  )
  let copied
  global.copyWorkspaceText = (text) => {
    copied = text
  }
  t.after(() => delete global.copyWorkspaceText)
  assert.match(render(), /Copy page IDs/)
  editor.command(s, 'copyImpacts', {})
  assert.equal(
    copied,
    s.review.impacts
      .slice(0, 150)
      .map((row) => row.id)
      .join('\n'),
  )
  assert.equal(editor.impactPage(s).total, 33000)
})

test('hiding viewed commits can fill a page without scanning the rest of the review', () => {
  const rows = selection(1500).data.rows
  let reads = 0
  const impacts = rows.map(({ id }) => ({
    get id() {
      reads++
      return id
    },
  }))
  const viewed = new Set([rows[0].id, rows[150].id, rows[1499].id])
  const page = (offset) =>
    editor.impactPage(
      { review: { impacts } },
      { viewed, hideViewed: true, offset },
    )
  const first = page(0)
  assert.equal(first.total, 1497)
  assert.ok(reads < impacts.length / 2)
  assert.equal(first.items[0], impacts[1])
  assert.equal(first.items.at(-1), impacts[151])
  const second = page(first.next)
  assert.equal(second.total, first.total)
  assert.equal(second.items[0], impacts[152])
  assert.equal(second.previous, 0)
  const last = page(1350)
  assert.equal(last.items.length, 147)
  assert.equal(last.items.at(-1), impacts[1498])
  assert.equal(last.next, null)
})

test('review search can check only the before or after values of changed fields', () => {
  const s = selection(3)
  const [first, second, third] = s.data.rows
  s.byId = new Map(s.data.rows.map((row) => [row.id, row]))
  s.review = reviewOf(s, [
    {
      id: first.id,
      role: 'edit',
      oldMessage: 'wrong: old body',
      newMessage: 'correct: new body',
    },
    {
      id: second.id,
      role: 'edit',
      subject: 'wrong: unchanged subject',
      oldAuthor: 'A <wrong@example.test> · 1700000000 +0000',
      author: 'A <right@example.test> · 1700000000 +0000',
      oldCommitter: 'Shared <same@example.test>',
      committer: 'B <right@example.test>',
    },
    { id: third.id, role: 'descendant', subject: 'wrong: descendant' },
  ])
  const before = structuredClone(s.review)
  const matches = (query, side, kind) =>
    editor.impactPage(s, { query, side, kind }).items.map((item) => item.id)
  assert.deepEqual(matches('wrong'), [first.id, second.id, third.id])
  assert.deepEqual(matches('wrong', 'before'), [first.id, second.id])
  assert.deepEqual(matches('wrong', 'after'), [])
  assert.deepEqual(matches('NEW BODY', 'after', 'messages'), [first.id])
  assert.deepEqual(matches('new body', 'before'), [])
  assert.deepEqual(matches('right@', 'after', 'people'), [second.id])
  assert.deepEqual(matches('2023-11-14', 'after'), [second.id])
  assert.deepEqual(matches('2023-11-14'), [second.id])
  assert.deepEqual(matches('1700000000', 'before'), [second.id])
  assert.deepEqual(matches('shared', 'before'), [second.id])
  assert.deepEqual(matches('shared', 'after'), [])
  assert.deepEqual(matches(first.id, 'after'), [])
  assert.deepEqual(matches(first.id, 'all'), [first.id])
  assert.deepEqual(matches('', 'before'), [first.id, second.id, third.id])
  assert.deepEqual(s.review, before)
})

test('review progress follows only listed changes and leaves the entire reviewed plan intact', (t) => {
  const s = selection(151)
  const render = renderEditor(t, s)
  const rows = s.data.rows
  s.editor.dirty = true
  s.editor.common.sign = 'sign'
  const before = structuredClone(editor.snapshot(s))
  const original = editor.request(s)
  s.review = reviewOf(
    s,
    rows.map(({ id }, i) => ({
      id,
      role: 'selected',
      signature: i === 0 ? 'replace' : 'sign',
    })),
    { affected: 190, signatures: 151, replacements: 1 },
  )
  const results = {}
  const progress = {}
  const apply = {}
  const hide = { checked: true }
  const control = { focus() {}, scrollIntoView() {} }
  global.document.querySelector = (selector) =>
    ({
      '#impactResults': results,
      '#impactProgress': progress,
      '#impactFind': control,
      '#impactKind': control,
      '#impactHideViewed': hide,
      '#applyScope': apply,
    })[selector]
  const filter = (id, value) =>
    editor.input(s, { id, value, checked: value, dataset: {} })
  const mark = (row, checked = true) =>
    editor.input(s, { dataset: { viewImpact: row.id }, checked })
  const count = () => (results.innerHTML.match(/<article /g) || []).length
  assert.match(render(), /Viewed 0 of 151 listed/)
  filter('impactHideViewed', true)
  assert.equal(count(), 150)
  assert.equal(mark(rows[150]), false)
  assert.match(render(), /Viewed 0 of 151 listed/)
  editor.command(s, 'pageImpacts', { dataset: { index: 150 } })
  assert.equal(count(), 1)
  mark(rows[150])
  assert.equal(count(), 150)
  assert.equal(progress.textContent, 'Viewed 1 of 151 listed')
  assert.match(results.innerHTML, /Apply still covers all 190/)
  assert.match(apply.innerHTML, /Apply all edits/)
  mark(rows[0])
  filter('impactKind', 'replacements')
  assert.equal(count(), 0)
  // A warning always reveals all affected signatures, even if previously hidden.
  editor.command(s, 'filterImpacts', { dataset: { kind: 'replacements' } })
  assert.equal(count(), 1)
  assert.equal(hide.checked, false)
  assert.match(render(), /Viewed 2 of 151 listed/)
  mark(rows[0], false)
  assert.equal(progress.textContent, 'Viewed 1 of 151 listed')
  editor.command(s, 'clearImpacts', {})
  assert.match(apply.innerHTML, /Apply edits/)
  assert.deepEqual(editor.request(s), original)
  assert.deepEqual(editor.snapshot(s), before)
  s.review = { ...s.review }
  assert.match(render(), /Viewed 0 of 151 listed/)
})

test('review isolates signature replacements, removals and skipped commits with changed parents', (t) => {
  const s = selection(4)
  const render = renderEditor(t, s)
  const [skipped, replacement, removal, signed] = s.data.rows
  s.editor.common.sign = 'sign'
  s.editor.overrides.set(skipped.id, editor.create([skipped]).common)
  s.editor.overrides.set(removal.id, { ...s.editor.common, sign: 'remove' })
  s.editor.dirty = true
  s.review = reviewOf(
    s,
    [
      { id: replacement.id, role: 'selected', signature: 'replace' },
      { id: removal.id, role: 'selected', signature: 'remove' },
      { id: signed.id, role: 'selected', signature: 'sign' },
      { id: skipped.id, role: 'descendant', signature: 'renew' },
    ],
    {
      selected: 3,
      descendants: 1,
      signatures: 3,
      renewals: 1,
      replacements: 1,
      removals: 1,
    },
  )
  const before = structuredClone(editor.request(s))
  const html = render()
  assert.match(html, /Show replacements/)
  assert.match(html, /Show removals/)
  assert.match(html, /Skipped · parent changed/)
  const results = {}
  const apply = {}
  const kind = { focus() {}, scrollIntoView() {} }
  const search = {}
  global.document.querySelector = (selector) =>
    ({
      '#impactResults': results,
      '#impactFind': search,
      '#impactKind': kind,
      '#applyScope': apply,
    })[selector]
  for (const [filter, row] of [
    ['replacements', replacement],
    ['removals', removal],
  ]) {
    editor.input(s, { id: 'impactFind', dataset: {}, value: 'No match' })
    editor.command(s, 'filterImpacts', { dataset: { kind: filter } })
    assert.equal(kind.value, filter)
    assert.equal(search.value, '')
    assert.equal(results.innerHTML.match(/<article /g).length, 1)
    assert.ok(results.innerHTML.includes(row.id))
    assert.match(results.innerHTML, /Apply still covers all 4/)
    assert.match(apply.innerHTML, /Apply all edits/)
  }
  assert.deepEqual(
    editor.impactPage(s, { kind: 'skipped' }).items.map(({ id }) => id),
    [skipped.id],
  )
  assert.deepEqual(editor.request(s), before)
  s.review = { ...s.review, impacts: s.review.impacts.slice(1) }
  const clipped = render()
  assert.match(clipped, /replaces 1 signature/)
  assert.match(clipped, /list is truncated/)
  assert.doesNotMatch(clipped, /Show replacements/)
})

test('split review pages both partitions independently without changing the draft', (t) => {
  const stubs = {
    model: {},
    icon: () => '',
    shortBranch: (name) => name,
    histButton: (_, name) => name,
    histIcon: (action, label, _, extra) =>
      `<button data-h="${action}" ${extra}>${label}</button>`,
    document: { querySelector: () => null },
  }
  Object.assign(global, stubs)
  t.after(() => {
    for (const key in stubs) delete global[key]
  })
  const s = selection()
  const d = s.editor
  d.operation = 'split'
  d.groupMessage = 'First'
  d.dirty = true
  d.files = []
  for (let i = 0; i < 14000; i++) {
    if (i <= 150) {
      const path = 'first-' + i
      const from = i === 150 ? 'old-name' : ''
      d.files.push({ path, from })
      d.paths.add(path)
      if (from) d.paths.add(from)
    }
    d.files.push({ path: 'rest-' + i })
  }
  s.review = Object.freeze({
    operation: 'split',
    branch: s.data.branch,
    tip: s.data.head,
    selected: 1,
    affected: 1,
    descendants: 0,
    written: 2,
    signatures: 0,
    renewals: 0,
    replacements: 0,
    removals: 0,
    impacts: [],
  })
  const saved = structuredClone(editor.snapshot(s))
  const request = editor.request(s)
  const groups = () =>
    editor.view(s).match(/<details class="review-files"[\s\S]*?<\/details>/g)
  const names = (html) =>
    [...html.matchAll(/<bdi>([^<]+)<\/bdi>/g)].map((m) => m[1])
  const turn = (part, html, direction) => {
    const control = html.match(
      new RegExp('<button [^>]*>' + direction + ' files[^<]*</button>'),
    )
    assert.ok(control && !control[0].includes('disabled'))
    const list = { dataset: { part } }
    editor.command(s, 'pageReviewFiles', {
      dataset: { index: control[0].match(/data-index="(\d+)"/)[1] },
      closest: () => list,
    })
    return list.innerHTML
  }
  const [first, rest] = groups()
  assert.equal(names(first).length, 150)
  assert.equal(names(rest).length, 150)
  assert.match(first, /Files in first commit · 151/)
  assert.match(rest, /Files keeping the original message · 14000/)
  assert.match(first, /<button [^>]*disabled[^>]*>Previous files/)
  const last = turn('0', first, 'Next')
  assert.deepEqual(names(last), [escape('old-name → first-150')])
  assert.match(last, /<button [^>]*disabled[^>]*>Next files/)
  const next = turn('1', rest, 'Next')
  assert.equal(names(next)[0], 'rest-150')
  assert.deepEqual(groups().map(names), [names(last), names(next)])
  assert.deepEqual(names(turn('0', last, 'Previous')), names(first))
  assert.deepEqual(names(groups()[1]), names(next))
  const visited = names(rest)
  let page = next
  for (let offset = 150; offset < 14000; offset += 150) {
    if (offset > 150) page = turn('1', page, 'Next')
    visited.push(...names(page))
  }
  assert.deepEqual(
    visited,
    Array.from({ length: 14000 }, (_, i) => 'rest-' + i),
  )
  assert.match(page, /13951–14000 of 14000/)
  assert.match(page, /<button [^>]*disabled[^>]*>Next files/)
  assert.deepEqual(editor.snapshot(s), saved)
  assert.deepEqual(editor.request(s), request)

  // A fresh preview starts at the first page and drops redundant navigation.
  d.files = d.files.slice(0, 300)
  d.paths = new Set(
    d.files
      .filter((file) => file.path.startsWith('first-'))
      .map((file) => file.path),
  )
  s.review = { ...s.review }
  const exact = groups()
  assert.deepEqual(
    exact.map((group) => names(group).length),
    [150, 150],
  )
  assert.ok(exact.every((group) => !group.includes('pageReviewFiles')))
})

test('split refuses all of a bulk action that exceeds 4,096 paths, including renames', (t) => {
  const s = selection()
  const d = s.editor
  d.operation = 'split'
  d.files = [{ path: 'one' }, { from: 'before', path: 'after' }]
  d.paths = new Set(Array.from({ length: 4094 }, (_, i) => 'src/' + i))
  let notice
  t.after(() => {
    delete global.toast
  })
  global.toast = (value) => {
    notice = value
  }
  const boxes = d.files.map((_, i) => ({
    dataset: { pathIndex: String(i) },
    checked: false,
  }))
  const form = { querySelectorAll: () => boxes }
  editor.command(s, 'includePaths', { form })
  assert.match(notice, /4,096/)
  assert.equal(d.paths.size, 4094)
  assert.equal(d.paths.has('one'), false)
  assert.equal(d.dirty, false)
  assert.ok(boxes.every((box) => !box.checked))
  assert.equal(editor.input(s, { ...boxes[1], checked: true }), true)
  assert.equal(d.paths.size, 4096)
  const snapshot = editor.snapshot(s)
  assert.equal(
    snapshot.paths.includes('before') && snapshot.paths.includes('after'),
    true,
  )
  const extra = { ...boxes[0], checked: true }
  assert.equal(editor.input(s, extra), false)
  assert.equal(extra.checked, false)
  assert.deepEqual(editor.snapshot(s), snapshot)
})

test('the review shortcut is limited to the draft form and does not repeat', (t) => {
  t.after(() => {
    delete global.mac
  })
  for (const mac of [true, false]) {
    global.mac = mac
    let submits = 0
    const preview = { disabled: false }
    const form = {
      querySelector: () => preview,
      requestSubmit: (value) => {
        assert.equal(value, preview)
        submits++
      },
    }
    const enter = {
      target: { closest: () => form },
      key: 'Enter',
      ctrlKey: !mac,
      metaKey: mac,
    }
    assert.equal(editor.key(enter), true)
    assert.equal(editor.key({ ...enter, repeat: true }), true)
    assert.equal(editor.key({ ...enter, shiftKey: true }), false)
    assert.equal(
      editor.key({ ...enter, target: { closest: () => null } }),
      false,
    )
    preview.disabled = true
    assert.equal(editor.key(enter), true)
    assert.equal(submits, 1)
  }
})

test('revisiting a selected commit uses complete text and fresh group values until overridden', async (t) => {
  const s = selection(2)
  const d = s.editor
  const id = d.rows[0].id
  let reads = 0
  t.after(() => {
    delete global.api
    delete global.run
    delete global.document
  })
  global.document = { querySelector: () => null }
  global.run = (_, work) => work()
  global.api = {
    detail: async (value) => {
      reads++
      assert.equal(value, id)
      return { ...d.rows[0], message: 'Subject\n\nFull body\n' }
    },
  }
  const choose = (field, value) =>
    editor.change(s, { dataset: { field }, value }, () => {})
  await choose('scope', id)
  assert.equal(editor.snapshot(s), null)
  await choose('scope', 'all')
  await choose('mode', 'prefix')
  editor.input(s, { dataset: { field: 'message' }, value: 'Batch: ' })
  await choose('scope', id)
  assert.equal(d.inspected.message, 'Batch: ')
  await choose('mode', 'reword')
  assert.equal(d.overrides.get(id).message, 'Subject\n\nFull body')
  editor.input(s, { dataset: { field: 'message' }, value: 'Personal' })
  await choose('scope', 'all')
  await choose('scope', id)
  assert.equal(reads, 1)
  assert.deepEqual(editor.request(s).edits, [
    { id, mode: 'reword', message: 'Personal' },
    { id: d.rows[1].id, mode: 'prefix', message: 'Batch: ' },
  ])
})

function subjectEditor(t, count = 4) {
  const state = selection(count)
  const render = renderEditor(t, state)
  const { rows } = state.editor
  const details = new Map()
  for (const [i, row] of rows.entries()) {
    row.message = 'Clipped graph subject ' + i
    details.set(row.id, { ...row, message: 'Subject ' + i + '\n\nBody\n' })
  }
  const reads = []
  global.api = {
    detail: async (id) => {
      reads.push(id)
      return details.get(id)
    },
  }
  global.run = (_, work) => work()
  t.after(() => {
    delete global.run
    delete global.api
  })
  return {
    state,
    render,
    reads,
    details,
    rows,
    command: (action, index) =>
      editor.command(
        state,
        action,
        { dataset: { index: String(index) } },
        () => {},
      ),
    input: (index, value) =>
      editor.input(state, { dataset: { subjectIndex: String(index) }, value }),
  }
}

test('editing subjects preserves complete messages, group values and existing individual edits', async (t) => {
  const { state, render, details, rows, command, input } = subjectEditor(t)
  const d = state.editor
  d.common.trailer = 'Refs: #20'
  const [first, second, third, fourth] = rows
  const body =
    '\r\n\r\n  Déjà vu 📝\r\n\r\nSigned-off-by: A <a@example.test>\r\n\r\n'
  details.get(first.id).message = 'One' + body
  const override = {
    ...editor.create([details.get(second.id)]).common,
    message: 'Custom\n\nRetain body edits',
    textByMode: { prefix: 'Dormant' },
    changeAuthor: true,
    author: 'Other',
    sign: 'renew',
  }
  d.overrides.set(second.id, override)
  const before = structuredClone(editor.request(state))
  await command('editSubjects')
  assert.match(render(), /data-subject-index="0"/)
  assert.doesNotMatch(render(), /Clipped graph subject|Signed-off-by/)
  assert.equal(input(0, 'One'), false)
  assert.equal(editor.snapshot(state), null)
  assert.equal(input(0, 'Updated'), true)
  assert.equal(input(1, 'Individual'), true)
  assert.deepEqual(editor.request(state).edits, [
    {
      id: first.id,
      mode: 'reword',
      message: 'Updated' + body,
      trailer: 'Refs: #20',
    },
    {
      id: second.id,
      mode: 'reword',
      message: 'Individual\n\nRetain body edits',
      author: 'Other',
      email: second.email,
      sign: 'renew',
    },
    { id: third.id, trailer: 'Refs: #20' },
    { id: fourth.id, trailer: 'Refs: #20' },
  ])
  const saved = require('../../desktop/drafts.cjs').decodeDraft({
    history: editor.snapshot(state),
  }).history
  const restored = { ...state, editor: editor.restore(saved, rows) }
  assert.deepEqual(editor.request(restored), editor.request(state))
  const matches = (editorState, query) =>
    editor.scopePage(editorState, query).indices
  assert.deepEqual(matches(restored.editor, 'updated'), [0])
  assert.deepEqual(matches(restored.editor, 'Clipped graph subject 0'), [0])
  assert.deepEqual(matches(restored.editor, 'INDIVIDUAL'), [1])
  assert.deepEqual(matches(restored.editor, 'Retain body edits'), [])
  assert.deepEqual(matches(restored.editor, 'Dormant'), [])
  assert.equal(
    restored.editor.overrides.get(second.id).textByMode.prefix,
    'Dormant',
  )
  assert.equal(saved.scope, 'all')
  assert.equal(input(0, 'One'), true)
  await command('resetSubject', 1)
  assert.deepEqual(editor.request(state), before)
  assert.deepEqual([...d.overrides], [[second.id, override]])
  await command('doneSubjects')
  assert.doesNotMatch(render(), /data-subject-index/)
  assert.deepEqual(matches(d, 'updated'), [])
  assert.deepEqual(matches(d, 'Custom'), [1])
  assert.equal(input(2, 'Late input'), false)
  assert.deepEqual(editor.request(state), before)
})

test('subject pages read only their bounded range and leave the old page intact on failure', async (t) => {
  const { state, render, rows, reads, command, input } = subjectEditor(t, 10000)
  await command('editSubjects')
  assert.deepEqual(
    reads,
    rows.slice(0, 8).map((row) => row.id),
  )
  assert.equal(input(0, 'First'), true)
  const saved = structuredClone(editor.snapshot(state))
  const detail = global.api.detail
  global.api.detail = async (id) => (id === rows[10].id ? rows[2] : detail(id))
  await assert.rejects(command('pageSubjects', 8), /unexpected commit/i)
  assert.match(render(), /data-subject-index="0"/)
  assert.deepEqual(editor.snapshot(state), saved)
  global.api.detail = detail
  await command('pageSubjects', 8)
  assert.match(render(), /data-subject-index="15"/)
  assert.equal(input(0, 'Late input'), false)
  assert.equal(input(16, 'Wrong page'), false)
  assert.equal(input(8, 'Ninth'), true)
  await command('pageSubjects', 16)
  await command('pageSubjects', 24)
  assert.ok(state.editor.details.size <= 16)
  await command('doneSubjects')
  assert.deepEqual(editor.request(state).edits, [
    { id: rows[0].id, mode: 'reword', message: 'First\n\nBody\n' },
    { id: rows[8].id, mode: 'reword', message: 'Ninth\n\nBody\n' },
  ])
})

test('subject edits cannot replace unsafe messages, other modes or skipped commits', async (t) => {
  const { state, render, details, rows, command, input } = subjectEditor(t, 8)
  const d = state.editor
  for (const [i, flag] of [
    'legacy',
    'truncated',
    'lossy',
    'malformed',
  ].entries())
    details.get(rows[i].id).flags = [flag]
  details.get(rows[4].id).message = 'Body\n\nNo final newline'
  details.get(rows[5].id).message = 'Embedded\rcarriage return\n'
  d.overrides.set(rows[6].id, { ...d.common, mode: 'prefix', message: 'WIP ' })
  d.overrides.set(rows[7].id, {
    ...d.common,
    textByMode: { reword: 'Dormant' },
  })
  const before = structuredClone(editor.request(state))
  await command('editSubjects')
  assert.doesNotMatch(render(), /data-subject-index=/)
  for (const i of rows.keys()) assert.equal(input(i, 'Anything'), false)
  assert.equal(editor.snapshot(state), null)
  assert.deepEqual(editor.request(state), before)
  await command('doneSubjects')
  d.common.mode = 'append'
  d.common.message = 'Append something'
  await command('editSubjects')
  assert.doesNotMatch(render(), /data-subject-index=/)
})

test('a filtered page can edit shown subjects without disturbing hidden selections or the search', async (t) => {
  const { state, rows, reads, render, command, input } = subjectEditor(t, 100)
  const d = state.editor
  const query = { query: 'subject 9', kind: 'group', offset: 8 }
  d.scopeSearch = { ...query }
  await command('editShownSubjects')
  assert.deepEqual(
    reads,
    rows.slice(97).map((row) => row.id),
  )
  assert.doesNotMatch(render(), /data-h="pageSubjects"/)
  assert.equal(input(90, 'Hidden'), false)
  assert.equal(input(97, 'Included'), true)
  assert.equal(input(98, 'Also included'), true)
  assert.deepEqual(
    editor.request(state).edits.map((entry) => entry.id),
    [rows[97].id, rows[98].id],
  )
  await command('doneSubjects')
  assert.deepEqual(d.scopeSearch, query)
  assert.match(render(), /data-index="99"/)
  assert.doesNotMatch(render(), /data-index="97"/)
})

test('subject validation returns to the right form without losing draft text', async (t) => {
  const { state, rows, command, input, render } = subjectEditor(t)
  const d = state.editor
  d.common.changeAuthor = true
  d.common.author = 'A'
  d.common.email = 'incomplete'
  await command('editSubjects')
  assert.equal(
    editor.prepare(state, () => {}),
    undefined,
  )
  await Promise.resolve()
  assert.match(render(), /id="edit-email"/)
  assert.equal(d.scope, 'all')
  d.common.email = 'a@example.test'
  await command('editSubjects')
  const huge = '📝'.repeat(262144)
  assert.equal(input(1, huge), true)
  assert.equal(
    editor.prepare(state, () => {}),
    undefined,
  )
  await Promise.resolve()
  assert.equal(d.scope, rows[1].id)
  assert.equal(d.overrides.get(d.scope).message, huge + '\n\nBody\n')
  editor.input(state, { dataset: { field: 'message' }, value: 'Corrected' })
  assert.equal(editor.request(state).edits[1].message, 'Corrected')
})

test('Enter at either end of an editable subject page moves once and never submits', () => {
  const actions = []
  const form = {
    querySelectorAll: (selector) =>
      selector.includes('subject-index')
        ? [target]
        : [
            { click: () => actions.push('previous') },
            { click: () => actions.push('next') },
          ],
  }
  const target = { form, dataset: { subjectIndex: '42' } }
  const enter = { key: 'Enter', target }
  assert.equal(editor.key(enter), true)
  assert.equal(editor.key({ ...enter, repeat: true }), true)
  assert.equal(editor.key({ ...enter, shiftKey: true }), true)
  assert.equal(editor.key({ ...enter, isComposing: true }), false)
  assert.deepEqual(actions, ['next', 'previous'])
})

test('a signing draft can inspect its original message without requesting a reword', (t) => {
  t.after(() => {
    delete global.document
  })
  global.document = { querySelector: () => null }
  const s = selection()
  s.editor = editor.create(s.data.rows, true)
  editor.change(s, { dataset: { field: 'mode' }, value: 'reword' }, () => {})
  assert.equal(s.editor.common.message, '\nOriginal 0\n\nBody')
  assert.deepEqual(editor.request(s).edits, [{ id: s.data.head, sign: 'sign' }])
})

test('invalid group and individual edits identify the exact scope and field without changing the draft', () => {
  const s = selection(250)
  const d = s.editor
  const id = d.rows[243].id
  d.dirty = true
  d.common.mode = 'prefix'
  d.common.message = 'Shared '
  for (const [patch, field] of [
    [{ mode: 'prefix', message: '' }, 'message'],
    [{ mode: 'append', message: '  ' }, 'message'],
    [{ mode: 'replace', find: '' }, 'find'],
    [{ trailer: 'Missing separator' }, 'trailer'],
    [{ changeAuthor: true, author: ' ' }, 'author'],
    [{ changeAuthor: true, author: 'Anne', email: 'a' }, 'email'],
    [{ changeCommitter: true, committer: ' C' }, 'committer'],
    [
      { changeCommitter: true, committer: 'C', committerEmail: '' },
      'committerEmail',
    ],
    [{ dateMode: 'shift', shift: '0' }, 'shift'],
    [{ dateMode: 'author', authorTime: '' }, 'authorTime'],
    [{ dateMode: 'committer', commitZone: '+1401' }, 'commitZone'],
  ]) {
    d.overrides.set(id, { ...d.common, ...patch })
    const saved = structuredClone(editor.snapshot(s))
    assert.throws(() => editor.request(s), { scope: id, field })
    assert.deepEqual(editor.snapshot(s), saved)
  }
  d.common.mode = 'replace'
  d.common.message = ''
  assert.throws(() => editor.request(s), { scope: 'all', field: 'find' })
  d.common.find = 'remove me'
  d.overrides.clear()
  assert.deepEqual(editor.request(s).edits[243], {
    id,
    mode: 'replace',
    find: 'remove me',
    message: '',
  })
})

test('skipping group edits survives recovery and reset restores the latest group values', async (t) => {
  const s = selection(3)
  const d = s.editor
  const row = d.rows[1]
  d.common.mode = 'prefix'
  d.common.message = 'Shared '
  d.common.sign = 'renew'
  d.details.set(row.id, row)
  global.document = { querySelector: () => null }
  t.after(() => delete global.document)
  const act = (action) => editor.command(s, action, {}, () => {})
  await editor.change(
    s,
    { dataset: { field: 'scope' }, value: row.id },
    () => {},
  )
  await act('skipGroup')
  assert.equal(d.scope, row.id)
  assert.deepEqual(
    editor.request(s).edits.map(({ id }) => id),
    [d.rows[0].id, d.rows[2].id],
  )
  const saved = require('../../desktop/drafts.cjs').decodeDraft({
    history: editor.snapshot(s),
  }).history
  assert.equal(saved.scope, row.id)
  s.editor = editor.restore(saved, s.data.rows)
  assert.deepEqual(
    editor.request(s).edits.map(({ id }) => id),
    [d.rows[0].id, d.rows[2].id],
  )
  s.editor.common.message = 'Updated '
  await act('removeOverride')
  assert.equal(editor.request(s).edits.length, 3)
  assert.deepEqual(editor.request(s).edits[1], {
    id: row.id,
    mode: 'prefix',
    message: 'Updated ',
    sign: 'renew',
  })
  await act('skipGroup')
  assert.equal(s.editor.overrides.size, 0)
})

test('managing a batch can skip and rejoin without reading or overwriting individual drafts', (t) => {
  const s = selection(240)
  const d = s.editor
  Object.assign(d.common, { mode: 'prefix', message: 'First ', sign: 'sign' })
  const first = d.rows[0]
  const custom = d.rows[100]
  const dormant = d.rows[110]
  const last = d.rows.at(-1)
  last.message = 'Last commit'
  d.overrides.set(custom.id, { ...d.common, message: 'Custom ' })
  d.overrides.set(dormant.id, {
    ...editor.create([dormant]).common,
    textByMode: { append: 'Keep this unused paragraph' },
  })
  const notices = []
  global.announce = (value) => notices.push(value)
  global.document = { querySelector: () => null }
  t.after(() => {
    delete global.announce
    delete global.document
  })
  const change = (index) =>
    editor.command(s, 'toggleSkip', { dataset: { index } }, () => {})
  const group = (kind, query = '') => editor.scopePage(s.editor, query, 0, kind)
  assert.deepEqual(group('overrides').indices, [100])
  assert.deepEqual(group('skipped').indices, [110])
  assert.equal(group('group').total, 238)
  assert.deepEqual(group('group', '#101').indices, [])
  change(239)
  change(0)
  assert.equal(d.scope, 'all')
  assert.equal(notices.length, 2)
  assert.deepEqual(group('skipped').indices, [0, 110, 239])
  assert.deepEqual(group('skipped', 'LAST').indices, [239])
  assert.deepEqual(group('group', 'LAST').indices, [])
  assert.equal(group('group').total, 236)
  const draft = require('../../desktop/drafts.cjs').decodeDraft({
    history: editor.snapshot(s),
  }).history
  s.editor = editor.restore(draft, s.data.rows)
  Object.assign(s.editor.common, { message: 'Latest ', sign: 'keep' })
  const request = () => editor.request(s).edits
  assert.equal(request().length, 237)
  assert.ok(!request().some(({ id }) => id === first.id || id === last.id))
  const saved = structuredClone(editor.snapshot(s))
  for (const index of [100, 110, -1, 240]) change(index)
  assert.deepEqual(editor.snapshot(s), saved)
  assert.equal(notices.length, 2)
  change(239)
  assert.deepEqual(request().at(-1), {
    id: last.id,
    mode: 'prefix',
    message: 'Latest ',
  })
  assert.deepEqual(
    request().find(({ id }) => id === custom.id),
    {
      id: custom.id,
      mode: 'prefix',
      message: 'Custom ',
      sign: 'sign',
    },
  )
  assert.equal(
    s.editor.overrides.get(dormant.id).textByMode.append,
    'Keep this unused paragraph',
  )
  s.editor.operation = 'fixup'
  change(0)
  assert.ok(s.editor.overrides.has(first.id))
})

test('rejoining the inspected commit restores current group settings and complete text', async (t) => {
  const s = selection(2)
  const d = s.editor
  const row = d.rows[1]
  row.message = 'Subject'
  d.details.set(row.id, { ...row, message: 'Subject\n\nBody\n' })
  global.announce = () => {}
  global.document = { querySelector: () => null }
  t.after(() => {
    delete global.announce
    delete global.document
  })
  d.common.sign = 'renew'
  await editor.change(
    s,
    { dataset: { field: 'scope' }, value: row.id },
    () => {},
  )
  const toggle = () =>
    editor.command(s, 'toggleSkip', { dataset: { index: 1 } }, () => {})
  toggle()
  assert.equal(d.scope, row.id)
  assert.equal(editor.request(s).edits.length, 1)
  toggle()
  assert.equal(d.scope, row.id)
  assert.equal(d.inspected.message, 'Subject\n\nBody')
  assert.equal(d.inspected.sign, 'renew')
  assert.deepEqual(editor.request(s).edits[1], { id: row.id, sign: 'renew' })
})

test('a fully skipped batch explains why group changes have no recipients', (t) => {
  const s = selection(2)
  const render = renderEditor(t, s)
  global.announce = () => {}
  t.after(() => delete global.announce)
  s.editor.common.sign = 'renew'
  const toggle = (index) =>
    editor.command(s, 'toggleSkip', { dataset: { index } }, () => {})
  toggle(0)
  toggle(1)
  assert.match(render(), /No commits use these group settings/)
  assert.throws(() => editor.request(s), /Every commit skips/)
  toggle(1)
  assert.doesNotMatch(render(), /No commits use these group settings/)
  assert.deepEqual(editor.request(s).edits, [
    { id: s.data.rows[1].id, sign: 'renew' },
  ])
})

test('group search distinguishes matching authors and committers unless both identities are identical', (t) => {
  const s = selection(2)
  const render = renderEditor(t, s)
  const [distinct, same] = s.editor.rows
  distinct.author = 'Ada'
  distinct.committer = 'Grace'
  same.author = same.committer = 'Jules'
  same.committerEmail = same.email
  s.editor.scopeSearch = { query: '@example.test', kind: 'all', offset: 0 }
  const results = render()
  assert.match(results, /Author · Ada/)
  assert.match(results, /Committer · Grace/)
  assert.match(results, /Both · Jules/)
  assert.doesNotMatch(results, /Both · Ada/)
  s.editor.scopeSearch.query = 'grace'
  assert.match(render(), /Committer · Grace/)
  assert.doesNotMatch(render(), /Author · Ada|Both · Jules/)
})

test('group actions affect only the displayed matches and protect personal and dormant edits', (t) => {
  const s = selection(40)
  const render = renderEditor(t, s)
  const d = s.editor
  const notices = []
  global.announce = (text) => notices.push(text)
  t.after(() => delete global.announce)
  const command = (action) => editor.command(s, action, {}, () => {})
  const group = (kind) => editor.scopePage(d, 'ana@example.', 0, kind)
  d.common.sign = 'sign'
  for (const [i, row] of d.rows.entries()) {
    if (i % 4 === 1) row.email = 'Ana@example.test'
    if (i % 4 === 3) row.committerEmail = 'ana@example.test'
  }
  const custom = d.rows[21]
  const dormant = d.rows[23]
  d.overrides.set(custom.id, {
    ...d.common,
    message: 'Custom ',
    mode: 'prefix',
  })
  d.overrides.set(dormant.id, {
    ...editor.create([dormant]).common,
    textByMode: { append: 'Dormant paragraph' },
  })
  const before = structuredClone(editor.request(s))
  d.scopeSearch = { query: 'ana@example.', kind: 'all', offset: 8 }
  assert.equal(group('all').total, 20)
  assert.match(render(), /Skip shown \(6\)/)
  command('skipShown')
  assert.equal(d.dirty, true)
  assert.deepEqual(group('skipped').indices, [17, 19, 23, 25, 27, 29, 31])
  assert.deepEqual(group('overrides').indices, [21])
  assert.equal(editor.request(s).edits.length, 33)
  assert.match(render(), /Rejoin shown \(6\)/)
  command('rejoinShown')
  assert.deepEqual(editor.request(s), before)
  assert.equal(
    d.overrides.get(dormant.id).textByMode.append,
    'Dormant paragraph',
  )
  assert.equal(notices.length, 2)
  d.scopeSearch = { query: 'ana@example.', kind: 'group', offset: 0 }
  command('skipShown')
  assert.deepEqual(group('skipped').indices, [1, 3, 5, 7, 9, 11, 13, 15])
  assert.equal(group('skipped').total, 9)
  assert.equal(group('group').total, 10)
  assert.equal(d.scope, 'all')
  const skipped = structuredClone(editor.snapshot(s))
  d.scopeSearch = null
  command('skipShown')
  command('rejoinShown')
  assert.deepEqual(editor.snapshot(s), skipped)
})

test('undoing a reset restores unused fields only in the same unreviewed editor', (t) => {
  const s = selection(3)
  const render = renderEditor(t, s)
  const d = s.editor
  const row = d.rows[0]
  d.common.sign = 'sign'
  d.scope = row.id
  d.details.set(row.id, row)
  d.overrides.set(row.id, {
    ...editor.create([row]).common,
    textByMode: { append: 'Private' },
  })
  const command = (action) => editor.command(s, action, {}, () => {})
  const original = structuredClone(editor.request(s))
  command('removeOverride')
  assert.equal(editor.request(s).edits.length, 3)
  assert.match(render(), /Undo reset/)
  const reset = editor.snapshot(s)
  assert.ok(!JSON.stringify(reset).includes('Private'))
  command('undoReset')
  assert.deepEqual(editor.request(s), original)
  assert.equal(d.overrides.get(row.id).textByMode.append, 'Private')
  assert.doesNotMatch(render(), /Undo reset/)
  d.scope = row.id
  command('removeOverride')
  s.review = reviewOf(s, [])
  command('undoReset')
  assert.deepEqual(editor.snapshot(s), reset)
  s.review = null
  s.editor = editor.restore(reset, s.data.rows)
  command('undoReset')
  assert.deepEqual(editor.snapshot(s), reset)
})

test('validation loads an uncached invalid override and focuses its field before retrying', async (t) => {
  const s = selection(500)
  const d = s.editor
  const row = d.rows[450]
  d.common.mode = 'prefix'
  d.common.message = 'Batch '
  const bad = { ...d.common, mode: 'replace', find: '' }
  d.overrides.set(row.id, bad)
  const reads = []
  const notice = {
    textContent: '',
    closest: (selector) => (selector === 'form' ? form : null),
  }
  const marked = {}
  const form = {
    querySelector(selector) {
      if (selector === '#editProblem:not(:empty)' && notice.textContent)
        return notice
      if (selector === '[aria-invalid="true"]' && marked['aria-invalid'])
        return field
      return null
    },
  }
  let focus
  const field = {
    form,
    dataset: { field: 'find' },
    value: '',
    focus() {
      focus = 'find'
    },
    scrollIntoView() {},
    setAttribute(name, value) {
      marked[name] = value
    },
    removeAttribute(name) {
      delete marked[name]
    },
  }
  global.api = {
    detail: async (id) => {
      reads.push(id)
      return row
    },
  }
  global.run = (_, work) => work()
  global.document = {
    querySelector: (selector) => {
      if (selector === '#editProblem') return notice
      if (selector === '#edit-find') return field
      return null
    },
  }
  t.after(() => {
    delete global.api
    delete global.run
    delete global.document
  })
  assert.equal(
    editor.prepare(s, () => {}),
    undefined,
  )
  await new Promise(setImmediate)
  assert.deepEqual(reads, [row.id])
  assert.equal(d.scope, row.id)
  assert.equal(focus, 'find')
  assert.equal(marked['aria-invalid'], 'true')
  assert.equal(marked['aria-errormessage'], 'editProblem')
  assert.match(notice.textContent, /text to find/)
  assert.equal(d.overrides.get(row.id), bad)
  field.value = 'before'
  assert.equal(editor.input(s, field), true)
  assert.equal(notice.textContent, '')
  assert.deepEqual(marked, {})
  assert.equal(editor.prepare(s, () => {}).edits[450].find, 'before')
  assert.deepEqual(reads, [row.id])
})

test('context search keeps custom bindings and graph search outside the active editor', (t) => {
  t.after(() => {
    delete global.mac
    delete global.shortcutOwner
  })
  for (const mac of [true, false]) {
    global.mac = mac
    let bound = false
    global.shortcutOwner = (key) => key === 'F' && bound
    const actions = []
    const search = {
      focus: () => actions.push('focus'),
      select: () => actions.push('select'),
    }
    const target = { closest: () => ({ querySelector: () => search }) }
    const key = { target, key: 'f', ctrlKey: !mac, metaKey: mac }
    assert.equal(editor.key(key), true)
    assert.equal(editor.key({ ...key, target: { closest: () => null } }), false)
    assert.equal(editor.key({ ...key, shiftKey: true }), false)
    assert.equal(editor.key({ ...key, isComposing: true }), false)
    bound = true
    assert.equal(editor.key(key), false)
    assert.deepEqual(actions, ['focus', 'select'])
  }
})

test('preview corrections can reach only a selected commit and preserve the review on failed reads', async (t) => {
  const s = selection(200)
  const d = s.editor
  d.dirty = true
  d.common.mode = 'prefix'
  d.common.message = 'Shared '
  const row = d.rows[196]
  const other = d.rows[3]
  const descendant = d.rows[5]
  d.overrides.set(other.id, { ...d.common, message: 'Private ' })
  const review = Object.freeze({
    operation: 'edit',
    impacts: [
      { id: other.id, role: 'edit' },
      { id: row.id, role: 'selected' },
      { id: descendant.id, role: 'descendant' },
    ],
  })
  s.review = review
  const reads = []
  let fail = true
  let retired = 0
  global.document = { querySelector: () => null }
  global.run = (_, work) => work().catch(() => {})
  global.api = {
    endEditReview: () => retired++,
    detail: async (id) => {
      reads.push(id)
      if (fail) throw new Error('Could not read details')
      return row
    },
  }
  t.after(() => {
    delete global.document
    delete global.run
    delete global.api
  })
  const adjust = (id) =>
    editor.command(s, 'editImpact', { dataset: { id } }, () => {})
  const before = structuredClone(editor.request(s))
  await adjust(descendant.id)
  await adjust(d.rows[4].id)
  await adjust('deadbeef')
  assert.deepEqual(reads, [])
  await adjust(row.id)
  assert.equal(s.review, review)
  assert.equal(retired, 0)
  assert.equal(d.scope, 'all')
  fail = false
  await adjust(row.id)
  assert.deepEqual(reads, [row.id, row.id])
  assert.equal(s.review, null)
  assert.equal(retired, 1)
  assert.equal(d.scope, row.id)
  assert.equal(d.inspected.message, 'Shared ')
  assert.deepEqual(editor.request(s), before)
  editor.input(s, { dataset: { field: 'message' }, value: 'Changed ' })
  assert.equal(editor.request(s).edits[196].message, 'Changed ')
  s.review = review
  assert.deepEqual(
    editor.impactPage(s, { kind: 'overrides' }).items.map((item) => item.id),
    [other.id, row.id],
  )
  assert.equal(editor.snapshot(s).scope, row.id)
})

test('draft selection limits are enforced before an unexportable editor can open', () => {
  const rows = new Array(10000).fill(selection().data.rows[0])
  assert.equal(editor.create(rows, false, 100000).rows.length, 10000)
  assert.throws(() => editor.create([...rows, rows[0]], true, 100000), /10,000/)
  assert.throws(() => editor.create([rows[0]], false, 100001), /100,000/)
})

test('large edit forms keep a bounded picker and small groups retain native choices', (t) => {
  const stubs = {
    model: { repo: {} },
    mac: false,
    histButton: (_, label) => label,
    histIcon: () => '',
    button: () => '',
    glyph: () => '',
    icon: () => '',
    htmlOptions: (options) =>
      options.map(([key]) => '<option>' + key + '</option>').join(''),
  }
  Object.assign(global, stubs)
  t.after(() => {
    for (const key in stubs) delete global[key]
  })
  const small = selection(128)
  const smallView = editor.view(small)
  assert.ok(smallView.includes('id="edit-scope"'))
  assert.ok(smallView.includes(small.data.rows.at(-1).id))
  const large = selection(10000)
  const d = large.editor
  const last = d.rows.at(-1)
  d.scope = last.id
  d.overrides.set(last.id, editor.create([last]).common)
  const view = editor.view(large)
  assert.ok((view.match(/<option>/g) || []).length < 80)
  assert.ok(view.includes('id="scopeFind"'))
  assert.ok(view.length < 20000)
  assert.ok(view.includes('Reset this override'))
})

test('large group search reaches every commit, keeps original positions and never changes draft scope', () => {
  const s = selection(10000)
  const d = s.editor
  d.rows.forEach((row, index) => {
    row.message = 'Review item ' + index + '\nPrivate body'
  })
  d.rows[9900].message = 'Unique [x] Écho'
  d.rows[9899].message = 'Unique [x] work'
  const original = d.rows.map((row) => row.id)
  const result = (query, offset) => editor.scopePage(d, query, offset)
  assert.deepEqual(result('#10000').indices, [9999])
  assert.deepEqual(result('#0').indices, [])
  assert.deepEqual(result('#10001').indices, [])
  assert.deepEqual(result('  #129 ').indices, [128])
  assert.deepEqual(result('unique [X]').indices, [9899, 9900])
  assert.deepEqual(result('unique [X] é').indices, [9900])
  assert.deepEqual(result('Private body').indices, [])
  assert.deepEqual(result(original[9966].toUpperCase()).indices, [9966])
  const visited = []
  let page = result('')
  while (true) {
    assert.equal(page.total, 10000)
    assert.ok(page.indices.length > 0 && page.indices.length <= 20)
    visited.push(...page.indices)
    if (page.next === null) break
    page = result('', page.next)
    assert.equal(result('', page.previous).next, page.indices[0])
  }
  assert.deepEqual(visited, Array.from(original.keys()))
  assert.equal(d.scope, 'all')
  assert.equal(editor.snapshot(s), null)
  assert.deepEqual(
    d.rows.map((row) => row.id),
    original,
  )
})

test('large group jumps keep overrides and load only the chosen commits', async (t) => {
  const s = selection(10000)
  const d = s.editor
  const reads = []
  global.api = {
    detail: async (id) => {
      reads.push(id)
      return d.rows.find((row) => row.id === id)
    },
  }
  global.run = (_, work) => work()
  global.document = { querySelector: () => null }
  t.after(() => {
    delete global.api
    delete global.run
    delete global.document
  })
  const jump = (index) =>
    editor.command(s, 'chooseScope', { dataset: { index } }, () => {})
  const act = (command) => editor.command(s, command, {}, () => {})
  await jump(9999)
  assert.equal(d.scope, d.rows[9999].id)
  assert.equal(editor.snapshot(s), null)
  editor.input(s, { dataset: { field: 'message' }, value: 'Last edit' })
  await jump(500)
  editor.input(s, { dataset: { field: 'message' }, value: 'Middle edit' })
  await act('scopeAll')
  await act('nextOverride')
  assert.equal(d.scope, d.rows[500].id)
  await act('nextOverride')
  assert.equal(d.scope, d.rows[9999].id)
  assert.deepEqual(reads, [d.rows[9999].id, d.rows[500].id])
  const draft = editor.snapshot(s)
  s.editor = editor.restore(draft, s.data.rows)
  assert.deepEqual(editor.request(s).edits, [
    { id: d.rows[500].id, mode: 'reword', message: 'Middle edit' },
    { id: d.rows[9999].id, mode: 'reword', message: 'Last edit' },
  ])
})

test('the scope search keyboard opens results and pages without submitting the form', () => {
  const actions = []
  const browse = {
    getAttribute: () => 'true',
    click: () => actions.push('close'),
  }
  const first = {
    dataset: { h: 'chooseScope' },
    click: () => actions.push('first'),
    focus: () => actions.push('focus'),
  }
  const pages = ['previous', 'next'].map((label) => ({
    click: () => actions.push(label),
  }))
  const picker = {
    querySelector: (selector) =>
      selector.includes('browseScope') ? browse : first,
    querySelectorAll: (selector) =>
      selector.includes('scopePage') ? pages : [first],
  }
  const target = { id: 'scopeFind', closest: () => picker }
  for (const key of ['ArrowDown', 'PageDown', 'PageUp', 'Enter', 'Escape'])
    assert.equal(editor.key({ target, key }), true)
  assert.equal(editor.key({ target, key: 'Enter', repeat: true }), true)
  assert.equal(editor.key({ target, key: 'Enter', isComposing: true }), false)
  assert.deepEqual(actions, ['focus', 'next', 'previous', 'first', 'close'])
})

test('a large review yields during indexing, follows the latest query and stops for detached views', (t) => {
  const s = selection()
  const item = {
    id: s.data.head,
    role: 'edit',
    signature: '',
    subject: '',
    oldAuthor: '',
    author: '',
    oldCommitter: '',
    committer: '',
  }
  const review = {
    selected: 1,
    affected: 95000,
    descendants: 94999,
    written: 95000,
    signatures: 0,
    renewals: 0,
    replacements: 0,
    removals: 0,
    branch: s.data.branch,
    tip: s.data.head,
    operation: 'edit',
    impacts: Array.from({ length: 95000 }, (_, i) => ({
      ...item,
      id: i.toString(16).padStart(40, '0'),
      subject: i === 94999 ? 'Final match' : '',
      oldMessage: i === 94999 ? 'Before review' : '',
      newMessage: i === 94999 ? 'Proposed title' : '',
    })),
  }
  s.review = review
  s.byId = new Map()
  const frames = []
  const results = { isConnected: true }
  const stubs = {
    model: {},
    icon: () => '',
    glyph: () => '',
    shortBranch: (b) => b,
    histButton: (_, name) => name,
    htmlOptions: () => '',
    document: {
      querySelector: (selector) =>
        selector === '#impactResults'
          ? results
          : selector === '#impactFind'
            ? {}
            : null,
    },
    requestAnimationFrame: (action) => frames.push(action),
  }
  Object.assign(global, stubs)
  t.after(() => {
    for (const key in stubs) delete global[key]
  })
  editor.view(s)
  const query = (value) =>
    editor.input(s, { id: 'impactFind', value, dataset: {} })
  assert.equal(query('discarded'), false)
  query('Final match')
  assert.equal(frames.length, 1)
  frames.shift()()
  assert.equal(frames.length, 1)
  while (frames.length) frames.shift()()
  assert.match(results.innerHTML, /1 match\./)
  query('missing')
  assert.equal(frames.length, 0)
  assert.match(results.innerHTML, /No matching commits/)
  const side = (value) =>
    editor.input(s, { id: 'impactSide', value, dataset: {} })
  query('proposed title')
  side('before')
  frames.shift()()
  side('after')
  assert.equal(frames.length, 1)
  while (frames.length) frames.shift()()
  assert.match(results.innerHTML, /1 match\./)
  side('before')
  while (frames.length) frames.shift()()
  assert.match(results.innerHTML, /No matching commits/)
  s.review = { ...review }
  editor.view(s)
  query('Final')
  results.isConnected = false
  const unchanged = results.innerHTML
  frames.shift()()
  assert.equal(frames.length, 0)
  assert.equal(results.innerHTML, unchanged)
})

test('oversized repeated edits are rejected before transport without changing the draft', () => {
  const s = selection(10000)
  s.editor.dirty = true
  Object.assign(s.editor.common, { mode: 'append', message: 'x'.repeat(1024) })
  assert.throws(() => editor.request(s), /8 MiB/)
  assert.equal(editor.snapshot(s).common.message.length, 1024)
  s.editor.common.message = '☕'.repeat(160)
  assert.throws(() => editor.request(s), /8 MiB/)
  s.editor.common.message = 'ok'
  assert.equal(editor.request(s).edits.length, 10000)
})

test('message validation counts UTF-8 bytes and identifies the editable field', () => {
  const s = selection(2)
  const d = s.editor
  const exact = '📝'.repeat(262144)
  const longer = exact + 'x'
  d.common.mode = 'append'
  d.common.message = exact
  assert.equal(editor.request(s).edits[0].message, exact)
  const id = d.rows[1].id
  d.overrides.set(id, { ...d.common, message: longer })
  assert.throws(() => editor.request(s), { scope: id, field: 'message' })
  d.operation = 'squash'
  for (const text of ['  \n', longer]) {
    d.groupMessage = text
    assert.throws(() => editor.request(s), {
      scope: 'all',
      field: 'groupMessage',
    })
    assert.equal(d.groupMessage, text)
  }
  d.groupMessage = ''
  assert.equal(editor.request(s).message, '')
  d.groupMessage = exact
  assert.equal(editor.request(s).message, exact)
  const single = selection()
  Object.assign(single.editor, {
    operation: 'split',
    files: [{ path: 'one' }, { path: 'two' }],
    paths: new Set(['one']),
    groupMessage: longer,
  })
  assert.throws(() => editor.request(single), { field: 'groupMessage' })
})

test('renderer edit budget agrees with the encoded request including overrides and UTF-8', () => {
  const { editInput } = require('../../desktop/history.cjs')
  const s = selection(8)
  s.data.branch = 'refs/heads/équipe'
  const d = s.editor
  Object.assign(d.common, {
    mode: 'replace',
    find: 'foo',
    message: '',
    changeAuthor: true,
    author: 'José',
    email: 'a@example.test',
    dateMode: 'shift',
    shift: '2',
    sign: 'sign',
    trailer: 'Reviewed-by: A',
  })
  const override = {
    ...d.common,
    mode: 'append',
    message: 'x',
    changeCommitter: true,
    committer: 'C',
    committerEmail: 'c@example.test',
  }
  d.overrides.set(d.rows[2].id, override)
  const room = 8 * 1024 * 1024 - editInput(editor.request(s)).length
  d.common.message = 'x'.repeat(Math.floor(room / 14))
  const near = editor.request(s)
  assert.ok(editInput(near).length <= 8 * 1024 * 1024)
  d.common.message += 'x'
  assert.throws(() => editor.request(s), /8 MiB/)
  for (const item of near.edits)
    if (item.mode === 'replace') item.message += 'x'
  assert.throws(() => editInput(near), /8 MiB/)
})

test('reading full messages keeps the picker stable and releases old details', async (t) => {
  const s = selection(150)
  const d = s.editor
  for (const [i, row] of d.rows.entries()) row.message = 'Subject ' + i
  let reads = 0
  global.run = (_, work) => work()
  global.document = { querySelector: () => null }
  global.api = {
    detail: async (id) => {
      reads++
      const row = s.data.rows.find((item) => item.id === id)
      return { ...row, message: '\n' + row.message + '\n\nComplete text\n' }
    },
  }
  t.after(() => {
    delete global.run
    delete global.api
    delete global.document
  })
  const jump = (index) =>
    editor.command(s, 'chooseScope', { dataset: { index } }, () => {})
  const query = () => editor.scopePage(d, 'Subject 0').indices
  assert.deepEqual(query(), [0])
  for (let i = 0; i < 100; i++) await jump(i)
  assert.deepEqual(query(), [0])
  assert.equal(s.data.rows[0].message, 'Subject 0')
  await jump(0)
  assert.equal(reads, 101)
  await editor.change(
    s,
    { dataset: { field: 'mode' }, value: 'reword' },
    () => {},
  )
  assert.equal(d.overrides.get(d.scope).message, '\nSubject 0\n\nComplete text')
})

test('split refuses unrepresentable literal paths on either side of a rename, including bulk actions', (t) => {
  let notice
  t.after(() => delete global.toast)
  global.toast = (value) => {
    notice = value
  }
  for (const invalid of [
    ('a'.repeat(99) + '/').repeat(41) + 'x',
    'file\uFFFDname',
  ]) {
    const s = selection()
    const d = s.editor
    d.operation = 'split'
    const boundary = ('a'.repeat(99) + '/').repeat(40) + 'x'.repeat(96)
    d.files = [
      { path: boundary },
      { path: invalid },
      { from: invalid, path: 'valid' },
      { path: 'other' },
    ]
    const boxes = d.files.map((_, i) => ({
      dataset: { pathIndex: String(i) },
      checked: false,
    }))
    for (const i of [1, 2]) {
      boxes[i].checked = true
      assert.equal(editor.input(s, boxes[i]), false)
      assert.equal(boxes[i].checked, false)
      assert.match(notice, /path/i)
    }
    editor.command(s, 'includePaths', {
      form: { querySelectorAll: () => boxes },
    })
    assert.equal(editor.snapshot(s), null)
    assert.ok(boxes.every((b) => !b.checked))
    boxes[0].checked = true
    assert.equal(editor.input(s, boxes[0]), true)
    const draft = editor.snapshot(s)
    assert.deepEqual(draft.paths, [boundary])
    assert.deepEqual(
      require('../../desktop/drafts.cjs').decodeDraft({ history: draft })
        .history.paths,
      [boundary],
    )
    d.paths.add(invalid)
    assert.equal(editor.input(s, boxes[1]), true)
    assert.deepEqual(editor.snapshot(s).paths, [boundary])
  }
})

test('reorder finds the correct gap in variable-height rows and leaves text and menus alone', (t) => {
  const { destination } = require('../../desktop/renderer/editor-controls.js')
  const rows = [0, 10, 40, 60].map((top, i) => ({
    getBoundingClientRect: () => ({ top, height: [10, 30, 20, 40][i] }),
  }))
  assert.deepEqual(
    [-2, 5, 20, 25, 48, 50, 76, 99].map((y) => destination(rows, 1, y)),
    [0, 1, 1, 1, 1, 2, 2, 3],
  )
  const s = selection(4)
  const render = renderEditor(t, s)
  s.editor.operation = 'reorder'
  assert.match(render(), /aria-keyshortcuts="Alt\+ArrowUp Alt\+ArrowDown"/)
  const clicked = []
  const event = {
    key: 'ArrowDown',
    altKey: true,
    target: {
      closest: (selector) =>
        selector === '#editForm .edit-order button'
          ? {
              closest: () => ({
                querySelector: (action) => ({
                  click: () => clicked.push(action),
                }),
              }),
            }
          : null,
    },
  }
  assert.equal(editor.key(event, s), true)
  assert.equal(editor.key({ ...event, key: 'ArrowUp' }, s), true)
  for (const patch of [
    { target: { closest: () => null } },
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true },
    { key: 'ArrowRight' },
    { isComposing: true },
  ])
    assert.equal(editor.key({ ...event, ...patch }, s), false)
  s.review = {}
  assert.equal(editor.key(event, s), false)
  s.review = null
  s.editor.operation = 'squash'
  assert.equal(editor.key(event, s), false)
  assert.deepEqual(clicked, ['[data-h=moveDown]', '[data-h=moveUp]'])
})

test('only a changed reword offers the exact original from the commit, including blank lines', (t) => {
  const s = selection()
  const render = renderEditor(t, s)
  const change = (value) =>
    editor.input(s, { dataset: { field: 'message' }, value })
  const original = s.editor.common.original
  assert.match(render(), /data-h="restoreMessage"[^>]*hidden/)
  change('New subject')
  assert.doesNotMatch(render(), /data-h="restoreMessage"[^>]*hidden/)
  assert.match(render(), /Restore original/)
  change(original)
  assert.match(render(), /data-h="restoreMessage"[^>]*hidden/)
  s.editor.common.mode = 'append'
  assert.doesNotMatch(render(), /data-h="restoreMessage"/)
  s.editor.common.mode = 'reword'
  s.editor.common.original = '\r\nTitle\r\n\r\nBody\r'
  change('\nTitle\n\nBody\n')
  assert.equal(s.editor.common.message, s.editor.common.original)
  assert.match(render(), /data-h="restoreMessage"[^>]*hidden/)
})

test('known people follow the shared frequency tally, bound the list and include the saved identity once', () => {
  const signing = require('../../desktop/renderer/signing.js')
  const { suggestions } = require('../../desktop/renderer/editor-controls.js')
  const rows = Array.from({ length: 8 }, (_, i) => ({
    author: 'Name ' + i,
    email: 'name' + i + '@example.test',
    committer: 'Other & "Team"',
    committerEmail: 'other@example.test',
  }))
  const saved = { name: 'Saved', email: 'saved@example.test' }
  const tally = signing.identities(rows)
  const names = (profile, text = '', trailer = false) =>
    suggestions(tally, profile, text, trailer).map((p) => p.name)
  assert.deepEqual(names(saved), [
    'Other & "Team"',
    'Name 0',
    'Name 1',
    'Name 2',
    'Name 3',
    'Saved',
  ])
  assert.deepEqual(names(tally[0]), [
    'Other & "Team"',
    'Name 0',
    'Name 1',
    'Name 2',
    'Name 3',
  ])
  assert.deepEqual(names(saved, 'NAME7@'), ['Name 7'])
  assert.deepEqual(names(saved, 'co-Authored-by: NaMe 4', true), ['Name 4'])
  assert.deepEqual(names(saved, 'Saved', true), ['Saved'])
  assert.deepEqual(names(saved, 'Signed-off-by:', true), [])
  assert.deepEqual(names(saved, 'unknown'), [])
  assert.equal(signing.identities(rows), tally)
  rows.push({ ...rows[0], author: 'New person' })
  assert.equal(
    suggestions(signing.identities(rows), null, 'New')[0].name,
    'New person',
  )
})

test('suggestions exclude invalid or misleading identities and trailers too long for the field', () => {
  const { suggestions } = require('../../desktop/renderer/editor-controls.js')
  const sample = { name: 'Valid', email: 'here@example.test' }
  const invalid = [
    ...[
      '',
      ' leading',
      'trailing ',
      'X\nY',
      '<markup>',
      '\u202eobscured',
      '�',
      'two\u2028lines',
      'x'.repeat(4097),
    ].map((name) => ({ ...sample, name })),
    ...['', 'no-at', 'a\tb@c', '<bad>@x', 'x@\u202cy', '�@x', 'x@z '].map(
      (email) => ({ ...sample, email }),
    ),
  ]
  for (const person of invalid)
    assert.deepEqual(suggestions([person], person, ''), [])
  const long = { ...sample, name: 'x'.repeat(4080) }
  assert.equal(suggestions([long], null, '').length, 1)
  assert.deepEqual(suggestions([long], long, '', true), [])
  const [option] = suggestions([sample], null, '', true)
  const s = selection()
  const value = 'Co-authored-by: ' + option.label
  editor.input(s, { dataset: { field: 'trailer' }, value })
  assert.equal(editor.request(s).edits[0].trailer, value)
  editor.input(s, {
    dataset: { field: 'trailer' },
    value: value + '\nSmuggled: another',
  })
  assert.throws(() => editor.request(s), /one trailer/)
})

test('restored drafts use the reloaded message as the original', async (t) => {
  const s = selection()
  s.editor.common.original = 'Untrusted original'
  s.editor.common.message = 'Draft'
  s.editor.dirty = true
  const draft = editor.restore(editor.snapshot(s), s.data.rows)
  global.api = { detail: async () => s.data.rows[0] }
  t.after(() => delete global.api)
  await editor.readRow(draft, draft.rows[0].id)
  assert.equal(draft.common.original, '\nOriginal 0\n\nBody')
  assert.equal(draft.common.message, 'Draft')
})
