const assert = require('node:assert/strict')
const { test } = require('node:test')
const { trackedFiles } = require('../../desktop/history.cjs')
const { filter } = require('../../desktop/renderer/tracked-files.js')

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
