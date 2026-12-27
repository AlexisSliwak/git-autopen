const { test } = require('node:test')
const assert = require('node:assert/strict')
const signing = require('../../desktop/renderer/signing.js')
const review = require('../../desktop/renderer/signing-review.js')

const name = 'Ana Rivera'
const email = 'ana@example.test'
const ana = { author: name, email, committer: name, committerEmail: email }
const saved = {
  name,
  email,
  match: 'author',
  fingerprint: 'A'.repeat(40),
  program: '/trusted/gpg',
}

test('pasting one Git identity preserves the exact pair and rejects ambiguous or damaged text', () => {
  const input = 'Ana  É. Rivera <Ana+git@Example.test>'
  for (const line of [input, input + '\n', input + '\r\n'])
    assert.deepEqual(signing.parseIdentity(line), {
      name: 'Ana  É. Rivera',
      email: 'Ana+git@Example.test',
    })
  const limit = 'n'.repeat(4096)
  assert.equal(signing.parseIdentity(limit + ' <a@b>').name, limit)
  for (const text of [
    '',
    'Ana',
    '<a@test>',
    'Ana <invalid>',
    'Ana <a@test> other',
    'Ana <a@test>\nBob <b@test>',
    'Ana\nBob <b@test>',
    input + '\n\n',
    'Ana <a@test> <b@test>',
    'Ana < a@test>',
    ' Ana <a@test>',
    'Ana  <a@test>',
    'A\tB <a@test>',
    'A� <a@test>',
    'A\ud800 <a@test>',
    'A\u202eB <a@test>',
    'A\u2028B <a@test>',
    limit + 'n <a@test>',
    'A <' + limit + '@test>',
  ])
    assert.equal(
      signing.parseIdentity(text),
      null,
      JSON.stringify(text.slice(0, 80)),
    )
})

test('source filters keep overlapping Git, history and OpenPGP identities distinct from SSH comments', () => {
  const gpg = {
    source: 'gpg',
    fingerprint: saved.fingerprint,
    label: name + ' <' + email + '>\nSam <sam@test>',
  }
  const ssh = { source: 'ssh-agent', label: 'Jo <jo@test>' }
  const keys = {
    name,
    email,
    keys: [gpg, ssh, { ...gpg, label: 'Jo <jo@test>', issue: 'Expired' }],
  }
  const options = signing.sources(keys, [
    { name, email, count: 2 },
    { name: 'Jo', email: 'jo@test', count: 1 },
    { name: 'Other', email, count: 3 },
    { name: 'Case', email: email.toUpperCase(), count: 1 },
  ])
  const filters = signing.identityFilters(options, gpg)
  const names = (id) =>
    filters.find((f) => f.id === id).items.map((o) => o.name)
  assert.deepEqual(names('all'), [name, 'Jo', 'Other', 'Case', 'Sam'])
  assert.deepEqual(names('git'), [name])
  assert.deepEqual(names('history'), [name, 'Jo', 'Other', 'Case'])
  assert.deepEqual(names('openpgp'), [name, 'Sam'])
  assert.deepEqual(names('keyEmail'), [name, 'Other', 'Sam'])
  for (const key of [ssh, undefined, { ...gpg, issue: 'Expired' }])
    assert.equal(
      signing.identityFilters(options, key).some((f) => f.id === 'keyEmail'),
      false,
    )
  assert.deepEqual(
    signing.identityFilters([options[0]], gpg).map((f) => f.id),
    ['all'],
  )
})

test('loaded counts keep author and committer pairs together, including overlap and exact case', () => {
  const rows = [
    ana,
    { ...ana, author: 'ANA RIVERA' },
    { ...ana, committerEmail: 'Ana@example.test' },
    { ...ana, email: 'other@example.test', committer: 'Other' },
    ...['lossy', 'malformed', 'truncated'].map((flag) => ({
      ...ana,
      flags: [flag],
    })),
  ]
  for (const rule of ['author', 'committer', 'either']) {
    const history = signing.identities(rows, rule)
    const counts = signing.matchCounts(history, name, email)
    assert.deepEqual(counts, { author: 2, committer: 2, either: 3 })
    assert.equal(
      history.find(
        (identity) => identity.name === name && identity.email === email,
      ).count,
      counts[rule],
    )
    assert.deepEqual(signing.matchCounts(history, 'ANA RIVERA', email), {
      author: 1,
      committer: 0,
      either: 1,
    })
    assert.equal(signing.matchCounts(history, 'ana rivera', email), undefined)
  }
})

