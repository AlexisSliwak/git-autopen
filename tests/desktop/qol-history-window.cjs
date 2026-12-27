const { strict: assert } = require('node:assert')

async function exerciseNavigation({ js, click, fill, expect, changed, shot }) {
  const press = (key, selector = '#graphViewport') =>
    js(`(() => {
      const el = document.querySelector('${selector}')
      el.focus()
      el.dispatchEvent(new KeyboardEvent('keydown', {key: '${key}', bubbles: true, cancelable: true}))
    })()`)
  const subject = (name) =>
    expect(`document.querySelector('#commitSubject').textContent === '${name}'`)
  const pick = (name) => click(`.relative-menu [title^="${name}"]`)
  await press('Home')
  // Browsing refs with the keyboard must not move the focused commit.
  await press('ArrowDown', '[data-group=Branches]')
  await expect(`document.activeElement.matches('.source[data-id=head]')`)
  await press('ArrowDown', '.source[data-id=head]')
  await expect(`document.activeElement.dataset.ref === 'refs/heads/contrast'`)
  const ref = '.source[data-ref="refs/heads/contrast"]'
  await press('ArrowRight', ref)
  await expect(`document.activeElement.matches('${ref} + [data-h=compareRef]')`)
  await press('ArrowLeft', ref + ' + [data-h=compareRef]')
  await expect(`document.activeElement.dataset.ref === 'refs/heads/contrast'`)
  await press('ArrowLeft', ref)
  await expect(`document.activeElement.dataset.group === 'Branches'`)
  await press('ArrowLeft', '[data-group=Branches]')
  await press('ArrowDown', '[data-group=Branches]')
  await expect(`document.activeElement.dataset.group === 'Remotes'`)
  await press('ArrowRight', '[data-group=Branches]')
  await press('Home', '[data-group=Branches]')
  await expect(`document.activeElement.matches('.sources-head [data-h=refs]')`)
  await press('End', '[data-group=Branches]')
  await expect(`document.activeElement.dataset.ref === 'refs/tags/v1.4.0'`)
  await subject('Snap timeline ticks to the beat grid')
  await press('ArrowRight')
  await expect(
    `document.querySelector('#toast').textContent === 'No children in the loaded history.'`,
  )
  await press('ArrowLeft')
  await subject('Preserve loop points on export')
  await press('ArrowLeft')
  await subject('Merge the waveform renderer')
  await press('ArrowLeft')
  await expect(`document.activeElement.matches('.relative-menu [data-row-action]') &&
    document.activeElement.textContent.includes('Keep the selection while zooming')`)
  await press('ArrowDown', '.relative-menu button')
  await expect(
    `document.activeElement.textContent.includes('Merge waveform color tokens')`,
  )
  await shot('history-parents')
  await press('Escape', '.relative-menu button')
  await expect(
    '!document.querySelector(".relative-menu") && document.activeElement.id === "graphViewport"',
  )
  await subject('Merge the waveform renderer')
  await click('[data-h=expand]')
  await click('[data-h=parents]')
  await expect(`document.querySelector('.relative-menu').offsetWidth > 0`)
  await pick('Merge waveform color tokens')
  await subject('Merge waveform color tokens')
  await expect('document.activeElement.id === "graphViewport"')
  await press('ArrowRight')
  await subject('Merge the waveform renderer')
  await fill('#historyQuery', 'Merge the waveform renderer')
  await press('ArrowLeft')
  await pick('Merge waveform color tokens')
  await expect(`document.querySelector('[data-h=matchOnly]') &&
    document.querySelector('#historyQuery').value === 'Merge the waveform renderer'`)
  await subject('Merge waveform color tokens')
  await press('Escape')
  await subject('Merge the waveform renderer')
  await fill('#historyQuery', 'Draw a waveform for each track')
  await press('ArrowRight')
  await expect(`document.querySelector('.relative-menu').getAttribute('aria-label').startsWith('Loaded children') &&
    document.querySelectorAll('.relative-menu [data-row-action]').length === 2`)
  await pick('Cache waveform peaks')
  await subject('Cache waveform peaks between frames')
  await press('Escape')
  await subject('Draw a waveform for each track')
  await fill('#historyQuery', '')

  // Range shortcuts include a selected commit hidden by the text filter.
  await press('Home')
  await press(' ')
  await click('[data-h=filters]')
  const day = async () => {
    await changed('#historyDates', 'focused')
    const value = await js(`document.querySelector('#historyFrom').value`)
    await changed('#historyDates', 'clear')
    return value
  }
  const through = await day()
  await press('End')
  await press('ArrowLeft')
  await expect(
    `document.querySelector('#toast').textContent === 'This commit has no parent.'`,
  )
  await press(' ')
  const from = await day()
  assert.ok(from && through && from < through)
  await fill('#historyQuery', 'Snap timeline ticks')
  await changed('#historyDates', 'selection')
  await expect(`document.querySelector('#historyFrom').value === '${from}' &&
    document.querySelector('#historyThrough').value === '${through}' &&
    document.querySelector('#graphCount').innerText.includes('2 selected · 1 hidden')`)
  await click('[data-h=clearFilters]')
  await click('[data-h=clear]')
  await press('Home')
}

