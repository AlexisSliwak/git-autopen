const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { dialog, shell } = require('electron')

async function exercise({
  win,
  js,
  click,
  text,
  fill,
  expect,
  waitFor,
  clipboardText,
  shot,
}) {
  const mod =
    process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true }
  const key = (key, modifiers = mod) =>
    js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({ key, ...modifiers, bubbles: true, cancelable: true })}))`,
    )
  const find = async (name) => {
    await key('k')
    await expect(
      'document.querySelector("#finder").open && document.querySelector("[data-mode=actions]").getAttribute("aria-pressed")==="true"',
    )
    await fill('#jumpQuery', name)
    await expect('!!document.querySelector("#jump-0 [data-pick]")')
    await key('Enter', {})
    await expect('!document.querySelector("#finder").open')
  }
  const preview = async () => {
    await click('.hero [data-action=preview]')
    await text('Review and sign')
  }
  await text('Open a Git repository')
  await click('.hero [data-action=pick]')
  await text('Workspace draft source')
  await click('.graph-footer [data-h=edit]')
  await text('Commit message')
  await fill('#edit-message', 'Keep this private text')
  await js(`(() => {
    const message = document.querySelector('#edit-message')
    message.focus()
    message.setSelectionRange(5, 9, 'backward')
  })()`)
  await key('k')
  await expect('document.activeElement.id === "jumpQuery"')
  await fill('#jumpQuery', 'History')
  await click('#finderClose')
  await expect('document.activeElement.id === "edit-message"')
  assert.deepEqual(
    await js(
      '[document.activeElement.value, document.activeElement.selectionStart, document.activeElement.selectionEnd, document.activeElement.selectionDirection]',
    ),
    ['Keep this private text', 5, 9, 'backward'],
  )
  await click('[data-page=workspace]')
  await text('Saved locally')
  await shot('draft-overview')
  await click('[data-action=copyPath]')
  const state = await js('window.autopen.state()')
  await waitFor(() => clipboardText() === state.repo.dir)
  await click('[data-action=exportDraft]')
  await expect(
    'document.querySelector("#toast").textContent.includes("Draft exported")',
  )
  const file = path.join(
    process.env.AUTOPEN_TEST_DATA,
    'git-autopen-draft.json',
  )
  const exported = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.equal(exported.history.common.message, 'Keep this private text')
  await click('[data-action=resumeEditor]')
  await text('Commit message')
  await click('#previewEdits')
  await text('READ-ONLY PREVIEW')
  await key('p', { ...mod, shiftKey: true })
  await expect(
    'document.activeElement.matches(".edit-review h2") && !document.querySelector("#plan")',
  )
  await click('[data-h=backEdit]')
  await click('[data-h=discardEdit]')
  await expect('!document.querySelector("#editForm")')
  await click('[data-page=workspace]')
  await text('Preview history')
  await preview()
  await click('[data-action=copyPlan]')
  await waitFor(() => clipboardText().includes('History preview'))
  assert.ok(clipboardText().includes(exported.history.tip))
  assert.ok(clipboardText().includes(state.repo.profile.fingerprint))
  assert.doesNotMatch(clipboardText(), /Keep this private text/)
  const open = dialog.showOpenDialog
  try {
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] })
    await click('[data-action=importDraft]')
    await text('Review and sign')
  } finally {
    dialog.showOpenDialog = open
  }
  const stale = {
    ...exported,
    history: { ...exported.history, tip: 'f'.repeat(40) },
  }
  await fs.writeFile(file, JSON.stringify(stale))
  await click('[data-action=importDraft]')
  await text('This draft belongs to')
  assert.ok(await js('!document.querySelector("[data-action=apply]")'))
  await preview()
  await click('[data-page=history]')
  await text('Workspace draft source')
  await click('.graph-footer [data-h=edit]')
  await text('Commit message')
  await click('[data-page=workspace]')
  await text('History editor open')
  assert.ok(await js('!document.querySelector("[data-action=apply]")'))
  await click('[data-action=resumeEditor]')
  await text('Commit message')
  await click('#previewEdits')
  await text('Choose what to change')
  await click('[data-h=details]')
  await find('Resume history edits')
  await expect('document.activeElement.closest("#editForm") !== null')
  await click('[data-h=discardEdit]')
  await expect('!document.querySelector("#editForm")')
  await find('Import draft')
  await expect('document.activeElement.dataset.action==="importDraft"')
  await fs.writeFile(file, JSON.stringify(exported))
  await click('[data-action=importDraft]')
  await text('Commit message')
  assert.equal(
    await js('document.querySelector("#edit-message").value'),
    'Keep this private text',
  )
  assert.ok(await js('!document.querySelector("[data-h=applyEdit]")'))
  await click('[data-h=discardEdit]')
  await expect('!document.querySelector("#editForm")')
  await find('Global · Interface density')
  await expect(
    'document.activeElement.matches("[data-scope=global][data-option=density]")',
  )
  win.setSize(820, 640)
  await expect('innerWidth < 850')
  await find('Recover an original tip')
  await expect(
    'document.activeElement.matches("summary") && document.activeElement.innerText.includes("Recover an original tip")',
  )
  const opened = () =>
    js('Array.from(document.querySelectorAll(".guide-block[open]"),el=>el.id)')
  const before = await opened()
  await key('f')
  assert.equal(await js('document.activeElement.id'), 'guideQuery')
  for (const query of ['Ctrl+K', 'Cmd+K', '⌘K']) {
    await fill('#guideQuery', query)
    assert.ok(
      await js(
        'document.querySelector(".guide-list").innerText.includes("Find a page or action")',
      ),
    )
  }
  await fill('#guideQuery', '<button id="forged">')
  assert.ok(
    await js(
      '!document.querySelector("#forged") && !document.querySelector("#noTopics").hidden',
    ),
  )
  await fill('#guideQuery', 'recover original tip')
  await shot('guide-filter')
  await js('document.querySelector("#guideQuery").setSelectionRange(6,6)')
  await key('p')
  await expect('document.activeElement.id === "jumpQuery"')
  for (const type of ['keyDown', 'keyUp'])
    win.webContents.sendInputEvent({ type, keyCode: 'Escape' })
  await expect('document.activeElement.id === "guideQuery"')
  assert.deepEqual(
    await js(
      '[document.activeElement.value, document.activeElement.selectionStart, document.activeElement.selectionEnd]',
    ),
    ['recover original tip', 6, 6],
  )
  await js('document.querySelector("#guideQuery").setSelectionRange(2,5)')
  for (const expected of [true, false]) {
    await key('b')
    await expect(
      'document.body.classList.contains("rail-hidden")===' + expected,
    )
    assert.deepEqual(
      await js(
        '[document.activeElement.id,document.activeElement.selectionStart,document.activeElement.selectionEnd]',
      ),
      ['guideQuery', 2, 5],
    )
  }
  await fill('#guideQuery', '')
  assert.deepEqual(await opened(), before)
  await click('[data-action=toggleGuide]')
  assert.equal(
    (await opened()).length,
    await js('document.querySelectorAll(".guide-block").length'),
  )
  await click('[data-action=toggleGuide]')
  assert.deepEqual(await opened(), [])

  // An unreadable copy must remain untouched until the user resolves it.
  await click('.repo-switch')
  await click('#repositories [data-action=closeRepository]')
  await text('Open a Git repository')
  const copy = path.join(
    process.env.AUTOPEN_TEST_DATA,
    'draft-' + state.draftKey + '.json',
  )
  await fs.writeFile(copy, 'partial', { flag: 'wx' })
  await click('.hero [data-action=pick]')
  await text('The local recovery copy is unreadable')
  await find('Review unreadable draft')
  await expect('document.activeElement.matches(".draft-notice")')
  const reveal = shell.showItemInFolder
  let selected
  shell.showItemInFolder = (file) => {
    selected = file
  }
  try {
    await click('[data-action=revealDraft]')
    await waitFor(() => selected === copy)
  } finally {
    shell.showItemInFolder = reveal
  }
  await click('[data-action=recheckDraft]')
  await text('still unreadable')
  assert.equal(
    await js('document.querySelectorAll("main [role=alert]").length'),
    1,
  )
  assert.ok(
    await js('document.activeElement.matches(".draft-notice[role=alert]")'),
  )
  assert.equal(await fs.readFile(copy, 'utf8'), 'partial')
  await shot('draft-unreadable')
  assert.ok(
    await js(
      '!document.querySelector("[data-action=restoreWork],[data-action=exportDraft],[data-action=importDraft]")',
    ),
  )
  const restored = JSON.stringify({ ...exported, project: state.draftKey })
  await fs.writeFile(copy, restored)
  await click('[data-action=recheckDraft]')
  await text('Recover draft')
  await expect('document.activeElement.dataset.action==="restoreWork"')
  assert.equal(await fs.readFile(copy, 'utf8'), restored)
  assert.ok(
    await js('!document.querySelector("#editForm,[data-action=recheckDraft]")'),
  )
  await click('[data-action=restoreWork]')
  await text('Commit message')
  assert.equal(
    await js('document.querySelector("#edit-message").value'),
    'Keep this private text',
  )
  assert.ok(await js('!document.querySelector("[data-h=applyEdit]")'))
  await click('[data-h=discardEdit]')
  await expect('!document.querySelector("#editForm")')
}

async function backups({
  js,
  text,
  click,
  fill,
  expect,
  waitFor,
  clipboardText,
  shot,
  original,
  edited,
}) {
  const mod = process.platform === 'darwin' ? 'metaKey' : 'ctrlKey'
  await text('3 backups')
  await js(
    `document.body.dispatchEvent(new KeyboardEvent('keydown', {key:'f',${mod}:true, bubbles:true, cancelable:true}))`,
  )
  assert.equal(await js('document.activeElement.id'), 'backupQuery')
  await fill('#backupQuery', 'main ' + original.slice(0, 20))
  await text('2 backups')
  await click('#currentBackups')
  await text('2 backups')
  await fill('#backupQuery', 'no such branch')
  await text('No matching backups')
  await click('[data-action=clearBackups]')
  await text('3 backups')
  assert.equal(await js('document.activeElement.id'), 'backupQuery')
  assert.ok(await js('!document.querySelector("#currentBackups").checked'))
  const row = '.backup-item:last-child'
  const ref = await js(
    'document.querySelector(".backup-item:last-child").dataset.ref',
  )
  assert.match(ref, /^refs\/git-autopen\/backups\//)
  await js(
    'document.querySelector(".backup-item:last-child [data-action=copy]").focus()',
  )
  await click(row + ' [data-action=copy]')
  await waitFor(() => clipboardText() === ref)
  assert.equal(
    await js('document.activeElement.closest(".backup-item")?.dataset.ref'),
    ref,
  )
  await click(row + ' [data-action=copyTip]')
  await waitFor(() => clipboardText() === original)
  await fill('#backupQuery', edited)
  await text('1 backup')
  await click('[data-action=compareBackup]')
  await text('Identical commits')
  await text('No file changes')
  await expect(
    'document.querySelector(".compare-bar").innerText.includes("Backup ")',
  )
  await click('[data-h=expand]')
  await click('[data-h=details]')
  await click('.graph-footer [data-h=edit]')
  await text('Commit message')
  await fill('#edit-message', 'Keep this comparison draft')
  await click('#previewEdits')
  await text('READ-ONLY PREVIEW')
  await click('[data-page=backups]')
  await text('Undo rewrite is unavailable')
  await fill('#backupQuery', original)
  await text('2 backups')
  await shot('backups-filtered')
  await click('[data-action=compareBackup]')
  await text('No file changes')
  assert.deepEqual(
    await js(
      'Array.from(document.querySelectorAll(".compare-bar code"),el=>el.textContent)',
    ),
    ['Backup ' + original.slice(0, 8), 'HEAD ' + edited.slice(0, 8)],
  )
  await shot('backup-comparison')
  await click('[data-page=backups]')
  await text('Undo rewrite is unavailable')
  await click('[data-action=resumeEditor]')
  await text('READ-ONLY PREVIEW')
  await text('Keep this comparison draft')
  await click('[data-h=backEdit]')
  await click('[data-h=discardEdit]')
  await expect('!document.querySelector("#editForm")')
}

async function folders({ win, js, click, text, fill, expect, shot }) {
  const key = (key) =>
    js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true,cancelable:true}))`,
    )
  const entries = () =>
    js(
      'Array.from(document.querySelectorAll("#folderRows .recent-btn"), el=>[el.title, el.disabled, el.dataset.index])',
    )
  const current = () => js('document.querySelector(".repo-switch").title')
  const open = async () => {
    await click('.repo-switch')
    await expect('document.querySelector("#repositories").open')
  }
  await text('Open a Git repository')
  await click('.hero [data-action=pick]')
  await text('First workspace')
  const first = await current()
  await open()
  const pick = dialog.showOpenDialog
  dialog.showOpenDialog = async (_win, options) => {
    assert.ok(options.properties.includes('openDirectory'))
    return { canceled: false, filePaths: [process.env.AUTOPEN_TEST_OTHER] }
  }
  try {
    await click('#repositories [data-action=pick]')
    await text('Second workspace')
  } finally {
    dialog.showOpenDialog = pick
  }
  const second = await current()
  assert.notEqual(first, second)
  assert.equal(path.basename(first), path.basename(second))
  win.setSize(820, 640)
  await expect('innerWidth < 850')
  await open()
  await expect('document.activeElement.id==="folderQuery"')
  const initial = [
    [second, true, '0'],
    [first, false, '1'],
  ]
  assert.deepEqual(await entries(), initial)
  await fill('#folderQuery', '<button id="forged">')
  await key('Enter')
  assert.ok(
    await js(
      'document.querySelector("#repositories").open && !document.querySelector("#noFolders").hidden && !document.querySelector("#forged")',
    ),
  )
  const filter = path.basename(path.dirname(first))
  await fill('#folderQuery', filter)
  const pin = '#folderRows [data-action=pinRecent][data-index="1"]'
  await js(`document.querySelector(${JSON.stringify(pin)}).focus()`)
  await click(pin)
  await expect(
    'document.querySelector("#repositories .modal-error").innerText.includes("could not be saved")',
  )
  assert.deepEqual(await entries(), initial)
  assert.ok(
    await js(
      'document.activeElement.matches(".recent-pin[aria-pressed=false]")',
    ),
  )
  await click(pin)
  await expect(
    'document.activeElement.matches(".recent-pin[aria-pressed=true]")',
  )
  assert.deepEqual(await entries(), initial.slice().reverse())
  assert.equal(await js('document.querySelector("#folderQuery").value'), filter)
  assert.equal(
    await js(
      'document.querySelector("#repositories .modal-error").textContent',
    ),
    '',
  )
  await fill('#folderQuery', path.basename(first))
  await shot('recent-same-name')
  const readable = (selector) =>
    js(`(() => {
    const paths=[...document.querySelectorAll(${JSON.stringify(selector)})]
    return paths.length===2 && paths.every(el=>el.clientWidth>0 && el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1)
  })()`)
  assert.ok(
    await readable('#folderRows .folder-path'),
    'Show both paths without clipping the different directories',
  )
  await js('document.querySelector("#folderQuery").focus()')
  await key('ArrowDown')
  assert.equal(await js('document.activeElement.title'), first)
  await key('ArrowDown')
  assert.equal(await js('document.activeElement.title'), first)
  await key('ArrowUp')
  assert.equal(await js('document.activeElement.id'), 'folderQuery')
  await key('Enter')
  await text('First workspace')
  assert.equal(await current(), first)
  await open()
  assert.deepEqual(await entries(), [
    [first, true, '0'],
    [second, false, '1'],
  ])
  assert.equal(await js('document.querySelector("#folderQuery").value'), '')
  await fill('#folderQuery', path.basename(path.dirname(second)))
  await key('Enter')
  await text('Second workspace')
  assert.equal(await current(), second)
  win.setSize(1380, 880)
  await expect('innerWidth > 1200')
  await click('[data-page=workspace]')
  await expect('!!document.querySelector(".repo-path")')
  await shot('recent-sidebar')
  assert.ok(
    await readable('#rail .recent-btn .folder-path'),
    'Distinguish duplicate names in the sidebar',
  )
  await open()
  await click('#repositories [data-action=closeRepository]')
  await text('Open a Git repository')
  win.setSize(820, 640)
  await expect('innerWidth < 850')
  await shot('recent-welcome')
  assert.ok(await readable('.welcome-recent .folder-path'))
  await click('[data-action=goTo]')
  await expect('document.querySelector("#finder").open')
  await fill('#jumpQuery', path.basename(first))
  await expect('document.querySelectorAll(".jump-item em").length===2')
  assert.equal(
    await js(
      'document.querySelector("#finderStatus").textContent.includes(document.querySelector(".jump-item.chosen em").textContent)',
    ),
    true,
  )
  await shot('recent-finder')
  assert.ok(
    await readable('.jump-item em'),
    'Go to must display the distinguishing directory in each result',
  )
  await key('Escape')
  await expect(
    'document.querySelector("#jumpQuery").value==="" && document.querySelector("#finder").open',
  )
  // The second Escape closes the native dialog through Chromium's default action.
  for (const type of ['keyDown', 'keyUp'])
    win.webContents.sendInputEvent({ type, keyCode: 'Escape' })
  await expect('!document.querySelector("#finder").open')
}

module.exports = { exercise, backups, folders }