test('equally frequent identities keep their first appearance in the selected role', () => {
  const rows = [
    { ...ana, committer: 'Sam' },
    { ...ana, author: 'Sam' },
  ]
  const names = (rule) =>
    signing.identities(rows, rule).map((entry) => entry.name)
  assert.deepEqual(names('author'), [name, 'Sam'])
  assert.deepEqual(names('committer'), ['Sam', name])
  assert.deepEqual(names('either'), [name, 'Sam'])
})

test('match details separate author only, committer only and both, with bounded examples', () => {
  const rows = [
    { ...ana, id: 'first', committerEmail: 'Ana@example.test' },
    { ...ana, id: 'other', author: 'ANA RIVERA' },
    {
      ...ana,
      id: 'mixed',
      author: 'Other',
      committerEmail: 'other@example.test',
    },
    ...['lossy', 'malformed', 'truncated'].map((flag) => ({
      ...ana,
      flags: [flag],
    })),
    ...Array.from({ length: 250 }, (_, i) => ({ ...ana, id: String(i) })),
  ]
  for (const rule of ['author', 'committer', 'either']) {
    const history = signing.identities(rows, rule)
    const details = signing.matchDetails(history, name, email)
    assert.equal(details.skipped, 3)
    assert.deepEqual(details.author, { count: 1, examples: [rows[0]] })
    assert.deepEqual(details.committer, { count: 1, examples: [rows[1]] })
    assert.equal(details.both.count, 250)
    assert.deepEqual(
      details.both.examples.map((row) => row.id),
      ['0', '1', '2'],
    )
    assert.equal(
      signing.matchDetails(history, name.toLowerCase(), email),
      undefined,
    )
  }
})

test('identity suggestions can find spelling variants without granting an exact match', () => {
  const history = signing.identities(
    [
      ana,
      { ...ana, author: 'Anna', email: 'ANA@example.test' },
      { ...ana, author: 'Other', email: 'another@example.test' },
    ],
    'author',
  )
  const options = signing.sources(
    { name: 'Git only', email, keys: [] },
    history,
  )
  assert.deepEqual(
    signing
      .relatedIdentities(options, 'email', 'Ana@example.test')
      .map((item) => item.name),
    [name, 'Anna'],
  )
  assert.deepEqual(
    signing
      .relatedIdentities(options, 'name', 'ANA RIVERA')
      .map((item) => item.email),
    [email],
  )
  assert.equal(
    signing.matchCounts(history, 'ANA RIVERA', 'Ana@example.test'),
    undefined,
  )
})

test('identity search combines name, email and source terms without mixing people', () => {
  const options = signing.sources({ name, email, keys: [] }, [
    { name, email, count: 5 },
    { name, email: 'work@example.test', count: 2 },
    { name: 'Anita', email: 'anita@elsewhere.test', count: 2 },
  ])
  assert.deepEqual(signing.search(options, 'GIT rivera ana@'), [options[0]])
  assert.deepEqual(signing.search(options, 'loaded WORK@ ANA'), [options[1]])
  assert.deepEqual(signing.search(options, 'ANA <work@example.test>'), [
    options[1],
  ])
  assert.deepEqual(signing.search(options, 'work@ anita'), [])
  assert.deepEqual(signing.search(options, 'ana .*'), [])
  assert.deepEqual(signing.search(options, 'ana '.repeat(18)), [])
})

test('similar loaded identities remain visible when the draft already matches one', () => {
  const options = signing.sources(
    { name, email: 'git-only@example.test', keys: [] },
    [
      { name, email, count: 4 },
      { name, email: 'other@example.test', count: 3 },
      { name: 'Anita', email: 'ANA@example.test', count: 2 },
      { name: 'ana rivera', email, count: 1 },
      { name: 'Anna', email: 'anna@example.test', count: 1 },
    ],
  )
  assert.deepEqual(
    signing.similarIdentities(options, { name, email }),
    options.slice(1, 5),
  )
  assert.deepEqual(
    signing.similarIdentities(options, { name: 'Other', email: 'x@test' }),
    [],
  )
})

test('fingerprint differences use normalized full OpenPGP digits and retain SSH case', () => {
  const left = signing.fingerprint('0x' + 'abcd '.repeat(10), false)
  const compare = (right) =>
    signing.fingerprintDifferences(left, signing.fingerprint(right, false))
  assert.deepEqual(compare('ABCD'.repeat(10)), [])
  assert.deepEqual(compare('bbcD ' + 'AbCD '.repeat(8) + ' ABcf'), [0, 39])
  assert.deepEqual(compare('a'.repeat(64)), [])
  assert.deepEqual(compare('abc'), [])
  const ssh = 'SHA256:' + 'A'.repeat(43)
  assert.deepEqual(
    signing.fingerprintDifferences(ssh, ssh.slice(0, -1) + 'a'),
    [49],
  )
})

