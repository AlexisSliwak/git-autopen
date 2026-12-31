const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { realpathSync } = require('node:fs')

function git(...args) {
  const cwd = process.env.AUTOPEN_TEST_REPO
  assert.ok(cwd && cwd !== process.cwd() && process.env.GNUPGHOME)
  execFileSync('git', args, { cwd })
}

async function highContrast({ win, js, click, expect, shot, key }) {
  const inspector = win.webContents.debugger
  inspector.attach()
  try {
    await inspector.sendCommand('Emulation.setFocusEmulationEnabled', {
      enabled: true,
    })
    await click('.commit-row [data-check]')
    await js('document.querySelector("#graphViewport").focus()')
    await js(
      'document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowDown", bubbles:true}))',
    )
    await expect(
      '!!document.querySelector(".commit-row.focused:not(.selected)")',
    )
    for (const value of ['dark', 'light']) {
      await inspector.sendCommand('Emulation.setEmulatedMedia', {
        features: [
          { name: 'forced-colors', value: 'active' },
          { name: 'prefers-color-scheme', value },
        ],
      })
      await expect("matchMedia('(forced-colors: active)').matches")
      const styles = await js(`(() => {
        const style = selector => getComputedStyle(document.querySelector(selector))
        const icons = [...document.querySelectorAll('.icon')].filter(el => el.offsetWidth).map(el => {
          let background = el.parentElement
          while (background.parentElement && getComputedStyle(background).backgroundColor === 'rgba(0, 0, 0, 0)')
            background = background.parentElement
          return [getComputedStyle(el).backgroundColor, getComputedStyle(background).backgroundColor, el.className]
        })
        const appearance = selector => {
          const s = style(selector)
          return [s.backgroundColor, s.outline, s.borderInlineStart]
        }
        const outlines = selector => {
          const el = document.querySelector(selector)
          const outline = () => {
            const s = getComputedStyle(el)
            return s.outline + ' ' + s.outlineOffset
          }
          const plain = outline()
          el.focus({ focusVisible: true })
          const focused = outline()
          el.blur()
          return [plain, focused]
        }
        return {
          icons,
          focused: appearance('.commit-row.focused'),
          selected: appearance('.commit-row.selected'),
          plain: appearance('.commit-row:not(.selected,.focused)'),
          active: appearance('.inspector-nav [aria-pressed=true]'),
          inactive: appearance('.inspector-nav [aria-pressed=false]'),
          tabs: [
            ...outlines('.inspector-nav [aria-pressed=true]'),
            ...outlines('.inspector-nav [aria-pressed=false]'),
          ],
        }
      })()`)
      assert.ok(styles.icons.length > 5)
      for (const [ink, paper, name] of styles.icons)
        assert.notEqual(ink, paper, name + ' must remain visible in ' + value)
      assert.notDeepEqual(styles.focused, styles.selected)
      assert.notDeepEqual(styles.focused, styles.plain)
      assert.notDeepEqual(styles.selected, styles.plain)
      assert.notDeepEqual(styles.active, styles.inactive)
      assert.equal(
        new Set(styles.tabs).size,
        4,
        'Selection and keyboard focus must both stay visible',
      )
      await shot('forced-colors-' + value)
    }
    await js('document.querySelector("#graphViewport").focus()')
    await key('F10', false, '', true)
    await expect('!!document.activeElement.closest(".commit-menu[open]")')
    assert.notEqual(
      await js('getComputedStyle(document.activeElement).outlineStyle'),
      'none',
      'The current menu command must stay visible',
    )
    await key('Escape')
    await expect('!document.querySelector(".commit-menu[open]")')
    await js(
      'document.querySelector("#graphViewport").dispatchEvent(new KeyboardEvent("keydown", {key:"Home", bubbles:true}))',
    )
    await click('[data-page=settings]')
    await expect('!!document.querySelector("#windowZoom")')
    await click('.settings-nav [data-section=updates]')
    await expect('!!document.querySelector(".switch[aria-checked=true]")')
    const switches =
      await js(`[...document.querySelectorAll('.switch')].map(el=>[
      el.ariaChecked, getComputedStyle(el).backgroundColor, getComputedStyle(el.firstChild).backgroundColor,
      Math.round(el.firstChild.getBoundingClientRect().x-el.getBoundingClientRect().x)])`)
    for (const [, background, thumb] of switches)
      assert.notEqual(background, thumb)
    const on = switches.find(([checked]) => checked === 'true')
    const off = switches.find(([checked]) => checked === 'false')
    assert.notEqual(on[3], off[3])
    await shot('forced-colors-switches')
    await click('.settings-nav [data-section=general]')
    await expect('!!document.querySelector("#windowZoom")')
    await click('[data-page=history]')
    await expect('!!document.querySelector(".commit-row")')
  } finally {
    await inspector.sendCommand('Emulation.setEmulatedMedia', { features: [] })
    await inspector.sendCommand('Emulation.setFocusEmulationEnabled', {
      enabled: false,
    })
    inspector.detach()
  }
}

// High contrast colors keep the opacity of a background. A tint would leave
// the forced dark text on a dark page.
async function readableMarks({ win, js }) {
  const inspector = win.webContents.debugger
  inspector.attach()
  try {
    await inspector.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'forced-colors', value: 'active' }],
    })
    const colors = await js(
      '[...document.querySelectorAll("main mark")].map(el => getComputedStyle(el).backgroundColor)',
    )
    assert.ok(colors.length)
    for (const color of colors) assert.match(color, /^rgb\(/)
  } finally {
    await inspector.sendCommand('Emulation.setEmulatedMedia', { features: [] })
    inspector.detach()
  }
}

