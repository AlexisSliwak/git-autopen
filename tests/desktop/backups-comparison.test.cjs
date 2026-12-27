const { test } = require('node:test')
const assert = require('node:assert/strict')
const { compareDetails } = require('../../desktop/history.cjs')
const {
  sorted,
  previousTip,
  nextTip,
} = require('../../desktop/renderer/backups.js')
const { tipFields } = require('../../desktop/renderer/commit-comparison.js')

test('commit comparison binds both IDs and never returns a partial or reversed pair', async () => {
  const left = 'a'.repeat(64)
  const right = 'b'.repeat(64)
  const fields = (id) => [id, ...Array(12).fill('')]
  let reply = [...fields(left), ...fields(right)]
  const calls = []
  const workspace = {
    async request(...args) {
      calls.push(args)
      return reply
    },
  }
  await assert.rejects(compareDetails(workspace, 'HEAD', right), /Invalid/)
  await assert.rejects(compareDetails(workspace, left, '--all'), /Invalid/)
  assert.deepEqual(calls, [])
  const pair = await compareDetails(workspace, left, right)
  assert.deepEqual(
    pair.map((commit) => commit.id),
    [left, right],
  )
  assert.deepEqual(calls, [['compare-details', left, right]])
  for (reply of [
    [],
    fields(left),
    [...fields(left), ...fields(right).slice(1)],
    [...fields(right), ...fields(left)],
    [...fields(left), ...fields(left)],
    [...fields(left), ...fields(right), ...fields(right)],
  ])
    await assert.rejects(
      compareDetails(workspace, left, right),
      /incomplete|Unexpected/,
    )
})

const backup = (order, tip, branch = 'topic/wip') => ({
  ref:
    'refs/git-autopen/backups/' +
    (order ? 1790000000000000000n + BigInt(order) : 'legacy') +
    '-123/' +
    branch,
  tip: tip.repeat(40),
})

test('previous tip follows the exact dated branch across pages and repeated saves', () => {
  const before = backup(1, 'b')
  const latest = backup(80, 'a')
  const rows = sorted([
    before,
    latest,
    backup(81, 'c'),
    backup(78, 'd', 'topic/WIP'),
    backup(77, 'd', 'topic'),
    backup(0, 'e'),
    ...Array.from({ length: 50 }, (_, i) => backup(i + 2, 'a')),
  ])
  assert.equal(previousTip(rows, latest).ref, before.ref)
  assert.equal(previousTip(rows, latest).index, 0)
  assert.equal(previousTip(rows, before), undefined)
  assert.equal(previousTip(rows, backup(0, 'e')), undefined)
  assert.equal(previousTip(rows, { ...latest, tip: before.tip }), undefined)
  assert.equal(previousTip(rows, backup(200, 'a')), undefined)
})

test('same-time saves and undated branches do not establish an earlier tip', () => {
  const item = backup(2, 'a')
  const peer = { ...backup(2, 'b'), ref: item.ref.replace('-123', '-456') }
  const rows = sorted([peer, item, backup(1, 'c', 'other'), backup(0, 'd')])
  assert.equal(previousTip(rows, item), undefined)
  assert.equal(previousTip(rows, peer), undefined)
})

test('newer tip skips duplicate saves, unrelated branches and ambiguous times', () => {
  const earliest = backup(1, 'a')
  const current = backup(5, 'b')
  const rows = sorted([
    earliest,
    backup(2, 'a'),
    backup(3, 'b', 'other'),
    current,
    backup(6, 'c'),
    backup(0, 'd'),
  ])
  assert.equal(nextTip(rows, earliest).ref, current.ref)
  assert.equal(previousTip(rows, current).ref, backup(2, 'a').ref)
  assert.equal(nextTip(rows, backup(6, 'c')), undefined)
  assert.equal(nextTip(rows, backup(0, 'd')), undefined)
  assert.equal(nextTip(rows, { ...earliest, tip: current.tip }), undefined)
  const peer = { ...backup(5, 'd'), ref: current.ref.replace('-123', '-456') }
  assert.equal(nextTip(sorted([...rows, peer]), earliest), undefined)
})