test('a signing checklist filters original IDs without mutating the reviewed decisions', () => {
  const changes = Object.freeze(
    Array.from({ length: 102 }, (_, i) =>
      Object.freeze({
        action: i % 2 ? 'sign' : 'replace',
        id: 'abc' + i.toString(16).padStart(61, '0'),
      }),
    ),
  )
  const viewed = new Set([changes[0].id, changes[50].id, changes[101].id])
  assert.deepEqual(
    review.filter(changes, '', ' ABC ', viewed),
    changes.filter((_, i) => ![0, 50, 101].includes(i)),
  )
  assert.deepEqual(
    review.filter(changes, 'replace', '', viewed),
    changes.filter((_, i) => !(i % 2) && i !== 0 && i !== 50),
  )
  assert.deepEqual(review.filter(changes, '', changes[0].id, viewed), [])
  assert.deepEqual(review.filter(changes, '', changes[0].id), [changes[0]])
  assert.deepEqual(review.filter(changes, '', ''), changes)
})

test('signing review jumps require a whole position in the filtered result', () => {
  assert.equal(review.targetIndex('001', 50), 0)
  assert.equal(review.targetIndex(' 51 ', 51), 50)
  assert.equal(review.targetIndex('40000', 40000), 39999)
  assert.equal(review.targetIndex('1', 0), -1)
  for (const value of ['', '0', '-2', '2.5', '+1', '0x1', '2e1', '52', '1 2'])
    assert.equal(review.targetIndex(value, 51), -1)
})

test('signing search pages are bound to the original tip and count all Git hits, retaining only listed IDs in plan order', async () => {
  const changes = Object.freeze(
    Array.from({ length: 3 }, (_, i) =>
      Object.freeze({
        action: i ? 'sign' : 'replace',
        id: String(i).repeat(64),
      }),
    ),
  )
  const plan = Object.freeze({
    changes,
    tip: changes[2].id,
    newTip: 'a'.repeat(64),
  })
  const snapshot = 'b'.repeat(64)
  const query = { filter: 'grep', query: 'hi <patch>' }
  const requests = []
  const graph = async (request) => {
    requests.push(request)
    return {
      rows: request.offset
        ? [
            { ...changes[0], message: 'First' },
            { ...changes[1], message: 'Second' },
          ]
        : [
            { ...changes[2], message: 'Third' },
            { id: 'c'.repeat(64), message: 'Outside plan' },
          ],
      snapshot,
      more: !request.offset,
    }
  }
  const first = await review.searchPage(plan, query, graph)
  assert.deepEqual([...first.subjects], [[changes[2].id, 'Third']])
  assert.equal(first.more, true)
  const second = await review.searchPage(plan, query, graph, first)
  const request = {
    ...query,
    scope: plan.tip,
    order: 'topo',
    offset: 0,
    snapshot: '',
  }
  assert.deepEqual(requests, [request, { ...request, offset: 2, snapshot }])
  assert.equal(second.more, false)
  assert.equal(second.offset, 4)
  assert.deepEqual(
    review.filter(changes, '', '', null, second.subjects),
    changes,
  )
  assert.deepEqual(
    review.filter(
      changes,
      'sign',
      '',
      new Set([changes[2].id]),
      second.subjects,
    ),
    [changes[1]],
  )
  assert.equal(second.subjects.get(changes[0].id), 'First')
  assert.equal(second.subjects.size, 3)
  const fresh = await review.searchPage(
    plan,
    { filter: 'committer', query: 'Another user' },
    async (request) => {
      assert.equal(request.offset, 0)
      assert.equal(request.snapshot, '')
      return { rows: [], snapshot, more: false }
    },
  )
  assert.equal(fresh.subjects.size, 0)
  assert.deepEqual(review.filter(changes, '', '', null, fresh.subjects), [])
  assert.equal(second.subjects.size, 3)
})

test('a failed or stale continuation keeps previously found signing results intact', async () => {
  const plan = {
    tip: 'a'.repeat(40),
    changes: [{ id: 'a'.repeat(40) }, { id: 'b'.repeat(40) }],
  }
  const query = { filter: 'author', query: 'Jo' }
  const page = {
    snapshot: 'f'.repeat(40),
    rows: [{ id: plan.tip, message: 'First' }],
    more: true,
  }
  const first = await review.searchPage(plan, query, async () => page)
  for (const read of [
    async () => {
      throw new Error('Read canceled.')
    },
    async () => ({ ...page, rows: [], more: true }),
    async () => ({ ...page, snapshot: 'e'.repeat(40) }),
  ]) {
    await assert.rejects(review.searchPage(plan, query, read, first))
    assert.deepEqual([...first.subjects], [[plan.tip, 'First']])
    assert.equal(first.offset, 1)
  }
})