// Time spent choosing a folder is not work, however long it takes.
async function slowPicker({ win, js, click, text }) {
  const { dialog } = require('electron')
  const pick = dialog.showOpenDialog
  const bar = win.setProgressBar
  const states = []
  let elapsed
  win.setProgressBar = (value) => states.push(value)
  dialog.showOpenDialog = async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 5500))
    elapsed = await js('document.querySelector("#elapsed").textContent')
    return pick(...args)
  }
  try {
    await click('.hero [data-action=pick]')
    await text('Review documentation')
    assert.deepEqual(states, [])
    assert.equal(elapsed, '')
  } finally {
    dialog.showOpenDialog = pick
    win.setProgressBar = bar
  }
}

async function appearance({
  win,
  js,
  click,
  expect,
  waitFor,
  shot,
  key,
  fill,
}) {
  const { Menu, shell } = require('electron')
  const { once } = require('node:events')
  const zoom = (percent) =>
    waitFor(
      () => Math.abs(win.webContents.getZoomFactor() * 100 - percent) < 0.01,
    )
  const popup = Menu.prototype.popup
  const menus = []
  Menu.prototype.popup = function ({ window, ...position }) {
    assert.equal(window, win)
    menus.push({ roles: this.items.map((item) => item.role), ...position })
  }
  try {
    const rightClick = async (selector) => {
      const [x, y] = await js(`(() => {
        const box = document.querySelector('${selector}').getBoundingClientRect()
        return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)]
      })()`)
      for (const type of ['mouseDown', 'mouseUp'])
        win.webContents.sendInputEvent({
          type,
          x,
          y,
          button: 'right',
          clickCount: 1,
        })
    }
    await js('document.querySelector("#historyQuery").focus()')
    await rightClick('#historyQuery')
    await waitFor(() => menus.length === 1)
    assert.deepEqual(menus[0], {
      roles: ['cut', 'copy', 'paste', 'selectall'],
      sourceType: 'mouse',
    })
    await rightClick('.commit-row')
    await expect('!!document.querySelector(".commit-menu[open]")')
    await key('Escape')
    await expect('!document.querySelector(".commit-menu[open]")')
    assert.equal(menus.length, 1)
    win.webContents.emit(
      'context-menu',
      {},
      { selectionText: 'visible text', editFlags: { canCopy: true } },
    )
    assert.deepEqual(menus[1].roles, ['copy'])
    // Shift+F10 opens the menu at the text cursor, wherever the pointer is.
    win.webContents.emit(
      'context-menu',
      {},
      {
        isEditable: true,
        editFlags: { canPaste: true },
        menuSourceType: 'keyboard',
        x: 40,
        y: 90,
      },
    )
    const { x, y, sourceType } = menus[2]
    assert.deepEqual([x, y, sourceType], [40, 90, 'keyboard'])
  } finally {
    Menu.prototype.popup = popup
  }

  await click('[data-page=workspace]')
  await expect('!!document.querySelector("[data-action=showInFolder]")')
  assert.match(await js('document.title'), /repository · main · Git Autopen$/)
  await waitFor(() => win.getTitle() === 'repository · main · Git Autopen')
  await click('[data-action=copyPath]')
  await expect(
    'document.querySelector("#toast:not([hidden])")?.textContent === "Repository path copied."',
  )
  const [x, y] = await js(`(() => {
    const r = document.querySelector('#toast').getBoundingClientRect()
    return [Math.round(r.x + r.width/2), Math.round(r.y + r.height/2)]
  })()`)
  win.webContents.sendInputEvent({ type: 'mouseMove', x, y })
  await expect('document.querySelector("#toast").matches(":hover")')
  await shot('workspace-notice')
  await new Promise((resolve) => setTimeout(resolve, 3600))
  assert.equal(await js('document.querySelector("#toast").hidden'), false)
  win.webContents.sendInputEvent({ type: 'mouseMove', x: 1, y: 1 })
  await expect('document.querySelector("#toast").hidden')
  await js('document.querySelector("[data-action=copyPath]").focus()')
  await click('[data-action=copyPath]')
  await expect('!document.querySelector("#toast").hidden')
  for (const type of ['mouseDown', 'mouseUp'])
    win.webContents.sendInputEvent({
      type,
      x,
      y,
      button: 'left',
      clickCount: 1,
    })
  await expect('document.querySelector("#toast").hidden')
  assert.equal(
    await js('document.activeElement.dataset.action'),
    'copyPath',
    'Closing a notice must not move focus',
  )
  win.webContents.sendInputEvent({ type: 'mouseMove', x: 1, y: 1 })
  const original = shell.showItemInFolder
  const locations = []
  shell.showItemInFolder = (dir) => locations.push(dir)
  try {
    await click('[data-action=showInFolder]')
    await waitFor(() => locations.length === 1)
    await js('window.autopen.showInFolder("another-folder")')
    // The Windows temporary folder can use an 8.3 alias for the user name.
    const worktree = realpathSync.native(process.env.AUTOPEN_TEST_REPO)
    assert.deepEqual(locations, [worktree, worktree])
  } finally {
    shell.showItemInFolder = original
  }
  await key('F5')
  await expect('!!document.querySelector("[data-action=copyCheckedTip]")')
  await click('[data-action=trackedFiles]')
  await expect(
    'document.querySelector("#trackedFiles").open && document.querySelector("#trackedRows").ariaBusy === "false"',
  )
  await js(
    'document.querySelector("#trackedRefresh").addEventListener("click", () => window.refreshed = true)',
  )
  await key('F5')
  await expect(
    'window.refreshed && document.querySelector("#trackedRows").ariaBusy === "false"',
  )
  await click('#trackedClose')

  await click('[data-page=settings]')
  await expect('!!document.querySelector("#windowZoom")')
  await js('document.querySelector("#settingsQuery").focus()')
  await key('=', true)
  await zoom(110)
  assert.equal(await js('document.activeElement.id'), 'settingsQuery')
  await key('+', true, 'NumpadAdd')
  await zoom(125)
  assert.equal(await js('document.querySelector("#windowZoom").value'), '125')
  await key('-', true, 'NumpadSubtract')
  await zoom(110)
  await key('0', true, 'Numpad0')
  await zoom(100)
  await fill('#settingsQuery', 'Zoom')
  await expect(
    'document.querySelector("#settingsResults").innerText.includes("Zoom")',
  )
  await fill('#settingsQuery', '')
  await js(`{const el = document.querySelector('#windowZoom')
    el.value = '125'
    el.dispatchEvent(new Event('change', {bubbles:true}))
  }`)
  await zoom(125)
  await shot('zoom-settings')
  await click('.settings-nav [data-section=shortcuts]')
  await expect('!!document.querySelector("#findShortcut")')
  for (const [keyName, label] of [
    ['=', '+'],
    ['-', '-'],
    ['0', '0'],
  ]) {
    await click('#findShortcut')
    await expect(
      'document.activeElement.id === "findShortcut" && document.activeElement.ariaPressed === "true"',
    )
    await key(keyName, true)
    await expect(`document.activeElement.dataset.builtin === '${label}'`)
    await zoom(125)
  }
  await js(
    'document.querySelector("[data-builtin=F5]").scrollIntoView({block:"center", behavior:"instant"})',
  )
  await shot('refresh-shortcut')
  await click('[data-binding=toggleRail]')
  await expect(
    'document.activeElement.matches("[data-binding=toggleRail][aria-pressed=true]")',
  )
  await key('0', true, 'Digit0')
  await expect('!!document.querySelector("[data-restore-binding=toggleRail]")')
  await key('0', true, 'Numpad0')
  await expect('document.body.classList.contains("rail-hidden")')
  await zoom(125)
  await key('0', true, 'Digit0')
  await expect('!document.body.classList.contains("rail-hidden")')
  await zoom(125)
  await click('[data-restore-binding=toggleRail]')
  await expect('!document.querySelector("[data-restore-binding=toggleRail]")')
  await click('.settings-nav [data-section=support]')
  await expect('!!document.querySelector("[data-action=refreshLog]")')
  await js(
    'document.querySelector("[data-action=refreshLog]").addEventListener("click", () => window.logRefreshed = true)',
  )
  await key('F5')
  await expect('window.logRefreshed')
  await click('.settings-nav [data-section=general]')
  await expect('!!document.querySelector("#windowZoom")')
  await click('[data-page=backups]')
  await expect('!!document.querySelector(".backup-list")')
  assert.equal((await js('window.autopen.state()')).layout.zoom, 125)
  await js(
    'document.querySelector(".backup-list [data-action=backups]").addEventListener("click", () => window.backupsRefreshed = true)',
  )
  await key('F5')
  await expect('window.backupsRefreshed')
  win.webContents.setZoomFactor(0.8)
  const loaded = once(win.webContents, 'did-finish-load')
  win.webContents.reload()
  await loaded
  await zoom(125)
  await expect('!!document.querySelector(".backup-list")')
  await key('k', true)
  await expect('document.querySelector("#finder").open')
  await fill('#jumpQuery', 'Zoom')
  const actions = await js('document.querySelector("#jumpResults").innerText')
  for (const label of ['Zoom in', 'Zoom out', 'Reset zoom'])
    assert.ok(actions.includes(label))
  await shot('zoom-actions')
  await fill('#jumpQuery', 'Reset zoom')
  await key('+', true, 'Equal', true)
  await zoom(150)
  assert.equal(await js('document.activeElement.value'), 'Reset zoom')
  await key('Enter')
  await zoom(100)
  await expect('!document.querySelector("#finder").open')
  await click('[data-page=history]')
  await expect('!!document.querySelector(".commit-row")')
}

