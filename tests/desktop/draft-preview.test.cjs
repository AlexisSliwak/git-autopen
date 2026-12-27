const { test } = require('node:test')
const assert = require('node:assert/strict')
const { decodeDraft } = require('../../desktop/drafts.cjs')
const editor = require('../../desktop/renderer/editor.js')
const {
  fields,
  inactiveMetadata,
  search,
  textParts,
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
