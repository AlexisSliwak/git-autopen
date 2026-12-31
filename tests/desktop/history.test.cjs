const { test } = require('node:test')
const assert = require('node:assert/strict')
const history = require('../../desktop/history.cjs')
const graph = require('../../desktop/renderer/graph.js')
const signing = require('../../desktop/renderer/signing.js')
const signingReview = require('../../desktop/renderer/signing-review.js')
const diff = require('../../desktop/renderer/diff.js')
const editor = require('../../desktop/renderer/editor.js')
const {
  profileDraft,
  profileExport,
} = require('../../desktop/profile-transfer.cjs')
const { defaults, decodePreferences } = require('../../desktop/preferences.cjs')

const id = (n) => n.toString(16).padStart(40, '0')
test('signing review limits each action independently and combines ID prefix and action filters', () => {
  const bulk = Array.from({ length: 10_000 }, (_, i) => 'sign ' + id(i))
  const tip = 'abc123'.padEnd(40, '0')
  const tail = [...bulk, 'replace ' + tip, 'resign ' + id(10_001)]
  const counts = { sign: 11_000, replace: 1, resign: 1, recreate: 0 }
  const changes = history.signingChanges(tail, tip, counts)
  assert.equal(changes.length, 10_002)
  assert.throws(
    () => history.signingChanges(tail.slice(1), tip, counts),
    /Incomplete/,
  )
  assert.throws(
    () => history.signingChanges([...tail, 'sign ' + id(10_000)], tip, counts),
    /Invalid/,
  )
  assert.deepEqual(signingReview.filter(changes, 'replace', ' AbC1 '), [
    { action: 'replace', id: tip },
  ])
  assert.deepEqual(signingReview.filter(changes, 'sign', 'abc'), [])
  assert.deepEqual(signingReview.filter(changes, '', 'c123'), [])
  assert.deepEqual(signingReview.filter(changes, '', id(10_001)), [
    { action: 'resign', id: id(10_001) },
  ])
})
const row = (n, ...parents) => ({
  id: id(n),
  parents: parents.map(id),
  tree: id(n + 100),
  flags: [],
  author: 'Ada',
  email: 'a@example.org',
  date: '1700000000 +0530',
  committer: 'Bea',
  committerEmail: 'b@example.org',
  committed: '1700000123 -0400',
  signature: '',
  message: 'Subject ' + n,
})
test('history sources keep the chosen name when several refs share a tip', () => {
  const branch = 'refs/heads/main'
  const refs = [
    { id: id(1), name: branch, kind: 'branch' },
    { id: id(1), name: 'refs/heads/<topic>', kind: 'branch' },
    { id: id(1), name: 'refs/remotes/origin/main', kind: 'remote' },
    { id: id(1), name: 'refs/tags/v1', kind: 'annotated' },
    { id: id(2), name: 'refs/tags/v2', kind: 'tag' },
    { id: id(3), name: 'refs/stash', kind: 'stash' },
    { id: id(4), name: 'refs/git-autopen/backups/main/1', kind: 'backup' },
  ]
  const data = { branch, refs }
  const { groups, active } = graph.sources(data, id(1), refs[3].name)
  assert.equal(active, refs[3])
  assert.deepEqual(
    [...groups],
    [
      ['Branches', [refs[1]]],
      ['Remotes', [refs[2]]],
      ['Tags', [refs[3], refs[4]]],
      ['Stash', [refs[5]]],
      ['Backups', [refs[6]]],
    ],
  )
  // A name that has moved cannot change the ID being browsed.
  assert.equal(graph.sources(data, id(1), refs[4].name).active, refs[1])
  for (const scope of ['head', 'all', id(8)])
    assert.equal(graph.sources(data, scope, refs[1].name).active, undefined)
  const detached = graph.sources({ branch: '', refs }, id(1), branch)
  assert.equal(detached.active, refs[0])
  assert.equal(detached.groups.get('Branches').length, 2)
})
test('graph navigation saves only view state and rechecks each page before restoring a selection', async () => {
  const state = {
    scope: id(3),
    sourceName: 'refs/heads/topic',
    order: 'date',
    query: 'given',
    filter: 'author',
    data: { snapshot: id(100), rows: [row(3), row(2), row(1)] },
    selected: new Set([id(1)]),
    anchor: id(1),
    focus: id(3),
    scroll: 74,
    type: 'verified',
    laneStart: 0,
    search: 'pending replacement',
    searchMode: 'path',
    editor: { dirty: true },
    review: { dangerous: true },
    checks: new Map([[id(1), true]]),
  }
  const saved = graph.bookmark(state)
  assert.equal(saved.position.sourceName, state.sourceName)
  assert.ok(!('sourceName' in saved.request))
  assert.equal(saved.position.search, 'given')
  assert.equal(saved.position.searchMode, 'author')
  assert.equal(saved.position.type, 'all')
  state.selected.clear()
  assert.deepEqual([...saved.position.selected], [id(1)])
  for (const key of ['editor', 'review', 'checks', 'data'])
    assert.ok(!(key in saved.position))
  const first = () => ({ snapshot: id(100), rows: [row(3)], more: true })
  const result = first()
  assert.equal(
    await graph.restorePages(saved, result, async (args) => {
      assert.equal(args.snapshot, id(100))
      assert.equal(args.query, 'given')
      assert.equal(args.order, 'date')
      return {
        snapshot: id(100),
        rows: [row(3 - args.offset)],
        more: args.offset === 1,
      }
    }),
    true,
  )
  assert.deepEqual(
    result.rows.map((item) => item.id),
    [id(3), id(2), id(1)],
  )
  assert.equal(
    await graph.restorePages(
      saved,
      { ...first(), snapshot: id(101) },
      assert.fail,
    ),
    false,
  )
  assert.equal(
    await graph.restorePages(saved, first(), async () => ({
      snapshot: id(100),
      rows: [row(2), row(4)],
      more: false,
    })),
    false,
  )
  for (const page of [
    { snapshot: id(101), rows: [row(2)] },
    { snapshot: id(100), rows: [], more: true },
  ])
    await assert.rejects(
      graph.restorePages(saved, first(), async () => page),
      /changed/,
    )
})