async function longRead({ win, key, js, expect, click, text, shot }) {
  const { Workspace } = require('../../desktop/workspace.cjs')
  const read = Workspace.prototype.request
  // End any progress group from opening History before measuring the reload.
  await new Promise((resolve) => setTimeout(resolve, 250))
  const bar = win.setProgressBar
  const gate = Promise.withResolvers()
  const states = []
  const record = (value) => states.push(value)
  win.setProgressBar = record
  assert.equal(win.setProgressBar, record)
  Workspace.prototype.request = async function (name, ...args) {
    if (name === 'graph') await gate.promise
    return read.call(this, name, ...args)
  }
  try {
    await key('F5')
    await key('=', true)
    await js(`new Promise((resolve, reject) => {
      const start = performance.now()
      const tick = () => {
        if (document.querySelector('#elapsed').textContent) resolve(true)
        else if (performance.now() - start > 9000) reject(Error('No elapsed time'))
        else requestAnimationFrame(tick)
      }
      tick()
    })`)
    assert.deepEqual(states, [2])
    assert.equal(
      await js('document.querySelector("#elapsed").ariaHidden'),
      'true',
    )
    assert.ok(Math.abs(win.webContents.getZoomFactor() - 1.1) < 0.001)
    await shot('elapsed')
    await click('#cancelRead')
  } finally {
    Workspace.prototype.request = read
    gate.resolve()
  }
  try {
    await text('Read canceled.')
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.deepEqual(states, [2, -1])
    await expect('!document.querySelector("#elapsed").textContent')
    await key('0', true)
    await key('F5')
    await expect('!document.querySelector("main [role=alert]")')
  } finally {
    win.setProgressBar = bar
  }
}

