const { test } = require('node:test')
const assert = require('node:assert/strict')
const { decodeDraft } = require('../../desktop/drafts.cjs')
const editor = require('../../desktop/renderer/editor.js')
const {
  fields,
  inactiveMetadata,
  inactiveStructure,
  search,
  textParts,
  findEntry,
} = require('../../desktop/renderer/draft-preview.js')

function draft(edits) {
  const rows = edits.map((_, i) => ({
    id: (0xabcdef + i).toString(16).padStart(i % 2 ? 64 : 40, '0'),
  }))
  const state = {
    data: { branch: 'refs/heads/main', head: rows[0].id, rows },
    scope: 'head',
    order: 'topo',
    filter: '',
    query: '',
    editor: editor.create(rows),
  }
  state.editor.dirty = true
  edits.forEach((edit, i) =>
    state.editor.overrides.set(rows[i].id, { ...state.editor.common, ...edit }),
  )
  return decodeDraft({ history: editor.snapshot(state) }).history
}

test('unused structural drafts remain available without appearing as active edits', () => {
  const history = draft([{}, {}, {}])
  assert.deepEqual(inactiveStructure(history), [])
  history.order = [history.ids[1], history.ids[2], history.ids[0]]
  history.groupMessage = 'Original title\n\nBody <&>'
  const before = structuredClone(history)
  const message = ['Unused combined message', history.groupMessage]
  const order = ['Unused order · oldest to newest', history.order.join('\n')]
  assert.deepEqual(inactiveStructure(history), [message, order])
  assert.deepEqual(fields(history, 0), [['Edits', 'No group changes']])
  assert.deepEqual(history, before)
  history.operation = 'reorder'
  assert.deepEqual(inactiveStructure(history), [message])
  history.operation = 'squash'
  assert.deepEqual(inactiveStructure(history), [order])
  history.operation = 'fixup'
  assert.deepEqual(inactiveStructure(history), [message, order])
  assert.deepEqual(inactiveStructure(null), [])
})

test('a dormant split shows the first message and quoted paths only once', () => {
  const history = draft([{}, {}])
  history.ids = history.ids.slice(0, 1)
  history.order = history.ids
  history.overrides = []
  history.groupMessage = 'First commit'
  history.paths = ['current', 'old\nname', 'renamed']
  assert.deepEqual(inactiveStructure(history), [
    ['Unused first commit message', 'First commit'],
    ['Unused first commit paths (3)', 'current\n"old\\nname"\nrenamed'],
  ])
  history.operation = 'split'
  assert.deepEqual(inactiveStructure(history), [])
  assert.deepEqual(fields(history, 0), [
    ['Paths in first commit (3)', 'current\n"old\\nname"\nrenamed'],
    ['First commit message', 'First commit'],
  ])
})

test('structural operations keep inactive group edits and overrides separately inspectable', async () => {
  const history = draft([{ mode: 'reword', message: 'Saved override' }, {}])
  assert.equal(inactiveMetadata(history), null)
  assert.equal(inactiveMetadata(undefined), null)
  history.common.trailer = 'Earlier group trailer'
  history.operation = 'squash'
  history.groupMessage = 'Squash only'
  const before = structuredClone(history)
  assert.deepEqual(fields(history, 0), [['Combined message', 'Squash only']])
  assert.equal(await search(history, 'Saved override'), null)
  const retained = inactiveMetadata(history)
  assert.deepEqual(fields(retained, 0), [['Trailer', 'Earlier group trailer']])
  assert.deepEqual((await search(retained, 'Saved override')).positions, [1])
  assert.deepEqual(fields(retained, 1).at(-1), ['Message', 'Saved override'])
  assert.deepEqual(history, before)
  history.overrides = []
  assert.ok(inactiveMetadata(history))
  history.common.trailer = ''
  assert.equal(inactiveMetadata(history), null)
  history.common.textByMode = { append: 'Not applied' }
  assert.deepEqual(fields(inactiveMetadata(history), 0).at(-1), [
    'Unused paragraph',
    'Not applied',
  ])
})

