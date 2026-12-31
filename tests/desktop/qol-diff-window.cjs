const assert = require('node:assert/strict')
const { atMaxZoom } = require('./window-controls-window.cjs')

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
  // Reorder the navigation, never the underlying patches or viewed marks.
  const tools = button('diff-options')
  const paths = button('diff-paths')
  await click(tools)
  await expect(`document.activeElement.id === 'diffKind' &&
    document.querySelector('[data-h=diff-options]').ariaExpanded === 'true'`)
  await changed('#diffSort', 'least')
  assert.equal(await name(), 'timeline.ts')
  assert.equal(await key('#diffFilter', 'n'), false)
  assert.equal(await key('#diffFind', 'N', { shiftKey: true }), false)
  assert.equal(await key('.patch', 'n', { ctrlKey: true }), false)
  assert.ok(await key('.patch', 'n'))
  assert.equal(await name(), 'timeline.test.ts')
  assert.ok(await key(selected, 'N', { shiftKey: true }))
  assert.equal(await name(), 'timeline.ts')
  assert.ok(await js(`document.activeElement.matches('${selected}')`))
  await click(button('diff-unviewed'))
  assert.equal(await name(), 'timeline.test.ts')
  assert.ok(await js('document.activeElement.matches(".patch")'))
  await click('#diffViewed')
  assert.ok(await key('#diffViewed', 'n'))
  assert.equal(await name(), 'timeline.ts')
  assert.ok(
    await js(
      'document.activeElement.id === "diffViewed" && document.querySelector("[data-h=diff-unviewed]").disabled',
    ),
  )
  assert.ok(await key('.patch', 'N', { shiftKey: true }))
  await expect(`document.querySelector('#toast').textContent.includes('No other unviewed files') &&
    document.activeElement.matches('.patch')`)
  assert.equal(await name(), 'timeline.ts')
  assert.equal(await viewedCount(), '(1)')
  assert.ok(await key('.patch', 'k'))
  await click('#diffViewed')
  assert.ok(await key('.patch', 'j'))
  assert.equal(await name(), 'timeline.ts')
  await expect(`document.querySelector('#diffFilePosition').textContent === '1 / 2' &&
    document.querySelector('.patch-files button:first-child').title === 'timeline.ts'`)
  assert.ok(await key('#diffSort', 'Escape'))
  await expect(`document.activeElement.dataset.h === 'diff-options' &&
    document.activeElement.ariaExpanded === 'false' &&
    document.activeElement.title.includes('Fewest lines') &&
    document.querySelector('#diffFileOptions').hidden`)
  await click(tools)
  await click(paths)
  await expect(
    `document.querySelector('#toast').textContent === 'Copied 2 matching paths.'`,
  )
  assert.equal(clipboardText(), 'timeline.ts\ntimeline.test.ts')
  await changed('#diffKind', 'added')
  assert.equal(await name(), 'timeline.test.ts')
  assert.ok(
    await js('document.querySelector("[data-h=diff-unviewed]").disabled'),
  )
  await expect(`document.querySelector('#diffSnapshot').options.length === 2 &&
    document.querySelector('#diffSnapshot').options[1].value === 'new'`)
  await click('#diffViewed')
  await click('#diffHideViewed')
  await expect(`document.querySelector('#patchView').innerText.includes('All matching files viewed') &&
    document.querySelector('[data-h=diff-paths]').disabled`)
  await changed('#diffKind', 'text')
  assert.equal(await name(), 'timeline.ts')
  await click(paths)
  await expect(
    `document.querySelector('#toast').textContent === 'Copied 1 matching path.'`,
  )
  assert.equal(clipboardText(), 'timeline.ts')
  await click(button('diff-copy-all'))
  await expect(
    'document.querySelector("#toast").textContent === "All changes copied."',
  )
  assert.match(
    clipboardText(),
    /^diff --git a\/timeline\.test\.ts b\/timeline\.test\.ts/m,
  )
  assert.match(clipboardText(), /^diff --git a\/timeline\.ts b\/timeline\.ts/m)
  assert.match(clipboardText(), /qol-final-marker/)
  assert.equal(await name(), 'timeline.ts')
  await shot('copy-all-changes')
  await context('10')
  await expect(`document.querySelector('#diffKind').value === 'text' &&
    document.querySelector('#diffSort').value === 'least' &&
    !document.querySelector('#diffFileOptions').hidden &&
    document.querySelector('#diffHideViewed').checked`)
  await click('#diffHideViewed')
  await changed('#diffKind', 'binary')
  await expect(`document.querySelector('#patchView').innerText.includes('No matching files') &&
    document.querySelector('[data-h=diff-paths]').disabled`)
  await click(button('diff-clear'))
  assert.equal(await js('document.querySelector("#diffKind").value'), '')
  assert.ok(await key('.patch', 'j'))
  assert.equal(await name(), 'timeline.test.ts')
  assert.ok(await js('document.querySelector("#diffViewed").checked'))
  await click('#diffViewed')
  assert.ok(await key('.patch', 'j'))
  await changed('#diffSort', '')
  await click(tools)
  await context('3')
  assert.equal(await name(), 'timeline.ts')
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
  assert.ok(
    await js('document.querySelector("[data-h=diff-unviewed]").disabled'),
  )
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
  await atMaxZoom({ win, js, expect }, 'Comparison')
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
    assert.ok(
      await js(`(() => {
        const search = document.querySelector('#diffFind').getBoundingClientRect()
        const scope = document.querySelector('#diffScope').getBoundingClientRect()
        return scope.width > 0 && scope.left >= search.right && scope.top < search.bottom
      })()`),
      'The search and line filter must share a row in the narrow inspector',
    )
    // Leave room for at least four source lines beside the graph.
    assert.ok(await js('document.querySelector(".patch").clientHeight >= 84'))
    await shot('diff-search-small')
    await click(tools)
    await changed('#diffSort', 'most')
    await changed('#diffKind', 'modified')
    await expect(`document.querySelector('#diffMatches').innerText === '1 of 1 in 1 file' &&
      document.querySelector('#diffFileOptions').clientWidth > 0`)
    await patchFits()
    await shot('diff-filters-small')
    await changed('#diffSort', '')
    await changed('#diffKind', '')
    await click(tools)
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
  const closeSnapshot = async () => {
    await click('#finderClose')
    await expect('!document.querySelector("#finder").childElementCount')
  }
  const endpoints = await js(
    `[...document.querySelectorAll('.compare-bar > code')].map(node => node.textContent)`,
  )
  const checkSnapshot = async (side) => {
    await expect(`document.querySelector('#blobLine')?.value === '1' &&
      document.querySelector('#finder').ariaBusy === 'false'`)
    assert.equal(
      await js(`document.querySelector('.path-crumbs button').textContent`),
      endpoints[side],
    )
    assert.equal(
      await js(
        `document.querySelector('.blob-view pre:last-child').textContent.includes('step = 1')`,
      ),
      side === 1,
    )
    assert.equal(clipboardText(), 'timeline.ts:1')
  }
  for (const [i, side] of ['old', 'new'].entries()) {
    await js('document.querySelector("#diffSnapshot").focus()')
    await changed('#diffSnapshot', side)
    await checkSnapshot(i)
    await closeSnapshot()
    await expect(`document.activeElement.id === 'diffSnapshot' &&
      document.querySelector('#diffSnapshot').value === ''`)
  }
  // Opening the left side must not silently use the focused commit's tree.
  assert.ok(await key(number, 'Enter', { shiftKey: true }))
  await checkSnapshot(0)
  await closeSnapshot()
  await expect(`document.activeElement.matches('${number}')`)
  assert.ok(await key(number, 'ArrowDown'))
  await expect(`${oneStop} && document.activeElement.dataset.side === 'new'`)
  await js(`document.querySelector('${number}').dispatchEvent(
    new MouseEvent('click', { shiftKey: true, bubbles: true }))`)
  await checkSnapshot(1)
  await click('#blameFile')
  await expect(`document.querySelector('#originBlock')?.textContent === 'Block 1 / 4' &&
    document.querySelector('.origin-summary').textContent.includes('Snap timeline')`)
  await shot('diff-line-blame')
  await closeSnapshot()
  // A new folder query supersedes a pending jump, even after clearing it.
  await js(`(() => {
    document.querySelector('${number}').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }))
    const query = document.querySelector('#jumpQuery')
    for (const text of ['time', '']) {
      query.value = text
      query.dispatchEvent(new Event('input', { bubbles: true }))
    }
  })()`)
  await expect(`document.querySelector('#finder').ariaBusy === 'false' &&
    document.activeElement.id === 'jumpQuery' && !!document.querySelector('.jump-item') &&
    !document.querySelector('.blob-view') && !document.querySelector('#finderError').textContent`)
  await closeSnapshot()
  assert.equal(await name(), 'timeline.ts')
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
  const scope = (value) => changed('#diffScope', value)
  await fill('#diffFind', 'values')
  await scope('changes')
  assert.equal(await status(), '1 of 1')
  await expect(`document.querySelector('.current-hit').classList.contains('add') &&
    !document.querySelector('.hit.context')`)
  await scope('del')
  assert.equal(await status(), 'No matches')
  await fill('#diffFind', '')
  assert.equal(await js('document.querySelector("#diffScope").value'), '')
  await fill('#diffFind', 'TiCkS(')
  assert.ok(await searchFiles())
  assert.equal(await status(), '2 of 3 in 2 files')
  await expect(`document.querySelectorAll('.diff-hit-count').length === 2 &&
    document.querySelector('.current-hit').classList.contains('del')`)
  await shot('diff-search')
  await click(tools)
  await changed('#diffSort', 'least')
  assert.equal(await status(), '1 of 3 in 2 files')
  assert.ok(await key('.patch', 'F3', { shiftKey: true }))
  assert.equal(await name(), 'timeline.test.ts')
  assert.equal(await status(), '3 of 3 in 2 files')
  assert.ok(await key(number, 'F3'))
  assert.equal(await name(), 'timeline.ts')
  await expect(`document.activeElement.matches('${number}') &&
    document.activeElement.closest('.current-hit').classList.contains('del')`)
  assert.ok(await key(selected, 'F3'))
  assert.equal(await status(), '2 of 3 in 2 files')
  assert.ok(await key('#diffFind', 'F3', { shiftKey: true }))
  assert.equal(await status(), '1 of 3 in 2 files')
  await changed('#diffKind', 'modified')
  assert.equal(await status(), '1 of 2 in 1 file')
  await shot('diff-filters')
  await changed('#diffKind', '')
  await changed('#diffSort', '')
  await click(tools)
  assert.equal(await status(), '2 of 3 in 2 files')
  await scope('add')
  assert.equal(await status(), '2 of 2 in 2 files')
  await expect(`document.querySelector('.current-hit').classList.contains('add') &&
    !document.querySelector('.hit.del')`)
  await scope('del')
  assert.equal(await status(), '1 of 1 in 1 file')
  assert.equal(await name(), 'timeline.ts')
  await expect(
    `document.querySelector('.current-hit').classList.contains('del')`,
  )
  await scope('')
  assert.equal(await status(), '2 of 3 in 2 files')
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
  await scope('del')
  await expect(
    `!document.querySelector('.patch') && !!document.querySelector('[data-h=diff-end-search]')`,
  )
  await scope('add')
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

  // Exercise a patch whose next hunk is several display windows away.
  // The normal fixture has only one hunk in its long file.
  const { Workspace } = require('../../desktop/workspace.cjs')
  const request = Workspace.prototype.request
  try {
    Workspace.prototype.request = async function (action, ...args) {
      if (action !== 'diff') return request.call(this, action, ...args)
      const patch =
        'diff --git a/long b/long\n@@ -0,0 +1,3201 @@\n' +
        '+line\n'.repeat(3201) +
        '@@ -4000 +7202 @@\n-old\n+last change\n'
      return ['0', patch, '3202', '1', '', 'long']
    }
    await context('30')
    await expect(`document.querySelector('#diffHunk')?.textContent === '1' &&
      !document.querySelector('.patch').innerText.includes('last change')`)
    await click(button('diff-more'))
    await click(button('diff-more'))
    await expect(`!document.querySelector('.patch .hunk') &&
      document.querySelector('#diffHunk').textContent === '1'`)
    assert.ok(await key('.patch', ']'))
    await expect(`document.activeElement.matches('.patch') &&
      document.querySelector('#diffHunk').textContent === '2' &&
      document.querySelector('.active-hunk code').innerText.includes('+7202')`)
    await js(`document.querySelector('[data-h=diff-hunk-prev]').focus()`)
    await click(button('diff-hunk-prev'))
    await expect(`document.activeElement.matches('[data-h=diff-hunk-prev]') &&
      document.querySelector('#diffHunk').textContent === '1' &&
      document.querySelectorAll('.patch .code-line').length <= 1600`)

    // A copied path list must never skip, split or replace a name. A
    // different filter can still produce a usable, complete list.
    Workspace.prototype.request = async function (action, ...args) {
      if (action !== 'diff') return request.call(this, action, ...args)
      const patch =
        'diff --git a/bad b/bad\ndeleted file mode 100644\nindex 1..0\n' +
        'diff --git a/old b/new\nsimilarity index 100%\nrename from old\nrename to new\n'
      return [
        '0',
        patch,
        '0',
        '1',
        '',
        'bad\nname',
        '-',
        '-',
        'timeline.ts',
        'timeline.ts:2',
      ]
    }
    await context('10')
    await click(tools)
    const previousCopy = clipboardText()
    await click(paths)
    await expect(`document.querySelector('#toast').textContent.includes('Filter out paths') &&
      !document.querySelector('#diffSnapshot')`)
    assert.equal(clipboardText(), previousCopy)
    await changed('#diffKind', 'binary')
    assert.equal(await name(), 'timeline.ts → timeline.ts:2')
    await expect(`document.querySelector('#diffSnapshot').options.length === 3`)
    await click(paths)
    await expect(
      `document.querySelector('#toast').textContent === 'Copied 1 matching path.'`,
    )
    assert.equal(clipboardText(), 'timeline.ts:2')
    // The missing new name must never resolve to line 2 of the old file.
    await changed('#diffSnapshot', 'old')
    await expect(`document.querySelector('#blobLine')?.value === '1' &&
      document.querySelector('.path-crumbs button').textContent === '${endpoints[0]}'`)
    await closeSnapshot()
    await changed('#diffSnapshot', 'new')
    await expect(`document.querySelector('#finderError')?.textContent.includes('Path not found') &&
      !document.querySelector('.blob-view')`)
    await closeSnapshot()
    await changed('#diffKind', '')
    await click(tools)

    // A late change should be visible immediately in both scrollable cells.
    // Copy only displayed fields, preserving the warning and literal text.
    Workspace.prototype.request = async function (action, ...args) {
      const result = await request.call(this, action, ...args)
      if (action === 'compare-details') {
        for (const [offset, marker] of [
          [12, '😀'],
          [25, '😃'],
        ])
          result[offset] =
            'A shared subject\n\n' +
            'line\n'.repeat(1000) +
            'Keep <b id=untrusted> ' +
            marker +
            ' unchanged\n'
      }
      return result
    }
    await click(button('compareDetails'))
    await expect(`!!document.querySelector('#tipComparison .tip-warning') &&
      !document.querySelector('#untrusted')`)
    await atMaxZoom({ win, js, expect }, 'Commit comparison')
    assert.deepEqual(
      await js(`[...document.querySelectorAll('#tipComparison tbody tr:first-child mark')].map(mark => {
        const cell = mark.parentElement.getBoundingClientRect()
        const box = mark.getBoundingClientRect()
        return box.top >= cell.top - 1 && box.bottom <= cell.bottom + 1 ? mark.textContent : null
      })`),
      ['😀', '😃'],
    )
    await shot('compare-late-change')
    const { clipboard } = require('electron')
    const write = clipboard.writeText
    try {
      clipboard.writeText = async () => {
        throw new Error('Clipboard unavailable')
      }
      await click('#copyTipFields')
      await expect(
        `document.querySelector('#tipCopyStatus').textContent.includes('Clipboard unavailable')`,
      )
      assert.equal(clipboardText(), 'timeline.ts:2')
    } finally {
      clipboard.writeText = write
    }
    const copyFields = async () => {
      await click('#copyTipFields')
      await expect(
        `document.querySelector('#tipCopyStatus').textContent === 'Fields copied.'`,
      )
      return clipboardText()
    }
    const differences = await copyFields()
    assert.ok(differences.includes('Left commit · ' + endpoints[0]))
    assert.ok(differences.includes('Right commit · ' + endpoints[1]))
    assert.match(differences, /Some fields are shortened/)
    assert.match(differences, /Keep <b id=untrusted> 😀 unchanged/)
    assert.match(differences, /Keep <b id=untrusted> 😃 unchanged/)
    assert.doesNotMatch(differences, /A shared subject|\nEncoding header\n/)
    await click('#showMatchingTips')
    assert.match(await copyFields(), /\nEncoding header\n/)
    await click('#closeComparison')
    await expect('!document.querySelector("#tipComparison")')
  } finally {
    Workspace.prototype.request = request
  }
  await context('3')
  await changed('#diffFile', source)
  assert.equal(await name(), 'timeline.ts')
}