async function people({ js, click, expect, fill, key, shot }) {
  const focus = (selector) =>
    js(`document.querySelector('${selector}').focus()`)
  const read = (selector) => js(`document.querySelector('${selector}').value`)
  const opened = '!!document.querySelector("#editPeople:popover-open")'
  await click('#edit-changeAuthor')
  await expect('!!document.querySelector("#edit-author")')
  await focus('#edit-author')
  await expect(opened)
  assert.equal(await read('#edit-author'), 'History Match')
  assert.equal(
    await js('document.activeElement.getAttribute("aria-controls")'),
    'editPeople',
  )
  assert.equal(
    await js('document.querySelectorAll("#editPeople [role=option]").length'),
    2,
  )
  assert.equal(
    await js(
      'document.querySelector("#editPeople [role=option] bdi").textContent',
    ),
    'History Match',
  )
  await fill('#edit-author', 'Oth')
  await expect(
    'document.querySelectorAll("#editPeople [role=option]").length===1',
  )
  assert.equal(await read('#edit-email'), 'history-match@example.test')
  await key('ArrowDown')
  assert.ok(
    await js(
      'document.getElementById(document.activeElement.getAttribute("aria-activedescendant")).ariaSelected==="true"',
    ),
  )
  assert.equal(await read('#edit-author'), 'Oth')
  await shot('suggest-identity')
  await key('Escape')
  assert.equal(await js(opened), false)
  assert.equal(await read('#edit-author'), 'Oth')
  await key('ArrowDown')
  await key('Enter')
  await expect(
    'document.activeElement.id === "edit-author" && document.activeElement.ariaExpanded === "false"',
  )
  assert.equal(await read('#edit-author'), 'Other Contributor')
  assert.equal(await read('#edit-email'), 'other-contributor@example.test')
  await click('#edit-changeCommitter')
  await expect('!!document.querySelector("#edit-committerEmail")')
  await focus('#edit-committerEmail')
  await fill('#edit-committerEmail', 'unlisted@example.test')
  assert.equal(await js(opened), false)
  // The field stays active when the window loses and regains focus.
  await js(
    'for (const type of ["blur", "focus"]) document.activeElement.dispatchEvent(new FocusEvent(type))',
  )
  assert.equal(await js(opened), false)
  assert.equal(await read('#edit-committer'), 'History Match')
  await fill('#edit-committerEmail', 'OTHER-CONTRIBUTOR')
  await expect(opened)
  await click('#editPeople [role=option] bdi')
  assert.equal(await read('#edit-committer'), 'Other Contributor')
  assert.equal(
    await read('#edit-committerEmail'),
    'other-contributor@example.test',
  )
  await focus('#edit-trailer')
  await fill('#edit-trailer', 'Co-authored-by: his')
  await key('ArrowUp')
  await shot('suggest-trailer')
  await key('Enter')
  assert.equal(
    await read('#edit-trailer'),
    'Co-authored-by: History Match <history-match@example.test>',
  )
  assert.equal(await js(opened), false)
}
async function messages({ js, click, expect, fill, shot }) {
  const restore = '[data-h=restoreMessage]'
  const message = '#edit-message'
  const initial = await js('document.querySelector("#edit-message").value')
  const extent = () =>
    js(`(() => {
    const el = document.querySelector('#edit-message')
    return [el.offsetHeight, el.scrollHeight > el.clientHeight, Math.round(innerHeight * .4)]
  })()`)
  const [small] = await extent()
  const lines = await js(`(() => {
    const el = document.querySelector('#edit-message')
    const { lineHeight, paddingTop, paddingBottom } = getComputedStyle(el)
    return (el.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom)) / parseFloat(lineHeight)
  })()`)
  assert.equal(Math.round(lines), 4, 'A short message must keep four lines')
  assert.ok(
    await js('document.querySelector("[data-h=restoreMessage]").hidden'),
  )
  await fill(
    message,
    'Title\n\nA longer explanation\nwith more context.\n\nOne more paragraph.',
  )
  const [medium] = await extent()
  assert.ok(medium > small)
  await shot('message-editor')
  const revised = '\nNew title & <text>\n\n' + 'Important details\n'.repeat(36)
  await fill(message, revised)
  const [tall, scroll, limit] = await extent()
  assert.ok(tall > medium && scroll && Math.abs(tall - limit) <= 1)
  await click(restore)
  await expect(
    'document.activeElement.id === "edit-message" && document.querySelector("[data-h=restoreMessage]").hidden',
  )
  assert.equal(await js('document.activeElement.value'), initial)
  assert.equal((await extent())[0], small)
  assert.ok(await js('document.execCommand("undo")'))
  assert.equal(await js('document.activeElement.value'), revised)
  assert.equal(
    await js('document.querySelector("[data-h=restoreMessage]").hidden'),
    false,
  )
}

