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
    if (kind === 'review')
      return expect(
        'document.activeElement.matches("#signingDialog input[type=checkbox]") && !document.activeElement.form',
      )
    const field =
      kind === 'compare'
        ? 'trustedFingerprint'
        : kind === 'paste'
          ? 'identityLine'
          : kind === 'matches'
            ? 'matchPreview'
            : 'signingQuery'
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
    await click('[data-signing=copyIdentity]')
    await expect(
      'document.querySelector("#toast").textContent === "Identity copied."',
    )
    await open('paste')
    await expect('document.querySelector("#useIdentity").disabled')
    await fill(
      '#identityLine',
      'Nadia Iqbal <nadia@example.test>\nMira Chen <mira@example.test>',
    )
    await click('#useIdentity')
    await expect(
      'document.querySelector("#useIdentity").disabled && document.querySelector("#signingDialog").open',
    )
    await fill('#identityLine', 'Nadia & "team" <nadia@example.test>')
    await expect(
      'document.querySelector("#identityPreview bdi").textContent === \'Nadia & "team"\' && document.querySelector("#pasteCount").textContent === "0 loaded commits"',
    )
    await fill('#identityLine', 'Nadia Iqbal <nadia@example.test>\n')
    await changed('#pasteRule', 'committer')
    await expect(
      'document.querySelector("#pasteCount").textContent === "3 loaded commits"',
    )
    assert.equal(await value('#identityName'), 'Mira Chen')
    assert.equal(await value('#matchField'), match)
    await shot('signing-paste-identity-small')
    await click('#useIdentity')
    await closed()
    assert.equal(await value('#identityName'), 'Nadia Iqbal')
    assert.equal(await value('#identityEmail'), 'nadia@example.test')
    assert.equal(await value('#matchField'), 'committer')
    assert.equal(await value('#fingerprint'), ssh)
    await expect('document.activeElement.id === "identityName"')
    await changed('#matchField', match)
    await open('identities')
    await changed('#identityFilter', 'git')
    await expect(
      'document.querySelectorAll("#signingResults [role=option]").length === 1 && document.querySelector("#signingResults").innerText.includes("Mira Chen")',
    )
    await fill('#signingQuery', 'Nadia')
    await expect(
      '!document.querySelector("#signingResults [role=option]") && document.querySelector("#signingResults").innerText.includes("All identities")',
    )
    await changed('#identityFilter', 'history')
    await expect(
      'document.querySelector("#signingResults .signing-counts").textContent === "Author 3 · Committer 3 · Either 3"',
    )
    await shot('signing-identity-sources-small')
    await fill('#signingQuery', '')
    await changed('#identityFilter', 'git')
    await click('#signingResults [role=option]')
    await closed()
    await open('identities')
    await expect(
      'document.querySelectorAll("#signingResults [role=option]").length>1',
    )
    await key('ArrowDown')
    await expect(
      'document.querySelector("#signingQuery").getAttribute("aria-activedescendant")==="signingOption-1"',
    )
    await fill('#signingQuery', 'iqbal NADIA@ loaded')
    await expect(
      'document.querySelectorAll("#signingResults [role=option]").length===1 && document.querySelector("#signingResults").innerText.includes("Nadia Iqbal")',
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
    await expect(
      'document.querySelector(".match-counts").textContent==="Author 3 · Committer 3 · Either 3"',
    )
    await open('matches')
    await expect(`(() => {
      const group = document.querySelector('.match-review [data-role=both]')
      return group.querySelectorAll('li').length === 3 &&
        group.innerText.includes('Preserve loop points on export') &&
        group.innerText.includes('Included') &&
        document.querySelector('#useMatch').disabled &&
        document.querySelector('#matchPreview').value === 'either'
    })()`)
    await changed('#matchPreview', 'committer')
    assert.equal(await value('#matchField'), 'either')
    await shot('signing-matches-small')
    await expect(
      'Array.from(document.querySelectorAll("#signingDialog, .match-review")).every(el=>el.scrollWidth<=el.clientWidth+1)',
    )
    await key('Escape')
    await closed()
    assert.equal(await value('#matchField'), 'either')
    await open('matches')
    await changed('#matchPreview', 'committer')
    await click('#useMatch')
    await closed()
    assert.equal(await value('#matchField'), 'committer')
    assert.equal(await value('#fingerprint'), ssh)
    await expect('document.activeElement.id==="matchField"')
    await changed('#matchField', 'either')
    await fill('#identityName', 'NADIA IQBAL')
    await fill('#identityEmail', 'Nadia@EXAMPLE.TEST')
    await expect(
      'document.querySelector("#identityMatches").innerText.includes("0 loaded commits match") && !document.querySelector("[data-signing=matches]")',
    )
    await open('email')
    await expect(
      'document.querySelector("#signingResults").innerText.includes("Different capitalization")',
    )
    await key('Enter')
    await closed()
    assert.equal(await value('#identityName'), 'Nadia Iqbal')
    assert.equal(await value('#identityEmail'), 'nadia@example.test')
    await fill('#identityName', ' Nadia Iqbal')
    await expect(
      'document.querySelector("[data-signing=copyIdentity]").disabled',
    )
    await changed('#matchField', 'author')
    await expect(
      'document.querySelector("[data-signing=copyIdentity]").disabled',
    )
    await changed('#matchField', 'either')
    await expect(
      'document.querySelector("#identityMatches").innerText.includes("whitespace")',
    )
    assert.equal(await value('#identityName'), ' Nadia Iqbal')
    await fill('#identityEmail', 'nadia@example.test\u00a0')
    await click('[data-signing=trim]')
    assert.equal(await value('#identityName'), 'Nadia Iqbal')
    assert.equal(await value('#identityEmail'), 'nadia@example.test')
    assert.equal(await value('#fingerprint'), ssh)
    await expect(
      'document.activeElement.id==="identityName" && !document.querySelector("[data-signing=trim]") && !!document.querySelector(".match-counts")',
    )
    await expect(
      '!document.querySelector("[data-signing=copyIdentity]").disabled',
    )
    const longName = '<img src=x>'.padEnd(4096, 'A')
    await fill('#identityName', longName)
    await open('review')
    await expect(
      '!document.querySelector("#signingDialog img") && document.querySelector("#draft-name").textContent.includes("<img src=x>") && document.querySelector("#original-name").textContent.includes("Mira Chen") && document.querySelector("#restoreFields").disabled',
    )
    await expect(`(() => {
      const table = document.querySelector('.signing-review')
      const check = table.querySelector('input[value=email]')
      check.focus()
      const box = check.getBoundingClientRect()
      return table.scrollWidth <= table.clientWidth + 1 &&
        box.top >= table.querySelector('thead th').getBoundingClientRect().bottom &&
        box.bottom <= table.getBoundingClientRect().bottom
    })()`)
    await js(
      'document.querySelector(".signing-review input[value=name]").focus()',
    )
    assert.ok(
      await js(
        'document.activeElement.getBoundingClientRect().top >= document.querySelector(".signing-review thead th").getBoundingClientRect().bottom',
      ),
      'Restoring focus to the first checkbox must keep it below the sticky table header',
    )
    await click('#signingDialog input[value=name]')
    await expect('!document.querySelector("#restoreFields").disabled')
    await key('Escape')
    await closed()
    assert.equal(await value('#identityName'), longName)
    await fill('#identityName', 'Nadia Iqbal')
    await open('review')
    await expect(
      '!document.querySelector("#signingDialog input:checked") && document.querySelector("#restoreFields").disabled',
    )
    await click('#signingDialog input[value=name]')
    await shot('signing-review-small')
    await expect(
      'Array.from(document.querySelectorAll("#signingDialog, .signing-review")).every(el=>el.scrollWidth<=el.clientWidth+1)',
    )
    await click('#restoreFields')
    await closed()
    assert.equal(await value('#identityName'), 'Mira Chen')
    assert.equal(await value('#identityEmail'), 'nadia@example.test')
    assert.equal(await value('#matchField'), 'either')
    assert.equal(await value('#fingerprint'), ssh)
    await expect('document.activeElement.id==="identityName"')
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
    await expect('!document.querySelector("[data-signing=review]")')
    await js('document.querySelector("[data-signing=compare]").focus()')
    await open('compare')
    const different = ssh
      .slice(7)
      .replace(/[a-zA-Z]/, (c) =>
        c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase(),
      )
    await fill('#trustedFingerprint', 'SHA256:' + different)
    await expect(
      'document.querySelector("#fingerprintResult").innerText.includes("First difference at character") && !document.querySelector("#fingerprintChoice button") && document.querySelectorAll("#draftFingerprint mark").length===1',
    )
    assert.equal(
      await js('document.querySelector("#draftFingerprint").textContent'),
      ssh,
    )
    await click('#copyDraftFingerprint')
    await expect(
      'document.querySelector("#fingerprintFeedback").textContent==="Fingerprint copied."',
    )
    await fill('#trustedFingerprint', ssh)
    await expect(
      'document.querySelector("#fingerprintResult").innerText.includes("Full fingerprints match") && !document.querySelector("#draftFingerprint mark") && !document.querySelector("#fingerprintFeedback").textContent',
    )
    await key('Escape')
    await closed()
    await expect('document.activeElement.matches("[data-signing=compare]")')
    await open('compare')
    assert.equal(await value('#trustedFingerprint'), '')
    await click('#signingDialog [aria-label=Close]')
    await closed()
    await open('keys')
    assert.equal(await value('#keyFilter'), 'all')
    await click('#keyDetails')
    await expect(
      'document.querySelector("#keyReference code").textContent === document.querySelector("#fingerprint").value && document.querySelector("#signingResults").innerText.includes("Same fingerprint as draft") && document.activeElement.id==="signingQuery"',
    )
    await changed('#keyFilter', 'gpg')
    await expect(
      'document.querySelectorAll("#signingResults code").length===1 && document.querySelector("#signingResults").innerText.includes("GnuPG keyring")',
    )
    const localGpg = await js(
      'document.querySelector("#signingResults code").textContent',
    )
    await expect(
      'document.querySelector("#signingResults").innerText.includes("Different fingerprint format or length")',
    )
    await expect(
      'Array.from(document.querySelectorAll("#signingDialog, .signing-query, #signingResults")).every(el=>el.scrollWidth<=el.clientWidth+1)',
    )
    await fill('#signingQuery', ssh)
    await expect(
      '!document.querySelector("#signingResults [role=option]") && !document.querySelector("#signingQuery").hasAttribute("aria-activedescendant")',
    )
    await key('Enter')
    await expect('document.querySelector("#signingDialog").open')
    await changed('#keyFilter', 'ssh-file')
    assert.equal(await value('#signingQuery'), ssh)
    await expect(
      'document.querySelector("#signingResults code").textContent===document.querySelector("#fingerprint").value',
    )
    await shot('signing-keys-small')
    await key('Escape')
    await closed()
    assert.equal(await value('#fingerprint'), ssh)
    await open('compare')
    await fill(
      '#trustedFingerprint',
      '0x' + localGpg.toLowerCase().match(/.{4}/g).join(' '),
    )
    await expect(
      'document.querySelector("#fingerprintChoice button").textContent.includes("OpenPGP") && document.querySelector("#fingerprintChoice code").textContent===document.querySelector("#trustedFingerprint").value.slice(2).replaceAll(" ", "").toUpperCase()',
    )
    await key('Enter')
    assert.equal(await value('#fingerprint'), ssh)
    await shot('signing-fingerprint-small')
    await fill('#trustedFingerprint', localGpg.slice(0, 16))
    await expect('!document.querySelector("#fingerprintChoice button")')
    await fill('#trustedFingerprint', localGpg)
    await click('#fingerprintChoice button')
    await closed()
    await expect('document.activeElement.id==="localKey"')
    const gpg = await value('#fingerprint')
    assert.equal(gpg, localGpg)
    const grouped = '0x' + gpg.toLowerCase().match(/.{4}/g).join(' ')
    await fill('#fingerprint', '0123')
    assert.equal(await value('#localKey'), '')
    await expect(
      'document.querySelector("#keyInfo").innerText.includes("40 or 64") && !document.querySelector("[data-action=copyPublicKey]")',
    )
    await expect(
      'document.querySelector("[data-signing=compare]").innerText.includes("Find by fingerprint")',
    )
    await open('compare')
    await fill('#trustedFingerprint', grouped)
    await expect(
      '!!document.querySelector("#fingerprintChoice button") && !document.querySelector("#draftFingerprint")',
    )
    await key('Enter')
    await key('Escape')
    await closed()
    assert.equal(await value('#fingerprint'), '0123')
    await fill('#fingerprint', grouped)
    assert.equal(await value('#localKey'), gpg)
    await click('[data-signing=copyFingerprint]')
    await expect(
      'document.querySelector("#toast").textContent === "Fingerprint copied."',
    )
    await open('identities')
    await changed('#identityFilter', 'keyEmail')
    await expect(
      'document.querySelector("#signingResults").innerText.includes("history-key@example.test") && !document.querySelector("#signingResults").innerText.includes("mira@example.test")',
    )
    await key('Escape')
    await closed()
    const differentDigit = (gpg[0] === '0' ? '1' : '0') + gpg.slice(1)
    await fill('#fingerprint', differentDigit)
    await open('keys')
    await changed('#keyFilter', 'gpg')
    await click('#keyDetails')
    await expect(
      'document.querySelectorAll("#signingResults mark").length === 1 && document.querySelector("#signingResults").innerText.includes("1 of 40 characters differ")',
    )
    assert.equal(
      await js('document.querySelector("#signingResults code").textContent'),
      gpg,
    )
    await key('Escape')
    await closed()
    assert.equal(await value('#fingerprint'), differentDigit)
    await fill('#fingerprint', grouped)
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
    await fill('#signingQuery', ssh)
    await key('Enter')
    await closed()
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

    // Save the fixture's first SSH pair. Rediscovery of its fingerprint is
    // distinct from keeping the exact saved file binding.
    await click('#profileForm [type=submit]')
    await expect('!!document.querySelector("main [data-action=preview]")')
    await click('[data-page=profile]')
    await expect('!!document.querySelector("[data-action=useDiscovered]")')
    const saved = () => js('window.autopen.state().then(s=>s.repo.profile)')
    const before = await saved()
    assert.equal(before.fingerprint, ssh)
    await click('[data-action=useDiscovered]')
    await click('[data-action=testSign]')
    await expect('!!document.querySelector(".key-proof")')
    await open('paste')
    assert.equal(await value('#identityLine'), '')
    await fill('#identityLine', 'Nadia Iqbal <nadia@example.test>')
    await click('#cancelPaste')
    await closed()
    await open('paste')
    assert.equal(await value('#identityLine'), '')
    await fill('#identityLine', before.name + ' <' + before.email + '>')
    await click('#useIdentity')
    await closed()
    await open('keys')
    await click('#keyDetails')
    await key('Escape')
    await closed()
    await expect('!!document.querySelector(".key-proof")')
    await open('matches')
    await changed(
      '#matchPreview',
      before.match === 'author' ? 'either' : 'author',
    )
    await click('#cancelMatch')
    await closed()
    await open('compare')
    await fill('#trustedFingerprint', localGpg)
    await key('Escape')
    await closed()
    await expect('!!document.querySelector(".key-proof")')
    assert.equal(await value('#matchField'), before.match)
    assert.deepEqual(await saved(), before)
    await open('review')
    await expect(
      'document.querySelectorAll(".signing-review input").length===1 && document.querySelector("#original-key code").textContent===document.querySelector("#draft-key code").textContent',
    )
    await click('.signing-review input[value=key]')
    await click('#restoreFields')
    await closed()
    await expect(
      'document.activeElement.id==="localKey" && !!document.querySelector("[data-action=useDiscovered]") && !document.querySelector(".key-proof, [data-signing=review]")',
    )
    await click('[data-keytype=gpg]')
    await fill('#identityName', 'A different name')
    await changed('#matchField', 'committer')
    await open('review')
    await expect(
      'document.querySelector("#original-key code").textContent.startsWith("SHA256:") && document.querySelector("#draft-key code").textContent===document.querySelector("#fingerprint").value',
    )
    for (const field of ['name', 'match', 'key'])
      await click('.signing-review input[value=' + field + ']')
    await shot('signing-profile-review-small')
    await click('#restoreFields')
    await closed()
    assert.equal(await value('#identityName'), before.name)
    assert.equal(await value('#matchField'), before.match)
    assert.equal(await value('#fingerprint'), ssh)
    assert.deepEqual(await saved(), before)
    await expect(
      '!!document.querySelector("[data-action=useDiscovered]") && !document.querySelector("[data-signing=review]")',
    )
    await fits()
  } finally {
    win.setSize(...size)
    await expect('innerWidth > 1250')
  }
}

