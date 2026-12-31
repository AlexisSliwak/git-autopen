const { strict: assert } = require('node:assert')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { expectedAssets, releasePlan } = require('../../scripts/release.cjs')
const { version } = require('../../package.json')

// Exercise the real main process and sandboxed window without waiting six
// hours, contacting GitHub or launching any downloaded file.
function install(data, shell) {
  const requests = []
  const links = []
  const reveals = []
  const opened = []
  const setInterval = global.setInterval
  let periodicCheck
  global.setInterval = (callback, delay, ...args) => {
    if (delay === 6 * 60 * 60 * 1000) {
      assert.equal(periodicCheck, undefined)
      periodicCheck = callback
    }
    return setInterval(callback, delay, ...args)
  }
  const nightly = releasePlan({
    versions: [version],
    date: new Date('2026-12-12T10:00:00Z'),
    run: '11',
    event: 'schedule',
    ref: 'refs/heads/main',
  }).version
  const payload = Buffer.from('Not an executable. Test bytes only.')
  const digest = 'sha256:' + createHash('sha256').update(payload).digest('hex')
  const repo = 'https://github.com/AlexisSliwak/git-autopen'
  const stage = process.env.AUTOPEN_TEST_SESSION
  let compatible = stage !== 'switch-stable'
  const metadata = (v) => ({
    tag_name: 'v' + v,
    body:
      (compatible
        ? '<!-- git-autopen-data:3 -->'
        : '<!-- git-autopen-data:2 -->') +
      '\n## What’s new\nReview edits <img src=x> safely.',
    draft: false,
    prerelease: v === nightly,
    assets: expectedAssets(v).map((name) => ({
      name,
      size: payload.length,
      digest,
      state: 'uploaded',
      browser_download_url: repo + '/releases/download/v' + v + '/' + name,
    })),
  })
  let latest = ['allowed', 'postponed'].includes(stage)
    ? nightly.split('-')[0]
    : version
  let corrupt = !stage.startsWith('switch-')
  const startup = ['allow', 'configure', 'withdraw'].includes(stage)
    ? Promise.withResolvers()
    : null
  let beforeStableReply = startup ? () => startup.promise : undefined
  global.fetch = async (url, { signal }) => {
    requests.push(url)
    if (url.endsWith('/latest')) {
      await beforeStableReply?.()
      return Response.json(metadata(latest))
    }
    if (url.includes('/releases?'))
      return Response.json([metadata(version), metadata(nightly)])
    if (
      stage !== 'withdraw' &&
      url.startsWith(repo + '/releases/download/v' + latest + '/')
    )
      return new Response(payload)
    if (
      url.startsWith(
        repo +
          '/releases/download/v' +
          (stage === 'withdraw' ? latest : nightly) +
          '/',
      )
    ) {
      if (['cleared', 'withdraw'].includes(stage)) {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(payload.subarray(0, 5))
              signal.addEventListener(
                'abort',
                () => controller.error(signal.reason),
                { once: true },
              )
            },
          }),
        )
      }
      const result = new Response(
        corrupt ? Buffer.alloc(payload.length) : payload,
      )
      corrupt = false
      return result
    }
    throw new Error('Unexpected test update request')
  }
  shell.openExternal = async (url) => {
    links.push(url)
  }
  let cancelPreparation = stage === 'switch-nightly'
  shell.openPath = () => assert.fail('The app must handle installation itself')
  require('../../desktop/installation.cjs').applyUpdate = async ({
    file,
    asset,
    checkpoint,
    progress,
    signal,
  }) => {
    assert.equal(asset.name, path.basename(file))
    assert.ok(!signal.aborted)
    progress(50)
    if (cancelPreparation) {
      cancelPreparation = false
      await new Promise((resolve) =>
        signal.addEventListener('abort', resolve, { once: true }),
      )
      signal.throwIfAborted()
    }
    await checkpoint()
    opened.push(file)
    if (stage === 'switch-stable' && opened.length === 1)
      throw new Error('OS handoff failed')
  }
  shell.showItemInFolder = (file) => {
    reveals.push(file)
  }

  async function exercise({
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
    clipboardText,
    denyDraftSave,
  }) {
    global.setInterval = setInterval
    assert.equal(typeof periodicCheck, 'function')
    const expect = (expr) => waitFor(() => js(expr))
    const button = (action) => '[data-action="' + action + '"]'
    const tab = (key) => '[data-section="' + key + '"]'
    const selected = (key, scope = 'global') =>
      '[data-scope="' + scope + '"][data-option="' + key + '"]'
    const choose = (key, value, scope) =>
      js(`(()=>{
      const el=document.querySelector(${JSON.stringify(selected(key, scope))})
      el.value=${JSON.stringify(value)}
      el.dispatchEvent(new Event('change',{bubbles:true}))
    })()`)
    const mac = process.platform === 'darwin'
    const shortcut = (letter) =>
      expect(
        `document.querySelector("#shortcut").textContent===${JSON.stringify((mac ? '⌘ ' : 'Ctrl ') + letter)}`,
      )
    const key = (letter) =>
      js(
        `document.dispatchEvent(new KeyboardEvent("keydown",{key:"${letter}",code:"Key${letter.toUpperCase()}",${mac ? 'metaKey' : 'ctrlKey'}:true,bubbles:true,cancelable:true}))`,
      )
    const fits = async () => {
      assert.ok(
        await js(`['main','#rail'].every(selector=>{
        const el=document.querySelector(selector)
        return el.scrollWidth<=el.clientWidth+1
      })`),
        'settings must fit without horizontal scrolling',
      )
    }
    const screenshot = async (name) => {
      const dir = process.env.AUTOPEN_TEST_SETTINGS_SCREENSHOTS
      if (dir) await capture(win, path.join(dir, name + '.png'))
    }
    assert.equal(
      permissionPrompts,
      [
        'configure',
        'allow',
        'decline',
        'draft-crash',
        'switch-stable',
        'withdraw',
        'graph-save',
        'import-consent',
      ].includes(stage)
        ? 1
        : 0,
    )
    const stableFeed =
      'https://api.github.com/repos/AlexisSliwak/git-autopen/releases/latest'
    if (startup) {
      // The window is usable while the updater rereads consent or awaits
      // the feed. Finish that check before changing releases or polling again.
      await text('Open a Git repository')
      assert.equal(
        (await js('window.autopen.state()')).update.phase,
        'checking',
      )
      startup.resolve()
      beforeStableReply = undefined
      await expect('window.autopen.state().then(s=>s.update.phase==="current")')
      assert.deepEqual(requests, [stableFeed])
    }
    if (stage.startsWith('graph-')) {
      const graphAction = (action) => '[data-h="' + action + '"]'
      const search = async (value) => {
        await key('p')
        await expect('document.activeElement.id === "jumpQuery"')
        await fill('#jumpQuery', value)
        await expect('!!document.querySelector("#jump-0 [data-pick]")')
        await js(
          'document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))',
        )
        await expect('!document.querySelector("#finder").open')
      }
      if (stage === 'graph-save') {
        await text('Open a Git repository')
        await click('.hero ' + button('pick'))
        await text('240+ commits')
        await click('.repo-switch')
        await js(
          'document.querySelector("#repositories [data-action=pinRecent]").focus()',
        )
        await click('#repositories [data-action=pinRecent]')
        await expect(
          'document.querySelector("#repositories").open && document.activeElement.matches("[data-action=pinRecent][aria-pressed=true]")',
        )
        assert.ok(
          await js(
            'document.querySelector("#repositories .recent-btn[aria-current=true]").disabled',
          ),
        )
        await screenshot('pinned-repository')
        await click('#repositories [aria-label=Close]')
        await click(graphAction('pin'))
        await click('.source[data-id=all]')
        await text('Browsing other refs')
        await click('[data-group=Tags], [data-group=Branches]')
        await click(graphAction('more'))
        await text('247 commits')
        await click('[data-check]')
        await fill('#historyQuery', 'Start the archive')
        await text('1 hidden')
        await click('[data-page=settings]')
        await text('Reopen last workspace')
      } else if (stage === 'graph-resume') {
        await text('Reopen last workspace')
        assert.equal(
          (await js('window.autopen.state()')).recent[0].pinned,
          true,
        )
        await click('.repo-switch')
        await expect(
          '!!document.querySelector("#repositories [data-action=pinRecent][aria-pressed=true]")',
        )
        await click('#repositories [aria-label=Close]')
        await click('[data-page=history]')
        await text('1 hidden')
        await text('Start the archive')
        await text('Compare to')
        assert.equal(
          await js('document.querySelector("#historyQuery").value'),
          'Start the archive',
        )
        assert.equal(
          await js('document.querySelector("#historyScope").value'),
          'all',
        )
        assert.ok(await js('!document.querySelector("[data-h=more]")'))
        assert.ok(
          await js(
            '!!document.querySelector(".source-group[aria-expanded=false]")',
          ),
        )
        await screenshot('history-resumed')
        const changes = await js(`new Promise(resolve => {
          let count = 0
          const observer = new MutationObserver(records => count += records.length)
          observer.observe(document.querySelector('#historySplit'), {
            subtree: true, attributes: true, childList: true, characterData: true
          })
          setTimeout(() => { observer.disconnect(); resolve(count) }, 500)
        })`)
        assert.equal(changes, 0, 'Idle graph should not repaint itself')
      } else {
        await text('Reviewed archive')
        await text('240+ commits')
        assert.equal(
          await js('document.querySelector("#historyQuery").value'),
          '',
        )
        assert.ok(
          await js(
            '!document.querySelector("[aria-selected=true],#comparePin button")',
          ),
        )
        await search('Keyboard shortcuts')
        await text('Keyboard shortcuts')
        await click('[data-binding=pick]')
        await key('p')
        await shortcut('P')
        await text('assigned to Open repository')
        await click(button('resetShortcuts'))
        await shortcut('O')
        await click(button('goTo'))
        await expect('document.querySelector("#finder").open')
        await fill('#jumpQuery', 'Reviewed archive')
        await click('#jump-0 [data-pick]')
        await text('240+ commits')
        await expect(
          'document.querySelector("#commitSubject").innerText.includes("Reviewed archive")',
        )
        await click('.repo-switch')
        await click('#repositories ' + button('closeRepository'))
        await text('Open a Git repository')
        await click('.welcome-tools ' + button('goTo'))
        await expect('document.activeElement.id === "jumpQuery"')
        assert.deepEqual(
          await js(
            '[...document.querySelectorAll("#finder [data-mode]")].map(el=>el.dataset.mode)',
          ),
          ['jump', 'actions'],
        )
        await fill('#jumpQuery', 'abcdef0123')
        assert.equal(
          await js('document.querySelectorAll("#finder [data-pick]").length'),
          0,
        )
        await fill('#jumpQuery', '')
        await screenshot('global-search')
        await click('#finderClose')
        const [{ dir, pinned }] = (await js('window.autopen.state()')).recent
        assert.equal(pinned, true)
        await expect(
          '!!document.querySelector(".welcome-recent [data-action=pinRecent][aria-pressed=true]")',
        )
        await search(dir)
        await text('240+ commits')
        // Assert outside the dialog stub. A thrown stub error travels through
        // IPC and otherwise looks like the user canceled the removal.
        const remove = async () => {
          const before = dialogs.length
          await click('.repo-switch')
          await click('#repositories ' + button('forgetRecent'))
          await expect('!document.querySelector("#repositories").open')
          assert.equal(dialogs.length, before + 1)
          const prompt = dialogs.at(-1)
          assert.equal(prompt.title, 'Remove recent repository')
          assert.equal(prompt.detail.split('\n\n')[0], dir)
          assert.match(prompt.detail, /current folder will stay open/)
          assert.match(prompt.detail, /removes the folder’s label and pin/)
          assert.match(
            prompt.detail,
            /Repository files, profiles and recovery records stay in place\./,
          )
        }
        const beforeRemoval = (await js('window.autopen.state()')).recent
        assert.equal(beforeRemoval.length, 1)
        await remove()
        assert.deepEqual(
          (await js('window.autopen.state()')).recent,
          beforeRemoval,
        )
        await remove()
        await text('240+ commits')
        assert.deepEqual((await js('window.autopen.state()')).recent, [])
        const session = JSON.parse(
          await fs.readFile(path.join(data, 'session.json')),
        )
        assert.equal(session.repository, null)
        assert.equal(session.history, null)
      }
      const state = await js('window.autopen.state()')
      assert.equal(state.reversal, null)
      assert.equal(state.recoveryDraft, null)
      assert.deepEqual(requests, [])
      return
    }
    if (stage.startsWith('switch-')) {
      const onNightly = stage === 'switch-nightly'
      const running = onNightly ? nightly : version
      const target = onNightly ? version : nightly
      if (stage === 'switch-stable') {
        await text('Open a Git repository')
        await click('.hero ' + button('pick'))
        await text('Keep working during downloads')
        await click('[data-page=settings]')
        await text('Project overrides')
        await choose('density', 'compact')
        await expect('document.body.classList.contains("compact")')
        await click(tab('updates'))
      }
      await text('Running v' + running)
      assert.ok(await js('document.querySelector(".switch-pending").hidden'))
      assert.ok(await js('document.body.classList.contains("compact")'))
      assert.deepEqual(requests, [])
      if (stage === 'switch-back') {
        await click('[data-page=history]')
        await text('Keep working during downloads')
        return
      }
      await click('[data-channel=' + (onNightly ? 'stable' : 'nightly') + ']')
      await text('You’re still running ' + (onNightly ? 'Nightly' : 'Stable'))
      if (!compatible) {
        await click(button('check'))
        await text('Installation paused')
        await text('compatible settings')
        assert.doesNotMatch(
          await js('document.querySelector(".switch-pending").innerText'),
          /Update and Restart/,
        )
        assert.ok(
          await js(
            '!document.querySelector("[data-action=download],[data-action=install]")',
          ),
        )
        assert.equal(requests.length, 1)
        await screenshot('incompatible')
        compatible = true
      }
      await click(button('check'))
      await text('v' + target + ' is available')
      await click(button('download'))
      await text('v' + target + ' is verified')
      await text('Update and Restart')
      await screenshot('verified-' + stage)
      await click(button('install'))
      await waitFor(() => dialogs.at(-1)?.title === 'Update and Restart')
      assert.equal(opened.length, 0)
      await click(button('install'))
      if (onNightly) {
        for (let n = 0; n < 100; n++) {
          if (
            await js(
              '!document.querySelector("#cancelRead").hidden && document.querySelector(".busy-line").innerText.includes("50%")',
            )
          )
            break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        assert.ok(
          await js(
            '!document.querySelector("#cancelRead").hidden && document.querySelector(".busy-line").innerText.includes("50%")',
          ),
        )
        await click('#cancelRead')
        await text('Update canceled.')
        assert.deepEqual(opened, [])
        await text('v' + target + ' is verified')
        await click(button('install'))
      } else {
        await text('Could not prepare the update')
        assert.equal(await js('document.body.inert'), false)
        await text('Running v' + running)
        await click(button('install'))
      }
      await expect(
        'document.querySelector("#toast").innerText.includes("Restarting Git Autopen")',
      )
      assert.ok(
        opened.every((file) => file === opened[0] && file.includes(target)),
      )
      assert.equal(
        requests.filter((url) => url.includes('/download/')).length,
        1,
      )
      return
    }
    if (stage === 'import-consent') {
      await text('Open a Git repository')
      await click('.welcome-tools ' + button('settings'))
      await text('Manage preferences')
      const { Preferences } = require('../../desktop/preferences.cjs')
      const preferences = Preferences.inDirectory(data)
      await preferences.load()
      const backup = preferences.data
      Object.assign(backup.global, {
        autoCheck: true,
        autoDownload: true,
        density: 'compact',
        spellLanguages: ['fr', 'de'],
      })
      await fs.writeFile(
        path.join(data, 'git-autopen-preferences.json'),
        JSON.stringify(backup),
      )
      const imported = async () => {
        await click(button('importPreferences'))
        await expect('document.body.classList.contains("compact")')
        await preferences.load()
        return preferences.data.global
      }
      const first = await imported()
      assert.deepEqual(first.spellLanguages, ['fr', 'de'])
      if (!mac) {
        assert.deepEqual(win.webContents.session.getSpellCheckerLanguages(), [
          'fr',
          'de',
        ])
        assert.match(dialogs[0].detail, /Spell checking: French, German/)
      }
      assert.equal(first.autoCheck, false)
      assert.equal(first.autoDownload, false)
      assert.deepEqual(requests, [])
      assert.deepEqual(
        dialogs.map((d) => d.title),
        [
          'Import preferences',
          'Automatic update checks',
          'Automatic downloads',
        ],
      )
      latest = nightly.split('-')[0]
      const second = await imported()
      assert.equal(second.autoCheck, true)
      assert.equal(second.autoDownload, false)
      await expect('!document.querySelector("#updateNotice").hidden')
      assert.equal(requests.length, 1)
      const third = await imported()
      assert.equal(third.autoCheck, true)
      assert.equal(third.autoDownload, true)
      assert.equal(
        dialogs.filter((d) => d.title === 'Automatic update checks').length,
        2,
      )
      assert.equal(
        dialogs.filter((d) => d.title === 'Automatic downloads').length,
        3,
      )
      await periodicCheck()
      await click(tab('updates'))
      await text('is verified')
      assert.equal(
        requests.filter((url) => url.includes('/download/')).length,
        1,
      )
      await click(button('later'))
      await text('Saved for later.')
      return
    }
    if (stage === 'import-restart') {
      await text('Running v' + version)
      assert.equal(win.webContents.session.isSpellCheckerEnabled(), true)
      if (!mac)
        assert.deepEqual(win.webContents.session.getSpellCheckerLanguages(), [
          'fr',
          'de',
        ])
      await text('up to date on Stable')
      assert.ok(await js('document.body.classList.contains("compact")'))
      assert.equal(requests.length, 1)
      for (const key of ['autoCheck', 'autoDownload'])
        assert.equal(
          await js(
            'document.querySelector("[data-switch=' + key + ']").ariaChecked',
          ),
          'true',
        )
      return
    }
    if (stage === 'withdraw') {
      await click('.welcome-tools ' + button('settings'))
      await text('Manage preferences')
      await click(tab('updates'))
      await text('Running v' + version)
      await click('[data-switch=autoDownload]')
      await expect(
        'document.querySelector("[data-switch=autoDownload]").ariaChecked==="true"',
      )
      latest = nightly.split('-')[0]
      const { Preferences } = require('../../desktop/preferences.cjs')
      const second = Preferences.inDirectory(data)
      await second.load()
      // Withdrawal can finish while metadata is in flight, before a file
      // watcher has a chance to report the change to this window.
      beforeStableReply = () => second.change('global', 'autoDownload', false)
      await periodicCheck()
      beforeStableReply = undefined
      await text('is available')
      assert.equal(
        requests.filter((url) => url.includes('/download/')).length,
        0,
      )
      await expect(
        'document.querySelector("[data-switch=autoDownload]").ariaChecked==="false"',
      )
      await second.change('global', 'autoDownload', true)
      await expect(
        'document.querySelector("[data-switch=autoDownload]").ariaChecked==="true"',
      )
      const transfer = periodicCheck()
      await expect('document.querySelector("progress")?.value > 0')
      await second.change('global', 'autoDownload', false)
      await text('is available')
      await transfer
      await expect(
        'document.querySelector("[data-switch=autoDownload]").ariaChecked==="false"',
      )
      await second.change('global', 'autoCheck', false)
      await expect(
        'document.querySelector("[data-switch=autoCheck]").ariaChecked==="false"',
      )
      await second.change('global', 'channel', 'nightly')
      await text('Nightly selected')
      await periodicCheck()
      assert.equal(requests.length, 4)
      assert.equal(
        requests.filter((url) => url.includes('/download/')).length,
        1,
      )
      assert.ok(
        !(await fs.readdir(data)).some((name) =>
          name.startsWith('Git Autopen '),
        ),
      )
      await require('./spellcheck-window.cjs').sharedChanges({
        win,
        js,
        click,
        fill,
        expect,
        text,
        second,
      })
      return
    }
    if (stage.startsWith('draft-'))
      return require('./drafts-window.cjs').exercise({
        stage,
        win,
        data,
        js,
        waitFor,
        text,
        fill,
        click,
        button,
        expect,
        screenshot,
        denyDraftSave,
        dialogs,
      })
    if (stage === 'decline' || stage === 'declined') {
      await text('Open a Git repository')
      await periodicCheck()
      assert.deepEqual(requests, [])
      if (stage === 'declined') {
        await click('.welcome-tools ' + button('settings'))
        await text('Manage preferences')
        await click(tab('updates'))
        await text('Running v' + version)
        await click(button('check'))
        await text('up to date on Stable')
        assert.equal(requests.length, 1)
      }
      return
    }
    if (stage === 'allow') {
      await click('.hero ' + button('pick'))
      await text('Preview history')
      await click('[data-page=settings]')
      await text('Manage preferences')
      await click(tab('updates'))
      await text('Running v' + version)
      await click('[data-switch=autoDownload]')
      await expect(
        'document.querySelector("[data-switch=autoDownload]").ariaChecked==="true"',
      )
      await click('[data-switch=notify]')
      await expect(
        'document.querySelector("[data-switch=notify]").ariaChecked==="false"',
      )
      await click('[data-page=profile]')
      await text('Save signing profile')
      await fill('#identityName', 'Keep this text')
      await js(
        'document.querySelector("#identityName").focus();document.activeElement.setSelectionRange(5,9)',
      )
      latest = nightly.split('-')[0]
      await periodicCheck()
      assert.equal(requests.length, 3)
      assert.ok(requests.at(-1).includes('/download/'))
      assert.ok(await js('document.querySelector("#updateNotice").hidden'))
      assert.deepEqual(
        await js(
          '[document.activeElement.id,document.activeElement.value,document.activeElement.selectionStart,document.activeElement.selectionEnd]',
        ),
        ['identityName', 'Keep this text', 5, 9],
      )
      await click('[data-page=settings]')
      await text('is verified')
      await click(button('install'))
      await text('Finish your history edits')
      assert.deepEqual(opened, [])
      await click(button('reveal'))
      await expect(
        'document.querySelector("main").getAttribute("aria-busy")==="false"',
      )
      assert.equal(reveals.length, 1)
      assert.deepEqual(opened, [])
      assert.deepEqual(await fs.readFile(reveals[0]), payload)
      await click('[data-page=profile]')
      await text('Save signing profile')
      assert.equal(
        await js('document.querySelector("#identityName").value'),
        'Keep this text',
      )
      await click(button('reloadDraft'))
      await expect(
        'document.querySelector("#identityName").value!=="Keep this text"',
      )
      await click('[data-page=settings]')
      await text('is verified')
      return
    }
    if (stage === 'allowed' || stage === 'postponed') {
      await text('is verified')
      assert.equal(requests.length, 1)
      assert.deepEqual(opened, [])
      if (stage === 'allowed') await click(button('later'))
      await text('Saved for later.')
      assert.equal(
        await js('document.querySelector("[data-action=install]").disabled'),
        false,
      )
      if (stage === 'postponed') {
        await js(`document.querySelector('#updateStatus details').open = true
          document.querySelector('[data-action=check]').focus()
          getSelection().selectAllChildren(document.querySelector('#updateStatus details code'))`)
        const selection = await js('getSelection().toString()')
        assert.equal(selection, digest.slice(7))
        await periodicCheck()
        await text('Saved for later.')
        assert.equal(await js('document.activeElement.dataset.action'), 'check')
        assert.equal(await js('getSelection().toString()'), selection)
        assert.ok(
          await js('document.querySelector("#updateStatus details").open'),
        )
        await require('./qol-settings-window.cjs').duringCheck({
          js,
          fill,
          expect,
          periodicCheck,
        })
      }
      return
    }
    if (stage === 'cleared') {
      await text('Open a Git repository')
      assert.equal(
        await js('document.querySelectorAll(".recent-btn").length'),
        0,
      )
      assert.equal(requests.length, 0)
      await key('k')
      await text('Preview history')
      await click('[data-page=settings]')
      await text('Manage Git Autopen')
      await click(tab('updates'))
      await text('Running v' + version)
      await click('[data-channel=nightly]')
      await text('Nightly selected')
      await click('[data-switch=notify]')
      await expect(
        'document.querySelector("[data-switch=notify]").getAttribute("aria-checked")==="true"',
      )
      await click('[data-switch=autoCheck]')
      await text('Nightly v' + nightly + ' is verified')
      await click('[data-page=workspace]')
      await text('Preview history')
      await expect('!document.querySelector("#updateNotice").hidden')
      await click('#updateNotice [data-section=updates]')
      await text('Nightly selected')
      const folder = (await fs.readdir(data)).find((name) =>
        name.startsWith('Git Autopen '),
      )
      const [installer] = await fs.readdir(path.join(data, folder))
      await fs.writeFile(path.join(data, folder, installer), 'altered')
      await click(button('check'))
      await text('Nightly v' + nightly + ' is available')
      await click(button('download'))
      await expect('document.querySelector("progress")?.value > 0')
      // The fixture closes this window while the transfer is in progress.
      // Wait for confirmation and cleanup before the process can exit.
      win.once('closed', () => {
        assert.equal(dialogs.at(-1)?.title, 'Close Git Autopen')
        assert.match(dialogs.at(-1).detail, /download will be canceled/)
        const files = require('node:fs').readdirSync(data, { recursive: true })
        assert.ok(!files.some((file) => file.endsWith('.part')))
        assert.equal(
          files.filter(
            (file) =>
              file.startsWith('Git Autopen ') && !file.includes(path.sep),
          ).length,
          1,
        )
      })
      return
    }
    if (stage === 'reopen') {
      await text('Running v' + version)
      await text('Nightly selected')
      assert.equal(win.webContents.session.isSpellCheckerEnabled(), false)
      if (!mac)
        assert.deepEqual(win.webContents.session.getSpellCheckerLanguages(), [])
      await periodicCheck()
      assert.equal(requests.length, 0)
      const bounds = win.getNormalBounds()
      assert.equal(bounds.width, 820)
      assert.equal(bounds.height, 640)
      assert.ok(await js('document.body.classList.contains("rail-hidden")'))
      await shortcut('K')
      assert.equal(
        await js(
          'document.querySelector("[data-switch=notify]").getAttribute("aria-checked")',
        ),
        'false',
      )
      assert.ok(
        await js(
          'document.querySelector("[data-channel=nightly]").getAttribute("aria-pressed")==="true"',
        ),
      )
      const message = await js(
        'window.autopen.apply().then(()=>"unexpected",e=>e.message)',
      )
      assert.match(message, /fresh preview/)
      await click('#toggleRail')
      await expect('!document.body.classList.contains("rail-hidden")')
      await click('[data-channel=stable]')
      await expect(
        'document.querySelector("[data-channel=stable]").getAttribute("aria-pressed")==="true"',
      )
      await click(button('check'))
      await text('up to date on Stable')
      assert.match(requests.at(-1), /\/latest$/)
      await click(tab('general'))
      await text('Project overrides')
      assert.equal(
        await js(
          'document.querySelector(' +
            JSON.stringify(selected('density', 'project')) +
            ').value',
        ),
        'comfortable',
      )
      await click(button('exportPreferences'))
      await expect(
        'document.querySelector("#toast").innerText.includes("Preferences exported")',
      )
      await click(button('reset'))
      await shortcut('O')
      assert.equal(win.webContents.session.isSpellCheckerEnabled(), true)
      if (!mac)
        assert.deepEqual(win.webContents.session.getSpellCheckerLanguages(), [
          await js('window.autopen.state().then(s=>s.spelling.system)'),
        ])
      await click(button('importPreferences'))
      await shortcut('K')
      assert.equal(win.webContents.session.isSpellCheckerEnabled(), false)
      assert.match(dialogs.at(-1).detail, /Spell checking: Off/)
      if (!mac)
        assert.deepEqual(
          await js('window.autopen.state().then(s=>s.spelling.spellLanguages)'),
          ['fr', 'de'],
        )
      assert.deepEqual(
        dialogs.map((d) => d.title),
        ['Restore defaults', 'Import preferences'],
      )
      await click('[data-page=guide]')
      await text('History guide')
      await text('Find a missing key')
      await text('Clear recent list')
      await click(button('clearRecent'))
      await expect('!document.querySelector(".recent-btn")')
      assert.equal(dialogs.at(-1).title, 'Clear recent repositories')
      assert.match(
        dialogs.at(-1).detail,
        /clears recent folders, labels and pins/,
      )
      assert.match(
        dialogs.at(-1).detail,
        /Repository files and recovery records stay in place\./,
      )
      await click('[data-page=workspace]')
      await text('Preview history')
      return
    }
    assert.equal(stage, 'configure')
    assert.ok(await js('document.querySelector("#updateNotice").hidden'))
    latest = nightly.split('-')[0]
    await periodicCheck()
    await expect(
      '!document.querySelector("#updateNotice").hidden && !document.querySelector("#updateDot").hidden',
    )
    assert.equal(
      await js('document.querySelector("#updateNotice span").innerText'),
      'Stable v' + latest + ' is available.',
    )
    await screenshot('notice')
    await click(button('dismissUpdate'))
    await periodicCheck()
    await expect(
      'document.querySelector("#updateNotice").hidden && document.querySelector("#updateDot").hidden',
    )
    // Dismissing one release must not hide the next one.
    latest = Number(version.split('.')[0]) + 1 + '.0.0'
    await periodicCheck()
    await expect('!document.querySelector("#updateNotice").hidden')
    await click('#updateNotice ' + tab('updates'))
    await text('Stable v' + latest + ' is available')
    await click(button('runningNotes'))
    await expect('document.querySelector("#releaseNotes").open')
    assert.ok(
      await js(
        'document.querySelector("#releaseNotes h3").innerText.includes("v' +
          version +
          '")',
      ),
    )
    await screenshot('running-notes')
    await click(button('closeNotes'))
    await click(button('offeredNotes'))
    await expect('document.querySelector("#releaseNotes").open')
    assert.equal(
      await js('document.querySelector("#releaseNotes p").textContent'),
      'Review edits <img src=x> safely.',
    )
    assert.ok(await js('!document.querySelector("#releaseNotes img")'))
    await click(button('closeNotes'))
    assert.deepEqual(requests, Array(4).fill(stableFeed))
    assert.deepEqual(opened, [])
    await click(tab('general'))
    await text('Manage preferences')
    await click('[data-page=workspace]')
    await text('Open a Git repository')
    assert.ok(await js('document.querySelector("#updateNotice").hidden'))
    await click('.hero ' + button('pick'))
    await text('Preview history')
    await click('[data-page=profile]')
    await text('Export saved profile')
    await click(button('exportProfile'))
    await expect(
      'document.querySelector("#toast").innerText.includes("Signing profile exported")',
    )
    const backup = JSON.parse(
      await fs.readFile(
        path.join(data, 'git-autopen-signing-profile.json'),
        'utf8',
      ),
    )
    assert.equal(backup.email, process.env.AUTOPEN_TEST_EMAIL)
    await fill('#identityName', 'Unsaved change')
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', {
      key:'P',code:'KeyP',shiftKey:true,${mac ? 'metaKey' : 'ctrlKey'}:true,
      bubbles:true,cancelable:true
    }))`)
    await waitFor(() => true)
    assert.equal(
      await js('document.querySelector("#identityName")?.value'),
      'Unsaved change',
      'a profile draft cannot start a preview using the saved identity',
    )
    assert.equal(await js('document.querySelector("#plan")'), null)
    // Flush the renderer's change notice before asking the OS to close.
    await js('window.autopen.state().then(()=>true)')
    win.close()
    await waitFor(() => dialogs.length > 0)
    assert.equal(dialogs[0].title, 'Close Git Autopen')
    assert.match(dialogs[0].detail, /Unsaved signing profile/)
    assert.equal(
      await js('document.querySelector("#identityName").value'),
      'Unsaved change',
    )
    await click(button('importProfile'))
    await text('Imported draft')
    assert.equal(
      await js('document.querySelector("#programMode").value'),
      'keep',
    )
    assert.equal(
      await js('document.querySelector("#identityName").value'),
      process.env.AUTOPEN_TEST_NAME,
    )
    await click('#profileForm [type=submit]')
    await text('Preview history')
    assert.deepEqual(
      dialogs.map((d) => d.title),
      [
        'Close Git Autopen',
        'Unsaved signing profile',
        'Update signing profile',
      ],
    )
    await fs.writeFile(
      path.join(data, 'git-autopen-signing-profile.json'),
      JSON.stringify({
        ...backup,
        encodedProgram: 'unix:2F6E657665722F72756E',
      }),
    )
    await click('[data-page=profile]')
    await text('Export saved profile')
    await click(button('importProfile'))
    await text('Imported draft')
    assert.equal(
      await js('document.querySelector("#programMode").value'),
      'select',
    )
    await click(button('keys'))
    await text('before finding keys')
    await click('#profileForm [type=submit]')
    await text('before saving')
    await click(button('program'))
    await text('Use chosen executable')
    await click('#profileForm [type=submit]')
    await text('Preview history')
    await click('.hero ' + button('preview'))
    await text('Review and sign')
    await click('[data-page=settings]')
    await text('Project overrides')
    await fits()
    assert.ok(await js('document.querySelector("#toast").hidden'))
    await screenshot('settings')
    await choose('density', 'compact')
    await expect('document.body.classList.contains("compact")')
    await choose('density', 'comfortable', 'project')
    await expect('!document.body.classList.contains("compact")')
    await click(tab('shortcuts'))
    await text('Keyboard shortcuts')
    assert.equal(
      await js(
        `[...document.querySelector('#recordHint').parentElement.childNodes].some(n=>n.nodeType===Node.TEXT_NODE && n.textContent.trim())`,
      ),
      false,
    )
    // A background window can change activeElement without firing focusout.
    // Verify that the real shortcut button receives focus before moving it.
    if (!(await js('document.hasFocus()'))) win.show()
    await expect('document.hasFocus()')
    await click('[data-binding=pick]')
    await expect(
      'document.activeElement.matches("[data-binding=pick][aria-pressed=true]")',
    )
    await js('document.querySelector("[data-binding=profile]").focus()')
    await expect('!document.querySelector("[data-binding][aria-pressed=true]")')
    assert.ok(
      await js('document.activeElement.matches("[data-binding=profile]")'),
    )
    await click('[data-binding=pick]')
    await key('k')
    await shortcut('K')
    await screenshot('shortcuts')
    await click('[data-binding=settings]')
    await key('k')
    await text('already in use')
    await screenshot('shortcut-conflict')
    await click(tab('updates'))
    await text('Running v' + version)
    await text('Stable v' + latest + ' is available')
    for (const option of ['autoCheck', 'notify'])
      assert.equal(
        await js(
          'document.querySelector("[data-switch=' +
            option +
            ']").getAttribute("aria-checked")',
        ),
        'true',
      )
    await screenshot('updates')
    await click('[data-switch=autoCheck]')
    await expect(
      'document.querySelector("[data-switch=autoCheck]").getAttribute("aria-checked")==="false"',
    )
    await click('[data-switch=notify]')
    await expect(
      'document.querySelector("[data-switch=notify]").getAttribute("aria-checked")==="false"',
    )
    await click('[data-channel=nightly]')
    await text('Nightly selected')
    await periodicCheck()
    assert.equal(requests.length, 4)
    await click('[data-switch=autoCheck]')
    await text('Nightly v' + nightly + ' is available')
    assert.ok(await js('document.querySelector("#updateNotice").hidden'))
    assert.match(requests[4], /\/releases\?/)
    await click('[data-switch=autoCheck]')
    await expect(
      'document.querySelector("[data-switch=autoCheck]").getAttribute("aria-checked")==="false"',
    )
    await click(button('download'))
    await text('did not match')
    await require('./qol-settings-window.cjs').afterDownloadFailure({
      js,
      click,
      expect,
      text,
      fits,
      screenshot,
    })
    await click(button('download'))
    await text('is verified')
    await click(button('install'))
    await waitFor(() => dialogs.at(-1)?.title === 'Update and Restart')
    assert.equal(dialogs.at(-1).buttons[1], 'Update and Restart')
    assert.deepEqual(opened, [])
    await click(button('install'))
    await waitFor(() => opened.length === 1)
    await click(button('reveal'))
    await expect(
      'document.querySelector("main").getAttribute("aria-busy")==="false"',
    )
    assert.equal(reveals.length, 1)
    assert.equal(opened[0], reveals[0])
    assert.ok(dialogs.at(-1).detail.includes(path.basename(opened[0])))
    assert.deepEqual(await fs.readFile(reveals[0]), payload)
    assert.equal(path.dirname(path.dirname(reveals[0])), data)
    win.setSize(820, 640)
    await expect('innerWidth<=820')
    await fits()
    await screenshot('nightly')
    await click(tab('support'))
    await text('Diagnostic log')
    await fits()
    await screenshot('support')
    await require('./qol-settings-window.cjs').exercise({
      js,
      click,
      fill,
      expect,
      text,
      fits,
      screenshot,
      clipboardText,
    })
    const log = await js(
      'document.querySelector(".diagnostic-log").textContent',
    )
    assert.match(log, /download  failed/)
    assert.ok(
      !log.includes(backup.email) &&
        !log.includes(backup.name) &&
        !log.includes(backup.fingerprint) &&
        !log.includes(data),
    )
    await click(button('bug'))
    await text('Diagnostic log')
    await click(button('idea'))
    await text('Diagnostic log')
    assert.equal(links.length, 2)
    assert.ok(
      links.every(
        (url) =>
          url.startsWith(repo + '/issues/new?') && !url.includes(backup.email),
      ),
    )
    await require('./spellcheck-window.cjs').exercise({
      win,
      js,
      click,
      fill,
      expect,
      text,
      fits,
      screenshot,
    })
    await click(tab('updates'))
    await text('Nightly selected')
    await click('#toggleRail')
    await expect('document.body.classList.contains("rail-hidden")')
    assert.equal(requests.length, 7)
  }
  return { exercise, requests, nightly }
}
module.exports = { install }
