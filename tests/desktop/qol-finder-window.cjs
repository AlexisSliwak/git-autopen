const assert = require('node:assert/strict')

// Called while Go to is open on the timeline fixture. Leave the graph untouched.
async function exerciseFinder({
  win,
  js,
  expect,
  click,
  fill,
  waitFor,
  clipboardText,
  shot,
}) {
  const mod =
    process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true }
  const key = (selector, key, modifiers = {}) =>
    js(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)})
    input.focus()
    input.dispatchEvent(new KeyboardEvent('keydown',
      ${JSON.stringify({ key, ...modifiers, bubbles: true, cancelable: true })}))
  })()`)
  const idle = () =>
    expect(
      'document.querySelector("#finder").getAttribute("aria-busy") === "false"',
    )
  const value = (selector) =>
    js(`document.querySelector(${JSON.stringify(selector)}).value`)
  const copy = async (selector, expected) => {
    await click(selector)
    await idle()
    await waitFor(() => clipboardText() === expected)
  }
  const fits = () =>
    expect(`['#finder','.finder-head','.finder-kinds','.finder-footer',
    '.finder-path','.blob-head','.blob-tools'].every(s => {
      const el = document.querySelector(s)
      return !el || el.scrollWidth <= el.clientWidth + 1
    })`)
  const size = win.getSize()
  const original = await js(
    'document.querySelector(".commit-row.focused").dataset.oid',
  )
  const path = 'docs/nested/lines.txt'
  const openLocation = async (location) => {
    await fill('#jumpQuery', location)
    await key('#jumpQuery', 'Enter')
    await idle()
  }
  // If an unresolved ID fails after the query changes, don't report a
  // problem with the new results.
  await fill('#jumpQuery', 'f'.repeat(40))
  await js(`(() => {
    const input = document.querySelector('#jumpQuery')
    input.dispatchEvent(new KeyboardEvent('keydown', { key:'Enter', bubbles:true, cancelable:true }))
    input.value = 'playhead'
    input.dispatchEvent(new Event('input', { bubbles:true }))
  })()`)
  await idle()
  assert.equal(
    await js('document.querySelector("#finderError").textContent'),
    '',
  )
  await fill('#jumpQuery', 'NaDia playhead')
  assert.equal(
    await js('document.querySelector("#jump-0 bdi").textContent'),
    'Make the playhead keyboard accessible',
  )
  assert.equal(
    await js('document.querySelector("#jump-0 em").textContent'),
    'Nadia Iqbal',
  )
  assert.match(
    await js('document.querySelector("#finderStatus").textContent'),
    /Nadia Iqbal, [0-9a-f]{8}$/,
  )
  const category = (name) => '#finder [data-finder-kind="' + name + '"]'
  const count = (name) =>
    js(
      `document.querySelector(${JSON.stringify(category(name))}).querySelector('span').textContent`,
    )
  assert.equal(await count('commit'), '1')
  assert.equal(await count('ref'), '0')
  await click(category('ref'))
  assert.equal(
    await js('document.querySelectorAll("#finder [data-pick]").length'),
    0,
  )
  assert.equal(await js('document.activeElement.id'), 'jumpQuery')
  await click('#showAllResults')
  assert.equal(await value('#jumpQuery'), 'NaDia playhead')
  assert.equal(
    await js('document.querySelector("#jump-0 small").textContent'),
    'commit',
  )
  await click(category('ref'))
  await fill('#jumpQuery', 'origin/main')
  assert.equal(await count('ref'), '1')
  assert.equal(await count('file'), '1')
  assert.equal(
    await js('document.querySelector("#jump-0 small").textContent'),
    'remote',
  )
  await fill('#jumpQuery', original.slice(0, 8))
  assert.notEqual(
    await js('document.querySelector("#jump-0 small")?.textContent'),
    'ID',
  )
  await key(category('ref'), 'ArrowLeft')
  assert.equal(await js('document.activeElement.dataset.finderKind'), 'commit')
  assert.equal(
    await js('document.querySelector("#jump-0 small").textContent'),
    'ID',
  )
  await click(category(''))
  await js(
    'document.querySelector("#jumpQuery").setSelectionRange(2, 5, "backward")',
  )
  await key('#jumpQuery', 'Tab', { ctrlKey: true })
  await expect(
    'document.querySelector("#finder [data-mode=actions]").ariaPressed === "true"',
  )
  await key('#jumpQuery', 'Tab', { ctrlKey: true, shiftKey: true })
  assert.deepEqual(
    await js(
      '[document.activeElement.id,document.activeElement.selectionStart,document.activeElement.selectionEnd,document.activeElement.selectionDirection]',
    ),
    ['jumpQuery', 2, 5, 'backward'],
  )
  await key('#jumpQuery', 'Escape')
  assert.equal(await value('#jumpQuery'), '')
  await click(category('file'))
  await expect('!!document.querySelector("#browseSnapshot")')
  assert.equal(await count('file'), '0')
  await fill('#jumpQuery', 'Makefile')
  assert.equal(
    await js('document.querySelector("#jump-0 small").textContent'),
    'Files',
  )
  await click('#jumpClear')
  await click(category(''))

  win.setSize(820, 640)
  await expect('innerWidth < 850')
  await fits()
  await shot('finder-go-to-small')
  // Go to can resolve a location before Files has ever read a directory.
  // An edit during the first read must win, even if Git replies immediately.
  await fill('#jumpQuery', path + ':402')
  assert.equal(
    await js('document.querySelector("#jump-0 small").textContent'),
    'Files',
  )
  await js(`(() => {
    const input = document.querySelector('#jumpQuery')
    input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',bubbles:true,cancelable:true}))
    input.value = '<img src=x>:4'
    input.dispatchEvent(new Event('input', {bubbles:true}))
    input.setSelectionRange(2, 5, 'backward')
  })()`)
  await idle()
  assert.deepEqual(
    await js(`[document.activeElement.id,document.activeElement.selectionStart,
      document.activeElement.selectionEnd,document.querySelector('#jump-0 bdi').textContent,
      !!document.querySelector('#jump-0 img'),document.querySelector('#finderError').textContent]`),
    ['jumpQuery', 2, 5, '<img src=x>:4', false, ''],
  )
  await openLocation(path + ':402')
  assert.equal(await value('#blobLine'), '402')
  assert.ok(
    await js(`document.querySelector('[data-mode=tree]').ariaPressed === 'true' &&
    document.activeElement.matches('.blob-view') && document.activeElement.scrollTop > 0`),
  )
  const source = await js(
    'document.querySelector(".blob-view pre:last-child").textContent',
  )
  const excerpt = (first, last) =>
    source
      .split('\n')
      .slice(first - 1, last)
      .join('\n') + '\n'
  await copy('#copyLocation', path + ':402')
  await key('.blob-view', 'ArrowDown', { shiftKey: true })
  assert.equal(await value('#blobLine'), '402-403')
  await copy('#copyLocation', path + ':402-403')
  const location = clipboardText()
  await copy('#copyLines', excerpt(402, 403))
  await key('.blob-view', 'ArrowDown', { shiftKey: true })
  await key('.blob-view', 'c', mod)
  await idle()
  assert.equal(clipboardText(), excerpt(402, 404))
  // Native text selection keeps its exact characters and normal copy command.
  assert.ok(
    await js(`(() => {
    const view = document.querySelector('.blob-view')
    const text = view.lastElementChild.firstChild
    const selection = document.getSelection()
    selection.setBaseAndExtent(text, 3, text, 8)
    const nativeCopy = view.dispatchEvent(new KeyboardEvent('keydown',
      ${JSON.stringify({ key: 'c', ...mod, bubbles: true, cancelable: true })}))
    const retained = selection.toString() === text.data.slice(3, 8)
    selection.removeAllRanges()
    return nativeCopy && retained
  })()`),
  )
  await click('#blameFile')
  await idle()
  assert.equal(await value('#blobLine'), '402-404')
  await key('.blob-view', 'p', mod)
  assert.equal(await value('#jumpQuery'), path + ':402')
  await openLocation(path + ':806')
  assert.equal(await value('#jumpQuery'), path + ':806')
  assert.match(
    await js('document.querySelector("#finderError").textContent'),
    /1 to 805/,
  )
  await click('#finder [data-mode=tree]')
  assert.equal(await value('#blobLine'), '402-404')
  assert.equal(
    await js(
      `document.querySelector('.line-authors [tabindex="0"]').dataset.line`,
    ),
    '404',
  )
  await key('.blob-view', 'p', mod)
  await click(category('file'))
  await fill('#jumpQuery', 'lines.txt')
  assert.deepEqual(
    await js(
      '[document.querySelector("#jump-0 bdi").textContent, document.querySelector("#jump-0 em").textContent]',
    ),
    [path, 'Recent file · lines 402–404'],
  )
  await copy('#jump-0 [data-copy-result]', path + ':402-404')
  await key('#jumpQuery', 'Enter')
  await idle()
  assert.equal(await value('#blobLine'), '402-404')
  await expect('document.querySelector("#blameFile").ariaPressed === "true"')
  await key('.blob-view', 'p', mod)
  await click(category(''))
  await openLocation(location)
  assert.equal(await value('#blobLine'), '402-403')
  await copy('#copyLines', excerpt(402, 403))
  await fits()
  await shot('finder-range-small')
  // A range shorter than the viewport should be visible in its entirety.
  await fill('#blobLine', '397-407')
  await key('#blobLine', 'Enter')
  const bounds = await js(`(() => {
    const view = document.querySelector('.blob-view')
    const text = view.lastElementChild
    const height = parseFloat(getComputedStyle(text).lineHeight)
    const top = text.getBoundingClientRect().top - view.getBoundingClientRect().top
    return { first: top + 396 * height, last: top + 407 * height, height: view.clientHeight }
  })()`)
  assert.ok(
    bounds.first >= 0 && bounds.last <= bounds.height + 1,
    JSON.stringify(bounds),
  )
  await key('.blob-view', 'p', mod)
  await openLocation('timeline.ts')
  assert.equal(await value('#blobLine'), '1')
  await key('.blob-view', 'p', mod)
  await click(category('file'))
  await click('#jumpClear')
  assert.equal(await count('file'), '2')
  await fits()
  await shot('finder-recent-files-small')
  await fill('#jumpQuery', 'lines.txt')
  await js(`(() => {
    const input = document.querySelector('#jumpQuery')
    document.querySelector('#jump-0 [data-pick]').click()
    for (const term of ['other', 'lines.txt']) {
      input.value = term
      input.dispatchEvent(new Event('input', { bubbles:true }))
    }
    input.setSelectionRange(1, 4)
  })()`)
  await idle()
  assert.deepEqual(
    await js(
      '[document.activeElement.id, document.activeElement.value, document.activeElement.selectionStart, document.activeElement.selectionEnd]',
    ),
    ['jumpQuery', 'lines.txt', 1, 4],
  )
  await key('#jumpQuery', 'Enter')
  await idle()
  assert.equal(await value('#blobLine'), '397-407')
  await copy('#copyPath', path)
  await key('.blob-view', 'p', mod)
  await openLocation('docs/nested/')
  assert.equal(
    await js('document.querySelector("#jump-0 bdi").textContent'),
    'lines.txt',
  )
  await copy('#copyPath', 'docs/nested')
  await click('#finderClose')
  await expect('!document.querySelector("#finder").childElementCount')
  // A whole-file request from Changes is literal, even when its last
  // component would be a valid location if typed into Go to.
  await js(`historyFinder.open('tree', {
    data: {}, row: { id: '${original}' },
    location: { id: '${original}', path: 'timeline.ts:2' }
  })`)
  await idle()
  assert.match(
    await js('document.querySelector("#finderError").textContent'),
    /Path not found/,
  )
  assert.equal(await js('!!document.querySelector(".blob-view")'), false)
  await click('#finderClose')
  await expect('!document.querySelector("#finder").childElementCount')
  await click('[data-h=finder]')
  await expect('document.activeElement.id === "jumpQuery"')
  assert.equal(await count('file'), '0')
  await click('#finder [data-mode=actions]')
  await expect(
    'document.activeElement.id === "jumpQuery" && !!document.querySelector("#finder [data-pick]")',
  )
  await click(category('Settings'))
  await fill('#jumpQuery', 'keyboard')
  assert.ok(Number(await count('Settings')) > 0)
  assert.ok(
    await js(
      '[...document.querySelectorAll("#finder .jump-item small")].every(el => el.textContent === "Settings")',
    ),
  )
  await key('#jumpQuery', 'p', mod)
  await expect(
    'document.querySelector("#finder [data-mode=jump]").ariaPressed === "true"',
  )
  await key('#jumpQuery', 'k', mod)
  assert.equal(await value('#jumpQuery'), 'keyboard')
  assert.equal(
    await js(
      'document.querySelector(".finder-kinds [aria-pressed=true]").dataset.finderKind',
    ),
    'Settings',
  )
  await fits()
  await shot('finder-actions-small')
  await click('#finder [data-mode=refs]')
  await click('[data-ref-kind=remote]')
  await fill('#jumpQuery', 'Main ORIGIN')
  assert.equal(
    await js('document.querySelectorAll("#finder [data-pick]").length'),
    1,
  )
  assert.ok(
    await js(`(() => {
    const input = document.querySelector('#jumpQuery')
    input.select()
    const nativeCopy = input.dispatchEvent(new KeyboardEvent('keydown',
      ${JSON.stringify({ key: 'c', ...mod, bubbles: true, cancelable: true })}))
    input.setSelectionRange(0, 0)
    return nativeCopy
  })()`),
  )
  await key('#jumpQuery', 'c', mod)
  await idle()
  await waitFor(() => clipboardText() === 'refs/remotes/origin/main')
  await copy('#jump-0 [data-copy-result]', 'refs/remotes/origin/main')
  await click('#jumpClear')
  await click('[data-ref-kind=branch]')
  await expect('!!document.querySelector("#finder .finder-head-ref")')
  await fits()
  await shot('finder-refs-small')

  // Start typing before even a fast object read can reply. Both the text
  // and the selection must survive the replacement of the result list.
  await js(`(() => {
    document.querySelector('#finder [data-mode=tree]').click()
    const input = document.querySelector('#jumpQuery')
    input.value = 'DoCs'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.setSelectionRange(1, 3)
  })()`)
  await idle()
  assert.deepEqual(
    await js(
      '[document.activeElement.id, document.activeElement.value, document.activeElement.selectionStart, document.activeElement.selectionEnd]',
    ),
    ['jumpQuery', 'DoCs', 1, 3],
  )
  assert.equal(
    await js('document.querySelector("#jump-0 bdi").textContent'),
    'docs',
  )
  await key('#jumpQuery', 'Enter')
  await idle()
  assert.equal(
    await js('document.querySelector("#jump-0 bdi").textContent'),
    'nested',
  )
  await key('#jumpQuery', 'ArrowLeft', { altKey: true })
  assert.equal(await value('#jumpQuery'), 'DoCs')
  await fill('#jumpQuery', 'docs/../lines.txt')
  await key('#jumpQuery', 'Enter')
  await idle()
  assert.equal(await value('#jumpQuery'), 'docs/../lines.txt')
  assert.match(
    await js('document.querySelector("#finderError").textContent'),
    /snapshot root/,
  )
  // A delayed reply must not take us away from a new search.
  await fill('#jumpQuery', path)
  await js(`(() => {
    const input = document.querySelector('#jumpQuery')
    input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',bubbles:true,cancelable:true}))
    input.value = 'timeline'
    input.dispatchEvent(new Event('input', {bubbles:true}))
  })()`)
  await idle()
  assert.equal(await value('#jumpQuery'), 'timeline')
  assert.equal(
    await js('document.querySelectorAll("#finder [data-pick]").length'),
    2,
  )
  await openLocation('timeline.ts:2')
  assert.equal(await value('#blobLine'), '2')
  await copy('#copyLocation', 'timeline.ts:2')
  // The same two commits alternate across four blocks. Navigate by block
  // without leaving Files, changing the source or loading another page.
  await click('#blameFile')
  await idle()
  const block = () => js('document.querySelector("#originBlock").textContent')
  assert.equal(await block(), 'Block 2 / 4')
  const origin = () =>
    js('document.querySelector("#copyOrigin code").textContent')
  const first = await origin()
  const activeOrigin = '.line-authors [tabindex="0"]'
  await key(activeOrigin, ']')
  assert.equal(await value('#blobLine'), '3')
  assert.equal(await block(), 'Block 3 / 4')
  assert.notEqual(await origin(), first)
  assert.equal(await js('document.activeElement.dataset.line'), '3')
  await click('[data-block-step="1"]')
  assert.equal(await block(), 'Block 4 / 4')
  assert.equal(await origin(), first)
  await fits()
  await shot('finder-origin-blocks-small')
  await key('.blob-view', ']')
  assert.equal(await block(), 'Block 1 / 4')
  assert.equal(await value('#blobLine'), '1')
  await key('.blob-view', '[')
  assert.equal(await block(), 'Block 4 / 4')
  await click('[data-block-step="-1"]')
  assert.equal(await value('#blobLine'), '3')
  await key('#blobFind', ']')
  assert.equal(await value('#blobLine'), '3')
  // Find matching origins without dropping intervening lines or leaving the
  // snapshot. The full commit ID distinguishes names shared by multiple rows.
  await key('.blob-view', 'f', { ...mod, shiftKey: true })
  assert.equal(await js('document.activeElement.id'), 'originFind')
  const originMatches = () =>
    js('document.querySelector("#originMatches").textContent')
  await fill('#originFind', 'initialize workspace')
  assert.equal(await originMatches(), '2 blocks · 5 lines')
  assert.equal(await value('#blobLine'), '2')
  await key('#originFind', 'Enter')
  assert.equal(await value('#blobLine'), '7')
  await key('#originFind', 'Enter', { shiftKey: true })
  assert.equal(await value('#blobLine'), '2')
  await click('#originCurrent')
  assert.equal(
    await value('#originFind'),
    await js(
      `document.querySelector('.line-authors [data-line="2"]').dataset.origin`,
    ),
  )
  await click('[data-origin-step="-1"]')
  assert.equal(await value('#blobLine'), '7')
  await click('[data-origin-step="1"]')
  assert.equal(await value('#blobLine'), '2')
  await fill('#originFind', 'Snap TIMELINE')
  assert.equal(await value('#blobLine'), '1')
  assert.deepEqual(
    await js(
      '[...document.querySelectorAll(".line-authors .origin-match")].map(el => el.dataset.line)',
    ),
    ['1', '3', '4', '5', '6'],
  )
  assert.equal(
    await js('document.querySelectorAll(".line-authors button").length'),
    10,
  )
  await fits()
  await shot('finder-origin-search-small')
  await key('#originFind', 'Tab', { ctrlKey: true })
  await key('#jumpQuery', 'Tab', { ctrlKey: true, shiftKey: true })
  assert.equal(await js('document.activeElement.id'), 'originFind')
  assert.equal(await value('#originFind'), 'Snap TIMELINE')
  assert.equal(await originMatches(), '2 blocks · 5 lines')
  await fill('#originFind', '<img src=x> .*')
  assert.equal(await originMatches(), 'No matches on this page')
  assert.equal(await value('#blobLine'), '1')
  assert.equal(
    await js('!!document.querySelector("#finder img, .origin-match")'),
    false,
  )
  await key('#originFind', 'Escape')
  assert.equal(await value('#originFind'), '')
  await key('#originFind', 'Escape')
  assert.equal(await js('document.activeElement.id'), 'findOrigins')
  await expect('document.querySelector("#originTools").hidden')
  await click('#folderUp')
  assert.equal(await value('#jumpQuery'), '')
  assert.equal(
    await js('document.querySelector(".jump-item.chosen bdi").textContent'),
    'timeline.ts',
  )
  await openLocation(path + ':4-3')
  assert.match(
    await js('document.querySelector("#finderError").textContent'),
    /1 to 805/,
  )
  assert.equal(await value('#jumpQuery'), path + ':4-3')
  await fill('#jumpQuery', path)
  await key('#jumpQuery', 'Enter')
  await idle()
  await expect('!!document.querySelector(".blob-view")')
  await fits()
  await copy('#copyPath', path)
  assert.equal(
    await js('document.querySelector(".blob-view pre:last-child").textContent'),
    source,
  )
  assert.equal(
    source.replaceAll('\r\n', '\n'),
    Array.from({ length: 805 }, (_, i) => 'Line ' + (i + 1) + '\n').join(''),
  )
  await copy('#copyBlob', source)
  await click('#copyObject')
  await idle()
  assert.match(clipboardText(), /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
  assert.equal(
    clipboardText().slice(0, 8),
    await js('document.querySelector("#copyObject code").textContent'),
  )

  // The gutter is one inert text node even when a very large file is open.
  await js(`(() => {
    const gutter = document.querySelector('.blob-view pre:first-child')
    const y = gutter.getBoundingClientRect().top + parseFloat(getComputedStyle(gutter).lineHeight) * 3.5
    gutter.dispatchEvent(new MouseEvent('click', { detail:1, clientY:y, bubbles:true }))
  })()`)
  assert.equal(await value('#blobLine'), '4')
  await js(`(() => {
    const gutter = document.querySelector('.blob-view pre:first-child')
    const y = gutter.getBoundingClientRect().top + parseFloat(getComputedStyle(gutter).lineHeight) * 1.5
    gutter.dispatchEvent(new MouseEvent('click', { detail:1, shiftKey:true, clientY:y, bubbles:true }))
  })()`)
  assert.equal(await value('#blobLine'), '2-4')
  await copy('#copyLines', excerpt(2, 4))
  await copy('#copyLocation', path + ':2-4')
  await key('.blob-view', 'ArrowDown', { shiftKey: true })
  assert.equal(await value('#blobLine'), '3-4')
  await key('.blob-view', 'ArrowDown')
  assert.equal(await value('#blobLine'), '4')
  await key('.blob-view', 'ArrowDown')
  assert.equal(await value('#blobLine'), '5')
  await copy('#copyLocation', path + ':5')
  await key('.blob-view', 'PageDown')
  assert.ok(Number(await value('#blobLine')) > 5)
  const scroll = await js(`(() => {
    const view = document.querySelector('.blob-view')
    view.scrollTop = 200 * parseFloat(getComputedStyle(view.lastElementChild).lineHeight)
    return view.scrollTop
  })()`)
  await key('.blob-view', 'ArrowDown')
  assert.ok(Number(await value('#blobLine')) > 200)
  assert.equal(
    await js('document.querySelector(".blob-view").scrollTop'),
    scroll,
  )
  await key('.blob-view', 'Home')
  assert.equal(await value('#blobLine'), '1')
  await js(`(() => {
    const node = document.querySelector('.blob-view pre:last-child').firstChild
    document.getSelection().setBaseAndExtent(node, 4, node, 0)
  })()`)
  await key('.blob-view', 'f', mod)
  assert.equal(await js('document.activeElement.id'), 'blobFind')
  assert.equal(await value('#blobFind'), 'Line')
  assert.deepEqual(
    await js(
      '[document.activeElement.selectionStart, document.activeElement.selectionEnd]',
    ),
    [0, 4],
  )
  await fill('#blobFind', '.*')
  assert.equal(
    await js('document.querySelector("#blobMatches").textContent'),
    'No matches',
  )
  await fill('#blobFind', 'lINe 40')
  assert.equal(await value('#blobLine'), '40')
  const matchCase = '[data-find-option=matchCase]'
  const wholeWord = '[data-find-option=wholeWord]'
  const matches = () => js('document.querySelector("#blobMatches").textContent')
  await click(matchCase)
  assert.equal(await matches(), 'No matches')
  await fill('#blobFind', 'Line 40')
  assert.equal(await matches(), '1 of 11')
  await click(wholeWord)
  assert.equal(await matches(), '1 of 1')
  await key('.blob-view', 'F3')
  assert.equal(await value('#blobLine'), '40')
  await click(wholeWord)
  await key('.blob-view', 'F3')
  assert.equal(await value('#blobLine'), '400')
  await key('.blob-view', 'F3', { shiftKey: true })
  assert.equal(await value('#blobLine'), '40')
  await click(matchCase)
  await fill('#blobFind', 'lINe 40')
  await key('#blobFind', 'Enter')
  assert.equal(await value('#blobLine'), '400')
  await key('#blobFind', 'Enter', { shiftKey: true })
  assert.equal(await value('#blobLine'), '40')
  assert.equal(
    await js('document.querySelector("#blobMatches").textContent'),
    '1 of 11',
  )
  assert.equal(await js('document.activeElement.id'), 'blobFind')
  await click('#blobPrevious')
  assert.equal(await value('#blobLine'), '409')
  assert.ok(await js('document.querySelector(".blob-view").scrollTop > 0'))
  await shot('finder-preview-small')
  await key('#blobFind', 'g', mod)
  assert.equal(await js('document.activeElement.id'), 'blobLine')
  const goLine = async (line) => {
    await fill('#blobLine', String(line))
    await key('#blobLine', 'Enter')
    await idle()
  }
  await goLine(806)
  assert.equal(
    await js(
      'document.querySelector("#blobLine").getAttribute("aria-invalid")',
    ),
    'true',
  )
  await goLine(405)
  await click('#blameFile')
  await idle()
  assert.equal(await js('document.querySelector("#originBlock")'), null)
  assert.equal(
    await js('document.querySelectorAll(".line-authors button").length'),
    400,
  )
  assert.equal(
    await js('document.querySelector("#blobMatches").textContent'),
    '7 of 11',
  )
  await key('.line-authors [tabindex="0"]', 'ArrowUp')
  assert.equal(await js('document.activeElement.dataset.line'), '404')
  await copy(
    '#copyOrigin',
    await js('document.querySelector("[data-line=\\"404\\"]").dataset.origin'),
  )
  assert.match(
    await js('document.querySelector("#finder .origin-summary").textContent'),
    /Initialize the desktop workspace/,
  )
  await copy('#copyLocation', path + ':404')
  // Select across a Blame page boundary. Only the active page needs
  // attribution. Copy uses source text from both pages, never the gutter.
  await goLine('399-401')
  assert.equal(await value('#blobLine'), '399-401')
  assert.equal(
    await js('document.querySelector(".line-authors button").dataset.line'),
    '401',
  )
  await copy('#copyLines', excerpt(399, 401))
  // An edited line range supersedes a pending read without changing the
  // last selection or stealing focus from the field.
  await js(`(() => {
    const input = document.querySelector('#blobLine')
    input.focus()
    input.value = '20-21'
    input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true}))
    input.value = '399-402'
    input.dispatchEvent(new Event('input', {bubbles:true}))
  })()`)
  await idle()
  assert.deepEqual(
    await js(`[document.activeElement.id, document.activeElement.value,
    document.querySelector('.line-authors [tabindex="0"]').dataset.line, document.querySelector('#finderError').textContent]`),
    ['blobLine', '399-402', '401', ''],
  )
  await key('#blobLine', 'Enter')
  assert.equal(await value('#blobLine'), '399-402')
  await js(`document.querySelector('.line-authors [data-line="401"]').dispatchEvent(
    new MouseEvent('click', { detail:1, shiftKey:true, bubbles:true }))`)
  assert.equal(await value('#blobLine'), '399-401')
  await key('.line-authors [tabindex="0"]', 'ArrowUp', { shiftKey: true })
  await idle()
  assert.equal(await value('#blobLine'), '399-400')
  assert.equal(await js('document.activeElement.dataset.line'), '400')
  await copy('#copyLocation', path + ':399-400')
  await goLine(404)
  await fill('#blobFind', 'Line 805')
  assert.equal(await value('#blobLine'), '404')
  assert.equal(
    await js('document.querySelector("#blobMatches").textContent'),
    '1 match · Enter',
  )
  assert.ok(await js('document.querySelector("#blobNext").offsetWidth > 0'))
  await fits()
  // Typing never leaves this blame page. Editing the query while an explicit
  // cross-page read is pending must also keep the new query and its hit.
  await js(`(() => {
    const input = document.querySelector('#blobFind')
    input.focus()
    input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true}))
    input.value = 'Line 404'
    input.dispatchEvent(new Event('input', {bubbles:true}))
  })()`)
  await idle()
  assert.equal(await value('#blobLine'), '404')
  assert.equal(await value('#blobFind'), 'Line 404')
  assert.equal(
    await js('document.querySelector("#finderError").textContent'),
    '',
  )
  await fill('#blobFind', 'Line 805')
  await key('#blobFind', 'Enter')
  await idle()
  assert.equal(await value('#blobLine'), '805')
  assert.equal(await js('document.activeElement.id'), 'blobFind')
  assert.equal(
    await js('document.querySelectorAll(".line-authors button").length'),
    5,
  )
  await fill('#blobFind', 'lINe 40')
  await key('#blobFind', 'Enter', { shiftKey: true })
  await idle()
  assert.equal(await value('#blobLine'), '409')
  await key('#blobFind', 'Enter')
  await idle()
  assert.equal(await value('#blobLine'), '40')
  const top = await js(`(() => {
    document.querySelector('#blobFind').setSelectionRange(1, 4, 'backward')
    const view = document.querySelector('.blob-view')
    view.scrollTop += 21
    return view.scrollTop
  })()`)
  assert.ok(top > 0)
  await key('#blobFind', 'Tab', { ctrlKey: true })
  await expect(
    'document.activeElement.id === "jumpQuery" && !document.querySelector(".blob-view")',
  )
  await key('#jumpQuery', 'Tab', { ctrlKey: true, shiftKey: true })
  assert.deepEqual(
    await js(
      `[document.activeElement.id,document.activeElement.value,document.activeElement.selectionStart,document.activeElement.selectionEnd,document.activeElement.selectionDirection,document.querySelector('.blob-view').scrollTop,document.querySelector('.line-authors [tabindex="0"]').dataset.line,CSS.highlights.has('finder-match')]`,
    ),
    ['blobFind', 'lINe 40', 1, 4, 'backward', top, '40', true],
  )
  assert.equal(
    await js('document.querySelector("#finderStatus").textContent'),
    'lines.txt, line 40',
  )
  await goLine(400)
  assert.equal(
    await js('document.querySelectorAll(".line-authors button").length'),
    400,
  )
  assert.equal(await js('document.activeElement.id'), 'blobLine')
  assert.equal(
    await js(
      'document.querySelector(".line-authors [tabindex=\\"0\\"]").dataset.line',
    ),
    '400',
  )
  await fits()
  await shot('finder-blame-small')
  await key('.line-authors [tabindex="0"]', 'Home', mod)
  assert.equal(await js('document.activeElement.dataset.line'), '1')
  await key('.line-authors [tabindex="0"]', 'End')
  assert.equal(await js('document.activeElement.dataset.line'), '400')
  await key('.line-authors [tabindex="0"]', 'ArrowDown')
  await idle()
  assert.equal(await js('document.activeElement.dataset.line'), '401')
  await key('.line-authors [tabindex="0"]', 'ArrowUp')
  await idle()
  assert.equal(await js('document.activeElement.dataset.line'), '400')
  const pageFrom = async (start) => {
    const selector = '#finder [data-start="' + start + '"]'
    await js('document.querySelector(' + JSON.stringify(selector) + ').focus()')
    await click(selector)
    await idle()
    assert.equal(await value('#blobLine'), String(start))
    return js('document.activeElement.dataset.start')
  }
  await click('#findOrigins')
  await click('#originCurrent')
  assert.equal(await originMatches(), '1 block · 400 lines')
  const originQuery = await value('#originFind')
  // Typing a new origin query wins over a pending read of another page.
  await js(`(() => {
    const input = document.querySelector('#originFind')
    document.querySelector('#finder [data-start="401"]').click()
    input.value = 'workspace'
    input.dispatchEvent(new Event('input', { bubbles:true }))
  })()`)
  await idle()
  assert.equal(await value('#originFind'), 'workspace')
  assert.equal(await value('#blobLine'), '400')
  assert.equal(await js('document.activeElement.id'), 'originFind')
  await fill('#originFind', originQuery)
  assert.equal(await pageFrom(401), '801')
  assert.equal(await pageFrom(801), '401')
  assert.equal(await originMatches(), '1 block · 5 lines')
  assert.equal(await value('#originFind'), originQuery)
  assert.equal(
    await js('document.querySelectorAll(".line-authors button").length'),
    5,
  )
  assert.equal(await pageFrom(401), '1')
  await click('#originClose')
  assert.equal(await js('!!document.querySelector(".origin-match")'), false)
  await click('#blameFile')
  await idle()
  assert.equal(await value('#blobFind'), 'lINe 40')
  assert.equal(await value('#blobLine'), '401')
  assert.equal(
    await js('document.querySelector(".blob-view pre:last-child").textContent'),
    source,
  )

  await click('#folderUp')
  assert.equal(
    await js('document.querySelector(".jump-item.chosen bdi").textContent'),
    'lines.txt',
  )
  await copy('#copyPath', 'docs/nested')
  await click('#finder [data-level="0"]')
  await fill('#jumpQuery', 'timeline')
  await key('#jumpQuery', 'ArrowDown')
  const name = await js(
    'document.querySelector(".jump-item.chosen bdi").textContent',
  )
  await key('#jumpQuery', 'Enter')
  await idle()
  await expect('!!document.querySelector(".blob-view")')
  await js(`(() => {
    const input = document.querySelector('#blobFind')
    input.focus()
    input.dispatchEvent(new KeyboardEvent('keydown', { key:'ArrowUp',altKey:true,bubbles:true,cancelable:true }))
    input.value = 'values'
    input.dispatchEvent(new Event('input', { bubbles:true }))
  })()`)
  await idle()
  assert.equal(await value('#blobFind'), 'values')
  assert.equal(
    await js(
      'document.querySelector(".path-crumbs > :last-child").textContent',
    ),
    name,
  )
  await fill('#blobFind', 'ticks')
  await click(matchCase)
  await click(wholeWord)
  await js('document.querySelector("#blobFind").setSelectionRange(1, 3)')
  await key('#blobFind', 'ArrowUp', { altKey: true })
  await idle()
  const sibling = await js(
    'document.querySelector(".path-crumbs > :last-child").textContent',
  )
  assert.notEqual(sibling, name)
  assert.equal(await js('document.activeElement.id'), 'blobFind')
  assert.equal(await value('#blobFind'), 'ticks')
  assert.equal(
    await js(
      'document.querySelectorAll(".blob-option[aria-pressed=true]").length',
    ),
    2,
  )
  assert.deepEqual(
    await js(
      '[document.activeElement.selectionStart, document.activeElement.selectionEnd]',
    ),
    [1, 3],
  )
  assert.ok(
    await js('document.querySelector("[data-file-step=previous]").disabled'),
  )
  await copy('#copyPath', sibling)
  await js('document.querySelector("[data-file-step=next]").focus()')
  await click('[data-file-step=next]')
  await idle()
  assert.equal(await js('document.activeElement.dataset.fileStep'), 'previous')
  await copy('#copyPath', name)
  await fits()
  await js(
    'document.querySelector("#finder").dispatchEvent(new Event("cancel", { cancelable:true }))',
  )
  assert.equal(await value('#jumpQuery'), 'timeline')
  assert.equal(
    await js('document.querySelector(".jump-item.chosen bdi").textContent'),
    name,
  )
  await click('#finder [data-mode=jump]')
  assert.equal(await value('#jumpQuery'), '')
  assert.equal(
    await js('document.querySelector(".commit-row.focused").dataset.oid'),
    original,
  )
  win.setSize(...size)
  await expect(`innerWidth > ${size[0] - 80}`)
}

// The archive fixture has over two full pages of loaded commits.
async function exerciseFinderPages({ js, click, expect }) {
  const rows = () =>
    js('document.querySelectorAll("#finder [data-pick]").length')
  const selected = () =>
    js('document.querySelector("#finder .chosen [data-pick]").dataset.pick')
  const step = async (key) => {
    await js(`(() => {
      const target = document.querySelector('#finder .chosen [data-pick]')
      target.focus()
      target.dispatchEvent(new KeyboardEvent('keydown', { key:${JSON.stringify(key)}, bubbles:true, cancelable:true }))
    })()`)
    assert.equal(
      await js('document.activeElement.dataset.pick'),
      await selected(),
    )
    assert.ok((await rows()) <= 120)
  }
  await click('[data-h=finder]')
  await expect(
    'document.activeElement.id === "jumpQuery" && !!document.querySelector("#jumpMore")',
  )
  assert.equal(await rows(), 120)
  await click('#jumpMore')
  assert.equal(await selected(), '120')
  assert.equal(await rows(), 120)
  await step('ArrowUp')
  assert.equal(await selected(), '119')
  const scroll = await js('document.querySelector("#jumpResults").scrollTop')
  assert.ok(scroll > 0)
  await click('#finder [data-mode=actions]')
  await click('#finder [data-mode=jump]')
  assert.equal(await selected(), '119')
  assert.equal(
    await js('document.querySelector("#jumpResults").scrollTop'),
    scroll,
  )
  await step('ArrowDown')
  assert.equal(await selected(), '120')
  await step('End')
  assert.ok(Number(await selected()) >= 246)
  assert.ok(await js('document.querySelector("#jumpMore").disabled'))
  await step('Home')
  assert.equal(await selected(), '0')
  assert.ok(await js('document.querySelector("#jumpPrevious").disabled'))
  await click('#finderClose')
  await expect('!document.querySelector("#finder").open')
}

module.exports = { exerciseFinder, exerciseFinderPages }