test('the nearest older timestamp must identify a single distinct tip', () => {
  const latest = backup(4, 'a')
  const earlier = backup(2, 'b')
  const peer = { ...backup(2, 'c'), ref: earlier.ref.replace('-123', '-456') }
  const rest = [latest, backup(3, 'a'), backup(2, 'd', 'other'), backup(1, 'd')]
  for (const order of [
    [earlier, peer],
    [peer, earlier],
  ])
    assert.equal(previousTip(sorted([...rest, ...order]), latest), undefined)
  for (const tip of [earlier.tip, latest.tip]) {
    const rows = sorted([...rest, earlier, { ...peer, tip }])
    assert.equal(previousTip(rows, latest).tip, earlier.tip)
  }
})

const tip = {
  message: 'Subject\n\nMessage body\n',
  author: 'A',
  email: 'a@example.test',
  date: '1755150000 +0500',
  committer: 'C',
  committerEmail: 'c@example.test',
  committed: '1755150000 -0100',
  signature: '',
  tree: 'a'.repeat(64),
  parents: ['b'.repeat(64), 'c'.repeat(64)],
  encoding: '',
  flags: [],
}

test('tip comparison preserves identity case, body, original offset, signature type and parent order', () => {
  const next = {
    ...tip,
    message: 'Subject\n\n<modified>\n',
    email: 'A@example.test',
    committed: '1755150000 +0000',
    signature: 'SSH',
    parents: [...tip.parents].reverse(),
  }
  const { fields, incomplete } = tipFields(tip, next)
  assert.deepEqual(
    fields.filter((f) => f.changed).map((f) => f.key),
    ['message', 'email', 'committed', 'signature', 'parents'],
  )
  assert.equal(incomplete, false)
  assert.equal(fields.find((f) => f.key === 'message').right, next.message)
  assert.equal(
    fields.find((f) => f.key === 'parents').left,
    tip.parents.join('\n'),
  )
  assert.equal(fields.find((f) => f.key === 'tree').changed, false)
})

test('tip comparisons expose line endings and whitespace-only changes', () => {
  for (const [left, right] of [
    ['approve\r\n', 'approve\n'],
    ['approve\n', 'approve'],
    ['approve\rnext', 'approve\nnext'],
    ['approve\t', 'approve '],
    ['', '\n'],
  ]) {
    const { fields } = tipFields(
      { ...tip, message: left },
      { ...tip, message: right },
    )
    const message = fields.find((field) => field.key === 'message')
    assert.equal(message.changed, true)
    assert.equal(message.label, 'Message (whitespace only)')
    assert.equal(message.left, JSON.stringify(left))
    assert.equal(message.right, JSON.stringify(right))
  }
  const prefix = 'same\n'.repeat(4000)
  const { fields, incomplete } = tipFields(
    { ...tip, message: prefix + 'end\r\n' },
    { ...tip, message: prefix + 'end\n' },
  )
  const message = fields.find((field) => field.key === 'message')
  assert.ok(incomplete && message.left.length <= 4098)
  assert.ok(message.left.includes('end\\r\\n'))
  assert.ok(message.right.includes('end\\n'))
})

test('tip comparison shows a bounded excerpt around a late change and flags incomplete displays', () => {
  const prefix = '📁'.repeat(4000)
  const suffix = '✍️'.repeat(4000)
  const { fields, incomplete } = tipFields(
    { ...tip, message: prefix + 'before' + suffix },
    { ...tip, message: prefix + 'after' + suffix },
  )
  const message = fields.find((field) => field.key === 'message')
  assert.ok(message.changed && incomplete)
  assert.match(message.left, /before/)
  assert.match(message.right, /after/)
  assert.ok(message.left.length <= 4098 && message.right.length <= 4098)
  assert.ok(message.left.isWellFormed() && message.right.isWellFormed())
  for (const flag of ['lossy', 'legacy', 'truncated', 'malformed']) {
    const result = tipFields(tip, { ...tip, flags: [flag] })
    assert.equal(result.incomplete, true)
    assert.ok(result.fields.every((field) => !field.changed))
  }
})