async function externalChanges({
  win,
  js,
  click,
  expect,
  key,
  text,
  fill,
  shot,
  dialogs,
  waitFor,
}) {
  const { setTimeout: delay } = require('node:timers/promises')
  const { dialog } = require('electron')
  const history = require('../../desktop/history.cjs')
  const original = history.graphSnapshot
  const confirm = dialog.showMessageBox
  let started = 0
  let completed = 0
  let last = -Infinity
  let unavailable = false
  let held
  const focus = () => js("window.dispatchEvent(new Event('focus'))")
  async function check() {
    await delay(Math.max(1, last + 2050 - performance.now()))
    const expected = started + 1
    await focus()
    await focus()
    await waitFor(() => completed >= expected)
    await js(
      'new Promise(resolve => requestAnimationFrame(() => resolve(true)))',
    )
    assert.equal(started, expected)
  }
  const hidden = 'document.querySelector("#externalChange").hidden'
  const protectedEdit =
    'document.querySelector("[data-h=refreshExternal]").hidden'
  const field = () =>
    js(`[
    document.activeElement === window.originalField, document.activeElement.value,
    document.activeElement.selectionStart, document.activeElement.selectionEnd,
    document.querySelector('#graphViewport').scrollTop,
    document.querySelector('#graphViewport').getAttribute('aria-activedescendant'),
    Array.from(document.querySelectorAll('.commit-row.selected'), el => el.dataset.oid)
  ]`)
  const select = (selector) =>
    js(`{
    const input = window.originalField = document.querySelector('${selector}')
    input.focus()
    input.setSelectionRange(1, 4)
  }`)
  history.graphSnapshot = async (...args) => {
    started++
    last = performance.now()
    try {
      if (unavailable) throw new Error('Background check unavailable')
      const result = await original(...args)
      if (held) {
        held.ready = true
        await held.promise
        return { ...result, head: '0'.repeat(40) }
      }
      return result
    } finally {
      completed++
    }
  }
  try {
    await fill('#historyQuery', 'Review')
    await expect('document.querySelectorAll(".commit-row").length === 1')
    await select('#historyQuery')
    const initial = await field()
    git('tag', 'external')
    await check()
    await text('History changed outside Git Autopen')
    assert.deepEqual(await field(), initial)
    assert.equal(await js(protectedEdit), false)
    await shot('outside-change')
    await click('[data-h=dismissExternal]')
    await check()
    assert.equal(await js(hidden), true)
    await fill('#historyQuery', '')
    await expect('document.querySelectorAll(".commit-row").length === 3')
    await click('.graph-footer [data-h=edit]')
    await expect('!!document.querySelector("#edit-message")')
    await messages({ js, click, expect, fill, shot })
    await fill('#edit-message', 'Keep this message and the selection')
    await people({ js, click, expect, fill, key, shot })
    await select('#edit-message')
    const draft = await field()
    git('tag', 'another-change')
    await check()
    await text('Your edits are intact.')
    assert.equal(await js(protectedEdit), true)
    assert.deepEqual(await field(), draft)
    await click('[data-h=dismissExternal]')
    await click('#previewEdits')
    await expect('!!document.querySelector(".edit-review")')
    const review = await js('document.querySelector(".edit-review").innerText')
    await readableMarks({ win, js })
    git('switch', '--detach', '--quiet', 'HEAD')
    await check()
    await text('The branch or tip moved.')
    await text('rechecks the branch and tip')
    assert.equal(await js(protectedEdit), true)
    assert.equal(
      await js('document.querySelector(".edit-review").innerText'),
      review,
    )
    await shot('outside-review')
    let prompted = false
    dialog.showMessageBox = async (_win, options) => {
      assert.equal(options.title, 'Unsaved history edits')
      prompted = true
      return { response: options.cancelId }
    }
    await key('F5')
    await waitFor(() => prompted)
    assert.equal(
      await js('document.querySelector(".edit-review").innerText'),
      review,
    )
    dialog.showMessageBox = confirm
    await key('F5')
    await text('Detached HEAD · check out a local branch')
    assert.equal(dialogs.at(-1).title, 'Unsaved history edits')
    assert.match(
      await js('document.title'),
      /repository · Detached HEAD · Git Autopen$/,
    )
    git('switch', '--quiet', 'main')
    await check()
    await text('History changed outside Git Autopen')
    await click('[data-h=refreshExternal]')
    await expect(
      'document.title.includes(" · main · ") && document.querySelector("#externalChange").hidden',
    )
    unavailable = true
    await check()
    assert.equal(await js(hidden), true)
    assert.equal(
      await js('!!document.querySelector("main [role=alert]")'),
      false,
    )
    unavailable = false
    await click('.graph-footer [data-h=edit]')
    await expect('!!document.querySelector("#edit-message")')
    await fill('#edit-message', 'Stay with this commit')
    git('tag', 'dismiss-this-state')
    await check()
    await text('Other refs changed.')
    await click('[data-h=dismissExternal]')
    await click('.inspector-nav [data-h=details]')
    await click('[data-h=branch]')
    await fill('#newBranchName', 'created-in-app')
    await delay(Math.max(1, last + 2050 - performance.now()))
    held = Promise.withResolvers()
    const pending = started + 1
    await focus()
    await waitFor(() => held.ready && started === pending)
    // The write must finish while the earlier snapshot is still held.
    await click('#newBranch [type=submit]')
    await expect(
      'document.querySelector("#toast").textContent.includes("Created created-in-app")',
    )
    assert.equal(completed, pending - 1)
    held.resolve()
    await waitFor(() => completed === pending)
    held = null
    await expect('!document.querySelector("main [role=alert]")')
    assert.equal(await js(hidden), true)
    await check()
    assert.equal(
      await js(hidden),
      true,
      'Creating a branch in the app must not revive a dismissed change',
    )
    git('tag', 'later-change')
    await check()
    await text('Other refs changed.')
    await click('[data-h=dismissExternal]')
    await click('.inspector-nav [data-h=edit]')
    assert.equal(
      await js('document.querySelector("#edit-message").value'),
      'Stay with this commit',
    )
    await click('[data-h=discardEdit]')
    await expect('!document.querySelector("#editForm")')
  } finally {
    held?.resolve()
    history.graphSnapshot = original
    dialog.showMessageBox = confirm
  }
}

async function reachable(js, name) {
  const issues = await js(`(() => {
      const root = [...document.querySelectorAll('dialog[open]')].at(-1) || document.body
      const items = root.querySelectorAll('button, input, textarea, select, summary')
      const issues = []
      for (const el of items) {
        if (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') continue
        el.scrollIntoView({block: 'center',inline:'center',behavior:'instant'})
        const r = el.getBoundingClientRect()
        const visible = document.elementFromPoint(r.x+r.width/2, r.y+r.height/2)
        if (r.width < 10 || r.height < 10 || r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || !el.contains(visible))
          issues.push([el.id || el.dataset.action || el.dataset.h || el.innerText || el.tagName, [r.x,r.y,r.width,r.height].map(Math.round), visible?.className])
      }
      return issues
    })()`)
  assert.deepEqual(
    issues,
    [],
    name + ' has unreachable controls: ' + JSON.stringify(issues),
  )
}

