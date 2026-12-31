// Native pickers and modal responses are substituted. The sandboxed page,
// preload, IPC, engine, temporary repository and keyring are real.
const { app, dialog, shell, clipboard, Menu } = require('electron')
const { strict: assert } = require('node:assert')
const fs = require('node:fs/promises')
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const { atMaxZoom } = require('./window-controls-window.cjs')
const fault = process.env.AUTOPEN_TEST_FAULT
const historyTest = process.env.AUTOPEN_TEST_HISTORY
// Opening a native popup would block unattended right-click tests.
Menu.prototype.popup = function () {}
let pasted = ''
clipboard.writeText = async (value) => {
  pasted = value
}
const stage = process.env.AUTOPEN_TEST_SESSION
const testData = process.env.AUTOPEN_TEST_DATA
const holdReceipt = process.env.AUTOPEN_TEST_HOLD_RECEIPT === '1'
if (holdReceipt) {
  const unlink = fs.unlink
  let attempts = 0
  fs.unlink = async (file) => {
    if (
      path.dirname(file) === testData &&
      path.basename(file).startsWith('pending-') &&
      ++attempts <= 2
    )
      throw Object.assign(new Error('Locked record'), { code: 'EPERM' })
    return unlink(file)
  }
}
if (historyTest === 'folders') {
  const rename = fs.rename
  let denied = false
  let labelDenied = false
  fs.rename = async (from, to) => {
    // Fail each first explicit change, even if a layout save happens first.
    if (to === path.join(testData, 'session.json')) {
      const session = JSON.parse(await fs.readFile(from, 'utf8'))
      if (!denied && session.pinnedRecent?.length) {
        denied = true
        throw Object.assign(new Error('Full device'), { code: 'ENOSPC' })
      }
      if (!labelDenied && Object.keys(session.recentLabels || {}).length) {
        labelDenied = true
        throw Object.assign(new Error('Full device'), { code: 'ENOSPC' })
      }
    }
    return rename(from, to)
  }
}
let denyDraftSave = false
if (stage === 'draft-kept') {
  const rename = fs.rename
  fs.rename = async (from, to) => {
    if (denyDraftSave && path.basename(to).startsWith('draft-'))
      throw Object.assign(new Error('Full device'), { code: 'ENOSPC' })
    return rename(from, to)
  }
}
if (stage === 'draft-relocated') {
  const unlink = fs.unlink
  fs.unlink = async (file) => {
    if (
      path.dirname(file) === testData &&
      path.basename(file).startsWith('draft-')
    )
      throw Object.assign(new Error('Read-only data folder'), {
        code: 'EACCES',
      })
    return unlink(file)
  }
}
let settingsFixture
// Windows stops drawing a window that others cover. Dialogs then never report
// closing and resizes stall. Keep the tests independent of the desktop in use.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
app.setVersion(require('../../package.json').version)
app.setPath('userData', testData)
app.setPath('downloads', testData)
// Keep window tests offline. Chromium rejects this restricted port before
// sending a request, even on a clean profile without system dictionaries.
app.on('session-created', (session) => {
  if (process.platform !== 'darwin')
    session.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:1/')
})
if (stage) {
  settingsFixture = require('./settings-window.cjs').install(testData, shell)
  if (stage === 'switch-nightly') app.setVersion(settingsFixture.nightly)
} else
  global.fetch = async () => {
    // Signing and history editing must keep working when startup checks fail.
    throw new Error('Offline desktop fixture.')
  }
