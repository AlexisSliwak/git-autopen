const assert = require('node:assert/strict')

async function batch({ js, click, fill, changed, expect, fits }) {
  const ids = () =>
    js(
      '[...document.querySelectorAll(".edit-order code")].map(el => el.textContent)',
    )
  await changed('#edit-operation', 'reorder')
  const original = await ids()
  assert.equal(original.length, 4)
  await click('[data-h=moveTo][data-index="0"]')
  await changed('#edit-position', '3')
  const proposed = [...original.slice(1), original[0]]
  assert.deepEqual(await ids(), proposed)
  assert.equal(await js('document.activeElement.dataset.index'), '3')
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
  await click('[data-h=removeOverride]')
  await expect(
    'document.querySelector("#edit-scope").value === "all" && !document.querySelector("[data-h=nextOverride]")',
  )
  await fits()
}

async function review({ js, click, fill, changed, expect, fits }) {
  const count = () =>
    js('document.querySelectorAll(".impact-list article").length')
  const all = await count()
  assert.ok(all >= 4)
  await changed('#impactKind', 'messages')
  await fill('#impactFind', 'TImeline tICKs')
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
}

async function split({ js, click, fill, expect, fits }) {
  const paths = () =>
    js(
      '[...document.querySelectorAll("[data-path-index]:checked")].map(el => el.nextElementSibling.textContent)',
    )
  await fill('#splitFind', 'TIMELINE.TEST')
  await click('[data-h=includePaths]')
  assert.deepEqual(await paths(), ['timeline.test.ts'])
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

module.exports = { batch, review, split }