// The archive fixture has loaded a second page, with its root on that page.
// Leave it loaded so the write and cancellation tests below still exercise it.
async function exercise({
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
}) {
  const mod =
    process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true }
  const key = (key, modifiers = {}, selector = '#graphViewport') =>
    js(`(() => {
      const target = document.querySelector(${JSON.stringify(selector)})
      target.focus()
      return target.dispatchEvent(new KeyboardEvent('keydown',
        ${JSON.stringify({ key, ...modifiers, bubbles: true, cancelable: true })}))
    })()`)
  const count = (value) =>
    expect(
      `document.querySelector('#graphCount').innerText.trim() === ${JSON.stringify(value)}`,
    )
  const checked = (value) =>
    expect(
      `document.querySelector('[data-h=toggleVisible]').getAttribute('aria-checked') === '${value}'`,
    )
  const focused = () =>
    js("document.querySelector('.commit-row.focused').dataset.oid")
  const scroll = () => js("document.querySelector('#graphViewport').scrollTop")
  const picked = () =>
    js(
      "Array.from(document.querySelectorAll('.commit-row[aria-selected=true]'), row => row.dataset.oid)",
    )

  await key('Home')
  const head = await focused()
  // All 247 commits share an author. Only the root has that committer.
  await click('[data-h=filterPerson][data-role=committer]')
  await count('246 commits')
  await expect(`document.activeElement.id === 'historyPerson' &&
    document.querySelector('#graphRole').innerText === 'Committer' &&
    document.querySelector('.row-author bdi').innerText === 'Other Contributor'`)
  await fill('#historyPerson', process.env.AUTOPEN_TEST_EMAIL.toUpperCase())
  await count('1 commit')
  await text('Start the archive')
  const found = await focused()
  await expect(
    'document.querySelector("#historyDates [value=selection]").disabled',
  )
  await changed('#historyDates', 'focused')
  await expect(`document.querySelector('#historyFrom').value &&
    document.querySelector('#historyFrom').value === document.querySelector('#historyThrough').value &&
    document.querySelector('#historyDates').value === ''`)
  await count('1 commit')
  await fill('#historyFrom', '2100-01-01')
  await fill('#historyThrough', '2100-01-01')
  await text('No matching commits')
  await expect(
    'document.querySelector("#historyDates [value=focused]").disabled',
  )
  await changed('#historyDates', 'clear')
  await count('1 commit')
  await expect(`!document.querySelector('#historyFrom').value &&
    !document.querySelector('#historyThrough').value &&
    document.querySelector('#historyPerson').value === ${JSON.stringify(process.env.AUTOPEN_TEST_EMAIL.toUpperCase())}`)
  assert.equal(await key('Enter', {}, '#historyPerson'), false)
  await expect('document.activeElement.id === "graphViewport"')
  await key(' ')
  await count('1 selected')
  await click(button('resetFilters'))
  assert.equal(await focused(), found)
  assert.ok((await scroll()) > 0, 'clearing filters must reveal the chosen row')
  await fill('#historyQuery', 'Archive revision 24')
  await count('1 selected · 1 hidden')
  await fill('#historyPerson', 'HISTORY MATCH')
  await changed('#historyDates', 'selection')
  await count('1 selected · 1 hidden')
  await expect(`document.querySelector('#historyFrom').value &&
    document.querySelector('#historyFrom').value === document.querySelector('#historyThrough').value`)
  await fill('#historyFrom', '2023-11-13')
  await fill('#historyThrough', '2023-11-16')
  await text('8 of 247 loaded')
  assert.equal(await key('ArrowDown', {}, '#historyQuery'), false)
  await expect(`document.activeElement.id === 'historyQuery' &&
    document.querySelector('.commit-row.focused').innerText.includes('Archive revision 245')`)
  assert.equal(await key('ArrowUp', {}, '#historyPerson'), false)
  await expect('document.activeElement.id === "historyPerson"')
  assert.equal(await focused(), head)
  await fill('#historyFrom', '2024-01-01')
  await text('Check date range')
  await expect(
    'document.querySelector("#historyThrough").getAttribute("aria-invalid") === "true"',
  )
  await count('1 selected · 1 hidden')
  await fill('#historyFrom', '2023-11-13')
  await text('8 of 247 loaded')
  await click(button('filters'))
  await expect(
    'document.querySelector("#historyFilters").hidden && !!document.querySelector("[data-h=filters][data-active]")',
  )
  await changed('#historyScope', 'all')
  await count('240+ commits')
  await click(button('back'))
  await text('8 of 247 loaded')
  await expect(`document.querySelector('#historyFrom').value === '2023-11-13' &&
    document.querySelector('#historyPerson').value === 'HISTORY MATCH'`)
  await count('1 selected · 1 hidden')
  await click(button('selection'))
  await expect('!document.querySelector("#historyFilters")')
  assert.equal(await focused(), found)
  await click(button('resumeGraph'))
  await text('8 of 247 loaded')
  const size = win.getSize()
  win.setSize(820, 640)
  await expect('innerWidth < 850')
  await expect(`[...document.querySelectorAll('.graph-tools, .filter-person, #historyMatches, .topbar')].every(el =>
    el.offsetWidth && el.scrollWidth <= el.clientWidth + 1)`)
  await shot('history-filters')
  win.setSize(...size)
  await click(button('resetFilters'))
  await click(button('filters'))
  await fill('#historyQuery', '')
  await click(button('clear'))
  await count('247 commits')
  await key('Home')
  await key('ArrowDown')
  const second = await focused()
  await key('End')
  await fill('#historyQuery', 'Archive revision 245')
  await key('Enter', {}, '#historyQuery')
  await fill('#historyQuery', '')
  await key('Enter', {}, '#historyQuery')
  assert.equal(await focused(), second)
  await key('ArrowDown', { shiftKey: true })
  assert.deepEqual(await picked(), [second, await focused()])
  await count('2 selected')
  await click(button('clear'))
  // A filter alone must not lose our place. Inspecting a result does change it.
  await key('End')
  await fill('#historyQuery', 'Archive revision 246')
  assert.equal(await focused(), head)
  await fill('#historyQuery', '')
  assert.equal(await focused(), found)
  await key(' ')
  await key('F10', { shiftKey: true })
  await expect('!!document.querySelector("[data-row-action=compareHead]")')
  await click('[data-row-action=head]')
  assert.equal(await focused(), head)
  await count('1 selected')
  await fill('#historyQuery', 'Start the archive')
  await key('D', { shiftKey: true })
  await text('Left is an ancestor')
  assert.ok(await js('!!document.activeElement.closest("#inspector")'))
  await js(
    'document.body.dispatchEvent(new KeyboardEvent("keydown", { key:"j", bubbles:true }))',
  )
  assert.ok(await js('!!document.querySelector(".compare-bar")'))
  assert.deepEqual(
    await js(
      'Array.from(document.querySelectorAll(".compare-bar code"), el => el.innerText)',
    ),
    [found.slice(0, 8), head.slice(0, 8)],
  )
  await click(button('expand'))
  await click(button('details'))
  await key('h')
  assert.equal(await focused(), head)
  assert.equal(await js('document.querySelector("#historyQuery").value'), '')
  await count('1 selected')
  await click(button('clear'))
  // When the Git search hit also appears on page one, H should move focus
  // from that hit to HEAD.
  await changed('#historySearchMode', 'grep')
  await fill('#historyQuery', 'Archive revision 245')
  await click('#commitSearch [type=submit]')
  await count('1 commit')
  const match = await focused()
  assert.notEqual(match, head)
  await key('h')
  await count('240+ commits')
  assert.equal(await focused(), head)
  await expect('document.activeElement.id === "graphViewport"')
  await click(button('back'))
  await count('1 commit')
  assert.equal(await focused(), match)
  await click(button('back'))
  await count('247 commits')
  // A result can be hundreds of rows from the start of the source.
  // A failed second page must leave both search and selection untouched.
  await changed('#historySearchMode', 'grep')
  await fill('#historyQuery', 'Start the archive')
  await click('#commitSearch [type=submit]')
  await count('1 commit')
  await key(' ')
  await count('1 selected')
  const { Workspace } = require('../../desktop/workspace.cjs')
  const request = Workspace.prototype.request
  Workspace.prototype.request = async function (name, ...args) {
    const fields = await request.call(this, name, ...args)
    if (name === 'graph' && args[4] === '240')
      fields[4] = '0'.repeat(fields[4].length)
    return fields
  }
  try {
    await click(button('revealResult'))
    await text('History changed while loading more commits')
    await count('1 selected')
    assert.equal(await focused(), found)
    await expect(
      `document.querySelector('#historyQuery').value === 'Start the archive'`,
    )
  } finally {
    Workspace.prototype.request = request
  }
  await key('F10', { shiftKey: true })
  await click('[data-row-action=revealResult]')
  await count('247 commits')
  assert.equal(await focused(), found)
  await expect(`document.activeElement.id === 'graphViewport' &&
    document.querySelector('#historyScope').value === 'head' &&
    document.querySelector('#historySearchMode').value === 'loaded' &&
    !document.querySelector('#historyQuery').value`)
  await click(button('back'))
  await count('1 selected')
  await expect(`document.querySelector('#historySearchMode').value === 'grep' &&
    document.querySelector('#historyQuery').value === 'Start the archive'`)
  await click(button('forward'))
  await count('247 commits')
  assert.equal(await focused(), found)
  await click(button('back'))
  await count('1 selected')
  await click(button('back'))
  await count('247 commits')
  await key('Home')
  await key('PageDown')
  assert.ok((await scroll()) > 0)
  assert.notEqual(await focused(), head)
  await key('PageUp')
  assert.equal(await focused(), head)
  await key(' ')
  await checked('mixed')
  for (const move of ['ArrowDown', 'ArrowDown', 'ArrowUp'])
    await key(move, { shiftKey: true })
  await count('2 selected')
  await key('z', mod)
  assert.deepEqual(await picked(), [head])
  await key('Z', { ...mod, shiftKey: true })
  await count('2 selected')
  await click(button('undoSelection'))
  await key('End')
  const root = await focused()
  await key(' ')
  await count('2 selected')
  const position = await scroll()
  await key('s')
  assert.deepEqual(await picked(), [head, root])
  await key('Escape')
  assert.equal(await scroll(), position)
  assert.equal(await focused(), root)

  await fill('#historyQuery', 'Start the archive')
  await count('2 selected · 1 hidden')
  await checked('true')
  assert.equal(await key('z', mod, '#historyQuery'), true)
  await click(button('toggleVisible'))
  await count('1 selected · 1 hidden')
  await checked('false')
  await click(button('toggleVisible'))
  await count('2 selected · 1 hidden')
  await click(button('selection'))
  assert.deepEqual(await picked(), [head, root])
  const originalSize = win.getSize()
  win.setSize(820, 640)
  await expect('innerWidth < 850')
  await expect(`['.graph-tools', '.graph-footer', '.commit-list', '.inspector'].every(selector => {
    const el = document.querySelector(selector)
    return el.offsetWidth && el.scrollWidth <= el.clientWidth + 1
  })`)
  await shot('history-selected')
  win.setSize(...originalSize)

  await fill('#historyQuery', 'No such selected subject')
  await text('No matching commits')
  await expect('document.querySelector("[data-h=toggleVisible]").disabled')
  await click(button('clearFilters'))
  assert.deepEqual(await picked(), [head, root])
  await key('Home')
  await key(' ')
  assert.equal(await focused(), root)
  assert.deepEqual(await picked(), [root])
  await key('z', mod)
  assert.deepEqual(await picked(), [head, root])
  await click(button('resumeGraph'))
  assert.equal(
    await js('document.querySelector("#historyQuery").value'),
    'Start the archive',
  )
  await count('2 selected · 1 hidden')
  await key('c', mod)
  await expect(
    'document.querySelector("#toast").textContent === "2 commit IDs copied."',
  )
  assert.equal(clipboardText(), head + '\n' + root)
  await changed('#selectionTools', 'summaries')
  await expect(
    'document.querySelector("#toast").textContent === "2 commit summaries copied."',
  )
  assert.equal(
    clipboardText(),
    head.slice(0, 8) +
      ' Archive revision 246\n' +
      root.slice(0, 8) +
      ' Start the archive',
  )

  // A pasted summary reselects the hidden endpoint, but only after the
  // entire list resolves. A bad line or Cancel must leave the selection alone.
  const summaries = clipboardText()
  await click(button('clear'))
  await key(' ')
  await count('1 selected')
  await changed('#selectionTools', 'paste')
  await expect('document.activeElement.id === "pasteIds"')
  await fill('#pasteIds', summaries)
  await text('1 new · 1 hidden by filters · 1 already selected')
  await fill('#pasteIds', summaries + '\n<em>bad ID</em>')
  await expect(`document.querySelector('#pasteSelection .primary').disabled &&
    document.querySelector('#pasteIds').getAttribute('aria-invalid') === 'true' &&
    document.querySelector('#pasteStatus').textContent.includes('Line 3') &&
    !document.querySelector('#pasteSelection li, #pasteSelection em')`)
  await click('#pasteSelection button:not(.primary)')
  await expect('!document.querySelector("#pasteSelection")')
  await count('1 selected')
  await key('k', mod)
  await fill('#jumpQuery', 'Paste commit IDs')
  await expect(
    'document.querySelector("#jump-0 [data-pick]")?.innerText.includes("Paste commit IDs")',
  )
  await key('Enter', {}, '#jumpQuery')
  await expect('document.activeElement.id === "pasteIds"')
  await fill(
    '#pasteIds',
    summaries + '\n' + head.toUpperCase() + ' <b>ignored</b>',
  )
  await expect(`document.querySelector('#pasteSelection li bdi').textContent === 'Archive revision 246' &&
    !document.querySelector('#pasteSelection b, #pasteIds[aria-invalid]') &&
    document.querySelectorAll('#pasteSelection li').length === 1`)
  await shot('history-paste-selection')
  await click('#pasteSelection .primary')
  await count('2 selected · 1 hidden')
  await expect('document.activeElement.id === "graphViewport"')
  await key('z', mod)
  await count('1 selected')
  await key('Z', { ...mod, shiftKey: true })
  await count('2 selected · 1 hidden')

  // Reveal the hidden endpoint without losing the selection or later pages.
  await key('s')
  await key('Home')
  await click(button('showContext'))
  assert.equal(await focused(), head)
  assert.equal(await js('document.querySelector("#historyQuery").value'), '')
  await count('2 selected')
  await click('.graph-footer ' + button('edit'))
  await text('Edit 2 commits')
  await expect('document.querySelector("[data-h=toggleVisible]").disabled')
  await expect('!document.querySelector("[data-h=undoSelection]")')
  await click(button('discardEdit'))
  await count('2 selected')
  await fill('#historyQuery', 'No matches in loaded history')
  await text('No matching commits')
  await count('2 selected · 2 hidden')
  await click(button('compare'))
  await text('Left is an ancestor')
  assert.deepEqual(
    await js(
      'Array.from(document.querySelectorAll(".compare-bar code"), el => el.innerText)',
    ),
    [root.slice(0, 8), head.slice(0, 8)],
  )
  await click(button('expand'))
  await click(button('details'))
  await click(button('clearFilters'))
  await count('2 selected')
  await expect('!document.querySelector("[data-h=more]")')
  await click(button('toggleVisible'))
  await count('247 selected')
  await checked('true')

  // Large batches use a bounded picker. A search should never redirect edits
  // until the user chooses a result.
  await click('.graph-footer ' + button('edit'))
  await text('Edit 247 commits')
  await expect(
    '!!document.querySelector("#scopeFind") && !document.querySelector("#edit-scope")',
  )
  await key('ArrowDown', {}, '#scopeFind')
  await expect(
    'document.activeElement.dataset.index === "0" && document.querySelectorAll("[data-h=chooseScope]").length === 8',
  )
  await key('PageDown', {}, '[data-h=chooseScope]')
  await expect('document.activeElement.dataset.index === "8"')
  await key('Escape', {}, '[data-h=chooseScope]')
  await expect(
    'document.activeElement.id === "scopeFind" && !document.querySelector("[data-h=chooseScope]")',
  )
  await fill('#scopeFind', '#247')
  await expect(
    'document.querySelector(".scope-target").innerText.includes("All 247") && document.querySelector("#scopeResults").innerText.includes("Start the archive")',
  )
  await shot('batch-scope')
  await key('Enter', {}, '#scopeFind')
  await expect(
    'document.querySelector(".scope-target").innerText.includes("Start the archive")',
  )
  await fill('#scopeFind', head.slice(0, 16))
  await expect(
    'document.querySelector(".scope-target").innerText.includes("Start the archive") && document.querySelector("#scopeResults").innerText.includes("Archive revision 246")',
  )
  await key('Enter', {}, '#scopeFind')
  await expect(
    'document.querySelector(".scope-target").innerText.includes("Archive revision 246")',
  )
  await click(button('scopeAll'))
  await click(button('discardEdit'))
  await count('247 selected')
  await key('s')
  await click(button('toggleVisible'))
  await count('247 commits')
  await expect('!document.querySelector(".selection-tools")')
  await click(button('undoSelection'))
  await count('247 selected')
  await click(button('redoSelection'))
  await count('247 commits')
  await key('Home')
  await click('.graph-footer ' + button('edit'))
  await text('Commit message')
  await fill('#historyQuery', 'Start the archive')
  assert.equal(await key('F3', {}, '#historyQuery'), true)
  await expect('document.querySelector("#historyMatches").hidden')
  await click(button('discardEdit'))
  await count('1 commit')
  assert.equal(await focused(), root)
  await click('.graph-footer ' + button('edit'))
  await text('Commit message')
  assert.equal(
    await js('document.querySelector("#edit-message").value.trim()'),
    'Start the archive',
  )
  await click(button('discardEdit'))
  await fill('#historyQuery', '')
  await count('247 commits')
  await key('Home')
  await key('c', mod)
  await expect(
    'document.querySelector("#toast").textContent === "Commit ID copied."',
  )
  assert.equal(clipboardText(), head)
  await key('F10', { shiftKey: true })
  await click('[data-row-action=copySummary]')
  await expect(
    'document.querySelector("#toast").textContent === "Commit summary copied."',
  )
  assert.equal(clipboardText(), head.slice(0, 8) + ' Archive revision 246')
  await expect('!document.querySelector(".commit-menu")')

  // Keep multiple edits to the selection reversible, including across a
  // successful refresh. A new selection after Undo starts a different path.
  await changed('#selectionTools', 'author')
  await count('247 selected')
  await changed('#selectionTools', 'author')
  await key('z', mod)
  await count('247 commits')
  await key(' ')
  await key('ArrowDown', { shiftKey: true })
  await key('ArrowUp', { shiftKey: true })
  await count('1 selected')
  await key('z', mod)
  await count('247 commits')
  await key('Z', { ...mod, shiftKey: true })
  await count('1 selected')
  await key('ArrowDown')
  await key(' ')
  await key('ArrowDown')
  await key(' ')
  await count('3 selected')
  await key('z', mod)
  await key('z', mod)
  assert.deepEqual(await picked(), [head])
  await key('Z', { ...mod, shiftKey: true })
  assert.deepEqual(await picked(), [head, second])
  await click(button('redoSelection'))
  await count('3 selected')
  await click(button('undoSelection'))
  await key('End')
  await key(' ')
  await expect('!document.querySelector("[data-h=redoSelection]")')
  await count('3 selected')
  const originalScroll = await scroll()
  await click(button('reload'))
  await count('3 selected')
  assert.equal(await focused(), root)
  assert.equal(await scroll(), originalScroll)
  await expect('!document.querySelector("[data-h=more]")')
  await key('z', mod)
  await count('2 selected')
  await key('Z', { ...mod, shiftKey: true })
  await count('3 selected')
  await click(button('clear'))
  await key(' ')
  await count('1 selected')

  // The last match (revision 24) is far from the other seven (240–246).
  // Show its immediate neighbors, then move by match without losing the input.
  await fill('#historyQuery', 'ARCHIVE REVISION 24')
  await count('1 selected · 1 hidden')
  await text('1 of 8 matches')
  await expect(`Array.from(document.querySelectorAll('.subject mark'),
    el => el.textContent).filter(t => t === 'Archive revision 24').length === 8`)
  assert.equal(await key('F3', { shiftKey: true }, '#historyQuery'), false)
  await expect(`document.activeElement.id === 'historyQuery' &&
    document.querySelector('.focused .subject bdi').textContent === 'Archive revision 24'`)
  const last = await focused()
  await text('8 of 8 matches')
  await click(button('showNeighbors'))
  assert.equal(await focused(), last)
  await count('1 selected')
  await expect(`document.querySelector('.focused').getAttribute('aria-setsize') === '247' &&
    document.querySelectorAll('.row-match').length === 1 &&
    document.querySelector('.focused .row-match') &&
    !document.querySelector('.focused + .commit-row mark')`)
  await key('ArrowUp')
  await expect(
    "document.querySelector('.focused .subject bdi').textContent === 'Archive revision 25'",
  )
  assert.equal(await key('F3', { shiftKey: true }), false)
  await expect(
    "document.querySelector('.focused .subject bdi').textContent === 'Archive revision 240'",
  )
  await click(button('nextMatch'))
  assert.equal(await focused(), last)
  await key('ArrowDown')
  await expect(
    "document.querySelector('.focused .subject bdi').textContent === 'Archive revision 23'",
  )
  await key('ArrowDown', {}, '#historyQuery')
  await expect('document.activeElement.id === "historyQuery"')
  assert.equal(await focused(), head)
  await click(button('previousMatch'))
  assert.equal(await focused(), last)
  await expect(`(() => {
    const viewport = document.getElementById('graphViewport').getBoundingClientRect()
    const row = document.querySelector('.focused').getBoundingClientRect()
    return row.top >= viewport.top + row.height && row.bottom <= viewport.bottom - row.height
  })()`)
  await click(button('selectMatches'))
  await count('9 selected')
  await checked('mixed')
  await expect(
    `document.querySelector('[data-h=toggleVisible]').title.includes('including nonmatching rows')`,
  )
  await click(button('deselectMatches'))
  await count('1 selected')
  await key('s')
  assert.deepEqual(await picked(), [root])
  await key('s')
  await click(button('selectMatches'))
  await count('9 selected')
  await shot('history-neighbors')
  await key('s')
  await count('9 selected')
  await fill('#historyQuery', 'revision 24')
  await count('9 selected · 1 hidden')
  await click(button('reload'))
  await count('9 selected · 1 hidden')
  await expect(
    `document.querySelector('.selection-tools #historyQuery').value === 'revision 24'`,
  )
  await expect(
    '!document.querySelector("[data-h=showNeighbors], [data-h=selectMatches]")',
  )
  await key('s')
  assert.equal(await focused(), last)
  await expect('!!document.querySelector("[data-h=matchOnly]")')
  await key('ArrowDown')
  await click(button('matchOnly'))
  assert.equal(await focused(), last)
  await count('9 selected · 1 hidden')
  await checked('true')
  await key('z', mod)
  await count('1 selected · 1 hidden')
  await key('Z', { ...mod, shiftKey: true })
  await count('9 selected · 1 hidden')
  await key('F10', { shiftKey: true })
  await click('[data-row-action=showNeighbors]')
  await count('9 selected')
  await expect('!document.querySelector(".commit-menu")')
  await key('Escape')
  await count('9 selected · 1 hidden')
  await click(button('showNeighbors'))
  await key('F10', { shiftKey: true })
  await click('[data-row-action=matchOnly]')
  await count('9 selected · 1 hidden')
  await click(button('clearFilters'))
  await count('9 selected')
  await click(button('clear'))
  await count('247 commits')
  await key('Home')

  // The quick search can hand a miss off to Git. Back restores the literal
  // local search, including when the input looks like markup.
  const missing = '<em>[nothing.*]</em>'
  await fill('#historyQuery', missing)
  await click(button('searchMessages'))
  await text('Filtered history · messages · ' + missing)
  await expect('!document.querySelector(".history-hint em")')
  await click(button('back'))
  await expect(`document.querySelector('#historyQuery').value === ${JSON.stringify(missing)}
    && document.querySelector('#historySearchMode').value === 'loaded'`)
  await click(button('clearFilters'))
  await count('247 commits')
  await changed('#historyScope', 'all')
  await count('240+ commits')
  await fill('#historyQuery', root.slice(0, 16))
  await click(button('resolveCommit'))
  await count('1 commit')
  assert.equal(await focused(), root)
  await click(button('back'))
  await expect('!!document.querySelector("[data-h=resolveCommit]")')
  await click(button('clearFilters'))
  await count('240+ commits')
  await changed('#historyKind', 'mine')
  await text('Set up your identity')
  await expect('!document.querySelector("[data-h=findOlder]")')
  // Revision 7 is already loaded, but its parent arrives on page two.
  await changed('#historyKind', 'empty')
  await count('239+ commits')
  await click(button('findOlder'))
  await count('246 commits')
  await expect(`document.querySelector('.focused .subject bdi').textContent === 'Archive revision 7' &&
    document.activeElement.id === 'graphViewport'`)
  await click(button('back'))
  await count('247 commits')
  await changed('#historyScope', 'all')
  await count('240+ commits')
  await key('Home')
  await key(' ')
  await fill('#historyQuery', 'Start the archive')
  await count('1 selected · 1 hidden')
  await text('No matching commits')
  await changed('#selectionTools', 'paste')
  await fill('#pasteIds', head + '\n' + root)
  await text('Line 2 is outside the loaded commits')
  await expect('document.querySelector("#pasteSelection .primary").disabled')
  await click('#pasteSelection button:not(.primary)')
  await click(button('findOlder'))
  await count('1 selected · 1 hidden')
  assert.equal(await focused(), root)
  await expect(`document.querySelector('#historyQuery').value === 'Start the archive' &&
    document.activeElement.id === 'graphViewport' &&
    !document.querySelector('[data-h=findOlder], [data-h=more]')`)
  await key('z', mod)
  await count('1 commit')
  await click(button('back'))
  await count('247 commits')

  // Reject a stale second page atomically. A later refresh that sees a
  // different first-page snapshot starts fresh without the old selection.
  await key('End')
  await key(' ')
  await count('1 selected')
  let changedPage = '240'
  Workspace.prototype.request = async function (name, ...args) {
    const fields = await request.call(this, name, ...args)
    if (name === 'graph' && args[4] === changedPage)
      fields[4] = '0'.repeat(fields[4].length)
    return fields
  }
  try {
    await click(button('reload'))
    await text('History changed while restoring')
    await count('1 selected')
    assert.equal(await focused(), root)
    await expect('!document.querySelector("[data-h=more]")')
    changedPage = '0'
    await click(button('reload'))
    await text('old selection cleared')
    await count('240+ commits')
    await expect(
      '!document.querySelector("[data-h=undoSelection], [data-h=redoSelection]")',
    )
    changedPage = '240'
    // Restore a genuine first-page snapshot. Otherwise Git rejects the
    // previous forged snapshot before we can exercise a stale page reply.
    await click(button('reload'))
    await count('240+ commits')
    await key('Home')
    await key(' ')
    await fill('#historyQuery', 'Start the archive')
    await click(button('findOlder'))
    await text('History changed while loading more commits')
    await count('1 selected · 1 hidden')
    await expect(`document.querySelector('#historyQuery').value === 'Start the archive' &&
      !!document.querySelector('[data-h=findOlder]')`)
    await fill('#historyQuery', '')
    await click(button('clear'))
    await count('240+ commits')
  } finally {
    Workspace.prototype.request = request
  }
  await click(button('reload'))
  await count('240+ commits')
  await click(button('more'))
  await count('247 commits')
  await key('Home')
}

module.exports = { exercise, exerciseNavigation }
