const assert = require('node:assert/strict')
const { atMaxZoom } = require('./window-controls-window.cjs')

const primary = process.platform === 'darwin' ? 'metaKey' : 'ctrlKey'
const press = (js, key, options = {}) =>
  js(`(() => {
    const event = new KeyboardEvent('keydown', {key: ${JSON.stringify(key)}, bubbles:true, cancelable:true, ...${JSON.stringify(options)}})
    document.activeElement.dispatchEvent(event)
    return event.defaultPrevented
  })()`)

async function findHere(js, source, target) {
  assert.ok(
    await js(`(() => {
    const field = document.querySelector('${source}')
    field.focus()
    const event = new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true, ${primary}: true })
    field.dispatchEvent(event)
    const query = document.activeElement
    return event.defaultPrevented && query.id === '${target}' && query.offsetWidth > 0 &&
      query.selectionStart === 0 && query.selectionEnd === query.value.length
  })()`),
  )
}

async function composeSquash({ js, click, fill, changed, expect, fits, shot }) {
  // The original four-commit range crosses a merge. Use its two newest
  // commits for a valid squash and restore the range before returning.
  const tail = await js(
    '[...document.querySelector("#edit-scope").options].slice(3).map(option => option.value)',
  )
  assert.equal(tail.length, 2)
  const toggleTail = async (size) => {
    await click('[data-h=discardEdit]')
    await expect('!document.querySelector("#editForm")')
    for (const id of tail) await click(`[data-check="${id}"]`)
    await click('.graph-footer [data-h=edit]')
    await expect(
      `document.querySelector("#edit-scope")?.options.length === ${size + 1}`,
    )
  }
  await toggleTail(2)
  await changed('#edit-operation', 'squash')
  await expect('!document.querySelector(".structure-issue")')
  await fill('#edit-groupMessage', '   ')
  await click('#previewEdits')
  await expect(
    'document.activeElement.id === "edit-groupMessage" && !!document.querySelector("#editProblem").innerText',
  )
  await fill('#edit-groupMessage', '')
  await click('#previewEdits')
  await expect('!!document.querySelector("[data-h=editSquash]")')
  const message = await js(
    'document.querySelector(".squashed-text").textContent',
  )
  assert.match(
    message,
    /^Preserve loop points on export\n\nSnap timeline ticks.*\n\nKeep markers.*\n\nRefs: #148$/,
  )
  await shot('squash-preview')
  await click('[data-h=editSquash]')
  await expect(
    'document.activeElement.id === "edit-groupMessage" && !document.querySelector("[data-h=applyEdit]")',
  )
  assert.equal(await js('document.activeElement.value'), message)
  const edited = '\n<review> & 📝\n\n' + message
  await fill('#edit-groupMessage', edited)
  await click('#previewEdits')
  await expect('!!document.querySelector(".squashed-text")')
  assert.equal(
    await js('document.querySelector(".squashed-text").textContent'),
    edited,
  )
  await fits()
  await click('[data-h=backEdit]')
  assert.equal(
    await js('document.querySelector("#edit-groupMessage").value'),
    edited,
  )
  await toggleTail(4)
}