test('ancestry selection crosses only connecting branches and never bridges a shallow gap', () => {
  const rows = [
    row(9, 8, 7),
    row(8, 5),
    row(7, 6, 4),
    row(6, 5),
    row(5, 3),
    row(4, 3),
    row(3),
    row(2),
  ]
  const endpoints = new Set([id(5), id(9)])
  assert.deepEqual(
    [...graph.ancestry(rows, endpoints, true)],
    [id(9), id(8), id(5)],
  )
  assert.deepEqual(
    [...graph.ancestry(rows, endpoints)].sort(),
    [9, 8, 7, 6, 5].map(id).sort(),
  )
  assert.throws(
    () => graph.ancestry(rows, new Set([id(7), id(8)])),
    /no loaded/,
  )
  assert.throws(
    () => graph.ancestry(rows, new Set([id(7), id(4)]), true),
    /first-parent/,
  )
  assert.throws(() => graph.ancestry(rows, new Set([id(9)])), /two endpoints/)
  rows[0].flags = ['shallow']
  assert.throws(() => graph.ancestry(rows, endpoints), /no loaded/)
})

const branch = 'refs/heads/main'
const merge = [
  row(9, 8, 7, 6),
  row(8, 4),
  row(7, 4),
  row(6, 5),
  row(5, 4),
  row(4, 3),
  row(3),
  row(2),
]
const ids = (items) => items.map((item) => item.id)
test('the graph joins octopus merges at the parent and gives disconnected roots no stray lines', () => {
  const view = graph.layout(merge)
  assert.equal(view.width, 3)
  assert.deepEqual(
    view.entries[0].links.map((l) => l.column),
    [0, 1, 2],
  )
  const join = view.entries[5]
  assert.deepEqual(
    join.arrivals.map((a) => a.column),
    [0, 1, 2],
  )
  assert.deepEqual(join.through, [])
  assert.equal(join.links[0].column, 0)
  assert.equal(view.entries.at(-1).incoming, false)
  assert.deepEqual(view.entries.at(-1).through, [])
  assert.equal(view.entries.at(-1).column, 0)
  assert.deepEqual(graph.layout(merge), view)
})
test('each drawn edge in a wide DAG lands on its parent, including independent first-parent tracks', () => {
  const rows = []
  for (let n = 600; n > 0; n--) {
    const parents = [n - 1, n - 3, n - 19, n - 64].filter(
      (p, i) => p > 0 && (i === 0 || (n + i) % 3 === 0),
    )
    rows.push(row(n, ...parents))
  }
  const view = graph.layout(rows, { laneStart: 9 })
  const byId = new Map(view.entries.map((entry) => [entry.row.id, entry]))
  assert.ok(view.width > 9)
  for (const entry of view.entries) {
    assert.ok(entry.through.every((l) => l.column >= 9 && l.column < 18))
    assert.deepEqual(
      entry.links.map((l) => l.id),
      entry.row.parents,
    )
    for (const link of entry.links) {
      assert.ok(
        byId
          .get(link.id)
          .arrivals.some(
            (l) => l.column === link.column && l.color === link.color,
          ),
      )
    }
  }
})
test('new tracks always take the lowest free lane, including released and repeated ones', () => {
  let seed = 7
  const random = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return Math.floor((seed / 2147483648) * n)
  }
  let released = 0
  let repeated = 0
  for (let round = 0; round < 60; round++) {
    const rows = []
    for (let n = 80; n > 0; n--) {
      const parents = Array.from({ length: random(5) }, () =>
        Math.max(1, n - 1 - random(12)),
      ).filter((parent) => parent < n)
      repeated += parents.length - new Set(parents).size
      rows.push(row(n, ...parents))
    }
    // Replay the drawing and track which lanes are taken after each row.
    const taken = new Map()
    const lowest = () => {
      let lane = 0
      while (taken.has(lane)) lane++
      return lane
    }
    for (const entry of graph.layout(rows, { laneSpan: 1000 }).entries) {
      const arriving = [...taken].filter(([, id]) => id === entry.row.id)
      assert.deepEqual(
        entry.arrivals.map((lane) => lane.column).sort((a, b) => a - b),
        arriving.map(([lane]) => lane).sort((a, b) => a - b),
      )
      const column = arriving.length
        ? Math.min(...arriving.map(([lane]) => lane))
        : lowest()
      assert.equal(entry.column, column)
      for (const [lane] of arriving) taken.delete(lane)
      assert.deepEqual(
        entry.through.map((lane) => lane.column),
        [...taken.keys()].sort((a, b) => a - b),
      )
      assert.deepEqual(
        entry.links.map((link) => link.id),
        [...new Set(entry.row.parents)],
      )
      entry.links.forEach((link, index) => {
        const waiting = [...taken].some(([, id]) => id === link.id)
        if (index === 0) assert.equal(link.column, column)
        else if (waiting) return assert.equal(taken.get(link.column), link.id)
        else {
          assert.equal(link.column, lowest())
          if (link.column < Math.max(-1, ...taken.keys())) released++
        }
        taken.set(link.column, link.id)
      })
    }
  }
  assert.ok(released > 50 && repeated > 50)
})
test('shallow, filtered, paginated and first-parent views distinguish hidden and pending parents', () => {
  const [first] = merge
  assert.equal(graph.layout([first]).entries[0].hidden, 3)
  assert.equal(graph.layout([first], { more: true }).entries[0].links.length, 3)
  assert.equal(
    graph.layout([first], { more: true, filtered: true }).entries[0].links
      .length,
    0,
  )
  assert.equal(
    graph.layout([{ ...first, flags: ['shallow'] }], { more: true }).entries[0]
      .hidden,
    3,
  )
  assert.deepEqual(
    graph.layout(merge, { first: true }).entries[0].links.map((l) => l.id),
    [id(8)],
  )
  assert.equal(graph.layout([row(8, 7, 7), row(7)]).entries[0].links.length, 1)
  assert.deepEqual(graph.layout([]).entries, [])
})
test('filters distinguish signatures, exact identity, roots, repeated trees and literal refs', () => {
  const rows = structuredClone(merge)
  rows[1].tree = rows[5].tree
  rows[1].signature = 'SSH'
  rows[1].author = 'Ada Lovelace'
  const refs = new Map([[id(6), [{ name: 'refs/heads/feature/[a]' }]]])
  const find = (kind, query = '', profile) =>
    ids(graph.filter(rows, query, kind, refs, profile))
  assert.deepEqual(find('all', '[A]'), [id(6)])
  assert.deepEqual(find('empty'), [id(8)])
  assert.deepEqual(find('roots'), [id(3), id(2)])
  assert.deepEqual(find('merges'), [id(9)])
  assert.deepEqual(find('signed'), [id(8)])
  assert.deepEqual(find('unsigned'), ids(rows.filter((r) => !r.signature)))
  assert.deepEqual(
    find('mine', '', { name: 'Ada', email: 'a@example.org', match: 'author' }),
    ids(rows.filter((r) => r.author === 'Ada')),
  )
  assert.deepEqual(
    find('mine', '', { name: 'Bea', email: 'b@example.org', match: 'either' }),
    ids(rows),
  )
  assert.deepEqual(
    find('mine', '', { name: 'Bea', email: 'B@example.org', match: 'either' }),
    [],
  )
  assert.deepEqual(find('mine'), [])
})
test('batch verification is bound to the displayed fingerprint and distinguishes a missing check from a negative one', async () => {
  const ids = [id(9), id(8)]
  const fingerprint = 'A'.repeat(40)
  const mock = (response) => ({
    repo: { profile: { fingerprint } },
    request: async (...args) => {
      assert.deepEqual(args, ['verify', ...ids])
      return response
    },
  })
  const valid = await history.verify(
    mock(['verified', fingerprint, 'unverified', fingerprint]),
    ids,
  )
  assert.deepEqual(valid, [true, false])
  const checks = new Map(ids.map((id, i) => [id, valid[i]]))
  const matches = (kind) =>
    graph.filter(merge, '', kind, new Map(), null, checks).map((r) => r.id)
  assert.deepEqual(matches('verified'), [id(9)])
  assert.deepEqual(matches('unverified'), [id(8)])
  await assert.rejects(
    history.verify(mock(['verified', fingerprint]), ids),
    /incomplete/,
  )
  await assert.rejects(
    history.verify(mock(['verified', fingerprint, 'verified', 'other']), ids),
    /key changed/,
  )
  await assert.rejects(
    history.verify(mock(['bad', fingerprint, 'verified', fingerprint]), ids),
    /Invalid/,
  )
  for (const invalid of [[], ['HEAD'], Array(129).fill(id(9)), 'object'])
    await assert.rejects(history.verify(mock([]), invalid), /Invalid/)
})

