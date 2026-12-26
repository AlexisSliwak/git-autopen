const { test } = require('node:test')
const assert = require('node:assert/strict')
const { sorted, filter } = require('../../desktop/renderer/backups.js')
const backup = (stamp, branch, tip) => ({
  ref: 'refs/git-autopen/backups/' + stamp + '-abc123/' + branch,
  tip,
})

test('backup sorting preserves nanosecond order and original operation indices', () => {
  const items = [
    backup('legacy', 'topic/wip', 'a'.repeat(40)),
    backup('1790000000123456788', 'main', 'b'.repeat(64)),
    backup('1790000000123456789', 'main', 'c'.repeat(64)),
    backup('1790000000123456789', 'other', 'd'.repeat(40)),
    backup('unknown', 'main', 'e'.repeat(40)),
  ]
  const results = sorted(items)
  assert.deepEqual(
    results.map((r) => r.index),
    [2, 3, 1, 0, 4],
  )
  for (const { index, ref, tip } of results)
    assert.deepEqual(items[index], { ref, tip })
  assert.equal(results[3].branch, 'topic/wip')
  assert.equal(results.at(-1).nanos, 0n)
})

test('backup filters combine literal search terms and the exact current branch', () => {
  const rows = sorted([
    backup('1790000000123456800', 'feature/parser.v2', 'f'.repeat(64)),
    backup('1790000000123456801', 'feature/Parser.v2', 'f'.repeat(64)),
    backup('1790000000123456802', 'feature/parser/v2', 'a'.repeat(40)),
  ])
  assert.equal(filter(rows, 'FFFF  fEaTure/PARSER.v2', '', 0).count, 2)
  assert.equal(filter(rows, 'ffff', 'feature/parser.v2', 0).items[0].index, 0)
  assert.equal(filter(rows, '', 'feature/parser.v2', 0).count, 1)
  assert.equal(filter(rows, '.*', '', 0).count, 0)
  assert.deepEqual(filter([], '', 'main', 25), {
    items: [],
    count: 0,
    start: 0,
  })
})

test('a refreshed backup list clamps the last page and keeps duplicate tips distinct', () => {
  const rows = sorted(
    Array.from({ length: 53 }, (_, i) =>
      backup(String(1790000000123456700n + BigInt(i)), 'main', '1'.repeat(40)),
    ),
  )
  const pages = [0, 25, 50].map((i) => filter(rows, '', 'main', i))
  assert.deepEqual(
    pages.map((p) => p.items.length),
    [25, 25, 3],
  )
  assert.deepEqual(
    pages.flatMap((p) => p.items),
    rows,
  )
  const after = filter(rows.slice(0, 50), '', 'main', 50)
  assert.equal(after.start, 25)
  assert.deepEqual(after.items, rows.slice(25, 50))
})