async function subjects({ js, click, fill, expect, fits, shot }) {
  await click('[data-h=editSubjects]')
  await expect(
    'document.activeElement.id === "subject-0" && document.querySelectorAll("[data-subject-index]").length === 4',
  )
  const title = await js('document.activeElement.value')
  assert.match(title, /^Snap timeline ticks/)
  const first = 'Retitle <marker> & 📝'
  await fill('#subject-0', first)
  await js('document.activeElement.setSelectionRange(1, 5, "backward")')
  assert.ok(await press(js, 'F1'))
  await expect(
    'document.querySelector("#helpTopic").selectedOptions[0].textContent === "Edit messages, people and dates"',
  )
  assert.ok(await press(js, 'f', { [primary]: true }))
  await fill('#helpQuery', 'edit shown subjects')
  await expect(
    'document.querySelector("#helpText mark").textContent.toLowerCase() === "edit"',
  )
  await click('#helpReturn')
  assert.deepEqual(
    await js(
      '[document.activeElement.id, document.activeElement.selectionStart, document.activeElement.selectionEnd, document.activeElement.selectionDirection]',
    ),
    ['subject-0', 1, 5, 'backward'],
  )
  assert.ok(await press(js, 'Enter'))
  await expect(
    'document.activeElement.id === "subject-1" && document.activeElement.selectionEnd === document.activeElement.value.length',
  )
  await fill('#subject-1', 'Reword second')
  assert.ok(await press(js, 'Enter', { shiftKey: true }))
  await expect('document.activeElement.id === "subject-0"')
  await fits()
  await shot('edit-subjects')
  assert.ok(await press(js, 'Enter', { [primary]: true }))
  await expect('!!document.querySelector(".edit-review")')
  const after = await js(
    '[...document.querySelectorAll(".change-set > div + div pre")].map(el => el.textContent)',
  )
  assert.ok(
    after.some(
      (text) =>
        text.startsWith(first + '\n\nKeep markers') &&
        text.endsWith('\n\nRefs: #148\n'),
    ),
  )
  assert.ok(after.some((text) => text.startsWith('Reword second\n')))
  await click('[data-h=backEdit]')
  await expect('!!document.querySelector("#subject-0")')
  assert.equal(await js('document.querySelector("#subject-0").value'), first)
  await click('[data-h=resetSubject][data-index="0"]')
  assert.equal(await js('document.activeElement.value'), title)
  await click('[data-h=resetSubject][data-index="1"]')
  await click('[data-h=doneSubjects]')
  await expect(
    'document.activeElement.dataset.h === "editSubjects" && !document.querySelector("[data-h=nextOverride]")',
  )
  await click('[data-h=browseScope]')
  await fill('#scopeFind', 'timeline ticks')
  await click('[data-h=editShownSubjects]')
  await expect(
    'document.activeElement.id === "subject-0" && document.querySelectorAll("[data-subject-index]").length === 1',
  )
  await fill('#subject-0', first)
  await findHere(js, '#subject-0', 'scopeFind')
  assert.equal(await js('document.activeElement.value'), 'timeline ticks')
  await fill('#scopeFind', 'retitle <MARKER>')
  assert.equal(
    await js('document.querySelector("#scopeResults small")?.textContent'),
    'Draft · ' + first,
  )
  await click('[data-h=editShownSubjects]')
  await expect('document.activeElement.id === "subject-0"')
  assert.equal(await js('document.activeElement.value'), first)
  await click('.subject-entry [data-h=chooseScope]')
  await expect(
    'document.querySelector("#edit-message")?.value.includes("Refs: #148")',
  )
  assert.ok(
    await js(
      `document.querySelector("#edit-message").value.startsWith(${JSON.stringify(first)})`,
    ),
  )
  await click('[data-h=removeOverride]')
  await expect('document.querySelector("#edit-scope")?.value === "all"')
}

