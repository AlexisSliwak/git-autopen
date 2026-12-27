const assert = require('node:assert/strict')

// The three backups are the original tip, the edited tip saved by Undo,
// and the original saved again by Redo. All three have the same tree.
async function exercise({
  js,
  text,
  click,
  fill,
  expect,
  shot,
  original,
  edited,
}) {
  const inspect = '[data-action=inspectBackup]'
  const previous = '[data-action=comparePreviousBackup]'
  const open = async () => {
    await js('document.querySelector("[data-h=compareDetails]").focus()')
    await click('[data-h=compareDetails]')
    await text('Compare tip commits')
  }
  const close = async () => {
    await click('#tipComparison [aria-label="Close comparison"]')
    await expect(`!document.querySelector('#tipComparison') &&
      document.activeElement.dataset.h === 'compareDetails'`)
  }
  const ids = () =>
    js(`Array.from(document.querySelectorAll('#tipComparison thead code'),
    (el) => el.textContent)`)

  await click('[data-page=workspace]')
  await text('Show saved tip')
  await click('[data-action=showLastBackup]')
  await expect(
    'document.activeElement.closest(".backup-item")?.querySelector(".backup-badge")?.innerText.includes("Undo source")',
  )
  await click('.backup-item:last-child ' + inspect)
  await text('Archive revision 246')
  await expect('!document.querySelector("[data-action=comparePreviousBackup]")')
  await fill('#backupQuery', original)
  await text('2 backups')
  await click(inspect)
  await text('Compare previous tip')
  await expect(
    `document.querySelector('.backup-previous code').textContent === '${edited.slice(0, 12)}'`,
  )
  await click('[data-action=olderBackup]')
  await expect(`document.querySelector('#backupPreview pre')?.textContent === 'Reviewed archive' &&
    document.querySelector('#backupQuery').value === '' &&
    document.querySelectorAll('.backup-item').length === 3`)
  await click('[data-action=newerBackup]')
  await expect(`document.querySelector('#backupPreview pre')?.textContent === 'Archive revision 246' &&
    !document.querySelector('[data-action=newerBackup]')`)
  await click('[data-action=restoreBackupFilters]')
  await expect(`document.querySelector('#backupQuery').value === '${original}' &&
    document.querySelectorAll('.backup-item').length === 2 &&
    document.activeElement.matches('[data-action=inspectBackup][aria-expanded=true]')`)
  await click(previous)
  await text('No file changes')
  await open()
  await text('1 field differs')
  assert.deepEqual(await ids(), [edited, original])
  assert.deepEqual(
    await js(`Array.from(document.querySelectorAll('#tipComparison tbody tr'))
      .filter((row) => row.offsetHeight).map((row) =>
        Array.from(row.cells, (cell) => cell.textContent.trim()))`),
    [['Message', 'Reviewed archive', 'Archive revision 246']],
  )
  await click('#showMatchingTips')
  await expect(`document.querySelector('#tipComparison .matching').offsetHeight > 0 &&
    document.querySelector('#tipComparison').scrollWidth <= document.querySelector('#tipComparison').clientWidth + 1`)
  await shot('backup-commit-details')
  await close()
  await click('[data-h=swap]')
  await text('No file changes')
  await open()
  await text('1 field differs')
  assert.deepEqual(await ids(), [original, edited])
  await close()
  await click('[data-page=backups]')
  await text('2 backups')
  await expect(`document.querySelector('#backupQuery').value === '${original}' &&
    !!document.querySelector('[data-action=comparePreviousBackup]')`)
  await click(inspect)
  await click('[data-action=clearBackups]')
  await text('3 backups')
  await click('[data-action=backupFilters]')
  await click('#distinctBackups')
  await expect('document.querySelectorAll(".backup-item").length === 2')
  assert.deepEqual(
    await js(
      'Array.from(document.querySelectorAll(".backup-item .backup-meta + .backup-id code"), el => el.textContent)',
    ),
    [original, edited],
  )
  await click('#latestBackup')
  await expect(
    '!document.querySelector("#distinctBackups").checked && document.querySelectorAll(".backup-item").length === 1',
  )
  await click('#distinctBackups')
  await expect(
    '!document.querySelector("#latestBackup").checked && document.querySelectorAll(".backup-item").length === 2',
  )
  await shot('backup-distinct')
  await click('[data-action=clearBackups]')
  await click('[data-action=backupFilters]')
  await text('3 backups')

  // An unexpected detail response must never be shown under a different ID.
  await click('[data-action=compareBackup]')
  await text('No file changes')
  const { Workspace } = require('../../desktop/workspace.cjs')
  const request = Workspace.prototype.request
  try {
    Workspace.prototype.request = function (name, ...args) {
      if (name === 'compare-details' && args[0] === original)
        return request.call(this, name, edited, args[1])
      return request.call(this, name, ...args)
    }
    await open()
    await text('Unexpected commit')
    await expect('!document.querySelector("#tipComparison table")')
    await close()

    Workspace.prototype.request = async function (name, ...args) {
      const fields = await request.call(this, name, ...args)
      if (name === 'compare-details') {
        fields[12] = '<review>\r\n'
        fields[25] = '<review>\n'
      }
      return fields
    }
    await open()
    await text('Message (whitespace only)')
    assert.deepEqual(
      await js(`Array.from(document.querySelectorAll('#tipComparison .different td'),
        (cell) => cell.textContent)`),
      ['"<review>\\r\\n"', '"<review>\\n"'],
    )
    await close()
  } finally {
    Workspace.prototype.request = request
  }
  await open()
  await text('HEAD at comparison')
  assert.deepEqual(await ids(), [original, edited])
  await close()
  await click('[data-h=expand]')
  await click('[data-h=details]')
  await text('Reviewed archive')
  await click('[data-page=backups]')
  await text('3 backups')
}

module.exports = { exercise }