test('a saved find term is recoverable after leaving an empty replacement', () => {
  const history = draft([
    { find: 'Delete me', textByMode: { replace: '' } },
    { mode: 'replace', find: 'Remove me', message: '' },
  ])
  assert.deepEqual(fields(history, 1), [
    ['Commit ID', history.ids[0]],
    ['Edits', 'Skip group edits'],
    ['Unused find text', 'Delete me'],
  ])
  assert.deepEqual(fields(history, 2), [
    ['Commit ID', history.ids[1]],
    ['Find', 'Remove me'],
    ['Replacement', ''],
  ])
})

test('override search uses literal IDs and visible edits, including unused text', async () => {
  const history = draft([
    {
      mode: 'prefix',
      message: 'WIP [2]',
      original: 'Hidden original',
      textByMode: { reword: 'Hidden original', prefix: 'Outdated' },
      author: 'Inactive identity',
    },
    { find: 'Delete me', textByMode: { replace: '', append: 'WIP [2]' } },
    { changeAuthor: true, author: 'Léa', email: 'sample@example.test' },
    {},
  ])
  history.common.trailer = 'Group only'
  const original = structuredClone(history)
  const matches = async (query) => (await search(history, query)).positions
  assert.deepEqual(await matches(' wip [2] '), [1, 2])
  assert.deepEqual(await matches('DELETE ME'), [2])
  assert.deepEqual(await matches('LÉA <sample'), [3])
  assert.deepEqual(await matches(history.ids[1].toUpperCase()), [2])
  assert.deepEqual(await matches(history.ids[2].slice(-7)), [3])
  assert.deepEqual(await matches('Skip group edits'), [2, 4])
  for (const query of [
    '.*',
    'Hidden original',
    'Outdated',
    'Inactive identity',
    'Group only',
  ])
    assert.deepEqual(await matches(query), [])
  assert.equal(await search(history, '   '), null)
  assert.equal(await search({ ...history, operation: 'squash' }, 'WIP'), null)
  assert.deepEqual(history, original)
})

test('the last of 10,000 overrides is searchable beyond its first preview', async () => {
  const edits = Array.from({ length: 10000 }, () => ({}))
  edits[9999] = { textByMode: { append: 'x'.repeat(1000000) + 'Last <note>' } }
  const history = draft(edits)
  assert.deepEqual((await search(history, 'LAST <note>')).positions, [10000])
  assert.equal((await search(history, '0000')).positions.length, 10000)
})

test('a superseded search discards partial matches and a fresh search can complete', async (t) => {
  const edits = Array.from({ length: 250 }, () => ({
    mode: 'prefix',
    message: 'WIP',
  }))
  edits.at(-1).message = 'Final'
  const history = draft(edits)
  // Cross the per-frame budget deterministically, including on fast hosts.
  let now = 0
  t.mock.method(performance, 'now', () => (now += 100))
  assert.equal(await search(history, 'WIP', async () => false), null)
  assert.deepEqual(
    (await search(history, 'Final', async () => true)).positions,
    [250],
  )
})

test('copy includes every part up to the clipboard limit and only offers parts beyond it', () => {
  const limit = 2 * 1024 * 1024
  const text = '📖'.repeat(limit / 2)
  assert.equal(textParts(text).fullCopy, text)
  const oversized = textParts(text + '!')
  assert.equal(oversized.fullCopy, null)
  assert.equal(oversized.parts.at(-1), '!')
})

test('reading every part preserves Unicode, CRLF and the complete original text', () => {
  for (const [value, first] of [
    ['', 0],
    ['a'.repeat(4096), 4096],
    ['a'.repeat(4097), 4096],
    ['b'.repeat(4095) + '📖' + 'c'.repeat(4093) + '\r\nend', 4095],
    ['📖'.repeat(1024 * 1024) + 'last', 4096],
  ]) {
    const { parts, part } = textParts(value)
    assert.equal(part, 0)
    assert.equal(parts.join(''), value)
    assert.equal(parts[0].length, first)
    for (const text of parts) {
      assert.ok(text.length <= 4096 && text.isWellFormed())
      assert.ok(!text.endsWith('\r'))
    }
  }
})

test('parts of a long selection preserve complete ID lines', () => {
  const history = draft(Array.from({ length: 300 }, () => ({})))
  const value = history.ids.join('\n')
  const { parts } = textParts(value)
  assert.ok(parts.length > 1)
  assert.equal(parts.join(''), value)
  assert.ok(parts.slice(0, -1).every((part) => part.endsWith('\n')))
})