test('next unviewed wraps in the filtered order, bypassing the current entry and reviewed rows', () => {
  const rows = Array.from({ length: 102 }, (_, i) => ({ id: String(i) }))
  const viewed = new Set(rows.map((r) => r.id))
  assert.equal(review.nextUnviewed(rows, viewed, 0, 1), -1)
  assert.equal(review.nextUnviewed([], viewed, 0, -1), -1)
  viewed.delete('49')
  assert.equal(review.nextUnviewed(rows, viewed, 49, -1), -1)
  viewed.delete('101')
  assert.equal(review.nextUnviewed(rows, viewed, 49, 1), 101)
  assert.equal(review.nextUnviewed(rows, viewed, 101, 1), 49)
  assert.equal(review.nextUnviewed(rows, viewed, 0, -1), 101)
  assert.equal(review.nextUnviewed(rows.slice(0, 51), viewed, 50, 1), 49)
})

test('copying matches fits all listed SHA-1 IDs and handles the exact SHA-256 clipboard limit', () => {
  const sha1 = { id: 'a'.repeat(40) }
  const sha256 = { id: 'b'.repeat(64) }
  const limit = Math.floor((2 * 1024 * 1024 + 1) / 65)
  assert.equal(review.fitsClipboard([]), false)
  assert.equal(review.fitsClipboard(Array(40_000).fill(sha1)), true)
  assert.equal(review.fitsClipboard(Array(limit).fill(sha256)), true)
  assert.equal(review.fitsClipboard(Array(limit + 1).fill(sha256)), false)
  assert.equal(review.fitsClipboard(Array(40_000).fill(sha256)), false)
})

test('local key filters distinguish signing sources, public copies and exact OpenPGP emails', () => {
  const gpg = {
    source: 'gpg',
    label: 'Other <other@test>\nAna <' + email + '>',
    preferred: true,
  }
  const agent = { source: 'ssh-agent', label: email }
  const file = { source: 'ssh-file', label: 'work' }
  const unavailable = { ...file, issue: 'Public key only' }
  const expired = { ...gpg, preferred: false, issue: 'Expired' }
  const list = [gpg, agent, file, unavailable, expired]
  const filters = signing.keyFilters(list, email)
  const keys = (id) => filters.find((filter) => filter.id === id).keys
  assert.deepEqual(keys('all'), list)
  assert.deepEqual(keys('available'), [gpg, agent, file])
  assert.deepEqual(keys('unavailable'), [unavailable, expired])
  assert.deepEqual(keys('email'), [gpg])
  assert.deepEqual(keys('ssh-agent'), [agent])
  assert.deepEqual(keys('ssh-file'), [file])
  assert.deepEqual(keys('gpg'), [gpg, expired])
  assert.deepEqual(keys('preferred'), [gpg])
  assert.equal(signing.keyLabel(gpg, email), 'Ana <' + email + '>')
  assert.equal(signing.keyLabel(gpg, email, 'OTHER@TEST'), 'Other <other@test>')
  assert.equal(signing.keyLabel(gpg, '', 'openpgp ana@'), 'Ana <' + email + '>')
  assert.equal(signing.keyLabel(gpg, email.toUpperCase()), 'Other <other@test>')
  assert.equal(signing.keyLabel(agent, email), email)
  assert.equal(
    signing.keyLabel({ label: '', algorithm: 'OpenPGP' }, ''),
    'OpenPGP',
  )
  assert.equal(
    signing
      .keyFilters(list, email.toUpperCase())
      .some((filter) => filter.id === 'email'),
    false,
  )
  assert.deepEqual(
    signing.keyFilters([agent], email).map((filter) => filter.id),
    ['all'],
  )
})

