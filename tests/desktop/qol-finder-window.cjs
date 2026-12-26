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
  await key('#jumpQuery', 'Escape')
  assert.equal(await value('#jumpQuery'), '')

  win.setSize(820, 640)
  await expect('innerWidth < 850')
  await click('#finder [data-mode=actions]')
  await expect(
    'document.activeElement.id === "jumpQuery" && !!document.querySelector("#finder [data-pick]")',
  )
  await fits()
  await click('#finder [data-mode=refs]')
  await click('[data-ref-kind=remote]')
  await fill('#jumpQuery', 'Main ORIGIN')
  assert.equal(
    await js('document.querySelectorAll("#finder [data-pick]").length'),
    1,
  )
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
  const path = 'docs/nested/lines.txt'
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
  await fill('#jumpQuery', path)
  await key('#jumpQuery', 'Enter')
  await idle()
  await expect('!!document.querySelector(".blob-view")')
  await fits()
  await copy('#copyPath', path)
  const source = await js(
    'document.querySelector(".blob-view pre:last-child").textContent',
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

  await key('.blob-view', 'f', mod)
  assert.equal(await js('document.activeElement.id'), 'blobFind')
  await fill('#blobFind', '.*')
  assert.equal(
    await js('document.querySelector("#blobMatches").textContent'),
    'No matches',
  )
  await fill('#blobFind', 'lINe 40')
  assert.equal(await value('#blobLine'), '40')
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
  assert.equal(
    await js('document.querySelectorAll(".line-authors button").length'),
    400,
  )
  assert.equal(
    await js('document.querySelector("#blobMatches").textContent'),
    '5 of 9',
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
  const pageFrom = async (start) => {
    const selector = '#finder [data-start="' + start + '"]'
    await js('document.querySelector(' + JSON.stringify(selector) + ').focus()')
    await click(selector)
    await idle()
    assert.equal(await value('#blobLine'), String(start))
    return js('document.activeElement.dataset.start')
  }
  assert.equal(await pageFrom(401), '801')
  assert.equal(await pageFrom(801), '401')
  assert.equal(
    await js('document.querySelectorAll(".line-authors button").length'),
    5,
  )
  assert.equal(await pageFrom(401), '1')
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
