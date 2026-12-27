const { test } = require('node:test')
const assert = require('node:assert/strict')
const signing = require('../../desktop/renderer/signing.js')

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