test('grouped key fragments and multiple search terms find keys without trusting lookalike labels', () => {
  const first = {
    source: 'gpg',
    label: 'Work <ana@test>',
    fingerprint: 'A'.repeat(24) + '0123456789ABCDEF',
  }
  const lookalike = {
    source: 'gpg',
    label: '0x0123 4567 89ab cdef',
    fingerprint: 'B'.repeat(40),
  }
  const agent = {
    source: 'ssh-agent',
    label: 'Work',
    algorithm: 'ssh-ed25519',
    fingerprint: 'SHA256:' + 'a'.repeat(43),
  }
  const list = [lookalike, first, agent]
  assert.deepEqual(signing.search(list, '0x0123 4567 89ab cdef'), [first])
  assert.deepEqual(signing.search(list, '89ab cdef'), [first])
  assert.deepEqual(signing.search(list, 'ed25519 work agent'), [agent])
  assert.deepEqual(signing.search(list, 'work keyring'), [first])
  assert.deepEqual(signing.search(list, agent.fingerprint.toUpperCase()), [])
  const copy = {
    ...agent,
    label: agent.fingerprint,
    fingerprint: 'SHA256:' + 'x'.repeat(43),
  }
  assert.deepEqual(
    signing.search([agent, copy], 'agent ' + agent.fingerprint),
    [agent],
  )
  assert.deepEqual(
    signing.search([agent, copy], 'agent ' + agent.fingerprint.toUpperCase()),
    [],
  )
  assert.deepEqual(
    signing.search([agent, copy], agent.fingerprint + ' ed25519'),
    [agent],
  )
  assert.deepEqual(
    signing.search(
      [{ ...lookalike, label: first.fingerprint }, first],
      'keyring ' + first.fingerprint,
    ),
    [first],
  )
})

test('the other role remains visible when the selected rule returns no usable identities', () => {
  const rows = [{ ...ana, author: '' }]
  const authors = signing.identities(rows, 'author')
  assert.deepEqual(authors, [])
  assert.deepEqual(signing.matchCounts(authors, name, email), {
    author: 0,
    committer: 1,
    either: 1,
  })
  rows.push(ana)
  assert.deepEqual(
    signing.matchCounts(signing.identities(rows, 'author'), name, email),
    {
      author: 1,
      committer: 2,
      either: 2,
    },
  )
  assert.equal(
    signing.matchCounts(signing.identities([], 'author'), name, email),
    undefined,
  )
})

test('whitespace fixes preserve interior spaces and case, and never replace a damaged identity', () => {
  assert.deepEqual(
    signing.trimIdentity('  Ana  Rivera\u00a0', '\tAna@example.test '),
    {
      name: 'Ana  Rivera',
      email: 'Ana@example.test',
    },
  )
  assert.equal(signing.trimIdentity(name, email), null)
  for (const bad of [' ', ' An\ta', ' <Ana>', ' An�', ' Ana\x00']) {
    assert.equal(signing.trimIdentity(bad, email), null)
  }
  assert.equal(signing.trimIdentity(' Ana', 'invalid'), null)
})

test('review separates the identity fields and treats a saved key and its local source as one choice', () => {
  const draft = { ...saved, mode: 'keep', dirty: true }
  assert.deepEqual(signing.profileChanges(draft, saved), [])
  assert.deepEqual(
    signing.profileChanges(
      { ...draft, name: 'ana', email: '', match: 'either' },
      saved,
    ),
    ['name', 'email', 'match'],
  )
  assert.deepEqual(
    signing.profileChanges(
      { ...draft, mode: 'select', importedProgram: saved.program },
      saved,
    ),
    ['key'],
  )
  assert.deepEqual(signing.profileChanges({ ...draft, mode: 'auto' }, saved), [
    'key',
  ])
  assert.deepEqual(
    signing.profileChanges({ ...draft, fingerprint: 'b'.repeat(40) }, saved),
    ['key'],
  )
  assert.deepEqual(
    signing.profileChanges(
      { ...draft, fingerprint: '0x' + 'aaaa '.repeat(10) },
      saved,
    ),
    [],
  )
  const ssh = {
    ...saved,
    fingerprint: 'SHA256:' + 'a'.repeat(43),
    program: 'SSH agent',
  }
  assert.deepEqual(
    signing.profileChanges({ ...ssh, mode: 'ssh-keep' }, ssh),
    [],
  )
  assert.deepEqual(
    signing.profileChanges(
      { ...ssh, mode: 'ssh-keep', fingerprint: ssh.fingerprint.toUpperCase() },
      ssh,
    ),
    ['key'],
  )
  assert.deepEqual(signing.profileChanges({ ...ssh, mode: 'ssh-pick' }, ssh), [
    'key',
  ])
  assert.deepEqual(
    signing.profileChanges({ ...draft, conflict: 'Changed', name: 'B' }, saved),
    [],
  )
  assert.deepEqual(signing.profileChanges(draft, undefined), [])
  assert.deepEqual(
    signing.profileChanges(
      { ...draft, mode: 'ssh-select', name: 'B' },
      { name, email, match: 'author' },
    ),
    ['name'],
  )
})