let confirmations = 0
dialog.showSaveDialog = async (_win, options) => ({
  canceled: false,
  filePath: path.join(testData, options.defaultPath),
})
dialog.showOpenDialog = async (_win, options) => ({
  canceled: false,
  filePaths: [
    options.properties.includes('openDirectory')
      ? process.env.AUTOPEN_TEST_REPO
      : options.title === 'Import signing profile'
        ? path.join(testData, 'git-autopen-signing-profile.json')
        : options.title === 'Import preferences'
          ? path.join(testData, 'git-autopen-preferences.json')
          : options.title === 'Import draft'
            ? path.join(testData, 'git-autopen-draft.json')
            : options.title === 'Choose an SSH public key'
              ? process.env.AUTOPEN_TEST_SSH_PUB
              : process.env.AUTOPEN_TEST_GPG,
  ],
})
const dialogs = []
let permissionPrompts = 0
let crashes = 0
dialog.showMessageBox = async (win, options) => {
  if (!options && win.title === 'Git Autopen') {
    assert.equal(stage, 'draft-crash')
    assert.match(win.message, /stopped unexpectedly/)
    assert.equal(win.buttons[win.defaultId], 'Reopen workspace')
    assert.equal(win.buttons[1], 'Quit')
    return { response: ++crashes === 1 ? win.defaultId : 1 }
  }
  if (!options && win.title === 'Git Autopen updates') {
    permissionPrompts++
    assert.equal(win.defaultId, 0)
    assert.equal(win.cancelId, 0)
    assert.match(win.detail, /GitHub.*at launch and every six hours/)
    assert.match(win.detail, /separate permission/)
    assert.deepEqual(win.buttons, ['Manual checks only', 'Check automatically'])
    assert.equal(settingsFixture?.requests.length ?? 0, 0)
    return {
      response: ['configure', 'allow', 'withdraw'].includes(stage) ? 1 : 0,
    }
  }
  dialogs.push(options)
  if (options.title === 'Recovery copy kept') {
    assert.equal(stage, 'draft-relocated')
    assert.match(options.detail, /next time/)
    return { response: 0 }
  }
  assert.equal(options.defaultId, 0)
  assert.equal(options.cancelId, 0)
  if (historyTest) {
    assert.ok(
      [
        'Create branch',
        'Apply history edits',
        'Undo history rewrite',
        'Redo history rewrite',
        'Unsaved history edits',
        'Close Git Autopen',
        'Update signing profile',
      ].includes(options.title),
      options.title,
    )
    if (options.title === 'Apply history edits') {
      confirmations++
      return { response: confirmations === 1 ? 0 : 1 }
    }
    if (options.title === 'Close Git Autopen') return { response: 0 }
    return { response: 1 }
  }
  if (stage) {
    if (
      ['Automatic update checks', 'Automatic downloads'].includes(options.title)
    ) {
      assert.equal(stage, 'import-consent')
      assert.equal(options.defaultId, 0)
      assert.match(options.detail, /GitHub/)
      const attempts = dialogs.filter((item) => item.title === options.title)
      return {
        response:
          attempts.length === (options.title === 'Automatic downloads' ? 3 : 2)
            ? 1
            : 0,
      }
    }
    if (options.title === 'Recover signing profile only') {
      assert.match(options.detail, /history/i)
      return { response: stage === 'draft-profile' ? 1 : 0 }
    }
    if (options.title === 'Update and Restart') {
      assert.match(options.detail, /recovery copy/)
      assert.equal(options.defaultId, 0)
      assert.equal(options.cancelId, 0)
      const attempts = dialogs.filter((item) => item.title === options.title)
      return { response: attempts.length === 1 ? 0 : 1 }
    }
    if (options.title === 'Close Git Autopen') {
      if (stage === 'draft-kept') {
        assert.deepEqual(options.buttons, [
          'Cancel',
          'Keep draft',
          'Discard edits',
        ])
        return { response: 1 }
      }
      if (stage === 'draft-crash') {
        await new Promise((resolve) => setTimeout(resolve, 550))
        return { response: 0 }
      }
      if (stage === 'draft-relocated') {
        assert.equal(options.buttons[2], 'Discard edits')
        return { response: 2 }
      }
      if (options.detail.includes('Unsaved signing profile'))
        return { response: 0 }
      assert.match(options.detail, /download will be canceled/)
      return { response: 1 }
    }
    if (options.title === 'Could not keep draft') {
      assert.equal(stage, 'draft-kept')
      assert.match(options.detail, /try again|retry/i)
      denyDraftSave = false
      return { response: 0 }
    }
    if (options.title === 'Close repository') {
      assert.equal(stage, 'draft-resume')
      assert.equal(options.buttons[1], 'Keep draft')
      const attempt = dialogs.filter(
        (item) => item.title === options.title,
      ).length
      return { response: [0, 2, 1][attempt - 1] }
    }
    if (options.title === 'Remove recent repository') {
      const attempts = dialogs.filter((item) => item.title === options.title)
      return { response: attempts.length === 1 ? 0 : 1 }
    }
    assert.ok(
      [
        'Import preferences',
        'Restore defaults',
        'Restore shortcut defaults',
        'Update signing profile',
        'Clear recent repositories',
        'Unsaved signing profile',
        'Unsaved history edits',
        'Discard recovery copy',
      ].includes(options.title),
      options.title,
    )
    return { response: 1 }
  }
  if (options.title === 'Inspect rewrite outcome') return { response: 1 }
  const progressVisible = await win.webContents.executeJavaScript(`(() => {
    const line = document.querySelector('.busy-line')
    const box = line.getBoundingClientRect()
    return box.height > 0 && box.top >= 0 && box.bottom <= innerHeight &&
      line.innerText.includes('GnuPG') && !document.querySelector('#plan').innerText.includes('Read-only')
  })()`)
  assert.ok(
    progressVisible,
    'the signing status must stay onscreen at confirmation',
  )
  confirmations++
  return { response: !fault && confirmations === 1 ? 0 : 1 }
}
dialog.showErrorBox = (_title, error) => {
  console.error(error)
  app.exit(1)
}
app.once('browser-window-created', (_event, win) => {
  win.webContents.once('did-finish-load', () =>
    exercise(win).then(
      () => {
        console.log('Desktop workflow passed')
        if (stage === 'draft-crash') win.webContents.forcefullyCrashRenderer()
        else if (stage) win.close()
        else app.exit(0)
      },
      (error) => {
        console.error(error)
        app.exit(1)
      },
    ),
  )
})
if (stage)
  app.on('window-all-closed', () => {
    if (stage === 'draft-crash') assert.equal(crashes, 2)
    if (stage === 'draft-relocated')
      assert.equal(dialogs.at(-1).title, 'Recovery copy kept')
    app.quit()
  })
