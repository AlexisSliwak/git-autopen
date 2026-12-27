const assert = require('node:assert/strict')

// Enter and leave on timeline.ts in the original expanded, unified comparison.
module.exports = async function checkDiff({
  win,
  js,
  clipboardText,
  shot,
  click,
  fill,
  changed,
  expect,
  fits,
}) {
  const button = (action) => `[data-h="${action}"]`
  const name = () =>
    js('document.querySelector(".patch-title bdi")?.textContent')
  const key = (selector, value, modifiers = {}) =>
    js(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    el.focus()
    const event = new KeyboardEvent('keydown', { key: ${JSON.stringify(value)}, ...${JSON.stringify(modifiers)}, bubbles: true, cancelable: true })
    el.dispatchEvent(event)
    return event.defaultPrevented
  })()`)
  const context = async (value) => {
    await changed('#diffContext', value)
    await expect(
      `document.querySelector('#diffContext')?.value === '${value}' && !document.querySelector('#diffContext').disabled`,
    )
  }
  const patchFits = async () => {
    await fits()
    assert.deepEqual(
      await js(`['.diff-view','.diff-tools','.diff-file-bar','.patch-title','.patch'].filter(selector => {
      const el = document.querySelector(selector)
      return el.scrollWidth > el.clientWidth + 1
    })`),
      [],
    )
  }
  const selected = '.patch-files button[aria-pressed=true]'
  const source = await js(`document.querySelector('${selected}').dataset.index`)
  const viewedCount = () =>
    js('document.querySelector("#diffViewedCount").innerText')
  assert.ok(await key('.patch', 'j'))
  assert.equal(await name(), 'timeline.test.ts')
  assert.ok(await js('document.activeElement.matches(".patch")'))
  assert.ok(await key('.patch', 'k'))
  assert.equal(await name(), 'timeline.ts')
  assert.equal(await key('#diffFilter', 'v'), false)
  assert.equal(await viewedCount(), '(0)')
  assert.ok(await key(selected, 'v'))
  assert.ok(
    await js(`document.activeElement.matches('${selected}') &&
    document.querySelector('#diffViewed').checked &&
    document.querySelector('#diffFile').selectedOptions[0].text === '✓ timeline.ts'`),
  )
  assert.equal(await viewedCount(), '(1)')
  await click('#diffHideViewed')
  assert.equal(await name(), 'timeline.test.ts')
  await fill('#diffFilter', 'timeline.ts')
  await expect(`document.querySelector('#patchView').innerText.includes('All matching files viewed') &&
    !document.querySelector('.patch')`)
  await fill('#diffFilter', 'missing')
  await expect(
    `document.querySelector('#patchView').innerText.includes('No matching files')`,
  )
  await click(button('diff-clear'))
  assert.equal(await name(), 'timeline.test.ts')
  assert.ok(await key('.patch', 'v'))
  await expect(`document.querySelector('#patchView').innerText.includes('All files viewed') &&
    document.activeElement.matches('[data-h=diff-show-viewed]')`)
  await click(button('diff-show-viewed'))
  assert.equal(await viewedCount(), '(2)')
  assert.ok(await js('document.activeElement.id === "diffHideViewed"'))
  await click('#diffViewed')
  assert.equal(await viewedCount(), '(1)')
  assert.ok(await key('.patch', 'j'))
  assert.equal(await name(), 'timeline.ts')
  assert.ok(await key('.patch', 'v'))
  assert.equal(await viewedCount(), '(0)')
  await click('#diffHideViewed')
  assert.ok(await key('.patch', 'v'))
  assert.equal(await name(), 'timeline.test.ts')
  assert.ok(await js('document.activeElement.matches(".patch")'))
  await click('#diffHideViewed')
  assert.ok(await key('.patch', 'j'))
  assert.equal(await name(), 'timeline.ts')
  await click('#diffViewed')
  assert.equal(await viewedCount(), '(0)')
  await js('document.querySelector("#diffFilter").focus()')
  await fill('#diffFilter', 'TEST.TS')
  assert.equal(await name(), 'timeline.test.ts')
  assert.equal(await js('document.activeElement.id'), 'diffFilter')
  assert.equal(
    await js('document.querySelector("#diffFile").options.length'),
    1,
  )
  assert.equal(
    await js('document.querySelectorAll(".patch-files button").length'),
    1,
  )
  await fill('#diffFilter', '"><i id="fake-path">')
  await expect(`document.querySelector('#patchView').innerText.includes('No matching files') &&
    !document.querySelector('#fake-path, .patch-title, [data-h=diff-copy]') &&
    document.querySelector('#diffFile').disabled`)
  await click(button('diff-clear'))
  assert.equal(await js('document.activeElement.id'), 'diffFilter')
  assert.equal(await name(), 'timeline.test.ts')
  assert.ok(await key('#diffFilter', 'ArrowDown'))
  assert.equal(await name(), 'timeline.ts')
  assert.equal(await js('document.activeElement.id'), 'diffFilter')
  assert.ok(await key('#diffFilter', 'Enter'))
  assert.ok(await js('document.activeElement.matches(".patch")'))
  assert.equal(await key('.patch', 'ArrowDown'), false)
  assert.equal(await key('.patch', 'End'), false)
  assert.equal(await name(), 'timeline.ts')
  assert.ok(await key(selected, 'ArrowUp'))
  assert.equal(await name(), 'timeline.test.ts')
  assert.ok(await js(`document.activeElement.matches('${selected}')`))
  assert.ok(await key(selected, 'End'))
  assert.ok(
    await js(
      `document.activeElement === document.querySelector('.patch-files button:last-child')`,
    ),
  )
  assert.ok(await key(selected, 'Home'))
  assert.ok(
    await js(
      `document.activeElement === document.querySelector('.patch-files button:first-child')`,
    ),
  )
  await fill('#diffFilter', 'test.ts')

  // Jump in both directions without mounting all the intervening lines.
  assert.equal(
    await js('document.querySelectorAll(".patch .code-line").length'),
    800,
  )
  await fill('#diffFind', 'absent from this patch')
  await click(button('diff-more-search'))
  await expect(`document.querySelector('#toast').textContent.includes('No later matches') &&
    document.activeElement.id === 'diffFind' && document.querySelectorAll('.patch .code-line').length === 800`)
  await fill('#diffFind', 'qol-final-marker')
  await expect(`document.querySelector('#diffMatches').innerText === 'No matches in shown lines' &&
    document.querySelector('[data-h=diff-more-search]').offsetWidth > 0`)
  await click(button('diff-more-search'))
  await expect(`document.querySelector('.patch .current-hit')?.innerText.includes('qol-final-marker') &&
    document.querySelector('#diffMatches').innerText === '1 of 1 in shown lines' &&
    document.querySelectorAll('.patch .code-line').length <= 1600 &&
    document.querySelector('[data-h=diff-earlier-search]').offsetWidth > 0 &&
    document.activeElement.id === 'diffFind' && document.querySelector('.patch').scrollTop > 0`)
  await fill('#diffFind', 'qol-tail-marker')
  await click(button('diff-earlier-search'))
  await expect(`document.querySelector('.patch .current-hit')?.innerText.includes('qol-tail-marker') &&
    document.querySelector('#diffMatches').innerText === '1 of 1 in shown lines' &&
    document.querySelectorAll('.patch .code-line').length === 1600 &&
    document.activeElement.id === 'diffFind' && document.querySelector('.patch').scrollTop > 0`)
  const tailVisible = `(() => {
    const patch = document.querySelector('.patch').getBoundingClientRect()
    const line = document.querySelector('.current-hit')?.getBoundingClientRect()
    return line && line.top >= patch.top - 1 && line.bottom <= patch.bottom + 1
  })()`
  await click(button('diff-layout'))
  await expect(tailVisible)
  await click(button('diff-layout'))
  await expect(tailVisible)
  const scroll = () => js('document.querySelector(".patch").scrollTop')
  await js(`(() => {
    document.querySelector('[data-h=diff-copy]').focus()
    document.querySelector('.patch').scrollTop = 500
  })()`)
  const reading = await scroll()
  await click(button('diff-copy'))
  await expect(
    'document.querySelector("#toast").textContent.includes("File patch copied.")',
  )
  assert.ok(await js('document.activeElement.matches("[data-h=diff-copy]")'))
  assert.equal(await scroll(), reading)
  await click(button('expand'))
  await click(button('expand'))
  assert.equal(await scroll(), reading)
  await key('#diffFind', 'Enter')
  await expect(tailVisible)
  await key('#diffFilter', 'Escape')
  assert.equal(await js('document.querySelector("#diffFilter").value'), '')
  await click(button('diff-file-next'))
  assert.equal(await name(), 'timeline.ts')
  await click(button('diff-file-prev'))
  assert.equal(await name(), 'timeline.test.ts')
  await expect(tailVisible)
  await fill('#diffFind', '')
  await fill('#diffFilter', 'timeline.ts')
  await context('0')
  assert.equal(
    await js('document.querySelector("#diffFilter").value'),
    'timeline.ts',
  )
  await expect(`document.querySelectorAll('.patch .hunk').length === 2 &&
    document.querySelector('.patch .add mark')?.textContent.includes('step = 1')`)
  const added = `document.querySelector('.patch .add code').textContent`
  const beforeFind = await js(added)
  await fill('#diffFind', 'NUMBER, step = 1')
  assert.equal(
    await js(
      `[...document.querySelectorAll('.current-hit code strong')].map(hit => hit.textContent).join('')`,
    ),
    'number, step = 1',
  )
  assert.equal(await js(added), beforeFind)
  await fill('#diffFind', '')
  assert.equal(await js(added), beforeFind)
  assert.ok(
    await js(
      `!document.querySelector('.patch strong') && !!document.querySelector('.patch .add mark')`,
    ),
  )
  await click(button('diff-hunk-next'))
  assert.equal(await js('document.querySelector("#diffHunk").innerText'), '2')
  assert.ok(await key('.patch', ']'))
  assert.equal(await js('document.querySelector("#diffHunk").innerText'), '1')
  assert.ok(await key('.patch', '['))
  assert.equal(await js('document.querySelector("#diffHunk").innerText'), '2')
  await click(button('diff-hunk-prev'))
  assert.equal(await js('document.querySelector("#diffHunk").innerText'), '1')
  await fill('#diffFilter', '')
  const original = win.getSize()
  try {
    win.setSize(820, 640)
    await expect('innerWidth < 850')
    await patchFits()
    await click(button('expand'))
    await expect(`document.querySelector('#diffFile').offsetWidth > 0 &&
      !document.querySelector('.patch-files').offsetWidth`)
    await patchFits()
    await changed(
      '#diffFile',
      await js(
        `[...document.querySelector('#diffFile').options].find(o => o.text === 'timeline.test.ts').value`,
      ),
    )
    assert.equal(await name(), 'timeline.test.ts')
    await click(button('diff-more'))
    assert.ok(
      await js(
        `document.activeElement.matches('.patch') && document.querySelector('.patch').innerText.includes('qol-tail-marker')`,
      ),
    )
    await click(button('diff-more'))
    await expect(`document.querySelectorAll('.patch .code-line').length === 1600 &&
      document.querySelector('[data-h=diff-earlier]') && !document.querySelector('.patch .hunk')`)
    await click(button('diff-earlier'))
    await expect(`document.querySelectorAll('.patch .code-line').length === 1600 &&
      !document.querySelector('[data-h=diff-earlier]') && !!document.querySelector('.patch .hunk')`)
    await changed('#diffFile', source)
    assert.equal(await name(), 'timeline.ts')
    await fill('#diffFind', 'step = 1')
    await click(button('diff-search-files'))
    await expect(`document.querySelector('#diffMatches').innerText === '1 of 1 in 1 file' &&
      document.querySelector('#diffFile').selectedOptions[0].text === 'timeline.ts · 1 matching line'`)
    await patchFits()
    // Leave room for at least four source lines beside the graph.
    assert.ok(await js('document.querySelector(".patch").clientHeight >= 84'))
    await shot('diff-search-small')
    assert.ok(await key('#diffFind', 'Escape'))
    assert.equal(
      await js('document.querySelector("#diffFind").value'),
      'step = 1',
    )
    await fill('#diffFind', '')
    await click(button('expand'))
  } finally {
    win.setSize(...original)
  }
  await expect('innerWidth > 1250')
  await context('3')
  assert.equal(await name(), 'timeline.ts')

  // Old and new line numbers share one Tab stop. A move within the gutter
  // leaves the graph and the selected file alone.
  const number = '[data-h=diff-location][tabindex="0"]'
  const oneStop = `document.querySelectorAll('${number}').length === 1`
  await expect(
    `${oneStop} && document.querySelector('${number}').dataset.side === 'old'`,
  )
  await click(number)
  await expect(
    `document.querySelector('#toast').textContent === 'Path and line copied.'`,
  )
  assert.equal(clipboardText(), 'timeline.ts:1')
  assert.ok(await key(number, 'ArrowDown'))
  await expect(`${oneStop} && document.activeElement.dataset.side === 'new'`)
  assert.ok(await key(number, 'ArrowDown'))
  await expect(
    `document.activeElement.closest('.code-line').classList.contains('context')`,
  )
  assert.ok(await key(number, 'ArrowLeft'))
  await expect(`${oneStop} && document.activeElement.dataset.side === 'old'`)
  assert.ok(await key(number, 'ArrowRight'))
  assert.ok(await key(number, 'End'))
  await expect(`${oneStop} && document.activeElement.textContent === '9'`)
  await click(number)
  await expect(`document.activeElement.matches('${number}')`)
  assert.equal(clipboardText(), 'timeline.ts:9')
  assert.ok(await key(number, 'Home'))
  assert.ok(await key(number, 'Escape'))
  await expect(`document.activeElement.matches('.patch')`)

  // Search all available batches on demand. Enter crosses both unloaded
  // patches and files, even in split view, without dropping the query.
  const status = () => js('document.querySelector("#diffMatches").innerText')
  const searchFiles = () => key('#diffFind', 'Enter', { altKey: true })
  const previous = () => key('#diffFind', 'Enter', { shiftKey: true })
  await fill('#diffFind', 'TiCkS(')
  assert.ok(await searchFiles())
  assert.equal(await status(), '2 of 3 in 2 files')
  await expect(`document.querySelectorAll('.diff-hit-count').length === 2 &&
    document.querySelector('.current-hit').classList.contains('del')`)
  await shot('diff-search')
  assert.ok(await previous())
  assert.equal(await name(), 'timeline.test.ts')
  assert.equal(await status(), '1 of 3 in 2 files')
  await click(button('diff-layout'))
  assert.ok(await previous())
  assert.equal(await name(), 'timeline.ts')
  assert.equal(await status(), '3 of 3 in 2 files')
  await expect(`document.querySelector('.current-hit').classList.contains('add') &&
    document.activeElement.id === 'diffFind'`)
  assert.ok(await key('#diffFind', 'Enter'))
  assert.equal(await name(), 'timeline.test.ts')
  await fill('#diffFilter', 'timeline.ts')
  assert.equal(await status(), '1 of 2 in 1 file')
  await fill('#diffFilter', '')
  assert.equal(await status(), '2 of 3 in 2 files')
  await click('#diffHideViewed')
  assert.ok(await key('.patch', 'v'))
  assert.equal(await name(), 'timeline.test.ts')
  assert.equal(await status(), '1 of 1 in 1 file')
  await click('#diffHideViewed')
  assert.equal(await status(), '1 of 3 in 2 files')
  assert.ok(await key('.patch', 'j'))
  assert.ok(await key('.patch', 'v'))
  assert.equal(await viewedCount(), '(0)')
  await click(button('diff-layout'))
  await fill('#diffFind', 'qol-')
  assert.equal(await status(), 'No matches')
  assert.ok(await searchFiles())
  assert.equal(await name(), 'timeline.test.ts')
  assert.equal(await status(), '1 of 2 in 1 file')
  await expect(tailVisible)
  await click(button('diff-next'))
  await expect(`document.querySelector('.current-hit').innerText.includes('qol-final-marker') &&
    document.querySelectorAll('.patch .code-line').length <= 1600 &&
    document.querySelector('${number}').closest('.current-hit') &&
    document.querySelector('[data-h=diff-earlier-search]').hidden`)
  assert.equal(await status(), '2 of 2 in 1 file')
  await expect(tailVisible)
  await click('.current-hit [data-side=new]')
  await expect(
    `document.querySelector('#toast').textContent === 'Path and line copied.'`,
  )
  assert.equal(clipboardText(), 'timeline.test.ts:3223')
  assert.ok(await previous())
  await expect(
    `document.querySelector('.current-hit').innerText.includes('qol-tail-marker')`,
  )
  await fill('#diffFilter', 'timeline.ts')
  await expect(
    `!document.querySelector('.patch') && document.querySelector('[data-h=diff-clear]') !== null`,
  )
  await click(button('diff-clear'))
  assert.equal(await status(), '1 of 2 in 1 file')
  await fill('#diffFind', '"><b id=fake-text>')
  await click(button('diff-search-files'))
  await expect(`!document.querySelector('.patch, #fake-text') &&
    document.querySelector('#patchView').innerText.includes('No matches in the available patches')`)
  await click(button('diff-end-search'))
  await expect(`document.activeElement.id === 'diffFind' &&
    document.querySelectorAll('.patch-files button').length === 2`)
  await fill('#diffFind', '')
  await changed('#diffFile', source)
  assert.equal(await name(), 'timeline.ts')
}