test('range selection follows visible order, retains hidden selections and toggles independently', () => {
  const hidden = new Set([id(100)])
  const visible = merge.filter((r) => r.id !== id(7))
  const range = graph.toggle(hidden, visible, id(8), id(5), true)
  assert.deepEqual([...range], [id(100), id(8), id(6), id(5)])
  assert.deepEqual(
    [...graph.toggle(range, visible, id(6), '')],
    [id(100), id(8), id(5)],
  )
  assert.deepEqual([...hidden], [id(100)])
})
test('historical wall times round trip in their actual offset, with invalid calendar dates refused', () => {
  for (const zone of ['+0530', '-0345', '+1400', '-1200', '-0000']) {
    const value = '1700000000 ' + zone
    assert.equal(graph.gitDate(graph.localDate(value), zone), value)
  }
  assert.equal(graph.gitDate('1970-01-01T00:00', '+0000'), '0 +0000')
  assert.equal(graph.localDate('not a timestamp'), '')
  for (const [value, zone] of [
    ['2023-02-29T00:00', '+0000'],
    ['1970-01-01T01:00', '+0530'],
    ['2026-07-05T11:25', '+1401'],
    ['2026-07-05T11:25', '-0960'],
  ])
    assert.throws(() => graph.gitDate(value, zone))
})
test('diff rendering keeps binary and rename metadata, pairs changes and restarts hunk line numbers', () => {
  const parts = diff.sections(
    'diff --git a/x b/y\nsimilarity index 85%\nrename from x\nrename to y\n--- a/x\n+++ b/y\n@@ -1,2 +1,3 @@\n base\n-old\n+new\n+added\n\\ No newline at end of file\n@@ -10 +11 @@ f()\n context\ndiff --git a/a b/a\nBinary files a/a and b/a differ\n',
  )
  assert.equal(parts.length, 2)
  const rows = diff.lines(parts[0])
  assert.equal(rows[2].text, 'rename to y')
  assert.deepEqual(rows.at(-1), {
    kind: 'context',
    left: 10,
    right: 11,
    text: 'context',
  })
  const pairs = diff.pairs(rows)
  assert.ok(pairs.some(([a, b]) => a?.text === 'old' && b?.text === 'new'))
  assert.ok(pairs.some(([a, b]) => !a && b?.text === 'added'))
  assert.ok(
    pairs.some(
      ([a]) => a?.kind === 'info' && a.text.startsWith('\\ No newline'),
    ),
  )
  assert.equal(diff.lines(parts[1])[0].kind, 'info')
  assert.deepEqual(diff.lines(parts[0], 3), rows.slice(0, 3))
  assert.equal(
    diff.lines('@@ -0,0 +1,300000 @@\n' + '+x\n'.repeat(300000), 801).length,
    801,
  )
})

