const assert = require('node:assert/strict')
const signing = require('../../desktop/renderer/signing.js')

function checkChoices() {
  const people = Array.from({ length: 240 }, (_, i) => ({
    name: 'Person ' + i,
    email: 'person' + i + '@example.test',
    count: 1,
  }))
  const first = {
    source: 'gpg',
    label:
      'Person 0 <person0@example.test>\nSecond ID <secondary@example.test>',
    fingerprint: 'AB'.repeat(20),
    algorithm: 'OpenPGP',
  }
  const other = {
    ...first,
    label: first.fingerprint,
    fingerprint: 'AB'.repeat(32),
  }
  const ssh = {
    source: 'ssh-agent',
    label: 'Comment <unsafe@example.test>',
    fingerprint: 'SHA256:' + 'aB'.repeat(21) + 'Q',
  }
  const keys = [
    first,
    other,
    ssh,
    { ...first, issue: 'Expired', label: 'Old <old@example.test>' },
  ]
  const options = signing.sources(
    {
      name: people[0].name,
      email: people[0].email,
      keys,
    },
    people,
  )
  assert.equal(options.length, 241)
  assert.equal(signing.search(options, 'PERSON239@')[0].name, 'Person 239')
  assert.equal(signing.search(options, 'secondary@')[0].name, 'Second ID')
  assert.equal(signing.search(options, 'unsafe@').length, 0)
  assert.match(options[0].source, /Git identity.*1 loaded/)
  assert.deepEqual(signing.search(keys, 'SECONDARY@'), [first])
  assert.deepEqual(signing.search([first, other], first.fingerprint), [first])
  assert.deepEqual(signing.search([first, other], '0x' + 'abab '.repeat(16)), [
    other,
  ])
  assert.deepEqual(signing.search(keys, 'ssh agent'), [ssh])
  assert.deepEqual(signing.search(keys, ssh.fingerprint), [ssh])
  assert.deepEqual(signing.search(keys, ssh.fingerprint.toUpperCase()), [])
  // A lookalike comment must never stand in for a pasted fingerprint.
  const lookalike = {
    ...ssh,
    label: ssh.fingerprint,
    fingerprint: 'SHA256:' + 'b'.repeat(43),
  }
  assert.deepEqual(
    signing.search([lookalike], ssh.fingerprint.toLowerCase()),
    [],
  )
  assert.deepEqual(signing.search([lookalike], ssh.fingerprint), [])
  assert.equal(signing.fingerprint('ab'.repeat(19), false), '')
  assert.equal(signing.fingerprint('ab'.repeat(20) + 'G', false), '')
  assert.equal(signing.fingerprint('ab'.repeat(20) + '\u00a0', false), '')
  assert.equal(signing.fingerprint(ssh.fingerprint, false), '')
  assert.equal(
    signing.fingerprint('0X' + 'ab\t'.repeat(20), false),
    first.fingerprint,
  )
  assert.equal(signing.uid({ label: '<bad> <x@example.test>' }), null)
  assert.equal(signing.uid(ssh), null)
  assert.deepEqual(signing.userIds(ssh), [])
  assert.deepEqual(signing.userIds(keys.at(-1)), [])
  assert.deepEqual(signing.userIds(first), [
    { name: 'Person 0', email: 'person0@example.test' },
    { name: 'Second ID', email: 'secondary@example.test' },
  ])
  const similar = signing.identities(
    [
      {
        author: 'Ada',
        email: 'Ada@example.test',
        committer: 'Ada',
        committerEmail: 'Ada@example.test',
      },
      {
        author: 'ada',
        email: 'Ada@example.test',
        committer: 'Ada',
        committerEmail: 'ada@example.test',
      },
      { author: ' Ada', email: 'ada@example.test', flags: [] },
      { author: 'Ada', email: 'ada@example.test', flags: ['truncated'] },
    ],
    'either',
  )
  assert.deepEqual(similar, [
    { name: 'Ada', email: 'Ada@example.test', count: 1 },
    { name: 'ada', email: 'Ada@example.test', count: 1 },
    { name: 'Ada', email: 'ada@example.test', count: 1 },
  ])
}