async function batch({ js, click, fill, changed, expect, fits, shot }) {
  await subjects({ js, click, fill, expect, fits, shot })
  await composeSquash({ js, click, fill, changed, expect, fits, shot })
  const ids = () =>
    js(
      '[...document.querySelectorAll(".edit-order code")].map(el => el.textContent)',
    )
  await changed('#edit-operation', 'reorder')
  await expect(
    'document.querySelector(".structure-issue")?.innerText.includes("is a merge")',
  )
  await shot('reorder-merge')
  const original = await ids()
  assert.equal(original.length, 4)
  await click('[data-h=moveTo][data-index="0"]')
  await changed('#edit-position', '3')
  const proposed = [...original.slice(1), original[0]]
  assert.deepEqual(await ids(), proposed)
  assert.equal(await js('document.activeElement.dataset.index'), '3')
  assert.ok(await press(js, 'z', { [primary]: true }))
  assert.deepEqual(await ids(), original)
  assert.ok(await press(js, 'Z', { [primary]: true, shiftKey: true }))
  assert.deepEqual(await ids(), proposed)
  await fits()
  // A proposed order belongs only to Reorder, even after switching modes.
  await changed('#edit-operation', 'squash')
  assert.deepEqual(await ids(), original)
  await fill('#edit-groupMessage', 'Squash only')
  await changed('#edit-operation', 'fixup')
  assert.deepEqual(await ids(), original)
  await changed('#edit-operation', 'reorder')
  assert.deepEqual(await ids(), proposed)
  await click('[data-h=moveUp][data-index="1"]')
  assert.equal(await js('document.activeElement.dataset.index'), '0')
  await click('[data-h=resetOrder]')
  assert.deepEqual(await ids(), original)
  await changed('#edit-operation', 'edit')
  await click('[data-h=scopeNext]')
  await expect('document.querySelector("#edit-scope").selectedIndex === 1')
  assert.equal(
    await js(
      'document.querySelector("#overrideNote").textContent.includes("Reset this override")',
    ),
    false,
  )
  const value = '\n<untouched> & 📝\n\nBody'
  await fill('#edit-message', value)
  await expect('!!document.querySelector("[data-h=removeOverride]")')
  await changed('#edit-operation', 'squash')
  await click('[data-action=findActions]')
  await fill('#jumpQuery', 'View current draft')
  await expect('!!document.querySelector("#jump-0 [data-pick]")')
  await click('#jump-0 [data-pick]')
  await expect('document.querySelector("#draftPreview").open')
  await expect(
    'document.querySelector(".draft-details").textContent.includes("Squash only") && !document.querySelector("#draftQuery")',
  )
  await click('[data-draft-inactive]')
  await expect(
    'document.activeElement.id === "draftQuery" && document.querySelector(".draft-switch").innerText.includes("excluded")',
  )
  await fill('#draftQuery', 'untouched')
  await expect(
    'document.querySelector(".draft-details mark")?.textContent === "untouched"',
  )
  assert.equal(
    await js(
      'document.querySelector(".draft-details mark").closest("bdi").textContent',
    ),
    value,
  )
  await shot('draft-inactive')
  await click('[data-draft-inactive]')
  await expect(
    'document.activeElement.hasAttribute("data-draft-inactive") && !document.querySelector("#draftQuery")',
  )
  await click('[data-draft-close]')
  assert.equal(
    await js('document.querySelector("#edit-groupMessage").value'),
    'Squash only',
  )
  await changed('#edit-operation', 'edit')
  assert.equal(await js('document.querySelector("#edit-message").value'), value)
  await click('[data-action=findActions]')
  await fill('#jumpQuery', 'View current draft')
  await expect('!!document.querySelector("#jump-0 [data-pick]")')
  await click('#jump-0 [data-pick]')
  await expect(
    'document.querySelector("#draftPreview").open && document.querySelector(".draft-details").innerText.includes("Unused combined message")',
  )
  await fill('#draftFind', 'Squash only')
  await expect(
    'document.querySelector(".draft-details mark")?.textContent === "Squash only"',
  )
  await click('[data-draft-close]')
  await findHere(js, '#edit-message', 'scopeFind')
  await changed('#scopeKind', 'overrides')
  await expect(
    'document.querySelectorAll("[data-h=chooseScope]").length === 1 && !document.querySelector("[data-h=toggleSkip]")',
  )
  await click('[data-h=browseScope]')
  assert.equal(await js('document.activeElement.dataset.h'), 'browseScope')
  await click('#edit-changeAuthor')
  assert.equal(await js('document.querySelector("#edit-message").value'), value)
  await fill('#edit-author', 'Ada & Jay')
  await fill('#edit-email', 'ada@example.test')
  await click('#edit-changeCommitter')
  await click('[data-h=copyAuthor]')
  assert.deepEqual(
    await js(
      '[document.querySelector("#edit-committer").value, document.querySelector("#edit-committerEmail").value]',
    ),
    ['Ada & Jay', 'ada@example.test'],
  )
  await changed('#edit-dateMode', 'both')
  await fill('#edit-authorTime', '2024-02-29T10:15:33')
  await fill('#edit-authorZone', '+0545')
  await click('[data-h=copyAuthorTime]')
  assert.deepEqual(
    await js(
      '[document.querySelector("#edit-commitTime").value, document.querySelector("#edit-commitZone").value]',
    ),
    ['2024-02-29T10:15:33', '+0545'],
  )
  await click('[data-h=scopeNext]')
  await expect('document.querySelector("#edit-scope").selectedIndex === 2')
  await click('[data-h=scopePrevious]')
  assert.equal(await js('document.querySelector("#edit-message").value'), value)
  await click('[data-h=scopeAll]')
  await click('[data-h=nextOverride]')
  assert.equal(await js('document.querySelector("#edit-message").value'), value)
  await fill('#edit-email', 'ada.example.test')
  await click('[data-h=scopeAll]')
  await click('#previewEdits')
  await expect(`document.activeElement.id === 'edit-email' &&
    document.activeElement.getAttribute('aria-invalid') === 'true' &&
    document.querySelector('#editProblem').innerText.includes('author email')`)
  assert.equal(await js('document.querySelector("#edit-message").value'), value)
  await fits()
  await fill('#edit-trailer', 'missing separator')
  await click('#previewEdits')
  await expect('document.activeElement.id === "edit-trailer"')
  assert.deepEqual(
    await js(
      '[...document.querySelectorAll("#editForm [aria-invalid=true]")].map(el=>el.id)',
    ),
    ['edit-trailer'],
  )
  await fill('#edit-email', 'ada@example.test')
  assert.ok(await js('!!document.querySelector("#editProblem").textContent'))
  await fill('#edit-trailer', '')
  await expect(`!document.querySelector('#editProblem').textContent &&
    !document.querySelector('#edit-email').hasAttribute('aria-invalid')`)
  await click('[data-h=removeOverride]')
  await expect(
    'document.querySelector("#edit-scope").value === "all" && !document.querySelector("[data-h=nextOverride]")',
  )
  await click('[data-h=undoReset]')
  await click('[data-h=nextOverride]')
  assert.equal(await js('document.querySelector("#edit-message").value'), value)
  assert.equal(
    await js('document.querySelector("#edit-email").value'),
    'ada@example.test',
  )
  await click('[data-h=removeOverride]')
  await click('[data-h=browseScope]')
  await fill('#scopeFind', '@')
  await expect('document.querySelectorAll("#scopeResults small").length === 4')
  await click('[data-h=skipShown]')
  await expect(
    'document.activeElement.id === "scopeKind" && document.querySelector("#edit-scope").options[0].innerText.includes("0 of 4")',
  )
  await click('[data-h=rejoinShown]')
  await expect(
    '!document.querySelector("[data-h=nextOverride], [data-h=undoReset]")',
  )
  await click('[data-h=browseScope]')
  await fits()
}