async function review({ js, click, fill, waitFor, shot, ids, clipboardText }) {
  const field = (selector, expression) =>
    js(`document.querySelector('${selector}')${expression}`)
  const key = (selector, key, modifiers = {}) =>
    js(`{
      const target = document.querySelector('${selector}')
      target.focus()
      target.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({ key, bubbles: true, cancelable: true, ...modifiers })}))
    }`)
  const selected = () => field('#reviewList [aria-selected=true]', '.title')
  const ready = () =>
    waitFor(() => field('#reviewViewed', '.disabled === false'))
  const jump = async (position) => {
    await fill('#reviewPosition', position)
    await key('#reviewPosition', 'Enter')
  }
  await ready()
  assert.equal(
    await js('document.querySelectorAll("#reviewDetail .review-match").length'),
    1,
  )
  assert.match(
    await field('#reviewDetail', '.innerText'),
    /Original signature header · OpenPGP/,
  )
  await click('#reviewDetail [aria-label="Copy author identity"]')
  await waitFor(
    () => clipboardText() === 'History Match <history-match@example.test>',
  )
  await click('#copyReviewedMatches')
  await waitFor(() => clipboardText() === ids.join('\n'))
  await key('#reviewList', 'v')
  assert.equal(
    await field('#reviewProgress', '.textContent'),
    'Viewed 1 of 52 listed',
  )
  assert.equal(
    await field('#reviewList [aria-selected=true] .review-check', '.hidden'),
    false,
  )
  await click('#reviewUnviewed')
  assert.equal(await selected(), ids[0])
  await key('#reviewDetail', 'N', { shiftKey: true })
  assert.equal(await selected(), ids[50])
  await key('#reviewList', 'n')
  assert.equal(await selected(), ids[0])
  await click('#reviewHideViewed')
  assert.equal(await selected(), ids[0])
  await fill('#reviewQuery', ids[51])
  assert.match(
    await field('#reviewDetail', '.innerText'),
    /All matching commits viewed/,
  )
  assert.ok(await field('#copyReviewedId', '.disabled'))
  await click('#reviewClear')
  assert.equal(await js('document.activeElement.id'), 'reviewQuery')
  await jump('53')
  assert.equal(await selected(), ids[0])
  assert.match(
    await field('#reviewFeedback', '.innerText'),
    /Enter a position from 1 to 52/,
  )
  await jump('50')
  assert.equal(await selected(), ids[49])
  assert.equal(await js('document.activeElement.id'), 'reviewList')
  await key('#reviewDetail', 'j')
  assert.equal(await selected(), ids[50])
  await key('#reviewList', 'k')
  assert.equal(await selected(), ids[49])
  await key(
    '#reviewList',
    'c',
    process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true },
  )
  await waitFor(() => clipboardText() === ids[49])

  const { Workspace } = require('../../desktop/workspace.cjs')
  const request = Workspace.prototype.request
  try {
    Workspace.prototype.request = async function (action, ...args) {
      if (action === 'detail' && args[0] === ids[48])
        throw new Error('Temporary <img src=x> failure')
      return request.call(this, action, ...args)
    }
    await jump('49')
    await waitFor(() => js('!!document.querySelector("#reviewRetry")'))
    assert.ok(await field('#reviewViewed', '.disabled'))
    assert.ok(await js('!document.querySelector("#reviewDetail img")'))
    await key('#reviewList', 'v')
    assert.equal(
      await field('#reviewProgress', '.textContent'),
      'Viewed 1 of 52 listed',
    )
  } finally {
    Workspace.prototype.request = request
  }
  await click('#reviewRetry')
  await ready()
  assert.equal(await selected(), ids[48])
  await click('#reviewHideViewed')
  await click('#reviewViewed')
  assert.equal(await selected(), ids[49])
  assert.equal(await field('#reviewCount', '.textContent'), 'of 50')
  await click('#copyReviewedPage')
  await waitFor(
    () =>
      clipboardText() === ids.filter((_, i) => i !== 48 && i !== 51).join('\n'),
  )
  await ready()
  await shot('signing-checklist')
  await click('#closeReview')
  await waitFor(() => field('#signingReview', '.childElementCount === 0'))
  await click('#plan [data-action=inspectReplacements]')
  await ready()
  assert.equal(await selected(), ids[51])
  assert.equal(
    await field('#reviewProgress', '.textContent'),
    'Viewed 2 of 52 listed',
  )
  assert.ok(await field('#reviewViewed', '.checked'))
  // A queued close must not strand the new reader on “Reading commit…”.
  await js(`{
    document.querySelector('#closeReview').click()
    document.querySelector('#plan [data-action=inspectReplacements]').click()
  }`)
  await ready()
  assert.equal(await selected(), ids[51])
  assert.ok(await field('#reviewViewed', '.checked'))
  await key('#reviewDetail', 'v')
  assert.equal(await field('#reviewViewed', '.checked'), false)

  const change = (id, value) =>
    js(`{
    const el = document.querySelector('#${id}')
    el.value = ${JSON.stringify(value)}
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }`)
  const history = require('../../desktop/history.cjs')
  const graph = history.graph
  const reads = []
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  // Hold the first query for cancellation. Split one real page early so
  // continuation, retry and selection retention run in a small repository.
  let failMore = true
  let finishMore
  const moreGate = new Promise((resolve) => {
    finishMore = resolve
  })
  try {
    history.graph = async (workspace, options) => {
      reads.push(options)
      if (reads.length === 1) await gate
      if (options.offset && failMore) {
        failMore = false
        await moreGate
        throw new Error('Temporary <img src=x> failure')
      }
      const page = await graph(workspace, options)
      if (options.filter === 'author' && !options.offset)
        return { ...page, more: true, rows: page.rows.slice(0, 2) }
      return page
    }
    await change('reviewKind', '')
    await change('reviewField', 'grep')
    await fill('#reviewQuery', 'signed with DIFFERENT key')
    assert.equal(reads.length, 0)
    assert.ok(await field('#copyReviewedId', '.disabled'))
    await key('#reviewQuery', 'Enter')
    await waitFor(() =>
      js(
        '!!document.querySelector("#signingReview #cancelRead:not([hidden])")',
      ),
    )
    assert.ok(await field('#closeReview', '.disabled'))
    await key('#reviewQuery', 'Escape')
    release()
    await waitFor(() =>
      field('#reviewFeedback', '.innerText.includes("Read canceled")'),
    )
    assert.equal(
      await field('#reviewQuery', '.value'),
      'signed with DIFFERENT key',
    )
    assert.equal(await field('#signingReview', '.open'), true)
    assert.equal(
      await js('document.querySelector(".busy-line #cancelRead").hidden'),
      true,
    )
    await click('#reviewSearch')
    await ready()
    assert.equal(await selected(), ids[51])
    assert.equal(await field('#reviewCount', '.innerText'), '1 of 1')
    assert.equal(
      await field('#reviewList .review-subject', '.textContent'),
      'signed with different key',
    )
    assert.equal(reads[1].scope, ids[51])
    await change('reviewKind', 'recreate')
    assert.match(
      await field('#reviewDetail', '.innerText'),
      /No matching commits/,
    )
    await change('reviewKind', '')
    await ready()
    assert.equal(await selected(), ids[51])
    assert.equal(reads.length, 2)
    await change('reviewField', 'author')
    await fill('#reviewQuery', 'Other Contributor')
    await key('#reviewQuery', 'Enter')
    await ready()
    assert.equal(await selected(), ids[49])
    assert.equal(await field('#reviewSearch', '.textContent'), 'Find more')
    assert.equal(
      await js(
        'document.querySelectorAll("#reviewDetail .review-match").length',
      ),
      0,
    )
    await click('#reviewDetail [aria-label="Copy committer identity"]')
    await waitFor(
      () =>
        clipboardText() ===
        'Other Contributor <other-contributor@example.test>',
    )
    await click('#reviewSearch')
    await waitFor(() =>
      field('#reviewList', '.getAttribute("aria-busy")==="true"'),
    )
    assert.equal(
      await js(
        'document.querySelectorAll("#reviewDetail [data-person]:disabled").length',
      ),
      2,
    )
    finishMore()
    await waitFor(() =>
      field(
        '#reviewFeedback',
        '.textContent.includes("Temporary <img src=x> failure")',
      ),
    )
    assert.equal(
      await js(
        'document.querySelectorAll("#reviewDetail [data-person]:enabled").length',
      ),
      2,
    )
    assert.ok(await js('!document.querySelector("#reviewFeedback img")'))
    assert.equal(await selected(), ids[49])
    assert.equal(await field('#reviewCount', '.textContent'), 'of 2')
    assert.equal(await field('#reviewRestart', '.hidden'), false)
    await click('#reviewRestart')
    await waitFor(() =>
      field('#reviewList', '.getAttribute("aria-busy")==="false"'),
    )
    assert.equal(reads.at(-1).offset, 0)
    assert.equal(reads.at(-1).snapshot, '')
    assert.equal(await selected(), ids[49])
    await click('#reviewSearch')
    await waitFor(() => field('#reviewCount', '.textContent==="of 50"'))
    assert.equal(reads.at(-1).offset, 2)
    assert.ok(reads.at(-1).snapshot)
    assert.equal(await selected(), ids[49])
    await click('#copyReviewedPage')
    await waitFor(() => clipboardText() === ids.slice(1, 51).join('\n'))
    await click('#reviewHideViewed')
    assert.equal(await field('#reviewCount', '.textContent'), 'of 49')
    assert.equal(
      await field('#reviewProgress', '.textContent'),
      'Viewed 1 of 52 listed',
    )
    await shot('signing-search-small')
    assert.ok(
      await js(
        '["#signingReview", ".review-search", ".review-controls"].every(s => { const el = document.querySelector(s); return el.scrollWidth <= el.clientWidth+1 })',
      ),
    )
    await change('reviewField', 'committer')
    await fill('#reviewQuery', 'history-match@example.test')
    await key('#reviewQuery', 'Enter')
    await ready()
    assert.equal(await field('#reviewCount', '.textContent'), 'of 2')
    assert.equal(await selected(), ids[0])
    await key('#reviewQuery', 'Escape')
    assert.equal(await field('#reviewCount', '.textContent'), 'of 51')
    assert.equal(await field('#reviewQuery', '.value'), '')
    assert.equal(await js('document.activeElement.id'), 'reviewQuery')
    assert.equal(reads.length, 7)
  } finally {
    release()
    finishMore()
    history.graph = graph
  }
}

if (require.main === module)
  require('node:test')(
    'all loaded identities and exact signing fingerprints are searchable',
    checkChoices,
  )
module.exports = { exercise, review }