async function exercise({ win, js, click, fill, changed, expect, fits, shot }) {
  checkChoices()
  const value = (selector) =>
    js(`document.querySelector(${JSON.stringify(selector)}).value`)
  const key = (key) =>
    js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true,cancelable:true}))`,
    )
  const open = async (kind) => {
    await click('[data-signing="' + kind + '"]')
    const field = kind === 'compare' ? 'trustedFingerprint' : 'signingQuery'
    await expect(
      `document.activeElement.id==='${field}' && !document.activeElement.form`,
    )
  }
  const closed = () => expect('!document.querySelector("#signingDialog")')
  const size = win.getSize()
  const ssh = await value('#fingerprint')
  const match = await value('#matchField')
  try {
    win.setSize(820, 640)
    await expect('innerWidth < 850')
    await fits()
    await open('identities')
    await expect(
      'document.querySelectorAll("#signingResults [role=option]").length>1',
    )
    await key('ArrowDown')
    await expect(
      'document.querySelector("#signingQuery").getAttribute("aria-activedescendant")==="signingOption-1"',
    )
    await fill('#signingQuery', '<img src=x>')
    await expect(
      '!document.querySelector("#signingResults img, #signingResults [role=option]")',
    )
    await key('Enter')
    await expect('document.querySelector("#signingDialog").open')
    await fill('#signingQuery', 'NADIA@example.test')
    await key('Enter')
    await closed()
    assert.equal(await value('#identityName'), 'Nadia Iqbal')
    assert.equal(await value('#identityEmail'), 'nadia@example.test')
    assert.equal(await value('#fingerprint'), ssh)
    await changed('#matchField', 'either')
    await expect(
      'document.querySelector("#identityMatches").innerText.includes("3 loaded commits match")',
    )
    await fill('#identityName', ' Nadia Iqbal')
    await expect(
      'document.querySelector("#identityMatches").innerText.includes("whitespace")',
    )
    assert.equal(await value('#identityName'), ' Nadia Iqbal')
    await fill('#identityName', 'nadia Iqbal')
    await expect(
      'document.querySelector("#identityMatches").innerText.includes("0 loaded commits match")',
    )
    await open('email')
    assert.equal(await value('#signingQuery'), 'nadia@example.test')
    await click('#signingResults [role=option]')
    await closed()
    assert.equal(await value('#identityName'), 'Nadia Iqbal')
    await changed('#matchField', match)
    await open('identities')
    await fill('#signingQuery', 'Mira Chen')
    await click('#signingResults [role=option]')
    await closed()
    assert.equal(await value('#identityEmail'), 'mira@example.test')
    assert.equal(await value('#fingerprint'), ssh)
    await js('document.querySelector("[data-signing=compare]").focus()')
    await open('compare')
    const different = ssh
      .slice(7)
      .replace(/[a-zA-Z]/, (c) =>
        c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase(),
      )
    await fill('#trustedFingerprint', 'SHA256:' + different)
    await expect(
      'document.querySelector("#fingerprintResult").innerText.includes("differ")',
    )
    await fill('#trustedFingerprint', ssh)
    await expect(
      'document.querySelector("#fingerprintResult").innerText.includes("Full fingerprints match")',
    )
    await key('Escape')
    await closed()
    await expect('document.activeElement.matches("[data-signing=compare]")')
    await open('compare')
    assert.equal(await value('#trustedFingerprint'), '')
    await click('#signingDialog [aria-label=Close]')
    await closed()
    await open('keys')
    await fill('#signingQuery', ssh)
    await expect(
      'document.querySelector("#signingResults code").textContent===document.querySelector("#fingerprint").value',
    )
    await shot('signing-keys-small')
    await key('Escape')
    await closed()
    assert.equal(await value('#fingerprint'), ssh)
    await click('[data-keytype=gpg]')
    const gpg = await value('#fingerprint')
    const grouped = '0x' + gpg.toLowerCase().match(/.{4}/g).join(' ')
    await fill('#fingerprint', '0123')
    assert.equal(await value('#localKey'), '')
    await expect(
      'document.querySelector("#keyInfo").innerText.includes("40 or 64") && !document.querySelector("[data-action=copyPublicKey]")',
    )
    await fill('#fingerprint', grouped)
    assert.equal(await value('#localKey'), gpg)
    await open('compare')
    await fill('#trustedFingerprint', gpg)
    await expect(
      'document.querySelector("#fingerprintResult").innerText.includes("Full fingerprints match")',
    )
    await key('Escape')
    await closed()
    await fits()
    await click('[data-keytype=ssh]')
    assert.equal(await value('#fingerprint'), ssh)
    await click('[data-keytype=gpg]')
    assert.equal(await value('#fingerprint'), grouped)
    await open('keys')
    await fill('#signingQuery', grouped)
    await key('Enter')
    await closed()
    assert.equal(await value('#fingerprint'), gpg)
    await click('[data-keytype=ssh]')
    assert.equal(await value('#fingerprint'), ssh)
    assert.equal(await value('#identityName'), 'Mira Chen')
    assert.equal(await value('#identityEmail'), 'mira@example.test')
    await expect('!document.querySelector(".key-proof")')
  } finally {
    win.setSize(...size)
    await expect('innerWidth > 1250')
  }
}

if (require.main === module)
  require('node:test')(
    'all loaded identities and exact signing fingerprints are searchable',
    checkChoices,
  )
module.exports = { exercise }
