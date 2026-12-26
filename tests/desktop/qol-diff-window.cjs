const assert = require('node:assert/strict')

// Enter and leave on timeline.ts in the original expanded, unified comparison.
module.exports = async function checkDiff({
  win,
  js,
  click,
  fill,
  changed,
  expect,
  fits,
}) {
  const button = (action) => `[data-h="${action}"]`
  const name = () =>
    js('document.querySelector(".patch-title bdi")?.textContent')
  const key = (selector, value) =>
    js(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    el.focus()
    const event = new KeyboardEvent('keydown', { key: ${JSON.stringify(value)}, bubbles: true, cancelable: true })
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

  // The only occurrence is beyond the first batch. Extend the displayed
  // prefix from search and return to it after changing layout and file.
  assert.equal(
    await js('document.querySelectorAll(".patch .code-line").length'),
    800,
  )
  await fill('#diffFind', 'qol-tail-marker')
  await expect(`document.querySelector('#diffMatches').innerText === 'No matches in shown lines' &&
    document.querySelector('[data-h=diff-more-search]').offsetWidth > 0`)
  await click(button('diff-more-search'))
  await expect(`document.querySelector('.patch .current-hit')?.innerText.includes('qol-tail-marker') &&
    document.querySelector('#diffMatches').innerText === '1 of 1' &&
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
    await changed('#diffFile', source)
    assert.equal(await name(), 'timeline.ts')
    await click(button('expand'))
  } finally {
    win.setSize(...original)
  }
  await expect('innerWidth > 1250')
  await context('3')
  assert.equal(await name(), 'timeline.ts')
}
