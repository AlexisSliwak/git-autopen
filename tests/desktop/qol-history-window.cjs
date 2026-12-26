const { strict: assert } = require('node:assert')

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
  await expect(`[...document.querySelectorAll('.graph-tools, .filter-person')].every(el =>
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
}

module.exports = { exercise }
