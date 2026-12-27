const assert = require('node:assert/strict')
const { test } = require('node:test')
const { trackedFiles } = require('../../desktop/history.cjs')
const {
  filter,
  selection,
  copyText,
} = require('../../desktop/renderer/tracked-files.js')

const read = (fields) =>
  trackedFiles({
    request: async (...args) => {
      assert.deepEqual(args, ['tracked-files'])
      return fields
    },
  })
const rename = [
  'both',
  'Staged rename, unstaged modification',
  '"old.txt" → "tést.txt"',
]
const filler = (n) => Array(n).fill(rename).flat()

test('tracked selection spans pages, filters by row identity and copies in Git order', async () => {
  const { rows } = await read([
    '0',
    ...filler(50),
    'conflict',
    'Unmerged',
    '"conflict"',
  ])
  const picked = selection()
  picked.toggle(rows, 27, true)
  picked.toggle(rows, 23, true, true)
  assert.deepEqual(picked.items(rows), rows.slice(23, 28))
  assert.equal(picked.has(rows[0]), false)
  assert.equal(picked.has(rows[27]), true)
  const conflicts = filter(rows, '', 'conflict')
  picked.resetAnchor()
  picked.toggle(conflicts, 0, true, true)
  assert.equal(picked.items(rows).length, 6)
  assert.equal(picked.items(conflicts).length, 1)
  picked.all(rows.slice(0, 25), false)
  assert.deepEqual(picked.items(rows), [...rows.slice(25, 28), ...conflicts])
  assert.equal(
    copyText([rows[25], ...conflicts]),
    'Staged rename, unstaged modification · "old.txt" → "tést.txt"\nUnmerged · "conflict"',
  )
  picked.all(rows, true)
  assert.equal(picked.items(rows).length, 51)
  picked.clear()
  assert.equal(picked.items(rows).length, 0)
  picked.toggle(rows, 50, true, true)
  assert.deepEqual(picked.items(rows), conflicts)
})

test('a large tracked selection cannot silently truncate a copied summary', () => {
  const row = { label: 'x', paths: 'a'.repeat(8187) }
  assert.equal(copyText(Array(256).fill(row)).length, 2 * 1024 * 1024 - 1)
  assert.throws(() => copyText(Array(257).fill(row)), /fewer/i)
})

test('tracked file reads are bounded and validate scope, text and complete frames', async () => {
  assert.deepEqual(await read(['0']), { more: false, rows: [] })
  assert.deepEqual(await read(['bare']), { bare: true, more: false, rows: [] })
  const full = await read(['1', ...filler(1000)])
  assert.equal(full.more, true)
  assert.equal(full.rows.length, 1000)
  for (const fields of [
    [],
    ['2'],
    ['bare', ...rename],
    ['1'],
    ['0', ...rename, 'staged'],
    ['1', ...filler(1001)],
    ['0', 'new', 'file', 'a'],
    ['0', 'both', '', 'b'],
    ['0', 'both', 'staged', 'one\ntwo'],
    ['0', 'both', 'bad\0label', 'a'],
    ['0', 'conflict', 'Unmerged', 'a'.repeat(8193)],
  ])
    await assert.rejects(read(fields))
})

test('tracked status matches both sides of a rename and includes mixed changes in either side of the index', async () => {
  const { rows } = await read([
    '0',
    ...rename,
    'staged',
    'Staged addition',
    '"a.*"',
    'unstaged',
    'Unstaged deletion',
    '"b.txt"',
    'conflict',
    'Unmerged (both added)',
    '"conflict.txt"',
  ])
  assert.deepEqual(filter(rows, 'OLD TÉST', ''), [rows[0]])
  assert.deepEqual(filter(rows, '  .* ', ''), [rows[1]])
  assert.deepEqual(filter(rows, '', 'staged'), [rows[0], rows[1]])
  assert.deepEqual(filter(rows, '', 'unstaged'), [rows[0], rows[2]])
  assert.deepEqual(filter(rows, '', 'both'), [rows[0]])
  assert.deepEqual(filter(rows, '', 'conflict'), [rows[3]])
  assert.deepEqual(filter(rows, 'deleted', 'conflict'), [])
})