test('search reveals a whole match even across a page boundary after expanding case folds', async () => {
  const message = 'İ'.repeat(8190) + 'a.*[B] 📖' + 'z'.repeat(6000)
  const history = draft([{ mode: 'reword', message }, {}])
  const { pattern, positions } = await search(history, 'A.*[b] 📖')
  assert.deepEqual(positions, [1])
  const { parts, part } = textParts(message, pattern)
  assert.ok(parts[part].includes('a.*[B] 📖'))
  assert.ok(parts.every((text) => text.length <= 4096))
  assert.equal(parts.join(''), message)
})

test('entry search wraps between literal matches in a field and across fields', async () => {
  const texts = ['İ\n[.*] <A> and [.*] <a>', '', '[.*] <A>', 'Almost .*']
  const results = await findEntry(texts, '[.*] <a>')
  assert.equal(results.count, 3)
  for (const [cursor, field, start] of [
    [0, 0, 2],
    [1, 0, 15],
    [-1, 2, 0],
    [3, 0, 2],
  ]) {
    const match = results.at(cursor)
    assert.equal(match.field, field)
    assert.equal(match.hit.index, start)
    assert.equal(match.hit[0], texts[field].slice(start, start + 8))
  }
  assert.equal(await findEntry(texts, ''), null)
  assert.equal(await findEntry(texts, 'x'.repeat(257)), null)
  const absent = await findEntry(texts, 'Almost .*?')
  assert.equal(absent.count, 0)
  assert.equal(absent.at(0), null)
})

test('entry search keeps every cross-part match intact and preserves the original value', async () => {
  const query = '📖[a].*'
  const text = ('x'.repeat(4094) + query + '\r\n').repeat(4) + 'tail'
  const results = await findEntry([text], query.toUpperCase())
  assert.equal(results.count, 4)
  for (let i = 0; i < results.count; i++) {
    const { parts, part, hit } = results.at(i)
    assert.equal(parts.join(''), text)
    assert.ok(parts.every((p) => p.length <= 4096 && p.isWellFormed()))
    assert.ok(parts.every((p) => !p.endsWith('\r')))
    assert.equal(parts[part].slice(hit.index, hit.index + hit[0].length), query)
    assert.equal(
      parts.slice(0, part).join('').length + hit.index,
      text.indexOf(query, i * (4094 + query.length + 2)),
    )
  }
})

test('entry search works for structural paths, commit lists, inactive edits and group settings', async () => {
  const history = draft([{}, {}])
  history.operation = 'reorder'
  history.common.trailer = 'Only in the group'
  const texts = (h) => fields(h, 0).map(([, text]) => text)
  const before = structuredClone(history)
  const ids = await findEntry(texts(history), history.ids[1])
  assert.equal(ids.at(0).hit[0], history.ids[1])
  assert.equal((await findEntry(texts(history), 'group')).count, 0)
  assert.equal(
    (await findEntry(texts(inactiveMetadata(history)), 'GROUP')).count,
    1,
  )
  assert.deepEqual(history, before)
  const split = {
    ...history,
    operation: 'split',
    paths: ['src/[file].test', 'notes.txt'],
    groupMessage: 'Testing [file].test',
  }
  const files = await findEntry(texts(split), '[file].test')
  assert.equal(files.count, 2)
  assert.equal(files.at(0).field, 0)
  assert.equal(files.at(1).field, 1)
})

test('dense entry searches can be interrupted and resume with an independent query', async (t) => {
  const texts = ['x'.repeat(1024 * 1024) + '<last>']
  let now = 0
  t.mock.method(performance, 'now', () => (now += 100))
  assert.equal(await findEntry(texts, 'x', async () => false), null)
  const all = await findEntry(texts, 'x')
  assert.equal(all.count, 1024 * 1024)
  assert.equal(all.at(-1).part, 255)
  assert.equal(all.at(-1).hit.index, 4095)
  const final = await findEntry(texts, '<last>', async () => true)
  assert.equal(final.at(0).part, 256)
  assert.equal(final.at(0).hit[0], '<last>')
})