test('key suggestions honor a Git preference, secondary user IDs, ambiguity and unusable keys', () => {
  const one = {
    label: 'Ada <ada@example.net>\nA. Test <other@example.net>',
    source: 'gpg',
    fingerprint: 'A'.repeat(40),
  }
  const two = {
    ...one,
    label: 'Bea <b@example.net>',
    fingerprint: 'B'.repeat(40),
  }
  const ssh = {
    label: 'b@example.net',
    source: 'ssh-agent',
    fingerprint: 'SHA256:' + 'X'.repeat(43),
  }
  const unusable = { ...one, preferred: true, issue: 'Expired' }
  const keys = [unusable, one, two, ssh]
  assert.equal(signing.suggest(keys, 'other@example.net', ''), one)
  assert.equal(signing.suggest(keys, 'b@example.net', ''), null)
  assert.equal(signing.suggest(keys, 'b@example.net', 'openpgp'), two)
  assert.equal(signing.suggest(keys, 'b@example.net', 'ssh'), ssh)
  assert.equal(
    signing.suggest(
      [{ ...one, preferred: true }, ssh],
      'ada@example.net',
      'ssh',
    ),
    ssh,
  )
  assert.equal(
    signing.suggest([{ ...ssh, preferred: true }], 'b@example.net', 'openpgp'),
    null,
  )
  assert.equal(signing.suggest([one], 'ada@example.net', 'x509'), null)
  assert.equal(signing.suggest([unusable], 'ada@example.net', 'openpgp'), null)
  assert.equal(
    signing.suggest(
      [one, two, { ...ssh, preferred: true }],
      'ada@example.net',
      'ssh',
    ).fingerprint,
    ssh.fingerprint,
  )
  assert.deepEqual(signing.uid(one, 'other@example.net'), {
    name: 'A. Test',
    email: 'other@example.net',
  })
  assert.equal(signing.uid(ssh, ''), null)
})
test('identity suggestions never count one commit twice, or use a damaged or untrusted display string', () => {
  const rows = [
    row(1),
    { ...row(2), committer: 'Ada', committerEmail: 'a@example.org' },
    { ...row(3), flags: ['lossy'] },
    { ...row(4), author: 'bad\nname', committer: '<bad>' },
  ]
  const authors = signing.identities(rows, 'author')
  assert.deepEqual(authors, [{ name: 'Ada', email: 'a@example.org', count: 2 }])
  assert.deepEqual(signing.identities(rows, 'either'), [
    ...authors,
    { name: 'Bea', email: 'b@example.org', count: 1 },
  ])
  assert.equal(signing.identities(rows, 'committer')[0].count, 1)
  const keys = {
    name: 'Ada',
    email: 'a@example.org',
    keys: [
      {
        source: 'gpg',
        fingerprint: 'A'.repeat(40),
        label: 'Ada <a@example.org>\nLin <l@test.org>',
      },
    ],
  }
  assert.deepEqual(
    signing.sources(keys, authors).map((o) => o.name),
    ['Ada', 'Lin'],
  )
})
test('an SSH export transfers a fingerprint without authorizing any path, key bytes or machine-specific signer', () => {
  const local = {
    name: 'A User',
    email: 'a@example.org',
    fingerprint: 'SHA256:' + 'A'.repeat(42) + 'z',
    match: 'either',
    encodedProgram: 'ssh:file',
    program: '/tmp/private',
    publicKey: 'sensitive',
  }
  const data = profileExport(local)
  assert.deepEqual(Object.keys(data).sort(), [
    'email',
    'fingerprint',
    'format',
    'match',
    'name',
  ])
  assert.equal(profileDraft(data).mode, 'ssh-select')
  assert.equal(profileDraft(data, local).mode, 'ssh-keep')
  assert.equal(
    profileDraft(data, {
      ...local,
      fingerprint: local.fingerprint.toUpperCase(),
    }).mode,
    'ssh-select',
  )
  for (const patch of [
    { encodedProgram: '/tmp/x' },
    { file: '/tmp/x' },
    { fingerprint: 'SHA256:AAAA' },
    { email: 'a\nb@test.org' },
  ])
    assert.throws(() => profileDraft({ ...data, ...patch }), /Invalid/)
})
test('a legacy shortcut file keeps a previous custom assignment of the new history shortcut', () => {
  const data = {
    format: 'git-autopen-preferences-v1',
    global: structuredClone(defaults),
    projects: {},
  }
  delete data.global.autoDownload
  delete data.global.spellCheck
  delete data.global.spellLanguages
  delete data.global.shortcuts.history
  assert.equal(decodePreferences(data).global.shortcuts.history, '4')
  data.global.shortcuts.settings = '4'
  const migrated = decodePreferences(data)
  assert.equal(migrated.global.shortcuts.history, '')
  assert.equal(migrated.global.shortcuts.settings, '4')
  delete data.global.shortcuts.preview
  assert.throws(() => decodePreferences(data), /Invalid/)
})
test('edit forms retain exact messages, support per-commit overrides and serialize only requested changes', () => {
  const data = { branch, head: id(9) }
  const single = editor.create([{ ...merge[0], message: '\nmessage\n\n' }])
  assert.throws(() => editor.request({ data, editor: single }), /Choose what/)
  single.common.changeAuthor = true
  single.common.author = 'Updated'
  assert.deepEqual(editor.request({ data, editor: single }).edits, [
    { id: id(9), author: 'Updated', email: 'a@example.org' },
  ])
  const batch = editor.create(merge.slice(0, 3))
  Object.assign(batch.common, {
    mode: 'prefix',
    message: 'fix: ',
    sign: 'sign',
    dateMode: 'shift',
    shiftField: 'committer',
    shift: '-60',
  })
  batch.overrides.set(id(8), {
    ...batch.common,
    sign: 'keep',
    mode: 'reword',
    message: 'independent',
    dateMode: 'keep',
  })
  const result = editor.request({ data, editor: batch })
  assert.equal(result.edits.length, 3)
  assert.deepEqual(result.edits[0], {
    id: id(9),
    mode: 'prefix',
    message: 'fix: ',
    sign: 'sign',
    committed: '~-3600',
  })
  assert.deepEqual(result.edits[1], {
    id: id(8),
    mode: 'reword',
    message: 'independent',
  })
  batch.operation = 'reorder'
  assert.deepEqual(editor.request({ data, editor: batch }).edits, [
    { id: id(7) },
    { id: id(8) },
    { id: id(9) },
  ])
  batch.operation = 'edit'
  batch.common.shift = '0'
  assert.throws(() => editor.request({ data, editor: batch }), /nonzero/)
})