async function review({
  js,
  click,
  fill,
  changed,
  expect,
  fits,
  shot,
  clipboardText,
}) {
  const count = () =>
    js('document.querySelectorAll(".impact-list article").length')
  const all = await count()
  assert.ok(all >= 4)
  await changed('#impactKind', 'messages')
  await fill('#impactFind', 'batch: ')
  await changed('#impactSide', 'after')
  assert.equal(await count(), 4)
  const visibleIds = () =>
    js(
      '[...document.querySelectorAll("[data-view-impact]")].map(el=>el.dataset.viewImpact)',
    )
  const editedIds = await visibleIds()
  await click('[data-h=copyImpacts]')
  await expect(
    `document.querySelector('#toast').textContent === 'Copied 4 original commit IDs.'`,
  )
  assert.equal(clipboardText(), editedIds.join('\n'))
  await click('.impact-list article:nth-child(3) [data-h=copyImpact]')
  await expect(
    `document.querySelector('#toast').textContent === 'Original commit ID copied.'`,
  )
  assert.equal(clipboardText(), editedIds[2])
  await changed('#impactSide', 'before')
  assert.equal(await count(), 0)
  assert.equal(
    await js('!!document.querySelector("[data-h=copyImpacts]")'),
    false,
  )
  await expect(
    'document.querySelector("#applyScope").innerText.includes("Apply all edits")',
  )
  await click('[data-h=clearImpacts]')
  assert.equal(await js('document.querySelector("#impactSide").value'), 'all')
  await changed('#impactKind', 'messages')
  await fill('#impactFind', 'TImeline tICKs')
  await findHere(js, '.edit-review h2', 'impactFind')
  assert.equal(await count(), 1)
  assert.equal(
    await js('document.querySelector(".change-set mark").textContent'),
    'batch: ',
  )
  await expect(
    'document.querySelector(".impact-count").innerText.includes("Apply still covers all")',
  )
  await fill('#impactFind', '<img src=x>')
  assert.equal(await count(), 0)
  assert.equal(
    await js('document.querySelector(".edit-stats strong").textContent'),
    '4',
  )
  await fits()
  await click('[data-h=clearImpacts]')
  assert.equal(await count(), all)
  assert.equal(await js('document.activeElement.id'), 'impactFind')
  assert.equal(await press(js, 'v'), false)
  assert.equal(await press(js, 'n'), false)
  assert.ok(await press(js, 'Enter'))
  await expect(
    'document.activeElement.matches(".impact-list article:first-child")',
  )
  await js(
    'getSelection().selectAllChildren(document.activeElement.querySelector("header"))',
  )
  assert.ok(await js('getSelection().toString().length > 0'))
  assert.equal(await press(js, 'c', { [primary]: true }), false)
  await js('getSelection().removeAllRanges()')
  assert.ok(await press(js, 'c', { [primary]: true }))
  await expect(
    `document.querySelector('#toast').textContent === 'Original commit ID copied.'`,
  )
  assert.equal(clipboardText(), (await visibleIds())[0])
  assert.ok(await press(js, 'j'))
  await expect(
    'document.activeElement.matches(".impact-list article:nth-child(2)")',
  )
  assert.ok(await press(js, 'k'))
  assert.ok(await press(js, 'v'))
  await expect(
    'document.querySelector(".impact-list article:first-child [data-view-impact]").checked',
  )
  assert.ok(await press(js, 'v', { repeat: true }))
  await click('[data-h=firstUnviewed]')
  await expect(
    'document.activeElement.matches(".impact-list article:nth-child(2)")',
  )
  assert.ok(await press(js, 'N', { shiftKey: true }))
  await expect(
    'document.activeElement.matches(".impact-list article:last-child")',
  )
  assert.ok(await press(js, 'n'))
  await expect(
    'document.activeElement.matches(".impact-list article:nth-child(2)")',
  )
  await click('#impactHideViewed')
  assert.equal(await count(), all - 1)
  await click('[data-h=copyImpacts]')
  await expect(
    `document.querySelector('#toast').textContent === 'Copied ${all - 1} original commit IDs.'`,
  )
  assert.equal(clipboardText(), (await visibleIds()).join('\n'))
  await expect(
    'document.querySelector("#applyScope").innerText.includes("Apply all edits")',
  )
  await findHere(js, '.edit-review h2', 'impactFind')
  assert.ok(await press(js, 'Enter'))
  assert.ok(await press(js, 'v'))
  assert.equal(await count(), all - 2)
  await expect(
    'document.activeElement.matches(".impact-list article:first-child [data-view-impact]")',
  )
  await click('[data-h=clearImpacts]')
  assert.equal(await count(), all)
  await expect(
    'document.querySelectorAll("[data-view-impact]:checked").length === 2 && !document.querySelector("#impactHideViewed").checked',
  )
  await fits()

  // Follow a filtered result back to the same commit. Exclude it, then
  // change just its prefix and inspect that exception in a fresh preview.
  await fill('#impactFind', 'TImeline tICKs')
  const edit = '.impact-list [data-h=editImpact]'
  const id = await js(`document.querySelector('${edit}').dataset.id`)
  await click(edit)
  await expect(`document.activeElement.id === 'edit-scope' &&
    document.activeElement.value === '${id}' && !document.querySelector('[data-h=applyEdit]')`)
  await click('[data-h=skipGroup]')
  await expect(
    `document.querySelector('#overrideNote').textContent.includes('No direct edits')`,
  )
  await click('#previewEdits')
  await expect(
    `document.querySelector('.review-skipped')?.innerText.includes('3 of 4')`,
  )
  await expect(
    'document.querySelector("#impactProgress").textContent.startsWith("Viewed 0 of ")',
  )
  assert.equal(await js(`document.querySelectorAll('${edit}').length`), 3)
  assert.equal(
    await js(
      `document.querySelector('[data-h=editImpact][data-id="${id}"]') === null`,
    ),
    true,
  )
  await changed('#impactKind', 'skipped')
  assert.equal(await count(), 1)
  await expect(
    'document.querySelector(".impact-list header")?.innerText.includes("Skipped · parent changed")',
  )
  await shot('review-skipped')
  await click('[data-h=backEdit]')
  await click('[data-h=browseScope]')
  await shot('manage-group')
  await changed('#scopeKind', 'group')
  await click('[data-h=toggleSkip][data-index="1"]')
  await expect(
    'document.activeElement.matches(`[data-h=toggleSkip][data-index="2"]`)',
  )
  await changed('#scopeKind', 'skipped')
  await click('[data-h=toggleSkip][data-index="1"]')
  await expect(
    'document.activeElement.matches(`[data-h=toggleSkip][data-index="0"]`)',
  )
  const toggle = '[data-h=toggleSkip]'
  await expect(
    'document.querySelector("[data-h=toggleSkip]")?.textContent === "Rejoin"',
  )
  await click(toggle)
  await expect(
    'document.activeElement.id === "scopeKind" && !document.querySelector("[data-h=toggleSkip]")',
  )
  assert.equal(
    await js('document.querySelector("#edit-message").value'),
    'batch: ',
  )
  await changed('#scopeKind', 'group')
  await fill('#scopeFind', 'timeline ticks')
  await fits()
  await click(toggle)
  await expect(
    'document.querySelector("#edit-scope").options[0].innerText.includes("3 of 4")',
  )
  await changed('#scopeKind', 'all')
  await expect(
    'document.querySelector("[data-h=toggleSkip]")?.textContent === "Rejoin"',
  )
  await click('[data-h=browseScope]')
  await changed('#edit-mode', 'prefix')
  await fill('#edit-message', 'custom: ')
  await click('#previewEdits')
  await expect(
    `!!document.querySelector('#impactKind option[value=overrides]')`,
  )
  await changed('#impactKind', 'overrides')
  assert.equal(await count(), 1)
  assert.equal(await js(`document.querySelector('${edit}').dataset.id`), id)
  await click(edit)
  await expect(`document.querySelector('#edit-message')?.value === 'custom: '`)
  await click('[data-h=removeOverride]')
  assert.equal(
    await js('document.querySelector("#edit-message").value'),
    'batch: ',
  )
  await click('#previewEdits')
  await expect(
    `document.querySelectorAll('.impact-list article').length === ${all}`,
  )
}

