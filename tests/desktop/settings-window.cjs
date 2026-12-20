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
  const metadata = (v) => ({
    tag_name: 'v' + v,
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
  let latest = version
  let corrupt = true
  global.fetch = async (url, { signal }) => {
    requests.push(url)
    if (url.endsWith('/latest')) return Response.json(metadata(latest))
    if (url.includes('/releases?'))
      return Response.json([metadata(version), metadata(nightly)])
    if (url.startsWith(repo + '/releases/download/v' + nightly + '/')) {
      if (process.env.AUTOPEN_TEST_SESSION === 'cleared') {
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
  shell.openPath = async (file) => {
    opened.push(file)
    return ''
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
    dialogs,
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
      await text('Nightly v' + nightly + ' is available')
      await click('[data-page=workspace]')
      await text('Preview history')
      await expect('!document.querySelector("#updateNotice").hidden')
      await click('#updateNotice [data-section=updates]')
      await text('Nightly selected')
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
      await click(button('importPreferences'))
      await shortcut('K')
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
      await click('[data-page=workspace]')
      await text('Preview history')
      return
    }
    assert.equal(stage, 'configure')
    await text('Open a Git repository')
    const stableFeed =
      'https://api.github.com/repos/AlexisSliwak/git-autopen/releases/latest'
    assert.deepEqual(requests, [stableFeed])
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
    await click('[data-binding=pick]')
    await js('document.querySelector("[data-binding=profile]").focus()')
    await expect('!document.querySelector("[data-binding][aria-pressed=true]")')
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
    await click(button('download'))
    await text('is verified')
    await click(button('install'))
    await waitFor(() => dialogs.at(-1)?.title === 'Open verified download')
    assert.equal(dialogs.at(-1).buttons[1], 'Open installer')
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
    await click(tab('updates'))
    await text('Nightly selected')
    await click('#toggleRail')
    await expect('document.body.classList.contains("rail-hidden")')
    assert.equal(requests.length, 7)
  }
  return { exercise }
}
module.exports = { install }
