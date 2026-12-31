const { strict: assert } = require('node:assert')
const path = require('node:path')
const { nativeTheme } = require('electron')
const editQoL = require('./qol-editor-window.cjs')

async function checkAppearance(js, expect, shot) {
  const original = nativeTheme.themeSource
  const scheme = "matchMedia('(prefers-color-scheme: dark)').matches"
  const dark = await js(scheme)
  const background =
    'getComputedStyle(document.querySelector(".commit-list")).backgroundColor'
  const color = await js(background)
  try {
    nativeTheme.themeSource = dark ? 'light' : 'dark'
    await expect(
      `${scheme} !== ${dark} && ${background} !== ${JSON.stringify(color)}`,
    )
    await shot(dark ? 'history-light' : 'history-dark')
  } finally {
    nativeTheme.themeSource = original
  }
  await expect(
    `${scheme} === ${dark} && ${background} === ${JSON.stringify(color)}`,
  )
}

async function checkDivider(win, js, expect, fits) {
  const width = 'document.querySelector("#inspector").offsetWidth'
  const original = await js(width)
  const key = (value) =>
    js(`(() => {
    const divider = document.querySelector('#paneDivider')
    divider.focus()
    divider.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(value)},bubbles:true}))
    return [${width}, Number(divider.getAttribute('aria-valuenow'))]
  })()`)
  const selected = await js('document.querySelector(".focused").dataset.oid')
  const [wider, reported] = await key('ArrowLeft')
  assert.ok(wider > original)
  assert.equal(reported, wider)
  assert.equal((await key('ArrowRight'))[0], original)
  const [narrowest] = await key('Home')
  assert.ok(narrowest < original)
  await fits()
  const [widest] = await key('End')
  assert.ok(widest > wider)
  await fits()
  assert.equal(
    await js('document.querySelector(".focused").dataset.oid'),
    selected,
  )
  win.setSize(820, 640)
  await expect(`innerWidth < 850 && ${width} < ${widest}`)
  await fits()
  win.setSize(1380, 880)
  await expect(`${width} === ${widest}`)
  assert.equal((await key('Enter'))[0], original)

  const [x, y] = await js(`(() => {
    const r = document.querySelector('#paneDivider').getBoundingClientRect()
    return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]
  })()`)
  win.focus()
  const mouse = (type, at) =>
    win.webContents.sendInputEvent({
      type,
      x: at,
      y,
      button: 'left',
      clickCount: 1,
      modifiers: type === 'mouseUp' ? [] : ['leftbuttondown'],
    })
  mouse('mouseDown', x)
  mouse('mouseMove', x - 75)
  await expect(`${width} > ${original} + 50`)
  mouse('mouseUp', x - 75)
  await js(
    "document.querySelector('#paneDivider').dispatchEvent(new MouseEvent('dblclick'))",
  )
  await expect(`${width} === ${original}`)

  // Layout can change before the renderer receives its resize notification.
  const [before, after, announced] = await js(`(() => {
    const divider = document.querySelector('#paneDivider')
    const split = divider.parentElement
    split.style.width = '820px'
    const before = ${width}
    divider.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowLeft', bubbles:true}))
    const result = [before, ${width}, Number(divider.getAttribute('aria-valuenow'))]
    split.style.removeProperty('width')
    return result
  })()`)
  assert.ok(before < original)
  assert.equal(after, before + 24)
  assert.equal(announced, after)
  assert.equal((await key('Enter'))[0], original)
}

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
  // Hold only the requested read. The preceding write and its confirmation
  // run normally, so the test can check the real refs after cancellation.
  async function cancelRead(action, selector, dialog = '') {
    const { Workspace } = require('../../desktop/workspace.cjs')
    const request = Workspace.prototype.request
    let resume, entered, deadline
    const reading = new Promise((resolve) => {
      entered = resolve
    })
    const gate = new Promise((resolve) => {
      resume = resolve
    })
    Workspace.prototype.request = async function (name, ...args) {
      if (name === action) {
        entered()
        await gate
      }
      return request.call(this, name, ...args)
    }
    try {
      await click(selector)
      // The write may involve signing and a native confirmation. Start the
      // visibility check only once main actually begins the cancelable read.
      await Promise.race([
        reading,
        new Promise((_, reject) => {
          deadline = setTimeout(
            () => reject(new Error('Never entered the ' + action + ' read')),
            30000,
          )
        }),
      ])
      const visible = await js(`new Promise(resolve => {
        const start = performance.now()
        const check = () => {
          const el = document.querySelector('${dialog ? '#' + dialog + ' ' : ''}#cancelRead')
          const r = el?.getBoundingClientRect()
          if (r?.width && !el.disabled && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el) {
            if (${!!dialog}) {
              const event = new KeyboardEvent('keydown', {key:'Escape',bubbles:true,cancelable:true})
              el.dispatchEvent(event)
              resolve(event.defaultPrevented)
            } else {
              el.click()
              resolve(true)
            }
          } else if (performance.now() - start > 5000) resolve(false)
          else requestAnimationFrame(check)
        }
        check()
      })`)
      assert.ok(visible, 'Cancel must be reachable while reading ' + action)
    } finally {
      clearTimeout(deadline)
      Workspace.prototype.request = request
      resume()
    }
    if (dialog === 'finder') {
      await expect(
        'document.querySelector("#finder").getAttribute("aria-busy")==="false"',
      )
      return js('document.querySelector("#finderError").textContent')
    }
    if (dialog === 'trackedFiles') {
      await expect(
        'document.querySelector("#trackedFiles").open && document.querySelector("#trackedRows").ariaBusy==="false"',
      )
      return js('document.querySelector("#trackedError").textContent')
    }
    if (dialog === 'tipComparison') {
      await expect(
        'document.querySelector("#tipComparison[open] section")?.innerText.includes("canceled")',
      )
      return js('document.querySelector("#tipComparison section").textContent')
    }
    await expect('!!document.querySelector("main [role=alert]")')
    return js('document.querySelector("main [role=alert]").innerText')
  }
  if (process.env.AUTOPEN_TEST_HISTORY === 'relocate') {
    await text('Open a Git repository')
    await click('.hero [data-action=pick]')
    await text('Saved profile')
    await click('[data-page=profile]')
    await text('SSH fingerprint')
    const field = 'document.querySelector("#fingerprint").value'
    const saved = await js(field)
    assert.match(saved, /^SHA256:/)
    await text('Saved source')
    assert.ok(await js('document.querySelector("#discardProfile").hidden'))
    assert.equal(await js('document.querySelector("#localKey").value'), '')
    await click('[data-action=useDiscovered]')
    await expect('!document.querySelector("#discardProfile").hidden')
    assert.equal(await js(field), saved)
    assert.equal(await js('document.querySelector("#localKey").value'), saved)
    await click('[data-action=testSign]')
    await text('Test signature verified locally')
    await click('#profileForm [type=submit]')
    await text('Preview history')
    return
  }
  if (process.env.AUTOPEN_TEST_HISTORY === 'folders')
    return require('./qol-workspace-window.cjs').folders({
      win,
      js,
      click,
      text,
      fill,
      expect,
      shot,
    })
  if (process.env.AUTOPEN_TEST_HISTORY === 'window')
    return require('./window-controls-window.cjs').exercise({
      win,
      js,
      click,
      text,
      fill,
      expect,
      waitFor,
      shot,
      dialogs,
    })
  if (process.env.AUTOPEN_TEST_HISTORY === 'ten-pages')
    return require('./window-controls-window.cjs').pages({
      win,
      js,
      click,
      text,
      fill,
      expect,
      waitFor,
      shot,
    })
  if (process.env.AUTOPEN_TEST_HISTORY === 'workspace')
    return require('./qol-workspace-window.cjs').exercise({
      win,
      js,
      cancelRead,
      click,
      text,
      fill,
      expect,
      waitFor,
      clipboardText,
      shot,
    })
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
    await require('./qol-finder-window.cjs').exerciseFinderPages({
      js,
      click,
      expect,
    })
    await require('./qol-history-window.cjs').exercise({
      win,
      js,
      text,
      click,
      fill,
      changed,
      expect,
      button,
      clipboardText,
      shot,
    })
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
    const applied = await cancelRead('graph', button('applyEdit'))
    assert.match(applied, /History updated.*backed up.*Read canceled/s)
    assert.doesNotMatch(applied, /history is unchanged/i)
    await click('[data-page=history]')
    await text('with a backup')
    const edited = await head()
    assert.notEqual(edited, original)
    await click('[data-page=backups]')
    await text('Undo rewrite')
    await shot('undo')
    const restored = await cancelRead('backups', '[data-action=reverse]')
    assert.match(restored, /History restored.*backed up.*Read canceled/s)
    await click('[data-action=backups]')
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
    await require('./qol-workspace-window.cjs').backups({
      js,
      text,
      click,
      fill,
      changed,
      expect,
      waitFor,
      clipboardText,
      shot,
      original,
      edited,
    })
    assert.equal(await head(), edited)
    await click('[data-page=history]')
    await text('Reviewed archive')
    assert.equal(
      await js('document.querySelector(".commit-row").dataset.oid'),
      edited,
    )
    await click(button('branch'))
    await fill('#newBranchName', 'review/after-edit')
    const created = await cancelRead('graph', '#newBranch button[type=submit]')
    assert.match(created, /Created review\/after-edit.*Read canceled/s)
    const canceled = await cancelRead('reflog', button('reflog'), 'finder')
    assert.match(canceled, /Read canceled/)
    await click('#finderClose')
    return
  }
  const fits = async () => {
    const overflow =
      await js(`['main','.topbar','.history-workspace','.graph-tools','.inspector','.graph-footer','.commit-list','.scroll-pane','#profileForm','.review-body','.change-set'].filter(s=>{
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
  const scenario = process.env.AUTOPEN_TEST_HISTORY
  const hash = await js('document.querySelector(".commit-row").dataset.oid')
  if (scenario !== 'browse') {
    win.setSize(1380, 880)
    await expect('innerWidth > 1250')
    const context = {
      win,
      js,
      text,
      click,
      fill,
      waitFor,
      dialogs,
      clipboardText,
      shot,
      expect,
      changed,
      button,
      fits,
      repo,
      hash,
    }
    if (scenario === 'find') return findFiles(context)
    if (scenario === 'batch') return batchEdit(context)
    if (scenario === 'diff') return compareFiles(context)
    assert.equal(scenario, 'write')
    return signAndEdit(context)
  }
  await shot('history')
  // Move focus and select text before the full message read completes.
  await js(`(() => {
    document.querySelectorAll('.commit-row')[2].click()
    document.querySelector('[data-h=copyId]').focus()
    const subject = document.querySelector('#commitSubject').firstChild
    getSelection().setBaseAndExtent(subject, 0, subject, 5)
  })()`)
  await expect(
    'document.querySelector("#commitSubject").innerText.startsWith("Merge")',
  )
  await js('new Promise(resolve => setTimeout(resolve, 350))')
  assert.equal(await js('getSelection().toString()'), 'Merge')
  await js('getSelection().removeAllRanges()')
  await text('Include contrast fixes.')
  assert.ok(await js('document.activeElement.matches("[data-h=copyId]")'))
  await click('.commit-row')
  await expect(
    'document.querySelector(".commit-message")?.innerText.includes("Refs: #148")',
  )
  await checkAppearance(js, expect, shot)
  win.setSize(820, 640)
  await expect('innerWidth < 850')
  await fits()
  await shot('history-small')
  await expect(`['.row-author','.commit-row time','#historyScope'].every(selector =>
      document.querySelector(selector).offsetWidth > 0) && !document.querySelector('#railContext').offsetWidth`)
  await expect(`(() => {
    const viewport = document.querySelector('#graphViewport').getBoundingClientRect()
    const visible = [...document.querySelectorAll('.commit-row')].filter(row => row.getBoundingClientRect().bottom <= viewport.bottom)
    return visible.length >= 9
  })()`)
  win.setSize(1380, 880)
  await expect('innerWidth > 1250')
  await shot('history-wide')
  await checkDivider(win, js, expect, fits)
  await click('.repo-switch')
  await expect(
    'document.querySelector("#repositories").open && document.querySelector("#repositories .recent-btn[aria-current=true]").disabled',
  )
  await shot('repositories')
  await click('#repositories [aria-label=Close]')
  await expect('!document.querySelector("#repositories .recent-btn")')
  await click('[data-group=Branches]')
  await expect('!document.querySelector(".source[data-id=head]").offsetWidth')
  await click('[data-group=Branches]')
  await expect(
    'document.querySelector(".source[data-id=head]").offsetWidth > 0',
  )
  await require('./qol-history-window.cjs').exerciseNavigation({
    js,
    click,
    fill,
    expect,
    changed,
    shot,
  })
  const compareContrast =
    '.source[data-ref="refs/heads/contrast"] + [data-h=compareRef]'
  await expect(
    'document.querySelector(".source[data-id=head] + [data-h=compareRef]").disabled',
  )
  const contrast = await js(
    `document.querySelector('${compareContrast}').dataset.id`,
  )
  await click('.commit-row [data-check]')
  await click(compareContrast)
  await text('Left is an ancestor')
  assert.deepEqual(
    await js(
      `Array.from(document.querySelectorAll('.compare-bar code'), el => el.textContent)`,
    ),
    [contrast.slice(0, 8), hash.slice(0, 8)],
  )
  await click(button('expand'))
  await click(button('details'))
  await expect(`document.querySelector('#historyScope').value === 'head' &&
    document.querySelector('.focused[aria-selected=true]').dataset.oid === '${hash}'`)
  await click(button('clear'))
  await click(`[data-oid="${contrast}"]`)
  await expect(`document.querySelector('${compareContrast}').disabled &&
    !document.querySelector('.source[data-id=head] + [data-h=compareRef]').disabled`)
  await click('.commit-row')
  await click('.source[data-ref="refs/heads/contrast"]')
  await expect(`document.querySelector("#historyScope").selectedOptions[0].text === "contrast" &&
    document.querySelector(".source[aria-current=true]").dataset.ref === "refs/heads/contrast"`)
  await text('Adjust contrast for muted tracks')
  await text('Browsing other refs')
  await click(button('back'))
  await expect(`document.querySelector('.source[aria-current=true]').dataset.id === 'head' &&
     document.querySelector('.focused').dataset.oid === '${hash}'`)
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
  await js('document.querySelector("[data-h=compareDetails]").focus()')
  assert.match(
    await cancelRead(
      'compare-details',
      button('compareDetails'),
      'tipComparison',
    ),
    /Read canceled/,
  )
  await click('#tipComparison [aria-label="Close comparison"]')
  await expect('!document.querySelector("#tipComparison")')
  await click(button('compareDetails'))
  await expect('!!document.querySelector("#tipComparison table")')
  assert.deepEqual(
    await js(
      'Array.from(document.querySelectorAll("#tipComparison thead code"), el=>el.textContent)',
    ),
    [hash, side],
  )
  await expect(
    '!document.querySelector("#tipComparison").innerText.includes("HEAD at comparison")',
  )
  await shot('compare-commits')
  await click('#tipComparison [aria-label="Close comparison"]')
  await expect(
    '!document.querySelector("#tipComparison") && document.activeElement.dataset.h==="compareDetails"',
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
}

async function findFiles({
  win,
  js,
  text,
  click,
  fill,
  waitFor,
  clipboardText,
  shot,
  expect,
  changed,
  button,
  repo,
  hash,
}) {
  const pickItem = (label) =>
    js(
      `Array.from(document.querySelectorAll('#finder [data-pick]')).find(b=>b.querySelector('bdi').textContent.includes(${JSON.stringify(label)})).click()`,
    )
  await click(button('finder'))
  await expect('document.querySelector("#finder").open')
  await shot('finder')
  await require('./qol-finder-window.cjs').exerciseFinder({
    win,
    js,
    expect,
    click,
    fill,
    waitFor,
    clipboardText,
    shot,
  })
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
  await click('.graph-footer ' + button('edit'))
  await text('Commit message')
  await fill('#edit-message', 'Keep this draft until navigation succeeds')
  const { Workspace } = require('../../desktop/workspace.cjs')
  const { dialog } = require('electron')
  const request = Workspace.prototype.request
  const confirm = dialog.showMessageBox
  const draftView = () =>
    js(`[
    document.querySelector('#historySearchMode').value,
    document.querySelector('#historyScope').value,
    document.querySelector('#edit-message')?.value,
    document.querySelector('.commit-row')?.dataset.oid
  ]`)
  const before = await draftView()
  let canceled
  try {
    dialog.showMessageBox = async (_win, options) => {
      assert.equal(options.title, 'Unsaved history edits')
      return { response: options.cancelId }
    }
    await changed('#historySearchMode', 'loaded')
    await expect('!document.querySelector("#historySearchMode").disabled')
    canceled = await draftView()
    dialog.showMessageBox = confirm
    Workspace.prototype.request = async function (name, ...args) {
      if (name === 'detail')
        throw new Error('Commit detail unavailable for this read.')
      return request.call(this, name, ...args)
    }
    await changed('#historyScope', 'head')
    await text('Commit detail unavailable for this read.')
    assert.deepEqual(await draftView(), before)
    assert.deepEqual(canceled, before)
    assert.equal(
      await js('document.querySelector("#historyOrder").value'),
      'topo',
    )
  } finally {
    Workspace.prototype.request = request
    dialog.showMessageBox = confirm
  }
  await click(button('discardEdit'))
  await expect('!document.querySelector("#edit-message")')
  await changed('#historyScope', 'head')
  await text('15 commits')
}

async function batchEdit({
  js,
  text,
  click,
  fill,
  shot,
  clipboardText,
  expect,
  changed,
  button,
  fits,
  hash,
}) {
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
  await editQoL.batch({ js, click, fill, changed, expect, fits, shot })
  await changed('#edit-scope', hash)
  await text('Changing a field here creates an individual override.')
  await changed('#edit-scope', 'all')
  await changed('#edit-mode', 'prefix')
  await fill('#edit-message', 'batch: ')
  await click('#previewEdits')
  await text('READ-ONLY PREVIEW')
  await text('batch: Snap timeline ticks')
  await editQoL.review({
    js,
    click,
    fill,
    changed,
    expect,
    fits,
    shot,
    clipboardText,
  })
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
  await expect('!document.querySelector(".commit-row[aria-selected=true]")')
}

async function compareFiles({
  win,
  js,
  text,
  click,
  fill,
  clipboardText,
  shot,
  expect,
  changed,
  button,
  fits,
}) {
  await click('[data-check]')
  await js(
    `document.querySelectorAll('.commit-row')[1].dispatchEvent(new MouseEvent('click',{shiftKey:true,bubbles:true}))`,
  )
  await text('2 selected')
  await click(button('compare'))
  await text('2 files')
  await text('Left is an ancestor')
  assert.ok(await js('document.activeElement.matches(".patch")'))
  const firstFile = await js(
    'document.querySelector(".patch-title bdi").textContent',
  )
  await js(
    'document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"j",bubbles:true,cancelable:true}))',
  )
  assert.notEqual(
    await js('document.querySelector(".patch-title bdi").textContent'),
    firstFile,
  )
  await click('.patch-files button[title="timeline.ts"]')
  await text('const first')
  await shot('diff')
  await require('./qol-diff-window.cjs')({
    win,
    js,
    clipboardText,
    shot,
    click,
    fill,
    changed,
    expect,
    fits,
  })
  await fill('#diffFind', 'no such on-screen line')
  await expect('document.querySelectorAll(".code-line.hit").length===0')
  await fill('#diffFind', 'VaLuEs')
  assert.ok(await js('document.querySelectorAll(".code-line.hit").length>=2'))
  await click(button('diff-layout'))
  await text('Unified')
  assert.ok(await js('document.querySelectorAll(".code-pair").length>2'))
  assert.equal(await js('document.querySelector("#diffFind").value'), 'VaLuEs')
  const findStep = (back = false) =>
    js(`(()=>{
    const input = document.querySelector('#diffFind')
    input.focus()
    input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',shiftKey:${back},bubbles:true,cancelable:true}))
    return document.querySelector('#diffMatches').innerText
  })()`)
  assert.match(await findStep(), /^2 of /)
  assert.match(await findStep(true), /^1 of /)
  assert.equal(await js('document.activeElement.id'), 'diffFind')
  assert.ok(await js('window.autopen.state().then(s=>s.layout.diffSplit)'))
  await fits()
  await shot('diff-split')
  await changed('#diffContext', '10')
  await expect(
    'document.querySelector("#diffContext").value==="10" && !document.querySelector("#diffContext").disabled',
  )
  await text('const first')
  assert.equal(await js('document.querySelector("#diffFind").value'), 'VaLuEs')
  await fill('#diffFind', 'no such on-screen line')
  await text('No matches')
  assert.ok(
    await js('!document.querySelector("[data-h=diff-next]").offsetWidth'),
  )
  await fill('#diffFind', 'return values')
  await text('1 of 2')
  await fill('#diffFind', 'values.push(n)')
  await text('1 of 1')
  assert.ok(
    await js('!document.querySelector("[data-h=diff-previous]").offsetWidth'),
  )
  await expect(`(() => {
    const pair = document.querySelector('.code-pair .current-hit.context')
    return pair && getComputedStyle(pair).backgroundColor === getComputedStyle(pair.nextElementSibling).backgroundColor
  })()`)
  await fill('#diffFind', '')
  await expect('document.querySelector("#diffMatches").hidden')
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
}

async function signAndEdit({
  win,
  js,
  text,
  click,
  fill,
  waitFor,
  dialogs,
  clipboardText,
  shot,
  expect,
  changed,
  button,
  fits,
  repo,
}) {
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
  await click(button('branch'))
  await fill('#newBranchName', 'review/starting-point')
  await click('#newBranch button[type=submit]')
  await expect(
    'document.querySelector("#toast").textContent.includes("already points to the requested commit")',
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
  await require('./qol-signing-window.cjs').exercise({
    win,
    js,
    click,
    fill,
    changed,
    expect,
    fits,
    shot,
  })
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
  await fits()
  await expect(`(() => {
    const field = document.querySelector('#fingerprint')
    return field.scrollWidth <= field.clientWidth + 1
  })()`)
  await shot('ssh')
  await click('[data-action=copyPublicKey]')
  await waitFor(() => clipboardText().startsWith('ssh-ed25519 '))
  assert.equal(clipboardText().split(' ').length, 2)
  await click('#profileForm [type=submit]')
  await text('Preview history')
  await shot('overview')
  await click('[data-page=history]')
  await text(repo)
  await click('.graph-footer ' + button('edit'))
  await text('Commit message')
  await changed('#edit-operation', 'split')
  await text('Files in first commit')
  await editQoL.split({ js, click, fill, changed, expect, fits, win, shot })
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
  await click('.review-files[open] [data-h=splitPatch]')
  await expect(`document.querySelector('#splitPatch[open] footer').innerText.includes('First commit') &&
    !document.querySelector('#splitPatch footer button') &&
    document.querySelector('#splitPatch .patch-title bdi').textContent === 'timeline.test.ts'`)
  assert.equal(await editQoL.press(js, '2'), false)
  await click('#splitClose')
  await expect(`!document.querySelector('#splitPatch') &&
    document.activeElement.matches('.review-files [data-h=splitPatch]') &&
    !!document.querySelector('[data-h=applyEdit]')`)
  await click(button('backEdit'))
  await expect('document.querySelector("[data-path-index]").checked')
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
  const prompts = dialogs.length
  await click('.source[aria-current=true]')
  await click('.repo-switch')
  await click('#repositories [aria-label=Close]')
  assert.equal(dialogs.length, prompts)
  assert.match(
    await js('document.querySelector("#edit-message").value'),
    /Preserve partial bars/,
  )
  await js('window.autopen.state().then(()=>true)')
  win.close()
  await waitFor(() => dialogs.at(-1)?.title === 'Close Git Autopen')
  assert.match(dialogs.at(-1).detail, /Unsaved history edits/)
  await click('#previewEdits')
  await text('READ-ONLY PREVIEW')
  await text('Align beat markers')
  await expect(
    'document.activeElement.matches(".edit-review h2") && !document.querySelector(".graph-tools").offsetHeight',
  )
  assert.deepEqual(
    await js(
      'Array.from(document.querySelectorAll(".change-set pre"), e => e.innerText.split("\\n")[0])',
    ),
    [repo, 'Align beat markers with the timeline'],
  )
  assert.equal(
    await js('document.querySelector(".sign-impact code").textContent'),
    externalKey,
  )
  await fits()
  await shot('review')
  win.setSize(820, 640)
  await expect('innerWidth < 850')
  await fits()
  await expect(`[...document.querySelectorAll('.change-set pre')].every(el =>
     el.getBoundingClientRect().top < document.querySelector('.edit-footer').getBoundingClientRect().top)`)
  await shot('review-small')
  // Searching from an expanded review must reveal the graph and preserve
  // the preview. It must never leave focus on a hidden search field.
  await js(`document.querySelector('.edit-review h2').dispatchEvent(new KeyboardEvent('keydown', {
    key: 'f', ${process.platform === 'darwin' ? 'metaKey' : 'ctrlKey'}: true, bubbles: true
  }))`)
  await expect(
    'document.activeElement.id === "historyQuery" && document.activeElement.offsetWidth > 0 && !!document.querySelector(".edit-review")',
  )
  await fits()
  await click(button('expand'))
  win.setSize(1380, 880)
  await expect('innerWidth > 1250')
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
  await shot('backups')
  await click('[data-action=historyAt]')
  await text(repo)
  await text('Browsing other refs')
  await expect(
    `document.querySelector('#historyScope').selectedOptions[0].dataset.ref.startsWith('refs/git-autopen/backups/')`,
  )
  // The branch created above and the backup deliberately share the same tip.
  const alias = 'refs/heads/review/starting-point'
  await click(`.source[data-ref="${alias}"]`)
  await expect(
    `document.querySelector('#historyScope').selectedOptions[0].dataset.ref === '${alias}'`,
  )
  await click(button('back'))
  await expect(
    `document.querySelector('.source[aria-current=true]').dataset.ref.startsWith('refs/git-autopen/backups/')`,
  )
  await click(button('forward'))
  await expect(
    `document.querySelector('.source[aria-current=true]').dataset.ref === '${alias}'`,
  )
}
module.exports = { exercise }