test('edit messages, paths and identities cannot inject another instruction or exceed the request limit', () => {
  const message = '日本語\n\tv1\tanother\n#comment\n'
  const change = {
    branch,
    tip: id(9),
    operation: 'edit',
    edits: [
      {
        id: id(8),
        mode: 'reword',
        message,
        author: '李',
        email: 'u@e',
        date: '0 +0000',
      },
    ],
  }
  const input = history.editInput(change)
  const lines = input.split('\n')
  assert.equal(lines.length, 3)
  assert.equal(lines[1].split('\t').length, 12)
  assert.equal(Buffer.from(lines[1].split('\t')[3], 'hex').toString(), message)
  for (const patch of [
    { sign: 'force' },
    { mode: 'drop' },
    { id: '../bad' },
    { date: '~1\n0' },
    { message: 'a\0b' },
    { message: '\ud800' },
  ])
    assert.throws(() =>
      history.editInput({
        ...change,
        edits: [{ ...change.edits[0], ...patch }],
      }),
    )
  for (const patch of [
    { edits: [] },
    { edits: [...change.edits, ...change.edits] },
    { operation: 'replace-tree' },
    { branch: 'refs/tags/test' },
    { tip: 'HEAD' },
  ])
    assert.throws(() => history.editInput({ ...change, ...patch }))
  const large = 'x'.repeat(1024 * 1024)
  assert.throws(
    () =>
      history.editInput({
        ...change,
        edits: [1, 2, 3, 4].map((n) => ({
          id: id(n),
          mode: 'reword',
          message: large,
        })),
      }),
    /8 MiB/,
  )
})
test('the main-process boundary refuses unexpected Git expressions and incomplete responses', async () => {
  const calls = []
  const mock = (fields) => ({
    request: async (...args) => {
      calls.push(args)
      return fields
    },
  })
  const options = {
    scope: 'head',
    order: 'topo',
    filter: '',
    query: '',
    offset: 0,
    snapshot: '',
  }
  for (const patch of [
    { scope: '--all' },
    { order: 'raw' },
    { filter: 'command' },
    { query: '\0' },
    { offset: 1 },
    { offset: -1 },
    { snapshot: 'HEAD' },
  ])
    await assert.rejects(
      history.graph(mock([]), { ...options, ...patch }),
      /Invalid/,
    )
  await assert.rejects(history.detail(mock([]), 'HEAD~1'))
  await assert.rejects(history.resolve(mock([]), '--help'))
  await assert.rejects(
    history.diff(mock([]), {
      base: id(1),
      target: id(2),
      ignore: false,
      context: 10000,
    }),
  )
  await assert.rejects(
    history.blame(mock([]), {
      commit: id(1),
      file: id(3),
      path: 'a',
      start: 0,
    }),
  )
  assert.equal(calls.length, 0)
  await assert.rejects(
    history.graph(
      mock([id(9), branch, 'false', 'false', id(4), '1', '1']),
      options,
    ),
    /Missing/,
  )
  await assert.rejects(history.detail(mock([id(8)]), id(8)), /incomplete/)
  await assert.rejects(history.resolve(mock([id(8)]), '1111111'))
  await assert.rejects(
    history.tree(mock(['1', '100755', 'blob', id(7)]), id(3)),
    /incomplete/,
  )
  await assert.rejects(history.reflog(mock([id(1), 'date'])), /incomplete/)
  await assert.rejects(history.blob(mock(['-2', '0', '1', '']), id(2)))
  await assert.rejects(
    history.discover(mock(['n', 'e', '', 'p', '', '', 'gpg']), 'auto'),
    /incomplete/,
  )
  await assert.rejects(
    history.discover(
      mock(['n', 'e', '', 'p', '', 'no client', '', 'gpg']),
      'auto',
    ),
    /incomplete/,
  )
  assert.deepEqual(
    (
      await history.discover(
        mock(['n', 'e', '', 'p', '', 'no client', '']),
        'auto',
      )
    ).keys,
    [],
  )
})
test('SHA-256 graph records, renamed paths, submodules, binary files and old HEAD movements retain their shapes', async () => {
  const mock = (...fields) => ({ request: async () => fields })
  const h = '9'.repeat(64),
    a = 'a'.repeat(64),
    b = 'b'.repeat(64)
  const data = await history.graph(
    mock(
      h,
      branch,
      'true',
      'false',
      a,
      '1',
      '1',
      branch,
      h,
      'branch',
      h,
      a + ' ' + b,
      b,
      'A',
      'a@e',
      '0 +0000',
      'B',
      'b@e',
      '1 +0530',
      'SSH',
      '',
      'shallow',
      '日本語',
    ),
    {
      scope: 'head',
      order: 'topo',
      filter: '',
      query: '',
      offset: 0,
      snapshot: '',
    },
  )
  assert.deepEqual(data.rows[0].parents, [a, b])
  assert.deepEqual(data.rows[0].flags, ['shallow'])
  assert.equal(data.refs[0].name, branch)
  const result = await history.diff(
    mock('0', 'patch', '-', '-', 'a\nb', 'a\tb'),
    { base: a, target: h, ignore: false, context: 3 },
  )
  assert.deepEqual(result.files, [
    { added: null, deleted: null, from: 'a\nb', path: 'a\tb' },
  ])
  assert.deepEqual(
    (await history.tree(mock('1', '160000', 'commit', a, 'submodule', '0'), b))
      .entries,
    [
      {
        id: a,
        mode: '160000',
        kind: 'commit',
        name: 'submodule',
        lossy: false,
      },
    ],
  )
  assert.deepEqual(await history.blob(mock('4', '0', '1', ''), h), {
    size: 4,
    clipped: false,
    binary: true,
    text: '',
  })
  assert.deepEqual(await history.reflog(mock(h, '1 +0000', 'reset')), [
    { id: h, date: '1 +0000', label: 'reset' },
  ])
})
test('impossible signature totals and truncated impacts never become a review', () => {
  const fields = [
    id(5),
    branch,
    id(9),
    'edit',
    'A'.repeat(40),
    '3',
    '1',
    '2',
    '1',
    '1',
    '0',
    '1',
    '0',
    '2',
  ]
  assert.equal(history.summary(fields).renewals, 1)
  assert.throws(
    () => history.summary([...fields, id(7), 'descendant']),
    /incomplete/,
  )
  for (const [i, v] of [
    [5, '1'],
    [6, '4'],
    [7, '4'],
    [8, '3'],
    [9, '0'],
    [10, '1'],
    [12, '2'],
  ])
    assert.throws(() => history.summary(fields.with(i, v)), /inconsistent/)
})