async function split({ js, click, fill, changed, expect, fits, win, shot }) {
  const paths = () =>
    js(
      '[...document.querySelectorAll("[data-path-index]:checked")].map(el => el.nextElementSibling.textContent)',
    )
  const preview = '[data-h=splitPatch]'
  const close = async () => {
    await click('#splitClose')
    await expect('!document.querySelector("#splitPatch")')
  }
  await shot('split-editor')
  await click(preview)
  await expect(`document.activeElement.matches('#splitPatch .patch') &&
    document.querySelector('#splitPatch .patch-title bdi').textContent === 'timeline.test.ts' &&
    document.querySelectorAll('#splitPatch .code-line').length === 800 &&
    document.querySelector('#splitEarlier').disabled &&
    document.querySelector('#splitPatch .split-count strong').textContent === '0 in first · 2 in second' &&
    document.querySelector('#splitPatch [aria-pressed=true]').value === '2'`)
  await atMaxZoom({ win, js, expect }, 'Split patch')
  const nextTop = await js(
    'document.querySelector("#splitNext").getBoundingClientRect().top',
  )
  await click('#splitMore')
  await expect(`document.querySelector('#splitPatch .patch').innerText.includes('qol-tail-marker') &&
    !document.querySelector('#splitEarlier').disabled`)
  for (let page = 2; page <= 4; page++) await click('#splitMore')
  await expect(`document.querySelector('#splitPatch .patch').innerText.includes('qol-final-marker') &&
    document.querySelector('#splitMore').disabled &&
    document.querySelectorAll('#splitPatch .code-line').length <= 800`)
  await click('#splitEarlier')
  assert.equal(await js('document.querySelector("#splitMore").disabled'), false)
  assert.ok(await press(js, 'f', { [primary]: true }))
  await expect('document.activeElement.id === "splitPatchFind"')
  for (const key of ['j', 'k', '1', '2'])
    assert.equal(await press(js, key), false)
  await fill('#splitPatchFind', 'QOL-')
  assert.ok(await press(js, 'Enter'))
  await expect(`document.activeElement.id === 'splitPatchFind' &&
    document.querySelector('#splitMatches').textContent === '1 of 2' &&
    document.querySelector('#splitPatch .current-hit strong').textContent === 'qol-' &&
    document.querySelector('#splitPatch .current-hit').textContent.includes('qol-tail-marker')`)
  assert.ok(await press(js, 'F3', { shiftKey: true }))
  await expect(`document.querySelector('#splitMatches').textContent === '2 of 2' &&
    document.querySelector('#splitPatch .current-hit').textContent.includes('qol-final-marker') &&
    document.querySelector('#splitMore').disabled`)
  await click('#splitFindNext')
  await expect(
    `document.querySelector('#splitMatches').textContent === '1 of 2'`,
  )
  await fill('#splitPatchFind', '<b id=fake>')
  await click('#splitFindPrevious')
  await expect(`document.querySelector('#splitMatches').textContent === 'No matches' &&
    !document.querySelector('#splitPatch .current-hit, #fake')`)
  const savedTop = await js(`(() => {
    const patch = document.querySelector('#splitPatch .patch')
    patch.focus()
    patch.scrollTop = 196
    return patch.scrollTop
  })()`)
  assert.ok(savedTop > 0)
  assert.ok(await press(js, 'j'))
  await expect(`document.querySelector('#splitPatch .patch-title bdi').textContent === 'timeline.ts' &&
    document.querySelector('#splitPatch .patch').scrollTop === 0 &&
    document.querySelector('#splitPatchFind').value === '' &&
    document.querySelector('#splitPatch .add mark').innerText.includes('step = 1') &&
    !document.querySelector('#splitPatch .patch button') &&
    document.querySelector('#splitPatch .split-paging').hidden`)
  assert.equal(
    await js(
      'document.querySelector("#splitNext").getBoundingClientRect().top',
    ),
    nextTop,
  )
  await fill('#splitPatchFind', 'number, step = 1')
  await js('document.querySelector("#splitPatchFind").focus()')
  assert.ok(await press(js, 'Enter', { shiftKey: true }))
  await expect(`document.querySelector('#splitMatches').textContent === '1 of 1' &&
    document.querySelector('#splitPatch .current-hit mark').innerText.includes('step = 1')`)
  assert.ok(await press(js, 'Escape'))
  await expect(`document.querySelector('#splitPatchFind').value === '' &&
    document.activeElement.matches('#splitPatch .patch') &&
    !document.querySelector('#splitPatch .hit')`)
  assert.ok(await press(js, '1'))
  assert.ok(await press(js, '2', { repeat: true }))
  assert.equal(await press(js, '2', { [primary]: true }), false)
  await expect(`document.querySelector('#splitPatch [aria-pressed=true]').value === '1' &&
    document.querySelector('#splitPatch .split-count strong').textContent === '1 in first · 1 in second'`)
  await shot('split-patch')
  const size = win.getSize()
  win.setSize(820, 640)
  await expect('innerWidth < 850')
  assert.ok(await press(js, 'k'))
  await expect(`document.querySelector('#splitPatch [aria-pressed=true]').value === '2' &&
    document.querySelector('#splitPatch .patch').scrollTop === ${savedTop} &&
    document.querySelector('#splitPatch .split-paging span').textContent === 'Patch rows 801–1600' &&
    document.querySelector('#splitPatch').scrollWidth <= document.querySelector('#splitPatch').clientWidth+1 &&
    document.querySelector('#splitPatch footer').getBoundingClientRect().bottom <= innerHeight`)
  await shot('split-patch-small')
  await click('#splitPrevious')
  await js(`document.querySelector('#splitClose').click()
    document.activeElement.click()`)
  await expect(`document.querySelectorAll('#splitPatch').length === 1 &&
    document.querySelector('#splitPatch[open] .patch-title bdi').textContent === 'timeline.ts'`)
  win.focus()
  for (const type of ['keyDown', 'keyUp'])
    win.webContents.sendInputEvent({ type, keyCode: 'Escape' })
  await expect('!document.querySelector("#splitPatch")')
  assert.deepEqual(await paths(), ['timeline.ts'])
  await expect(
    `document.activeElement.matches('[data-h=splitPatch][data-index="1"]')`,
  )
  assert.ok(await press(js, 'z', { [primary]: true }))
  assert.deepEqual(await paths(), [])
  win.setSize(...size)
  await expect('innerWidth > 1250')
  await fill('#splitFind', 'TIMELINE.TEST')
  await findHere(js, '#edit-groupMessage', 'splitFind')
  await click('[data-h=includePaths]')
  assert.deepEqual(await paths(), ['timeline.test.ts'])
  await js('document.querySelector("#splitFind").focus()')
  assert.equal(await press(js, 'z', { [primary]: true }), false)
  await click('[data-h=undoStructure]')
  assert.deepEqual(await paths(), [])
  assert.equal(
    await js('document.querySelector("#splitFind").value'),
    'TIMELINE.TEST',
  )
  await click('[data-h=redoStructure]')
  assert.deepEqual(await paths(), ['timeline.test.ts'])
  await click('#previewEdits')
  await expect(`document.activeElement.id === 'edit-groupMessage' &&
    document.querySelector('#editProblem').innerText.includes('first commit')`)
  await fill('#splitFind', 'timeline.ts')
  await click('[data-h=invertPaths]')
  await expect(
    'document.querySelector(".split-count").textContent.includes("2 in first · 0 in second")',
  )
  await click('[data-h=excludePaths]')
  assert.deepEqual(await paths(), [])
  assert.equal(
    await js('document.querySelector(".split-count strong").textContent'),
    '1 in first · 1 in second',
  )
  await fill('#splitFind', '')
  assert.deepEqual(await paths(), ['timeline.test.ts'])
  const testFile = await js(
    'document.querySelector("[data-path-index]:checked").dataset.pathIndex',
  )
  await changed('#splitPart', 'first')
  await expect('document.querySelectorAll("[data-path-index]").length === 1')
  await click(preview)
  assert.ok(await js('!document.querySelector("#splitNext, #splitPrevious")'))
  await click('#splitPatch [value="2"]')
  await close()
  await expect(
    'document.activeElement.id === "splitPart" && !!document.querySelector("#noSplitPaths")',
  )
  await changed('#splitPart', 'second')
  await expect('document.querySelectorAll("[data-path-index]").length === 2')
  await changed('#splitPart', 'all')
  await click(`[data-path-index="${testFile}"]`)
  await changed('#splitPart', 'first')
  await click('[data-h=excludePaths]')
  await expect(
    'document.activeElement.id === "splitPart" && !!document.querySelector("#noSplitPaths")',
  )
  await changed('#splitPart', 'second')
  await expect('document.querySelectorAll("[data-path-index]").length === 2')
  await click(`[data-path-index="${testFile}"]`)
  await expect(`document.activeElement.matches('[data-path-index]') &&
    document.activeElement.nextElementSibling.textContent === 'timeline.ts'`)
  await fits()
  await changed('#splitPart', 'all')
  assert.deepEqual(await paths(), ['timeline.test.ts'])
  await fill('#splitFind', 'no such path')
  await expect('document.querySelector("[data-h=includePaths]").disabled')
  assert.equal(
    await js(
      'document.querySelector("#splitFind").dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true, cancelable:true}))',
    ),
    false,
  )
  await fits()
  await fill('#splitFind', '')
  await click('[data-h=excludePaths]')
  assert.deepEqual(await paths(), [])
  await fill('#edit-groupMessage', 'Title 📝\nBody')
  await expect(
    'document.querySelector("#messageInfo").textContent.includes("7 characters") && document.querySelector("#messageInfo").textContent.includes("blank line")',
  )
}

module.exports = { batch, review, split, press }
