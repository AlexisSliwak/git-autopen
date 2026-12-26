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