test('the focus probe uses the verified folder and graph request without touching the review', async () => {
  const options = {
    scope: 'head',
    order: 'topo',
    filter: 'grep',
    query: 'test',
  }
  const review = { id: 1 }
  const workspace = {
    binding: 'pinned',
    checkedDirectory: async () => '/selected',
    review,
  }
  const read = async (...args) => {
    assert.deepEqual(args, [
      '/selected',
      'graph-snapshot',
      'pinned',
      'head',
      'topo',
      'grep',
      'test',
    ])
    return ['', id(1), id(2)]
  }
  assert.deepEqual(await history.graphSnapshot(workspace, options, read), {
    branch: '',
    head: id(1),
    snapshot: id(2),
    original: id(2),
  })
  for (const fields of [
    ['', '', 'HEAD'],
    ['', 'HEAD', id(1)],
    ['', '', id(2), id(3)],
    [],
  ])
    await assert.rejects(
      history.graphSnapshot(workspace, options, async () => fields),
    )
  const added = [{ name: 'refs/heads/recovered', tip: id(4) }]
  const changed = await history.graphSnapshot(
    workspace,
    { ...options, added },
    async (...args) => {
      assert.equal(args.at(-1), 'refs/heads/recovered\t' + id(4))
      return ['refs/heads/main', '', id(6), id(2)]
    },
  )
  assert.equal(changed.original, id(2))
  assert.equal(changed.head, '')
  await assert.rejects(
    history.graphSnapshot(workspace, { ...options, added: {} }, read),
    /Invalid history selection/,
  )
  for (const name of [
    'refs/tags/a',
    'refs/heads/',
    'refs/heads/a\tb',
    'refs/heads/a\nb',
  ])
    await assert.rejects(
      history.graphSnapshot(
        workspace,
        { ...options, added: [{ name, tip: id(2) }] },
        read,
      ),
      /Invalid history selection/,
    )
  assert.equal(workspace.review, review)
})