async function atMaxZoom({ win, js, expect }, name) {
  const size = win.getSize()
  const [width, height] = await js('[innerWidth, innerHeight]')
  const zoom = win.webContents.getZoomFactor()
  try {
    win.setSize(810, 610)
    win.webContents.setZoomFactor(1.5)
    await expect('innerWidth <= 540 && innerHeight <= 407')
    await reachable(js, name)
  } finally {
    win.webContents.setZoomFactor(zoom)
    win.setSize(...size)
    await expect(`innerWidth === ${width} && innerHeight === ${height}`)
  }
}

async function compact({ win, js, click, expect, key, shot, fill }) {
  const check = (name) => reachable(js, name)
  win.setSize(810, 610)
  for (let i = 0; i < 3; i++) await key('=', true)
  await expect('innerWidth <= 540 && innerHeight <= 407')
  await shot('zoom-150-history')
  await check('History')
  await js('document.querySelector("#graphViewport").focus()')
  await key('F10', false, '', true)
  await expect('!!document.querySelector(".commit-menu[open]")')
  await check('Commit actions')
  await key('Escape')
  await expect('!document.querySelector(".commit-menu[open]")')
  await click('[data-h=filters]')
  await check('Filters')
  await click('[data-h=filters]')
  await click('.graph-footer [data-h=edit]')
  await expect('!!document.querySelector("#edit-message")')
  await check('Edit')
  await js('document.querySelector("#edit-trailer").focus()')
  await expect('!!document.querySelector("#editPeople:popover-open")')
  const popup = await js(`(() => {
    const box = document.querySelector('#editPeople').getBoundingClientRect()
    return box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth
  })()`)
  assert.ok(popup, 'Suggestions must fit the smallest window')
  await shot('zoom-150-suggestions')
  await key('Escape')
  await key('F1')
  await expect('document.querySelector("#contextHelp").open')
  await check('Help')
  await click('#helpClose')
  await key('k', true)
  await expect('document.querySelector("#finder").open')
  await check('Actions')
  await click('#finderClose')
  await fill('#edit-message', 'Review the current draft at 150%')
  await key('k', true)
  await expect('document.querySelector("#finder").open')
  await fill('#jumpQuery', 'View current draft')
  await expect('!!document.querySelector("#jump-0 [data-pick]")')
  await key('Enter')
  await expect('document.querySelector("#draftPreview").open')
  await check('Draft preview')
  await click('[data-draft-close]')
  await click('#previewEdits')
  await expect('!!document.querySelector(".edit-review")')
  await check('Review edits')
  await click('[data-h=backEdit]')
  await click('[data-h=discardEdit]')
  await expect('!document.querySelector("#editForm")')
  await click('.repo-switch')
  await expect('document.querySelector("#repositories").open')
  await check('Folders')
  await click('#repositories [data-action=editRecentLabel]')
  await expect('document.querySelector("#labelDialog").open')
  await check('Folder label')
  await click('[data-action=cancelLabel]')
  await click('#repositories [data-action=location]')
  await expect('document.querySelector("#folderLocation").open')
  await check('Open by path')
  await click('[data-action=cancelLocation]')
  for (const page of ['workspace', 'profile', 'backups', 'guide', 'settings']) {
    await click('[data-page=' + page + ']')
    await expect(
      '!!document.querySelector("[data-page=' + page + '][aria-current]")',
    )
    if (page === 'guide')
      await js(
        'document.querySelectorAll(".guide-block").forEach(el => el.open = true)',
      )
    await check(page)
    if (page === 'workspace') {
      await click('[data-action=trackedFiles]')
      await expect('document.querySelector("#trackedRows")?.ariaBusy==="false"')
      await check('Tracked changes')
      await click('#trackedClose')
    }
  }
  for (const section of ['updates', 'shortcuts', 'support', 'general']) {
    await click('.settings-nav [data-section=' + section + ']')
    await expect(
      '!!document.querySelector(".settings-nav [data-section=' +
        section +
        '][aria-current]")',
    )
    await check(section)
    if (section === 'support') {
      const log = await js('model.diagnostics')
      assert.match(log, /graph  complete/)
      assert.doesNotMatch(log, /zoom|graphSnapshot/)
    }
    if (section === 'updates') {
      await click('[data-action=runningNotes]')
      await expect('document.querySelector("#releaseNotes").open')
      await check('Release notes')
      await click('[data-action=closeNotes]')
    }
  }
  await js(
    'document.querySelector("#windowZoom").scrollIntoView({block:"center"})',
  )
  await shot('zoom-150-settings')
  await key('0', true)
  win.setSize(1240, 840)
  await expect('innerWidth > 1000')
}