require('../../desktop/main.cjs')

async function capture(win, file) {
  await win.webContents.executeJavaScript(`(async () => {
    await document.fonts.ready
    await Promise.all([...document.images].map(image => image.decode()))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return true
  })()`)
  // Chromium can report the first compositor frame as empty while showing a
  // native window. Do not save a blank screenshot as evidence.
  for (let attempt = 0; attempt < 10; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    if (!win.isVisible()) continue
    let image
    try {
      image = await win.webContents.capturePage()
    } catch (error) {
      if (attempt === 9) throw error
      continue
    }
    if (image.isEmpty()) continue
    const pixels = image.resize({ width: 96 }).toBitmap()
    if (new Set(pixels).size > 20) return fs.writeFile(file, image.toPNG())
  }
  throw new Error('The window did not produce a painted frame.')
}

async function exercise(win) {
  const js = (code) => win.webContents.executeJavaScript(code)
  const idle = () =>
    js("document.querySelector('main').getAttribute('aria-busy') === 'false'")
  async function waitFor(predicate) {
    const end = Date.now() + 15000
    while (Date.now() < end) {
      if ((await idle()) && (await predicate())) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(
      'Window did not reach the expected state. ' +
        (await js("document.querySelector('main').innerText")),
    )
  }
  const text = (value) =>
    waitFor(() =>
      js(
        'document.querySelector("main").innerText.includes(' +
          JSON.stringify(value) +
          ')',
      ),
    )
  const expect = (expression) => waitFor(() => js(expression))
  const click = (selector) =>
    js('document.querySelector(' + JSON.stringify(selector) + ').click()')
  const fill = (selector, value) =>
    js(
      `{const input = document.querySelector(${JSON.stringify(selector)}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('input', {bubbles:true}))}`,
    )
  if (historyTest)
    return require('./history-window.cjs').exercise({
      win,
      js,
      text,
      click,
      fill,
      waitFor,
      capture,
      dialogs,
      clipboardText: () => pasted,
    })
  if (stage)
    return settingsFixture.exercise({
      win,
      js,
      click,
      fill,
      text,
      waitFor,
      capture,
      stage,
      permissionPrompts,
      dialogs,
      clipboardText: () => pasted,
      denyDraftSave: () => {
        denyDraftSave = true
      },
    })
  await text('Open a Git repository')
  assert.equal(await js('typeof require'), 'undefined')
  assert.equal(await js('document.activeElement.matches("h1")'), false)
  assert.equal(await js('document.querySelector("#rail").offsetWidth'), 0)
  assert.equal(
    await js('document.querySelectorAll("main [data-action=pick]").length'),
    1,
  )
  await js('document.querySelector(".cover-art").decode()')
  if (process.env.AUTOPEN_TEST_SCREENSHOT)
    await capture(win, process.env.AUTOPEN_TEST_SCREENSHOT)
  win.setSize(820, 640)
  await waitFor(() => js('innerWidth < 850'))
  assert.ok(
    await js(`['.welcome', '.welcome-body', '.hero'].every(selector => {
    const element = document.querySelector(selector)
    return element.scrollWidth <= element.clientWidth + 1
  })`),
  )
  const shot = async (name) => {
    const dir = process.env.AUTOPEN_TEST_HISTORY_SCREENSHOTS
    if (dir) await capture(win, path.join(dir, name + '.png'))
  }
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: process.env.AUTOPEN_TEST_REPO,
      encoding: 'utf8',
    })
  const reviewedTip = git('rev-parse', 'HEAD').trim()
  const inspectSigning = async (replacement, done = false) => {
    const button = replacement ? 'inspectReplacements' : 'inspectSigning'
    await click('#plan [data-action=' + button + ']')
    const inspect = (expression) =>
      js('document.querySelector("#signingReview")' + expression)
    assert.ok(await inspect('.open'))
    assert.equal(await js('document.activeElement.id'), 'reviewQuery')
    assert.equal(
      await js('document.querySelector("#reviewKind").value'),
      replacement ? 'replace' : '',
    )
    assert.match(
      await inspect('.querySelector("h2").innerText'),
      done ? /Original commits/ : /Affected commits/,
    )
    await waitFor(() =>
      inspect(
        '.querySelector("#reviewDetail")?.innerText.includes(' +
          JSON.stringify(
            replacement ? 'signed with different key' : 'Desktop smoke test',
          ) +
          ')',
      ),
    )
    assert.ok(
      await inspect(
        '.scrollWidth <= document.querySelector("#signingReview").clientWidth + 1',
      ),
    )
    const id = await inspect('.querySelector("#reviewDetail code").textContent')
    assert.equal(id, reviewedTip)
    if (!done)
      await shot(replacement ? 'signing-replacement-detail' : 'signing-detail')
    await click('#copyReviewedId')
    await waitFor(() =>
      inspect('.querySelector("#reviewFeedback").innerText.includes("copied")'),
    )
    assert.equal(pasted, id)
    await fill('#reviewQuery', 'no-match')
    assert.ok(await js('document.querySelector("#copyReviewedId").disabled'))
    assert.ok(await inspect('.innerText.includes("No matching commits")'))
    await fill('#reviewQuery', id.slice(0, 9).toUpperCase())
    assert.equal(await inspect('.querySelector("[role=option]").title'), id)
    if (replacement) {
      await fill('#reviewQuery', '')
      await js(
        'document.querySelector("#reviewKind").selectedIndex=0; document.querySelector("#reviewKind").dispatchEvent(new Event("change",{bubbles:true}))',
      )
      const ids = git('rev-list', '--reverse', 'HEAD').trim().split('\n')
      assert.equal(ids.length, 52)
      assert.equal(
        await inspect('.querySelectorAll("[role=option]").length'),
        50,
      )
      await click('#copyReviewedPage')
      await waitFor(() => pasted === ids.slice(0, 50).join('\n'))
      await click('#reviewNext')
      assert.equal(
        await inspect('.querySelector("[aria-selected=true]").title'),
        ids[50],
      )
      assert.match(
        await inspect('.querySelector("#reviewDetail").innerText'),
        /Recreate only/,
      )
      const key = (value) =>
        js(
          'document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"' +
            value +
            '",bubbles:true,cancelable:true}))',
        )
      await key('ArrowUp')
      assert.equal(
        await inspect('.querySelector("[aria-selected=true]").title'),
        ids[49],
      )
      await key('End')
      await waitFor(() =>
        inspect(
          '.querySelector("#reviewDetail").innerText.includes("signed with different key")',
        ),
      )
      assert.equal(
        await inspect('.querySelector("[aria-selected=true]").title'),
        reviewedTip,
      )
      await shot('signing-multiple')
      await atMaxZoom({ win, js, expect }, 'Signing review')
      await require('./qol-signing-window.cjs').review({
        js,
        click,
        fill,
        waitFor,
        shot,
        ids,
        clipboardText: () => pasted,
      })
    }
    await click('#closeReview')
    assert.ok(!(await inspect('.open')))
  }
  if (!fault) await shot('empty-small')
  await click('.hero [data-action="pick"]')
  if (fault) {
    await text('Preview history')
    await click('.hero [data-action="preview"]')
    await text('This will replace signatures on 1 matching commit')
    await shot('replacement')
    await inspectSigning(true)
    process.env.GIT_AUTOPEN_GIT = fault
    await click('[data-action="apply"]')
    await text('commit outcome could not be confirmed')
    delete process.env.GIT_AUTOPEN_GIT
    assert.match(dialogs[0].detail, /Replace existing signatures on 1/)
    assert.equal(dialogs[0].buttons[1], 'Replace signatures and sign')
    await click('[data-action=showPendingBackup]')
    await text('Create recovery branch')
    assert.ok(
      await js('document.activeElement.matches("[data-action=inspectBackup]")'),
    )
    await text('Inspect outcome')
    await shot('recovery')
    const warning = await js(
      'document.querySelector(".recovery-notice").innerText',
    )
    assert.match(warning, /refs\/heads\/main/)
    assert.match(warning, /refs\/git-autopen\/backups\//)
    assert.equal(warning.match(/[0-9a-f]{40}/g).length, 2)
    const { pending } = await js('window.autopen.state()')
    await click('[data-action=copyRecovery]')
    await waitFor(() => pasted?.includes(pending.backup))
    assert.equal(
      pasted,
      [
        pending.branch,
        'Original tip  ' + pending.tip,
        'Planned tip  ' + pending.newTip,
        pending.backup,
      ].join('\n'),
    )
    assert.deepEqual((await js('window.autopen.state()')).pending, pending)
    await click('[data-action="acknowledge"]')
    await waitFor(() => js('!document.querySelector(".recovery-notice")'))
    assert.match(dialogs[1].message, /Both refs match/)
    const published = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: process.env.AUTOPEN_TEST_REPO,
      encoding: 'utf8',
    }).trim()
    await click('[data-page=history]')
    await waitFor(() => js('!!document.querySelector(".commit-row")'))
    assert.equal(
      await js('document.querySelector(".commit-row").dataset.oid'),
      published,
      'after inspection the graph must display the published tip',
    )
    assert.equal(confirmations, 1)
    return
  }
  await text('Set up signing profile')
  await click('.hero [data-action="profile"]')
  await text('Primary key fingerprint')
  await fill('#identityName', process.env.AUTOPEN_TEST_NAME)
  await fill('#identityEmail', process.env.AUTOPEN_TEST_EMAIL)
  await click('[data-action="program"]')
  await text('Use chosen executable')
  await shot('gpg-small')
  await click('[data-action="keys"]')
  await text('Available signing keys')
  await js(
    "const key=document.querySelector('#localKey'); key.selectedIndex=1; key.dispatchEvent(new Event('change',{bubbles:true}))",
  )
  await click('#profileForm [type="submit"]')
  await text('Preview history')
  const saved = git('config', '--local', 'autopen.profile').trim()
  git(
    'config',
    '--local',
    'autopen.profile',
    saved.replace(':author:', ':either:'),
  )
  await click('.hero [data-action="preview"]')
  await text('Review and sign')
  assert.equal(await js('document.activeElement.id'), 'plan')
  await shot('signing-plan')
  await inspectSigning(false)
  await click('[data-page="profile"]')
  await text('Primary key fingerprint')
  assert.equal(
    await js('document.querySelector("#matchField").value'),
    'either',
  )
  await click('[data-page="workspace"]')
  await text('Review and sign')
  await js('document.querySelector("#plan .primary").scrollIntoView()')
  await click('[data-action="apply"]')
  await text('Review and sign')
  await click('[data-action="apply"]')
  await text('History signed')
  assert.equal(await js('document.activeElement.id'), 'plan')
  await inspectSigning(false, true)
  assert.match(dialogs[0].detail, /Primary key [0-9A-F]{40}/)
  if (holdReceipt) {
    await text('Git confirmed the rewrite')
    assert.ok(await js('!!document.querySelector(".recovery-notice")'))
    const read = () => js('window.autopen.state()')
    assert.equal((await read()).reversal, null)
    await click('[data-action=acknowledge]')
    await text('Could not dismiss')
    assert.ok((await read()).pending)
    await click('[data-action=acknowledge]')
    await waitFor(() => js('!document.querySelector(".recovery-notice")'))
    assert.match(dialogs.at(-1).message, /Both refs match/)
    assert.ok((await read()).reversal)
    await click('[data-page=backups]')
    await text('Undo rewrite')
    return
  }
  process.env.GIT_AUTOPEN_GIT = path.join(
    process.env.AUTOPEN_TEST_DATA,
    'missing',
  )
  await click('#plan [data-action=showSignedBackup]')
  await text('Backup history unavailable')
  await text('GIT_AUTOPEN_GIT')
  assert.equal(await js('document.activeElement.getAttribute("role")'), 'alert')
  assert.equal(
    await js(
      'document.querySelector("main").innerText.includes("No backups yet")',
    ),
    false,
  )
  delete process.env.GIT_AUTOPEN_GIT
  await click('main [data-action="backups"]')
  await text('Create recovery branch')
  assert.ok(
    await js(
      'document.querySelector("main").scrollWidth <= document.querySelector("main").clientWidth',
    ),
  )
  // Cache this graph before a different page creates a local branch.
  await click('[data-page="history"]')
  await text('Desktop smoke test')
  await click('[data-page="backups"]')
  await text('Create recovery branch')
  await click('[data-action="recover"]')
  assert.ok(await js('document.querySelector("#modal").open'))
  await atMaxZoom({ win, js, expect }, 'Recovery branch')
  await fill('#branchName', 'invalid name')
  await click('#recoveryForm [type="submit"]')
  await waitFor(() =>
    js('!!document.querySelector("#recoveryForm .modal-error").textContent'),
  )
  assert.equal(await js('document.activeElement.id'), 'branchName')
  assert.equal(await js('document.activeElement.value'), 'invalid name')
  await fill('#branchName', 'recovered-history')
  assert.equal(
    await js(
      'document.querySelector("#recoveryForm .modal-error").textContent',
    ),
    '',
  )
  await click('#recoveryForm [type="submit"]')
  await waitFor(() => js("!document.querySelector('dialog[open]')"))
  await click('[data-action="goTo"]')
  await waitFor(() => js('document.querySelector("#finder").open'))
  await click('[data-mode="refs"]')
  assert.ok(
    await js(
      'document.querySelector("#jumpResults").innerText.includes("recovered-history")',
    ),
    'the new recovery branch must be visible without a manual refresh',
  )
  await click('#finderClose')
  await click('[data-page="workspace"]')
  await text('Signing workspace')
  await click('.hero [data-action="preview"]')
  await text('No history changes are needed')
  assert.equal(confirmations, 2)
}
