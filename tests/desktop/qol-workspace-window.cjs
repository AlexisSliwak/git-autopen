const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { dialog, shell } = require('electron')
const { execFileSync } = require('node:child_process')

async function exercise({
  win,
  js,
  cancelRead,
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
  const help = async (title) => {
    await key('F1', {})
    await expect(
      'document.querySelector("#contextHelp").open && document.activeElement.id === "helpTopic"',
    )
    assert.equal(
      await js('document.activeElement.selectedOptions[0].textContent'),
      title,
    )
    await expect('document.querySelector("#helpText").innerText.length > 50')
  }
  await text('Open a Git repository')
  await help('Before you begin')
  await click('#helpClose')
  await click('.hero [data-action=pick]')
  await text('Workspace draft source')
  for (let i = 0; i < 2; i++) {
    await find('Filter loaded commits')
    assert.equal(await js('document.activeElement.id'), 'historyPerson')
  }
  await click('[data-h=filters]')
  await click('.graph-footer [data-h=edit]')
  await text('Commit message')
  await fill('#edit-message', 'Keep this private text')
  await js(`(() => {
    const message = document.querySelector('#edit-message')
    message.focus()
    message.setSelectionRange(5, 9, 'backward')
  })()`)
  await help('Edit messages, people and dates')
  await shot('quick-help')
  await key('f')
  await expect('document.activeElement.id === "helpQuery"')
  await fill('#helpQuery', 'Ctrl+P')
  await expect(
    'document.querySelector("#helpText mark")?.textContent === "Ctrl/Cmd+P"',
  )
  await fill('#helpQuery', 'signature')
  await expect('document.querySelector("#helpTopic").length > 1')
  const firstHelp = await js('document.querySelector("#helpTopic").value')
  await key('Enter', {})
  assert.notEqual(
    await js('document.querySelector("#helpTopic").value'),
    firstHelp,
  )
  await key('F3', { shiftKey: true })
  assert.equal(
    await js('document.querySelector("#helpTopic").value'),
    firstHelp,
  )
  await shot('quick-help-search')
  await fill('#helpQuery', '<button id="forged">')
  await expect(
    '!document.querySelector("#forged") && document.querySelector("#helpGuide").disabled && document.querySelector("#helpCount").textContent === "0 topics"',
  )
  await key('Escape', {})
  await expect(
    'document.querySelector("#contextHelp").open && !document.querySelector("#helpQuery").value && document.querySelector("#helpTopic").selectedOptions[0].textContent === "Edit messages, people and dates"',
  )
  await js(`{ const topic = document.querySelector('#helpTopic')
    topic.selectedIndex = 0
    topic.dispatchEvent(new Event('change', {bubbles: true}))
  }`)
  await expect(
    'document.querySelector("#helpText").innerText.includes("trusted local repository")',
  )
  await click('#helpReturn')
  assert.deepEqual(
    await js(
      '[document.activeElement.id,document.activeElement.selectionStart,document.activeElement.selectionEnd,document.activeElement.selectionDirection]',
    ),
    ['edit-message', 5, 9, 'backward'],
  )
  await key('l')
  await expect('document.activeElement.id === "locationPath"')
  await fill('#locationPath', 'Cancel this path')
  await click('[data-action=cancelLocation]')
  assert.deepEqual(
    await js(
      '[document.activeElement.id, document.activeElement.selectionStart, document.activeElement.selectionEnd, document.activeElement.selectionDirection]',
    ),
    ['edit-message', 5, 9, 'backward'],
  )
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
  await expect(
    'document.querySelector(".last-history .view-focus")?.innerText.includes("Workspace draft source")',
  )
  await click('[data-action=copyHistoryView]')
  await waitFor(() => clipboardText().includes('Focused commit'))
  assert.match(clipboardText(), /HEAD \(main\) · [a-f0-9]{40}/)
  assert.match(
    clipboardText(),
    /Focused commit · [a-f0-9]{40} Workspace draft source/,
  )
  assert.doesNotMatch(
    clipboardText(),
    /Keep this private text|@example|history-match/,
  )
  await click('.last-history .view-focus')
  await expect(
    'document.querySelector("#edit-message")?.value === "Keep this private text"',
  )
  await click('[data-page=workspace]')
  await text('Last history view')
  await shot('draft-overview')
  await click('[data-action=copyPath]')
  const state = await js('window.autopen.state()')
  await waitFor(() => clipboardText() === state.repo.dir)
  await click('.overview [data-action=copyBranch]')
  await waitFor(() => clipboardText() === state.repo.branch)
  await click('[data-action=checkRepository]')
  await text('Repository checks passed')
  await click('[data-action=copyCheckedTip]')
  await waitFor(() => /^[0-9a-f]{40}$/.test(clipboardText()))
  const checked = clipboardText()
  await shot('overview-checked')
  const move = (from, to) =>
    execFileSync('git', ['mv', from, to], { cwd: state.repo.dir })
  const change = (value) =>
    Promise.all(
      Array.from({ length: 26 }, (_, i) =>
        fs.writeFile(path.join(state.repo.dir, 'file-' + i + '.txt'), value),
      ),
    )
  await change('work in progress')
  move('file-26.txt', 'new & renamed.txt')
  try {
    await click('[data-action=checkRepository]')
    await text('More tracked changes omitted')
    await js(
      'document.querySelector(".issue [data-action=trackedFiles]").focus()',
    )
    await click('.issue [data-action=trackedFiles]')
    await expect('document.querySelectorAll(".tracked-row").length===25')
    await click('#trackedClose')
    await expect(
      'document.activeElement.matches(".issue [data-action=trackedFiles]") && document.querySelector(".issue").innerText.includes("More tracked changes omitted")',
    )
    await click('.issue [data-action=trackedFiles]')
    await expect(
      'document.activeElement.id==="trackedQuery" && document.querySelectorAll(".tracked-row").length===25',
    )
    await key('ArrowDown', {})
    await expect('document.activeElement.dataset.row === "0"')
    await click('#trackedRows [data-row="23"]')
    await js('document.querySelector(\'#trackedRows [data-row="24"]\').focus()')
    await key('ArrowDown', {})
    await expect(
      'document.activeElement.dataset.row === "0" && document.querySelector("#trackedCount").textContent.includes("26–27")',
    )
    await js(
      `document.querySelector('#trackedRows [data-row="1"]').dispatchEvent(new MouseEvent('click', {bubbles:true, shiftKey:true}))`,
    )
    await expect(
      'document.querySelector("#trackedPicked").textContent === "4 selected"',
    )
    await click('#trackedCopySelected')
    await waitFor(() => clipboardText().split('\n').length === 4)
    await expect(
      'document.querySelector("#trackedCount").textContent.includes("Selection copied")',
    )
    await js(`{
      document.querySelector('#trackedCopySelected').click()
      document.querySelector('#trackedRows [data-row="0"]').click()
    }`)
    await expect(
      'document.querySelector("#trackedPicked").textContent === "3 selected"',
    )
    await expect(
      'document.querySelector("#trackedCount").textContent === "26–27 of 27"',
    )
    await click('#trackedRows [data-row="0"]')
    await click('#trackedPrevious')
    await expect(
      'document.querySelectorAll("#trackedRows :checked").length === 2',
    )
    await click('#trackedNext')
    await expect(
      'document.querySelector("#trackedCount").textContent.includes("26–27 of 27")',
    )
    await click('#trackedPrevious')
    await fill('#trackedQuery', 'file-26 NEW')
    await expect(
      'document.querySelectorAll(".tracked-row").length===1 && document.querySelector("#trackedRows").innerText.includes("new & renamed.txt")',
    )
    await expect(
      'document.querySelector("#trackedPicked").textContent.includes("outside filter")',
    )
    await click('#trackedClear')
    await click('#trackedAll')
    await expect(
      'document.querySelector("#trackedPicked").textContent === "1 selected"',
    )
    await click('#trackedCopy')
    await waitFor(() => clipboardText().includes('Staged rename'))
    assert.doesNotMatch(clipboardText(), /file-25/)
    assert.match(
      await cancelRead('tracked-files', '#trackedRefresh', 'trackedFiles'),
      /Read canceled.*previous result/,
    )
    await expect(
      'document.querySelector("#trackedQuery").value === "file-26 NEW" && document.querySelectorAll(".tracked-row").length === 1 && !document.querySelector("#trackedRefresh").disabled',
    )
    await js(`{ const filter = document.querySelector('#trackedScope')
      filter.value = 'unstaged'
      filter.dispatchEvent(new Event('change', {bubbles: true}))
    }`)
    await expect(
      'document.querySelector("#trackedCopy").disabled && document.querySelector("#trackedRows").innerText.includes("No matches")',
    )
    await expect(
      'document.querySelector("#trackedPicked").textContent.includes("1 outside filter") && !document.querySelector("#trackedCopySelected").disabled',
    )
    await key('Escape', {})
    await expect(
      '!document.querySelector("#trackedQuery").value && document.querySelector("#trackedCount").textContent.includes("1–25 of 26")',
    )
    await shot('tracked-changes')
    await click('#trackedAll')
    await expect(
      'document.querySelector("#trackedPicked").textContent === "27 selected · 1 outside filter"',
    )
    await click('#trackedCopySelected')
    await waitFor(() => clipboardText().split('\n').length === 27)
  } finally {
    move('new & renamed.txt', 'file-26.txt')
    await change('original')
  }
  await click('#trackedRefresh')
  await expect(
    'document.querySelector("#trackedRows").innerText.includes("No tracked changes") && document.querySelector("#trackedScope").value==="unstaged"',
  )
  await expect(
    'document.querySelector("#trackedSelection").hidden && document.querySelector("#trackedCopySelected").disabled',
  )
  await click('#trackedCheck')
  await text('Repository checks passed')
  await expect(
    '!document.querySelector("#trackedFiles").open && !!document.querySelector("[data-action=resumeEditor]")',
  )
  await click('[data-action=exportDraft]')
  await expect(
    'document.querySelector("#toast").textContent.includes("Draft exported")',
  )
  const file = path.join(
    process.env.AUTOPEN_TEST_DATA,
    'git-autopen-draft.json',
  )
  const exported = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.equal(checked, exported.history.tip)
  assert.equal(exported.history.common.message, 'Keep this private text')
  await click('[data-action=viewCurrentDraft]')
  await expect('document.querySelector("#draftPreview").open')
  assert.equal(
    await js('document.querySelector("#draftPreview h2").textContent'),
    'Current draft',
  )
  assert.ok(
    await js(
      'document.querySelector("#draftPreview").innerText.includes("Keep this private text")',
    ),
  )
  await click('[data-draft-close]')
  await expect('!document.querySelector("#draftPreview").open')
  await click('[data-action=resumeEditor]')
  await text('Commit message')
  await click('#previewEdits')
  await text('READ-ONLY PREVIEW')
  await help('Review selected changes')
  await click('#helpReturn')
  await key('p', { ...mod, shiftKey: true })
  await expect(
    'document.activeElement.matches(".edit-review h2") && !document.querySelector("#plan")',
  )
  const confirm = dialog.showMessageBox
  let confirmations = 0
  try {
    dialog.showMessageBox = async (_win, options) => {
      assert.equal(options.title, 'Apply history edits')
      confirmations++
      return { response: 0 }
    }
    // Cancel keeps the active review. Going back must invalidate it in main, too.
    const apply = () =>
      js('window.autopen.applyEdits().catch(error => error.message)')
    assert.equal(await apply(), null)
    await click('[data-h=backEdit]')
    assert.match(await apply(), /fresh edit preview/)
    assert.equal(confirmations, 1)
  } finally {
    dialog.showMessageBox = confirm
  }
  await click('[data-h=discardEdit]')
  await expect('!document.querySelector("#editForm")')
  await click('[data-page=workspace]')
  await text('Preview history')
  await preview()
  const operation = path.join(state.repo.dir, '.git', 'CHERRY_PICK_HEAD')
  await fs.writeFile(operation, checked + '\n', { flag: 'wx' })
  try {
    await click('[data-action=checkRepository]')
    await text('cherry-pick is in progress')
    await help('When a preview is blocked')
    await click('#helpReturn')
    await expect(
      '!document.querySelector(".repository-check") && document.activeElement.matches("[role=alert]")',
    )
    const blocker = await js(
      'document.querySelector(".issue > span").innerText',
    )
    await click('[data-action=copyError]')
    await waitFor(() => clipboardText() === blocker)
    await shot('check-blocked')
    await click('[data-action=blockedGuide]')
    await expect(
      'document.activeElement.matches("summary") && document.activeElement.innerText.includes("When a preview is blocked")',
    )
    await click('.guide-block[open] [data-action=checkRepository]')
    await text('cherry-pick is in progress')
  } finally {
    await fs.unlink(operation)
  }
  await click('.issue [data-action=checkRepository]')
  await text('Repository checks passed')
  await expect(
    '!document.querySelector(".issue") && !!document.querySelector("[data-action=apply]")',
  )
  await find('Check repository')
  await text('Repository checks passed')
  await text('Review and sign')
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
  await find('Help for this view')
  await expect(
    'document.querySelector("#contextHelp").open && document.querySelector("#helpTopic").selectedOptions[0].textContent === "Customize the app"',
  )
  await expect(
    'document.querySelector("#contextHelp").scrollWidth <= document.querySelector("#contextHelp").clientWidth',
  )
  await click('#helpGuide')
  await expect(
    'document.activeElement.matches("summary") && document.activeElement.innerText.includes("Customize the app")',
  )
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
    assert.equal(
      await js(
        'document.querySelector(".guide-block:not([hidden]) mark").textContent',
      ),
      'Ctrl/Cmd+K',
    )
  }
  await fill('#guideQuery', 'Ctrl+Tab')
  await key('F3', {})
  await expect(
    'document.activeElement === document.querySelector(".guide-block:not([hidden]) summary")',
  )
  await key('F3', { shiftKey: true })
  await expect(
    'document.activeElement === Array.from(document.querySelectorAll(".guide-block:not([hidden]) summary")).at(-1)',
  )
  await key('Escape', {})
  assert.equal(
    await js(
      'document.querySelector(".guide-block:not([hidden]) mark").textContent',
    ),
    'Ctrl+Tab',
  )
  await fill('#guideQuery', '<button id="forged">')
  assert.ok(
    await js(
      '!document.querySelector("#forged") && !document.querySelector("#noTopics").hidden',
    ),
  )
  await fill('#guideQuery', 'recover original tip')
  await key('Enter', {})
  await expect(
    'document.activeElement.matches("summary") && document.activeElement.innerText.includes("Recover an original tip")',
  )
  assert.equal(
    await js('document.activeElement.querySelectorAll("mark").length'),
    3,
  )
  await key('Escape', {})
  assert.equal(await js('document.activeElement.id'), 'guideQuery')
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
  await fill('#guideQuery', 'When a preview is blocked')
  assert.match(
    await cancelRead(
      'check-repository',
      '.guide-block:not([hidden]) [data-action=checkRepository]',
    ),
    /Read canceled/,
  )
  assert.equal(
    await js('document.querySelector("#guideQuery")?.value'),
    'When a preview is blocked',
  )
  await fill('#guideQuery', 'original tip')
  await click('.guide-block:not([hidden]) .guide-link[data-action=backups]')
  await text('No backups yet')
  await click('[data-page=guide]')
  await expect(
    'document.querySelector("#guideQuery")?.value === "original tip"',
  )
  await fill('#guideQuery', '')
  assert.deepEqual(await opened(), [])
  await click('[data-page=backups]')
  await text('No backups yet')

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
  const longText = 'a'.repeat(4095) + '📖' + '<local> full text'
  const saved = { ...exported, project: state.draftKey }
  saved.history.common.textByMode = { append: longText }
  const restored = JSON.stringify(saved)
  await fs.writeFile(copy, restored)
  await click('[data-action=recheckDraft]')
  await text('Recover draft')
  await expect('document.activeElement.dataset.action==="restoreWork"')
  assert.equal(await fs.readFile(copy, 'utf8'), restored)
  await js('document.querySelector("[data-action=viewDraft]").focus()')
  await click('[data-action=viewDraft]')
  await expect('document.querySelector("#draftPreview").open')
  await key('p')
  assert.ok(await js('!document.querySelector("#finder").open'))
  await click('#draftPreview [aria-label="Copy message"]')
  await waitFor(() => clipboardText() === 'Keep this private text')
  const other = '#draftPreview [aria-label="Copy unused paragraph"]'
  assert.equal(
    await js(
      `document.querySelector('${other}').previousElementSibling.textContent`,
    ),
    longText.slice(0, 4095),
  )
  await key('f')
  await expect('document.activeElement.id==="draftFind"')
  await fill('#draftFind', '<local>')
  await expect(
    'document.querySelector(".draft-details mark")?.textContent === "<local>" && !document.querySelector(".draft-details local")',
  )
  await click(other)
  await waitFor(() => clipboardText() === longText)
  await click('#draftPreview [aria-label="Copy saved tip"]')
  await waitFor(() => clipboardText() === checked)
  await shot('draft-inspection')
  await click('[data-draft-close]')
  await expect(
    '!document.querySelector("#draftPreview").childElementCount && document.activeElement.dataset.action==="viewDraft"',
  )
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
  // A branch can change outside the app while the draft stays open.
  const git = (...args) => execFileSync('git', args, { cwd: state.repo.dir })
  git('switch', '-c', 'external-change')
  await find('Check repository')
  await text('Repository checks passed')
  await click('[data-action=resumeEditor]')
  await text('Commit message')
  assert.equal(
    await js('document.querySelector("#edit-message").value'),
    'Keep this private text',
  )
  await click('[data-h=discardEdit]')
  await expect('!document.querySelector("#editForm")')
  assert.match(
    await js(
      'document.querySelector("#historyScope").selectedOptions[0].innerText',
    ),
    /external-change/,
  )
  git('switch', state.repo.branch)
  await find('Check repository')
  await text('Repository checks passed')
  // Actions can open without a graph. Switching tabs must still load it.
  await key('k')
  await expect('document.activeElement.id === "jumpQuery"')
  await fill('#jumpQuery', 'Check repository')
  await key('p')
  await expect('!!document.querySelector("#finder [data-mode=tree]:enabled")')
  await fill('#jumpQuery', 'Workspace draft source')
  await expect('!!document.querySelector("#jump-0 [data-pick]")')
  await key('k')
  assert.equal(
    await js('document.querySelector("#jumpQuery").value'),
    'Check repository',
  )
  await click('#finderClose')
}