async function exercise(context) {
  const { click, text, win, expect, js } = context
  await text('Open a Git repository')
  await atMaxZoom({ win, js, expect }, 'Welcome')
  await slowPicker(context)
  context.key = (key, mod = false, code = '', shiftKey = false) => {
    const primary = process.platform === 'darwin' ? 'metaKey' : 'ctrlKey'
    return context.js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key, code, shiftKey, [primary]: mod, bubbles: true, cancelable: true })}))`,
    )
  }
  await highContrast(context)
  await appearance(context)
  await longRead(context)
  await externalChanges(context)
  await compact(context)
}

async function reorder({ win, js, click, expect, shot, text }) {
  await js(`{
    const graph = document.querySelector('#graphViewport')
    graph.focus()
    for (let i=0; i<32; i++)
      graph.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowDown',shiftKey:true,bubbles:true}))
  }`)
  await text('33 selected')
  await atMaxZoom({ win, js, expect }, 'Long selected history')
  await click('.graph-footer [data-h=edit]')
  await expect('!!document.querySelector("#edit-operation")')
  await js(`{
    const operation = document.querySelector('#edit-operation')
    operation.value = 'reorder'
    operation.dispatchEvent(new Event('change',{bubbles:true}))
  }`)
  const values = () =>
    js(
      '[...document.querySelectorAll(".edit-order code")].map(el=>el.textContent)',
    )
  const before = await values()
  assert.equal(before.length, 33)
  await atMaxZoom({ win, js, expect }, 'Long reorder list')
  const first = '.order-position[data-index="0"]'
  const key = (key, altKey = true) =>
    js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key, altKey, bubbles: true, cancelable: true })}))`,
    )
  await js(`document.querySelector('${first}').focus()`)
  await key('ArrowUp')
  assert.deepEqual(await values(), before)
  await key('ArrowDown')
  assert.deepEqual((await values()).slice(0, 2), [before[1], before[0]])
  assert.equal(await js('document.activeElement.dataset.index'), '1')
  await key('ArrowUp')
  assert.deepEqual(await values(), before)
  await click(first)
  await expect('document.activeElement.id === "edit-position"')
  assert.equal(await key('ArrowDown'), true)
  await js(
    'document.querySelector("#edit-position").dispatchEvent(new Event("change",{bubbles:true}))',
  )
  await expect('!!document.querySelector(".order-position")')
  win.focus()
  const mouse = (type, x, y) =>
    win.webContents.sendInputEvent({
      type,
      x,
      y,
      button: 'left',
      clickCount: 1,
      modifiers: type === 'mouseUp' ? [] : ['leftbuttondown'],
    })
  const coordinates = () =>
    js(`(() => {
    const handle = document.querySelector('${first}')
    handle.scrollIntoView({block:'start',behavior:'instant'})
    const r = handle.getBoundingClientRect()
    const row = document.querySelector('.edit-order li:nth-child(4)').getBoundingClientRect()
    const pane = handle.closest('.scroll-pane')
    return [r.x+r.width/2,r.y+r.height/2,row.bottom-4,pane.getBoundingClientRect().bottom-3,pane.scrollTop].map(Math.round)
  })()`)
  const [x, y, , edge, top] = await coordinates()
  mouse('mouseDown', x, y)
  mouse('mouseMove', x, edge)
  await expect(
    `document.querySelector('#editForm .scroll-pane').scrollTop > ${top + 50} && !!document.querySelector('.order-below')`,
  )
  await key('Escape', false)
  mouse('mouseUp', x, edge)
  await expect(
    '!document.querySelector(".order-dragging,.order-below,#edit-position")',
  )
  assert.deepEqual(await values(), before)
  const [left, start, end] = await coordinates()
  mouse('mouseDown', left, start)
  mouse('mouseMove', left, end)
  await expect('!!document.querySelector(".order-below")')
  mouse('mouseUp', 1, end)
  await expect('!document.querySelector(".order-dragging,.order-below")')
  assert.deepEqual(
    await values(),
    before,
    'Releasing outside the list cancels the move',
  )
  mouse('mouseDown', left, start)
  mouse('mouseMove', left, end)
  await expect(
    '!!document.querySelector(".edit-order li:nth-child(4).order-below")',
  )
  await shot('reorder-drag')
  mouse('mouseUp', left, end)
  await expect('document.activeElement.dataset.index === "3"')
  assert.deepEqual(await values(), [
    ...before.slice(1, 4),
    before[0],
    ...before.slice(4),
  ])
  await click('[data-h=undoStructure]')
  assert.deepEqual(await values(), before)
  // Scrolling must stop at either end. A small overshoot still drops there.
  for (const [from, past, to] of [
    [14, -20, 0],
    [16, 20, 32],
  ]) {
    const [x, y, edge] = await js(`(() => {
      const row = document.querySelectorAll('.edit-order li')[${from}]
      row.scrollIntoView({block:'center',behavior:'instant'})
      const r = row.querySelector('.order-position').getBoundingClientRect()
      const pane = row.closest('.scroll-pane').getBoundingClientRect()
      return [r.x+r.width/2, r.y+r.height/2, ${past < 0 ? 'pane.top' : 'pane.bottom'}].map(Math.round)
    })()`)
    mouse('mouseDown', x, y)
    mouse('mouseMove', x, edge + past)
    await expect(
      `!!document.querySelector('.edit-order li:nth-child(${to + 1}):is(.order-above,.order-below)')`,
    )
    mouse('mouseUp', x, edge + past)
    await expect(`document.activeElement.dataset.index === "${to}"`)
    const moved = [...before]
    moved.splice(to, 0, ...moved.splice(from, 1))
    assert.deepEqual(await values(), moved)
    await click('[data-h=undoStructure]')
    assert.deepEqual(await values(), before)
  }
  await click('[data-h=discardEdit]')
  await expect('!document.querySelector("#editForm")')
  await click('[data-h=clear]')
  await js('document.querySelector("#graphViewport").focus()')
  await key('Home', false)
  await expect(
    'document.querySelector(".focused").getAttribute("aria-posinset") === "1"',
  )
}

