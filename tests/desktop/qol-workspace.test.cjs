const { test } = require('node:test')
const assert = require('node:assert/strict')
const { sorted, filter, matches } = require('../../desktop/renderer/backups.js')
const { fields } = require('../../desktop/renderer/draft-preview.js')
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

test('a pinned backup survives reordering but never follows a duplicate tip or a moved ref', () => {
  const saved = backup('1790000000123456789', 'release/next', '0'.repeat(64))
  const other = backup('1790000000123456790', 'release/next', saved.tip)
  const [first, second] = sorted([saved, other])
  assert.ok(matches(second, saved))
  assert.ok(!matches(first, saved))
  assert.ok(!matches({ ...second, tip: '1'.repeat(64) }, saved))
  assert.ok(!matches(second, undefined))
  assert.ok(matches(sorted([other, saved])[1], second))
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
    undated: 0,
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

test('distinct tips keep the newest matching save on each exact branch before pagination', () => {
  const rows = sorted([
    backup('1790000000123456700', 'main', 'a'.repeat(40)),
    backup('1790000000123456701', 'Main', 'a'.repeat(40)),
    backup('1790000000123456702', 'main', 'b'.repeat(40)),
    backup('1790000000123456703', 'main', 'a'.repeat(40)),
    backup('legacy', 'main', 'b'.repeat(40)),
    backup('legacy', 'hotfix', 'c'.repeat(64)),
  ])
  const distinct = (query = '', branch = '') =>
    filter(rows, query, branch, 25, { distinct: true }).items.map(
      (row) => row.index,
    )
  assert.deepEqual(distinct(), [3, 2, 1, 5])
  assert.deepEqual(distinct('', 'main'), [3, 2])
  assert.deepEqual(distinct('1790000000123456700'), [0])
  assert.deepEqual(distinct('legacy'), [4, 5])
  assert.equal(filter(rows, '', '', 0).count, 6)
})

test('backup dates include the whole day at nanosecond precision and skip unknown dates', () => {
  for (const utc of [true, false]) {
    const instant = (day) =>
      BigInt(Date.parse(day + 'T00:00:00' + (utc ? 'Z' : ''))) * 1_000_000n
    const from = instant('2026-03-08')
    const after = instant('2026-03-09')
    const rows = sorted(
      [from - 1n, from, after - 1n, after, 'legacy'].map((stamp, i) =>
        backup(String(stamp), 'topic', String(i).repeat(40)),
      ),
    )
    const indices = (options) =>
      filter(rows, '', '', 0, { utc, ...options }).items.map((row) => row.index)
    assert.deepEqual(
      indices({ from: '2026-03-08', through: '2026-03-08' }),
      [2, 1],
    )
    assert.deepEqual(indices({ through: '2026-03-08' }), [2, 1, 0])
    assert.deepEqual(indices({ from: '2026-03-08' }), [3, 2, 1])
    assert.deepEqual(indices({ from: '2026-03-09', through: '2026-03-08' }), [])
    assert.deepEqual(indices({}), [3, 2, 1, 0, 4])
  }
})

test('latest per branch picks the most recent matching dated ref with exact branch case', () => {
  const rows = sorted([
    backup('1790000000123456700', 'Main', 'a'.repeat(40)),
    backup('1790000000123456701', 'main', 'a'.repeat(40)),
    backup('1790000000123456702', 'main', 'b'.repeat(40)),
    backup('legacy', 'other', 'a'.repeat(40)),
  ])
  const latest = (query) =>
    filter(rows, query, '', 0, { latest: true }).items.map((row) => row.index)
  assert.deepEqual(latest(''), [2, 0])
  assert.deepEqual(latest('aaaa'), [1, 0])
  assert.deepEqual(latest('other'), [])
})

test('a draft inspection distinguishes group changes, skipped commits and individual edits', () => {
  const ids = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)]
  const keep = { mode: 'keep', dateMode: 'keep', sign: 'keep' }
  const edit = {
    operation: 'edit',
    ids,
    common: {
      ...keep,
      mode: 'replace',
      find: 'typo',
      message: '',
      sign: 'renew',
      dateMode: 'shift',
      shift: '-35',
      shiftField: 'committer',
    },
    overrides: [
      [ids[0], keep],
      [
        ids[2],
        {
          ...keep,
          mode: 'prefix',
          message: 'WIP: ',
          trailer: 'Fixes: 3',
          changeAuthor: true,
          author: 'Pat',
          email: 'a@example.test',
          changeCommitter: true,
          committer: 'Lee',
          committerEmail: 'b@example.test',
          dateMode: 'both',
          authorTime: '2026-03-14T10:11',
          authorZone: '-0300',
          commitTime: '2026-03-14T13:15',
          commitZone: '+0000',
        },
      ],
    ],
  }
  assert.deepEqual(fields(edit, 0), [
    ['Find', 'typo'],
    ['Replacement', ''],
    ['Shift dates', '-35 min · committer'],
    ['Signature', 'renew'],
  ])
  assert.deepEqual(fields(edit, 1), [
    ['Commit ID', ids[0]],
    ['Edits', 'Skip group edits'],
  ])
  assert.deepEqual(fields(edit, 2), [
    ['Commit ID', ids[2]],
    ['Subject prefix', 'WIP: '],
    ['Trailer', 'Fixes: 3'],
    ['Author', 'Pat <a@example.test>'],
    ['Committer', 'Lee <b@example.test>'],
    ['Author date', '2026-03-14T10:11 -0300'],
    ['Committer date', '2026-03-14T13:15 +0000'],
  ])
})

test('draft inspection shows other saved message text without treating it as an active edit', () => {
  const common = {
    mode: 'keep',
    sign: 'keep',
    dateMode: 'keep',
    original: 'Source text',
    textByMode: {
      keep: '',
      reword: 'Source text',
      append: 'Some unfinished notes',
    },
  }
  assert.deepEqual(fields({ operation: 'edit', ids: ['a'], common }, 0), [
    ['Edits', 'No changes'],
    ['Unused paragraph', 'Some unfinished notes'],
  ])
})

test('structural draft inspection shows the requested order and split paths without exposing inactive edits', () => {
  const base = {
    common: { message: 'unrelated text' },
    overrides: [],
    groupMessage: 'New title',
    order: ['c', 'a', 'b'],
  }
  assert.deepEqual(fields({ ...base, operation: 'reorder' }, 0), [
    ['Oldest to newest', 'c\na\nb'],
  ])
  assert.deepEqual(
    fields({ ...base, operation: 'split', paths: ['foo/bar', 'a\nb'] }, 0),
    [
      ['Paths in first commit (2)', 'foo/bar\n"a\\nb"'],
      ['First commit message', 'New title'],
    ],
  )
  assert.deepEqual(fields({ ...base, operation: 'squash' }, 0), [
    ['Combined message', 'New title'],
  ])
  assert.deepEqual(fields({ ...base, operation: 'drop' }, 0), [])
})