async function backups({
  js,
  text,
  click,
  fill,
  changed,
  expect,
  waitFor,
  clipboardText,
  shot,
  original,
  edited,
}) {
  const mod = process.platform === 'darwin' ? 'metaKey' : 'ctrlKey'
  await text('3 backups')
  await require('./backups-window.cjs').exercise({
    js,
    text,
    click,
    fill,
    expect,
    shot,
    original,
    edited,
  })
  // Archive commits are late on Nov 14 UTC, already Nov 15 east of UTC+2.
  // Changing time zones can hide the focused commit. The backup comparison
  // requested afterwards must open even if no graph rows remain visible.
  const dates = async (setting) => {
    await click('[data-page=settings]')
    const control = '[data-scope=global][data-option=dates]'
    await expect(`!!document.querySelector('${control}')`)
    await changed(control, setting)
    await expect(`document.querySelector('${control}').value === '${setting}'`)
  }
  await dates('utc')
  await click('[data-page=history]')
  await text('Reviewed archive')
  await click('[data-h=filters]')
  await fill('#historyFrom', '2023-11-14')
  await fill('#historyThrough', '2023-11-14')
  await dates('local')
  await click('[data-page=backups]')
  await text('3 backups')
  await js(
    `document.body.dispatchEvent(new KeyboardEvent('keydown', {key:'f',${mod}:true, bubbles:true, cancelable:true}))`,
  )
  assert.equal(await js('document.activeElement.id'), 'backupQuery')
  const pressBackupKey = (key) =>
    js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:${JSON.stringify(key)}, bubbles:true, cancelable:true}))`,
    )
  await pressBackupKey('ArrowDown')
  await expect(
    'document.activeElement === document.querySelector("[data-action=inspectBackup]")',
  )
  await pressBackupKey('ArrowDown')
  await expect(
    'document.activeElement === document.querySelectorAll("[data-action=inspectBackup]")[1]',
  )
  await pressBackupKey('Escape')
  assert.equal(await js('document.activeElement.id'), 'backupQuery')
  await click('[data-action=backupFilters]')
  assert.equal(await js('document.activeElement.id'), 'backupFrom')
  await fill('#backupThrough', '1999-01-01')
  await text('No matching backups')
  await fill('#backupFrom', '2000-01-01')
  await text('Choose an end date')
  await fill('#backupThrough', '')
  await text('3 backups')
  await click('#latestBackup')
  await expect('document.querySelectorAll(".backup-item").length === 1')
  await shot('backup-latest')
  await fill('#backupQuery', 'missing-backup')
  await text('No matching backups')
  await click('[data-action=showBackupSource]')
  await expect(
    'document.activeElement.closest(".backup-item")?.querySelector(".backup-badge")?.innerText.includes("Undo source")',
  )
  await expect(
    '!document.querySelector("#latestBackup").checked && !document.querySelector("#backupFrom").value',
  )
  await click('[data-action=backupFilters]')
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
  // Keep an old read outstanding. Filtering and dismissing the preview must
  // remain possible, and a late error must not reopen or replace the panel.
  const { Workspace } = require('../../desktop/workspace.cjs')
  const request = Workspace.prototype.request
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  let pending
  try {
    Workspace.prototype.request = function (action, ...args) {
      if (action === 'detail' && args[0] === original && !pending) {
        pending = gate.then(() => {
          throw new Error('Late preview error')
        })
        return pending
      }
      return request.call(this, action, ...args)
    }
    await click(row + ' [data-action=inspectBackup]')
    await waitFor(() => !!pending)
    await expect(
      'document.querySelector("#backupPreview").innerText.includes("Reading") && !document.querySelector("#backupQuery").disabled',
    )
    await click(row + ' [data-action=inspectBackup]')
    await expect('!document.querySelector("#backupPreview")')
  } finally {
    Workspace.prototype.request = request
    release()
    if (pending) await assert.rejects(pending, /Late preview error/)
  }
  await click(row + ' [data-action=inspectBackup]')
  await expect(
    'document.querySelector(".backup-preview pre")?.textContent.includes("Archive revision 246")',
  )
  assert.ok(
    await js(
      '!document.querySelector("main").innerText.includes("Late preview error")',
    ),
  )
  await click(row + ' [data-action=pinBackup]')
  await expect(
    'document.activeElement.matches(".backup-item.pinned [aria-pressed=true]")',
  )
  await fill('#backupQuery', edited)
  await text('1 backup')
  await expect(
    `document.querySelector(".backup-pin code").textContent === "${original.slice(0, 12)}"`,
  )
  await click('[data-action=showPinnedBackup]')
  assert.equal(
    await js('document.activeElement.closest(".backup-item")?.dataset.ref'),
    ref,
  )
  await text('3 backups')
  await fill('#backupQuery', edited)
  await click('[data-action=backups]')
  await text('Compare with pin')
  await click('[data-action=compareSaved]')
  await text('No file changes')
  const endpoints = () =>
    js(
      'Array.from(document.querySelectorAll(".compare-bar code"),el=>el.textContent)',
    )
  const pair = [original, edited].map((tip) => 'Backup ' + tip.slice(0, 8))
  assert.deepEqual(await endpoints(), pair)
  await click('[data-h=swap]')
  await expect(
    `document.querySelector(".compare-bar code").textContent === "${pair[1]}"`,
  )
  assert.deepEqual(await endpoints(), pair.reverse())
  await click('[data-page=backups]')
  await text('Compare with pin')
  await click('[data-action=unpinBackup]')
  assert.ok(
    await js(
      '!document.querySelector(".backup-pin") && document.activeElement.id === "backupQuery"',
    ),
  )
  await click('[data-action=compareBackup]')
  await text('Identical commits')
  await text('No file changes')
  await expect(
    'document.querySelector(".compare-bar").innerText.includes("Backup ")',
  )
  await click('[data-h=expand]')
  await click('[data-h=resetFilters]')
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
  await click('[data-action=inspectBackup]')
  await expect('!!document.querySelector(".backup-preview")')
  await click('[data-action=pinBackup]')
  await shot('backups-filtered')
  await click('[data-action=compareSaved]')
  await text('Identical commits')
  assert.deepEqual(
    await endpoints(),
    Array(2).fill('Backup ' + original.slice(0, 8)),
  )
  await click('[data-page=backups]')
  await text('Undo rewrite is unavailable')
  await click('[data-action=unpinBackup]')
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
  const shortcut = (key, shiftKey = false) =>
    js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify(
        {
          key,
          shiftKey,
          bubbles: true,
          cancelable: true,
          [process.platform === 'darwin' ? 'metaKey' : 'ctrlKey']: true,
        },
      )}))`,
    )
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
  await click('[data-check]')
  await fill('#historyQuery', 'First work')
  await text('1 selected')
  await open()
  const pick = dialog.showOpenDialog
  dialog.showOpenDialog = async (_win, options) => {
    assert.ok(options.properties.includes('openDirectory'))
    return { canceled: false, filePaths: [process.env.AUTOPEN_TEST_OTHER] }
  }
  try {
    await click('#repositories [data-action=pick]')
    await text('Second workspace')
    assert.equal(await js('document.querySelector("#historyQuery").value'), '')
    await fill('#historyQuery', 'Second work')
  } finally {
    dialog.showOpenDialog = pick
  }
  const second = await current()
  assert.notEqual(first, second)
  assert.equal(path.basename(first), path.basename(second))
  win.setSize(820, 640)
  await expect('innerWidth < 850')
  await shortcut('O', true)
  await expect('document.querySelector("#repositories").open')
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
  await js('document.querySelector("#folderRows .recent-btn:enabled").focus()')
  await key('F2')
  await expect('document.activeElement.id === "recentLabel"')
  assert.equal(
    await js('document.querySelector("#labelPath").textContent'),
    first,
  )
  const custom = 'Release <b>candidate</b>'
  await fill('#recentLabel', custom)
  await shot('recent-label')
  await click('#labelForm [type=submit]')
  await expect(
    'document.querySelector("#labelError").innerText.includes("could not be saved") && document.activeElement.id==="recentLabel"',
  )
  assert.equal(await js('document.activeElement.value'), custom)
  assert.equal(
    await js(
      'document.querySelector("#folderRows .recent-btn bdi").textContent',
    ),
    path.basename(first),
  )
  await click('#labelForm [type=submit]')
  await expect(
    '!document.querySelector("#labelDialog").open && document.querySelector("#repositories").open && document.activeElement.matches("[data-action=editRecentLabel]")',
  )
  assert.equal(
    await js(
      'document.querySelector("#folderRows .recent-btn bdi").textContent',
    ),
    custom,
  )
  assert.ok(await js('!document.querySelector("#folderRows .recent-btn b")'))
  assert.equal(await js('document.querySelector("#folderQuery").value'), filter)
  assert.deepEqual(await entries(), initial.slice().reverse())
  await fill('#folderQuery', 'candidate ' + filter)
  assert.equal(
    await js(
      'document.querySelectorAll("#folderRows .recent-entry:not([hidden])").length',
    ),
    1,
  )
  await click('#folderRows [data-action=editRecentLabel]')
  await expect(
    'document.querySelector("#recentLabel").value === ' +
      JSON.stringify(custom),
  )
  await fill('#recentLabel', 'Canceled')
  await click('[data-action=cancelLabel]')
  await expect(
    'document.querySelector("#repositories").open && !document.querySelector("#labelDialog").open',
  )
  assert.equal(
    await js(
      'document.querySelector("#folderRows .recent-btn bdi").textContent',
    ),
    custom,
  )
  await fill('#folderQuery', path.basename(first))
  await shot('recent-same-name')
  const secondPin = '#folderRows [data-action=pinRecent][data-index="0"]'
  await click(secondPin)
  await expect(
    'document.querySelectorAll("#folderRows .pin-order").length === 2',
  )
  const position = '#folderRows .pin-order[data-index="0"]'
  assert.equal(await js(`document.querySelector('${position}').value`), '2')
  await js(`{
    const select = document.querySelector('${position}')
    select.value = '1'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }`)
  await expect(
    `document.activeElement.matches('${position}') && document.activeElement.value === '1'`,
  )
  assert.deepEqual(await entries(), initial)
  assert.equal(await current(), second)
  assert.equal(
    await js('document.querySelector("#folderQuery").value'),
    path.basename(first),
  )
  await shot('pin-order')
  await click(secondPin)
  await expect('!document.querySelector("#folderRows .pin-order")')
  assert.deepEqual(await entries(), initial.slice().reverse())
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
  assert.equal(
    await js('document.querySelector(".repo-switch bdi").textContent'),
    custom,
  )
  await text('1 selected')
  assert.equal(
    await js('document.querySelector("#historyQuery").value'),
    'First work',
  )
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
  assert.equal(
    await js('document.querySelector("#historyQuery").value'),
    'Second work',
  )
  // A ref moved while we were away. Never reapply a selection from a
  // different graph, even though the folder and checked-out branch match.
  execFileSync('git', ['tag', 'changed-while-away'], { cwd: first })
  const previous = async () => {
    await js(
      `document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'k',${process.platform === 'darwin' ? 'metaKey' : 'ctrlKey'}:true,bubbles:true,cancelable:true}))`,
    )
    await expect('document.querySelector("#finder").open')
    await fill('#jumpQuery', 'Previous repository')
    await key('Enter')
    await expect('!document.querySelector("#finder").open')
  }
  await click('[data-page=guide]')
  await expect('!!document.querySelector("#guideQuery")')
  await fill('#guideQuery', 'Second workspace only')
  await previous()
  await text('The previous view no longer matches this history')
  assert.equal(await current(), first)
  assert.deepEqual(
    await js(
      '[document.querySelector("#historyQuery").value, document.querySelectorAll(".commit-row[aria-selected=true]").length]',
    ),
    ['', 0],
  )
  await click('[data-page=guide]')
  await expect('!!document.querySelector("#guideQuery")')
  assert.equal(await js('document.querySelector("#guideQuery").value'), '')
  await click('[data-page=settings]')
  await text('Reopen last workspace')
  await click('[data-switch=restore]')
  await expect(
    'document.querySelector("[data-switch=restore]").ariaChecked==="false"',
  )
  await previous()
  await text('Second workspace')
  assert.equal(await current(), second)
  assert.equal(await js('document.querySelector("#historyQuery").value'), '')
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
  await shortcut('f')
  await expect('document.activeElement.id === "welcomeQuery"')
  await fill('#welcomeQuery', 'not-a-repository-match')
  await key('Enter')
  assert.ok(
    await js('!document.querySelector(".welcome-recent .no-folders").hidden'),
  )
  await fill('#welcomeQuery', filter)
  await key('ArrowDown')
  assert.equal(await js('document.activeElement.title'), first)
  await key('ArrowUp')
  assert.equal(await js('document.activeElement.id'), 'welcomeQuery')
  await fill('#welcomeQuery', '')
  await click('[data-action=goTo]')
  await expect('document.querySelector("#finder").open')
  await fill('#jumpQuery', 'Release candidate')
  await expect('document.querySelectorAll(".jump-item em").length===1')
  assert.equal(
    await js('document.querySelector(".jump-item em").textContent'),
    first,
  )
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
  await fill('#welcomeQuery', 'candidate')
  await click(
    '.welcome-recent .recent-entry:not([hidden]) [data-action=editRecentLabel]',
  )
  await expect('document.querySelector("#labelDialog").open')
  await fill('#recentLabel', '')
  await click('#labelForm [type=submit]')
  await expect(
    '!document.querySelector("#labelDialog").open && document.activeElement.id === "welcomeQuery" && !document.querySelector(".welcome-recent .no-folders").hidden',
  )
  await fill('#welcomeQuery', '')
  assert.equal(
    await js(
      'document.querySelector(".welcome-recent .recent-btn bdi").textContent',
    ),
    path.basename(first),
  )

  const confirmations = []
  const confirm = dialog.showMessageBox
  const submit = () => click('#locationForm [type=submit]')
  const protocol = win.webContents.debugger
  const drop = async (files) => {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await protocol.sendCommand('Input.dispatchDragEvent', {
        type,
        x: 100,
        y: 100,
        data: { items: [], files, dragOperationsMask: 1 },
      })
      if (type === 'dragOver')
        await expect('!document.querySelector("#folderDrop").hidden')
    }
    await expect('document.querySelector("#folderDrop").hidden')
  }
  protocol.attach()
  try {
    dialog.showMessageBox = async (_win, options) => {
      confirmations.push(options)
      return { response: confirmations.length === 1 ? 0 : 1 }
    }
    await shortcut('l')
    await expect('document.activeElement.id === "locationPath"')
    const paste = (value) =>
      js(`(() => {
        const input = document.querySelector('#locationPath')
        input.setSelectionRange(1, input.value.length)
        const data = new DataTransfer()
        data.setData('text/plain', ${JSON.stringify(value)})
        return input.dispatchEvent(new ClipboardEvent('paste', {
          bubbles: true, cancelable: true, clipboardData: data
        }))
      })()`)
    await fill('#locationPath', '/old')
    assert.equal(await paste('first\nsecond'), false)
    await expect(
      'document.querySelector("#locationError").innerText.includes("single line")',
    )
    assert.equal(await paste('a'.repeat(32767)), false)
    assert.equal(await paste('a'.repeat(32766)), true)
    assert.equal(
      await js('document.querySelector("#locationPath").value'),
      '/old',
    )
    await fill('#locationPath', 'relative/folder')
    await expect('!document.querySelector("#locationError").innerText')
    await submit()
    await expect(
      'document.querySelector("#locationError").innerText.includes("absolute folder path")',
    )
    assert.equal(confirmations.length, 0)
    await fill('#locationPath', '"' + first + '"')
    await submit()
    await expect('document.activeElement.id === "locationPath"')
    assert.equal(confirmations[0].title, 'Open repository')
    assert.equal(confirmations[0].cancelId, 0)
    assert.equal(confirmations[0].defaultId, 0)
    assert.ok(confirmations[0].detail.startsWith(first + '\n'))
    assert.equal(
      await js('document.querySelector("#locationPath").value'),
      '"' + first + '"',
    )
    await text('Open a Git repository')
    await fill('#locationPath', path.join(first, '.git', 'HEAD'))
    await submit()
    await expect(
      'document.querySelector("#locationError").innerText.includes("accessible folder")',
    )
    await fill('#locationPath', first)
    await shot('open-by-path')
    await submit()
    await text('First workspace')
    assert.equal(await current(), first)
    assert.equal(await js('document.querySelector("#locationPath").value'), '')
    await open()
    await shortcut('l')
    await expect(
      'document.querySelector("#folderLocation").open && !document.querySelector("#repositories").open',
    )
    await click('[data-action=cancelLocation]')
    await drop([first, second])
    await expect(
      'document.querySelector("#toast").innerText.includes("one repository folder")',
    )
    assert.equal(confirmations.length, 3)
    assert.equal(await current(), first)
    await drop([second])
    await text('Second workspace')
    assert.equal(confirmations.length, 4)
    assert.ok(confirmations.at(-1).detail.startsWith(second + '\n'))
    assert.equal(await current(), second)
  } finally {
    protocol.detach()
    dialog.showMessageBox = confirm
  }
}

module.exports = { exercise, backups, folders }
