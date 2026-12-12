const { strict: assert } = require('node:assert')
const path = require('node:path')

async function exercise({
  win,
  js,
  text,
  click,
  fill,
  waitFor,
  capture,
  dialogs,
  clipboardText,
}) {
  const shot = async (name) => {
    if (process.env.AUTOPEN_TEST_HISTORY_SCREENSHOTS)
      await capture(
        win,
        path.join(process.env.AUTOPEN_TEST_HISTORY_SCREENSHOTS, name + '.png'),
      )
  }
  const expect = (expression) => waitFor(() => js(expression))
  const changed = (selector, value) =>
    js(
      `(()=>{ const input=document.querySelector(${JSON.stringify(selector)}); input.value=${JSON.stringify(value)};for(const kind of ['input','change'])input.dispatchEvent(new Event(kind,{bubbles:true})) })()`,
    )
  const button = (action) => '[data-h="' + action + '"]'
  if (process.env.AUTOPEN_TEST_HISTORY === 'restore') {
    await text('Open a Git repository')
    await click('.hero [data-action=pick]')
    await text('240+ commits')
    const original = await js(
      'document.querySelector(".commit-row").dataset.oid',
    )
    const head = () => js('window.autopen.state().then(s=>s.reversal.newTip)')
    await click('[data-check]')
    await click(button('more'))
    await expect('!document.querySelector("[data-h=more]")')
    await text('1 selected')
    await fill('#historyQuery', 'Start the archive')
    await text('1 hidden')
    await text('Start the archive')
    await changed('#historyScope', 'all')
    await text('240+ commits')
    await click(button('back'))
    await text('1 hidden')
    assert.equal(
      await js('document.querySelector("#historyQuery").value'),
      'Start the archive',
    )
    await expect('!document.querySelector("[data-h=more]")')
    await click(button('forward'))
    await text('240+ commits')
    await js(
      'document.querySelector("#graphViewport").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",altKey:true,bubbles:true}))',
    )
    await text('1 hidden')
    await fill('#historyQuery', '')
    await expect(
      `document.querySelector('[aria-selected=true]').dataset.oid==='${original}'`,
    )
    await click(button('clear'))
    await text('247 commits')
    const key = (k) =>
      js(
        `document.querySelector('#graphViewport').dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(k)},bubbles:true}))`,
      )
    await key('End')
    await text('Start the archive')
    assert.ok(await js('document.querySelectorAll(".commit-row").length < 50'))
    await key('Home')
    await text('Archive revision 246')
    await click('.graph-footer ' + button('edit'))
    await text('Commit message')
    await fill('#edit-message', 'Reviewed archive')
    await click('#previewEdits')
    await text('READ-ONLY PREVIEW')
    await click(button('applyEdit'))
    await text('READ-ONLY PREVIEW')
    await click(button('applyEdit'))
    await text('with a backup')
    const edited = await head()
    assert.notEqual(edited, original)
    await click('[data-page=backups]')
    await text('Undo rewrite')
    await shot('undo')
    await click('[data-action=reverse]')
    await text('Redo rewrite')
    assert.equal(dialogs.at(-1).title, 'Undo history rewrite')
    assert.ok(dialogs.at(-1).detail.includes(original))
    assert.ok(dialogs.at(-1).detail.includes(edited))
    assert.equal(await head(), original)
    await click('[data-page=history]')
    await text('Archive revision 246')
    assert.equal(
      await js('document.querySelector(".commit-row").dataset.oid'),
      original,
    )
    await click('[data-page=backups]')
    await text('Redo rewrite')
    await click('[data-action=reverse]')
    await text('Undo rewrite')
    assert.equal(dialogs.at(-1).title, 'Redo history rewrite')
    assert.equal(await head(), edited)
    await click('[data-page=history]')
    await text('Reviewed archive')
    assert.equal(
      await js('document.querySelector(".commit-row").dataset.oid'),
      edited,
    )
    return
  }
  const fits = async () => {
    const overflow =
      await js(`['main','.history-workspace','.graph-tools','.inspector','.graph-footer','.commit-list','.scroll-pane'].filter(s=>{
      const el=document.querySelector(s); return el && el.scrollWidth > el.clientWidth+1
    })`)
    assert.deepEqual(overflow, [])
  }
  const repo = 'Snap timeline ticks to the beat grid'
  await text('Open a Git repository')
  await click('.hero [data-action=pick]')
  await text(repo)
  await text('15 commits')
  await expect(
    'document.querySelector("#commitSubject")?.innerText.includes("Snap timeline")',
  )
  assert.equal(await js('document.querySelectorAll(".dot-merge").length'), 3)
  assert.equal(
    await js(
      'document.querySelector(".commit-message").innerText.includes("Refs: #148")',
    ),
    true,
  )
  await fits()
  await shot('history')
  win.setSize(820, 640)
  await expect('innerWidth < 850')
  await fits()
  await shot('history-small')
  win.setSize(1380, 880)
  await expect('innerWidth > 1250')
  await shot('history-wide')
  const hash = await js('document.querySelector(".commit-row").dataset.oid')
  // Compare commits even when a scope change removes the first endpoint.
  await click(button('pin'))
  await text('Choose another commit')
  const side = await js(
    'Array.from(document.querySelector("#historyScope").options).find(o=>o.text==="feature/waveforms").value',
  )
  await changed('#historyScope', side)
  await text('Compare to ' + side.slice(0, 8))
  await expect(
    `document.querySelector("#comparePin [data-id]").dataset.id==='${hash}'`,
  )
  await expect(`!document.getElementById('commit-${hash}')`)
  await fits()
  await shot('pinned')
  await click(button('help'))
  await text('Shift F10')
  await fits()
  await click('.history-keys ' + button('help'))
  win.setSize(820, 640)
  await expect('innerWidth < 850')
  await fits()
  await shot('pinned-small')
  win.setSize(1380, 880)
  await expect('innerWidth > 1250')
  await click(button('comparePin'))
  await text('Right is an ancestor')
  assert.deepEqual(
    await js(
      'Array.from(document.querySelectorAll(".compare-bar code"), el=>el.innerText)',
    ),
    [hash.slice(0, 8), side.slice(0, 8)],
  )
  await click(button('ownPatch'))
  await expect(
    '!!document.querySelector("#diffBase") && !document.querySelector(".divergence")',
  )
  await click(button('unpin'))
  await expect('!document.querySelector(".compare-anchor")')
  await click(button('back'))
  await text('15 commits')
  await expect('document.querySelector("#historyScope").value==="head"')
  await expect('!document.querySelector("[data-h=pin][aria-pressed=true]")')
  const pickItem = (label) =>
    js(
      `Array.from(document.querySelectorAll('#finder [data-pick]')).find(b=>b.querySelector('bdi').textContent.includes(${JSON.stringify(label)})).click()`,
    )
  await click(button('finder'))
  await expect('document.querySelector("#finder").open')
  await shot('finder')
  await click('[data-mode=stashes]')
  await expect(
    'document.querySelector("#finder").innerText.includes("No matching stashes")',
  )
  await click('[data-mode=jump]')
  await fill('#jumpQuery', hash.slice(0, 10))
  await click('#jump-0 [data-pick]')
  await expect('!document.querySelector("#finder").open')
  await click(button('reflog'))
  await expect('document.querySelector("#finder [data-compare]")!==null')
  await shot('reflog')
  await click('#finder [data-compare]')
  await expect('document.querySelector(".compare-bar")!==null')
  await click(button('expand'))
  await click(button('details'))
  await click(button('tree'))
  await expect(
    'document.querySelector("#finder").innerText.includes("timeline.ts")',
  )
  await pickItem('timeline.ts')
  await expect(
    'document.querySelector(".blob-view")?.innerText.includes("const first")',
  )
  await shot('blob')
  await click('#blameFile')
  await expect('document.querySelectorAll(".line-authors button").length===10')
  assert.equal(
    await js(
      'new Set(Array.from(document.querySelectorAll("[data-origin]"),el=>el.dataset.origin)).size',
    ),
    2,
  )
  await shot('blame')
  await click('#blameFile')
  await expect('!document.querySelector(".line-authors")')

  await click('#traceFile')
  await text('Filtered history · path · timeline.ts')
  await click(button('follow'))
  await text('Filtered history · with renames · timeline.ts')
  await text('Initialize the desktop workspace')
  await changed('#historySearchMode', 'code')
  await fill('#historyQuery', 'Math.ceil(start / step)')
  await click('#commitSearch [type="submit"]')
  await text('Filtered history · code changes · Math.ceil(start / step)')
  await expect('document.querySelectorAll(".commit-row").length===1')
  await text(repo)
  await changed('#historyScope', 'head')
  await text('15 commits')

  await fill('#historyQuery', 'waveform')
  await text('4 commits')
  await fill('#historyQuery', '')
  await changed('#historyKind', 'merges')
  await text('3 commits')
  await changed('#historyKind', 'all')
  await text('15 commits')
  await changed('#selectionTools', 'author')
  await text('5 selected')
  await click(button('clear'))
  await js(
    `document.querySelectorAll('[data-check]')[0].click();document.querySelectorAll('[data-check]')[7].click()`,
  )
  await text('2 selected')
  await changed('#selectionTools', 'linear')
  await text('4 selected')
  await click('.graph-footer ' + button('edit'))
  await text('Edit 4 commits')
  await changed('#edit-scope', hash)
  await text('Changing a field here creates an individual override.')
  await changed('#edit-scope', 'all')
  await changed('#edit-mode', 'prefix')
  await fill('#edit-message', 'batch: ')
  await click('#previewEdits')
  await text('READ-ONLY PREVIEW')
  await text('batch: Snap timeline ticks')
  assert.equal(
    await js('document.querySelector(".edit-stats strong").innerText'),
    '4',
  )
  await click(button('backEdit'))
  await changed('#edit-scope', hash)
  await text('Changing a field here creates an individual override.')
  await changed('#edit-mode', 'reword')
  await fill('#edit-message', 'Single override')
  await changed('#edit-scope', 'all')
  await text('1 individual override takes priority')
  await click('#previewEdits')
  await text('Single override')
  await text('batch: Preserve loop points')
  await click(button('backEdit'))
  await click(button('discardEdit'))
  await text('4 selected')
  await click(button('clear'))

  const context = (i, edge = false) =>
    js(
      `(()=>{const el=document.querySelectorAll('.commit-row')[${i}], r=el.getBoundingClientRect();el.dispatchEvent(new MouseEvent('contextmenu',{button:2,clientX:${edge ? 'innerWidth-1' : 'r.left + 270'},clientY:${edge ? 'innerHeight-1' : 'r.top+12'},bubbles:true,cancelable:true}))})()`,
    )
  const menuKey = (key) =>
    js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true,cancelable:true}))`,
    )
  await click('.commit-row')
  await context(2, true)
  await expect(
    'document.querySelector(".commit-menu[open] [data-row-action=range]")!==null',
  )
  assert.equal(
    await js(
      '(()=>{const r=document.querySelector(".commit-menu").getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})()',
    ),
    true,
  )
  await click('[data-row-action=range]')
  await text('3 selected')
  await expect('!document.querySelector(".commit-menu")')
  await context(1)
  await text('Edit 3 selected')
  await shot('commit-menu')
  await menuKey('End')
  await expect('document.activeElement.dataset.rowAction==="copyMessage"')
  await menuKey('ArrowDown')
  await expect('document.activeElement.dataset.rowAction==="toggle"')
  await click('[data-row-action=editOne]')
  await text('Commit message')
  assert.equal(
    await js('document.querySelector("#edit-message").value.trim()'),
    'Preserve loop points on export',
  )
  await click(button('discardEdit'))
  await text('3 selected')
  await js(
    'document.querySelector("#graphViewport").dispatchEvent(new KeyboardEvent("keydown",{key:"F10",shiftKey:true,bubbles:true,cancelable:true}))',
  )
  await text('Edit 3 selected')
  await menuKey('Escape')
  await expect(
    '!document.querySelector(".commit-menu") && document.activeElement.id==="graphViewport"',
  )
  await click(button('clear'))

  await click('[data-check]')
  await js(
    `document.querySelectorAll('.commit-row')[1].dispatchEvent(new MouseEvent('click',{shiftKey:true,bubbles:true}))`,
  )
  await text('2 selected')
  await click(button('compare'))
  await text('2 files')
  await text('Left is an ancestor')
  await click('.patch-files button[title="timeline.ts"]')
  await text('const first')
  await shot('diff')
  await click(button('diff-layout'))
  await text('Unified')
  assert.ok(await js('document.querySelectorAll(".code-pair").length>2'))
  await shot('diff-split')
  await changed('#diffContext', '10')
  await expect(
    'document.querySelector("#diffContext").value==="10" && !document.querySelector("#diffContext").disabled',
  )
  await text('const first')
  assert.equal(
    await js('document.querySelector(".patch-title bdi").textContent'),
    'timeline.ts',
  )
  await click(button('swap'))
  await text('2 files')
  await text('Right is an ancestor')
  assert.equal(
    await js('document.querySelector(".patch-title bdi").textContent'),
    'timeline.ts',
  )
  await click(button('expand'))
  await click(button('details'))
  await click(button('clear'))
  await click('.commit-row')
  await text('Refs: #148')
  await click('[data-check]')
  await changed('#historyScope', 'all')
  await expect(
    'document.querySelector("#historyScope").value==="all" && !document.querySelector("#historyScope").disabled',
  )
  await click(button('branch'))
  await fill('#newBranchName', 'review/starting-point')
  await click('#newBranch button[type=submit]')
  await expect(
    'document.querySelector("#toast").textContent.includes("Created review/starting-point")',
  )
  await click(button('back'))
  await text('old selection cleared')
  assert.equal(
    await js('document.querySelector("#graphCount").innerText'),
    '15 commits',
  )
  await click(button('dismiss'))
  await click('[data-page=profile]')
  await text('SSH fingerprint')
  assert.equal(
    await js('document.querySelector("#identityName").value'),
    'Mira Chen',
  )
  await expect(
    'document.querySelector("#identityMatches").innerText.includes("loaded commits match")',
  )
  const identityFor = (name) =>
    js(
      `Array.from(document.querySelector("#identityPicker").options).find(o=>o.textContent.includes(${JSON.stringify(name)})).value`,
    )
  await changed('#identityPicker', await identityFor('Nadia Iqbal'))
  assert.equal(
    await js('document.querySelector("#identityEmail").value'),
    'nadia@example.test',
  )
  await changed('#identityPicker', await identityFor('Mira Chen'))
  assert.equal(
    await js('document.querySelector("#identityEmail").value'),
    'mira@example.test',
  )
  assert.match(
    await js('document.querySelector("#fingerprint").value'),
    /^SHA256:/,
  )
  await click('[data-keytype=gpg]')
  await text('Primary key fingerprint')
  await text('missing from the key')
  await shot('gpg')
  await click('[data-action=copyPublicKey]')
  await waitFor(() =>
    clipboardText().startsWith('-----BEGIN PGP PUBLIC KEY BLOCK-----'),
  )
  await click('[data-keytype=ssh]')
  await text('SSH fingerprint')
  await expect(
    'document.querySelector(".agent-hint .trusted-program").textContent.includes("ssh-keygen")',
  )
  const initialKey = await js('document.querySelector("#fingerprint").value')
  await click('[data-action=publicKey]')
  await expect('document.querySelector("#localKey").options.length===3')
  const externalKey = await js('document.querySelector("#fingerprint").value')
  assert.match(externalKey, /^SHA256:/)
  assert.notEqual(externalKey, initialKey)
  await click('[data-action=publicKey]')
  await expect('document.querySelector("#localKey").options.length===3')
  await expect(
    'document.querySelector("[data-keytype=gpg] span").innerText==="1"',
  )
  await click('[data-action=testSign]')
  await text('Test signature verified locally')
  await shot('ssh')
  await click('[data-action=copyPublicKey]')
  await waitFor(() => clipboardText().startsWith('ssh-ed25519 '))
  assert.equal(clipboardText().split(' ').length, 2)
  await click('#profileForm [type=submit]')
  await text('Preview history')
  await click('[data-page=history]')
  await text(repo)
  await click('.graph-footer ' + button('edit'))
  await text('Commit message')
  await changed('#edit-operation', 'split')
  await text('Files in first commit')
  await click('[data-path-index="0"]')
  await fill('#edit-groupMessage', 'Update the timeline')
  await click('#previewEdits')
  await text('READ-ONLY PREVIEW')
  await text('New commits')
  assert.equal(
    await js(
      "document.querySelector('.edit-stats div:last-child strong').innerText",
    ),
    '2',
  )
  await shot('split-review')
  await click(button('backEdit'))
  await changed('#edit-operation', 'edit')
  await text('Commit message')
  await fill(
    '#edit-message',
    'Align beat markers with the timeline\n\nPreserve partial bars.',
  )
  await changed('#edit-sign', 'sign')
  await click(button('expand'))
  await fits()
  await shot('editor')
  await js('window.autopen.state().then(()=>true)')
  win.close()
  await waitFor(() => dialogs.at(-1)?.title === 'Close Git Autopen')
  assert.match(dialogs.at(-1).detail, /Unsaved history edits/)
  await click('#previewEdits')
  await text('READ-ONLY PREVIEW')
  await text('Align beat markers')
  await shot('review')
  await click(button('applyEdit'))
  await text('READ-ONLY PREVIEW')
  assert.equal(dialogs.at(-1).title, 'Apply history edits')
  assert.match(dialogs.at(-1).detail, /SHA256:/)
  await click(button('applyEdit'))
  await text('with a backup')
  await text('Align beat markers')
  await click(button('verify'))
  await text('Matches your saved key')
  await shot('verified')
  await changed('#selectionTools', 'verify')
  await text('1 verified · 0 need review · 14 without a displayed signature')
  assert.equal(
    await js('document.querySelectorAll(".row-signed.matches").length'),
    1,
  )
  await changed('#historyKind', 'verified')
  await expect('document.querySelectorAll(".commit-row").length===1')
  await text('Align beat markers')
  await changed('#historyKind', 'unverified')
  await expect('document.querySelectorAll(".commit-row").length===0')
  await changed('#historyKind', 'all')
  await text('15 commits')
  await click(button('hideChecks'))
  await click('[data-page=backups]')
  await text('Create recovery branch')
  await click('[data-action=historyAt]')
  await text(repo)
  await text('Browsing other refs')
}
module.exports = { exercise }