// Loading ten pages must not take a second line from the graph. The command
// stays in Actions where the button does not fit.
async function footer({ win, js, click, expect, fill }) {
  const size = win.getSize()
  const height = 'document.querySelector("#graphFooter").offsetHeight'
  const button = 'document.querySelector("[data-h=morePages]").offsetWidth'
  assert.ok(await js(button))
  const line = await js(height)
  try {
    win.setSize(1180, 840)
    await expect('innerWidth < 1190')
    for (const row of [0, 1])
      await js(
        `document.querySelectorAll('.commit-row [data-check]')[${row}].click()`,
      )
    await expect('!!document.querySelector("#graphFooter [data-h=compare]")')
    assert.equal(await js(height), line)
    await click('#graphFooter [data-h=clear]')
    win.setSize(810, 610)
    await expect('innerWidth < 850')
    assert.equal(await js(height), line)
    assert.equal(await js(button), 0)
    await click('.topbar [data-action=findActions]')
    await expect('document.querySelector("#finder").open')
    await fill('#jumpQuery', 'Load 2,400 more commits')
    await expect(
      'document.querySelector("#jumpResults").innerText.includes("Load 2,400 more commits")',
    )
    await click('#finderClose')
  } finally {
    win.setSize(...size)
    await expect('innerWidth > 1190')
  }
}

async function pages({ win, js, click, text, expect, shot, fill }) {
  const { Workspace } = require('../../desktop/workspace.cjs')
  const request = Workspace.prototype.request
  await text('Open a Git repository')
  await click('.hero [data-action=pick]')
  await text('240+ commits')
  // Initial bounds are clamped to the primary display on small runners.
  win.setSize(1380, 880)
  await expect('document.querySelector(".commit-list").clientWidth > 680')
  await shot('load-more')
  await atMaxZoom({ win, js, expect }, 'Load more history')
  await footer({ win, js, click, expect, fill })
  await reorder({ win, js, click, text, expect, shot })
  await click('[data-check]')
  const selected = await js(
    'document.querySelector(".commit-row.selected.focused").dataset.oid',
  )
  await js('document.querySelector("#graphViewport").scrollTop=840')
  // scrollTop changes before the next frame replaces the virtualized rows.
  await expect(
    'document.querySelector("#graphViewport").scrollTop===840 && Number(document.querySelector(".commit-row")?.getAttribute("aria-posinset")) > 1',
  )
  const position = () =>
    js(`[
    document.querySelector('.commit-row').getAttribute('aria-setsize'),
    document.querySelector('#graphViewport').scrollTop,
    document.querySelector('#graphViewport').getAttribute('aria-activedescendant'),
    document.querySelector('#graphCount').innerText]`)
  const before = await position()
  assert.deepEqual(before, ['240', 840, null, '1 selected'])
  // Let any focus check from the pointer test leave the two-second throttle.
  await new Promise((resolve) => setTimeout(resolve, 2050))
  git('tag', 'external-while-scrolled')
  await js("window.dispatchEvent(new Event('focus'))")
  await text('History changed outside Git Autopen')
  assert.deepEqual(await position(), before)
  await click('[data-h=dismissExternal]')
  assert.deepEqual(await position(), before)
  git('tag', '--delete', 'external-while-scrolled')
  const more = '[data-h=morePages]'
  for (const cancel of [false, true]) {
    const gate = Promise.withResolvers()
    let count = 0
    Workspace.prototype.request = async function (action, ...args) {
      if (action === 'graph' && ++count === 3) {
        if (!cancel) throw new Error('Simulated third-page failure')
        await gate.promise
      }
      return request.call(this, action, ...args)
    }
    try {
      await click(more)
      if (!cancel) await text('Simulated third-page failure')
      if (cancel) {
        await js(`new Promise((resolve, reject) => {
          const start = performance.now()
          const tick = () => {
            const bar = document.querySelector('.busy-line')
            if (bar.innerText.includes('Loading more history · Page 3 of 10') && document.querySelector('#cancelRead:enabled')?.offsetWidth) resolve(true)
            else if (performance.now() - start > 10000) reject(Error(bar.innerText))
            else requestAnimationFrame(tick)
          }
          tick()
        })`)
        await shot('ten-page-progress')
        await click('#cancelRead')
      }
    } finally {
      gate.resolve()
      Workspace.prototype.request = request
    }
    if (cancel) await text('Read canceled.')
    assert.equal(count, 3)
    assert.deepEqual(await position(), before)
  }
  const key = (key, mod = false) =>
    js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key, [process.platform === 'darwin' ? 'metaKey' : 'ctrlKey']: mod, bubbles: true, cancelable: true })}))`,
    )
  await key('k', true)
  await expect('document.querySelector("#finder").open')
  await fill('#jumpQuery', 'Load 2,400 more commits')
  await expect(
    'document.querySelector("#jumpResults").innerText.includes("Load 2,400 more commits")',
  )
  await key('Enter')
  await expect(
    'document.querySelector(".commit-row").getAttribute("aria-setsize")==="2640"',
  )
  assert.deepEqual((await position()).slice(1), before.slice(1))
  await click('[data-page=settings]')
  await expect('!!document.querySelector("#settingsQuery")')
  const saved = (await js('window.autopen.state()')).historyView
  assert.equal(saved.count, 2400)
  assert.equal(saved.position.scroll, 840)
  assert.equal(saved.position.focus, selected)
  assert.deepEqual(saved.position.selected, [selected])
  await click('[data-page=history]')
  await expect('!!document.querySelector("[data-h=more]")')
  await click('[data-h=more]')
  await expect(
    'document.querySelector(".commit-row").getAttribute("aria-setsize")==="2641"',
  )
  await expect('!document.querySelector("[data-h=morePages]")')
  await js('document.querySelector("#graphViewport").focus()')
  await key('End')
  await expect(
    'document.querySelector(".focused")?.getAttribute("aria-posinset")==="2641"',
  )
  await click('[data-page=settings]')
  await expect('!!document.querySelector("#settingsQuery")')
  assert.equal((await js('window.autopen.state()')).historyView, null)
}

module.exports = { exercise, pages, atMaxZoom }
