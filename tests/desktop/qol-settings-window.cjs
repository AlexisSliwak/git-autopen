const { strict: assert } = require('node:assert')

async function afterDownloadFailure({
  js,
  click,
  expect,
  text,
  fits,
  screenshot,
}) {
  await text('View download failures')
  await fits()
  await screenshot('update-failure')
  await click('[data-update-failure=download]')
  await expect('document.activeElement.id === "diagnosticAction"')
  assert.deepEqual(
    await js(
      '[document.querySelector("#diagnosticAction").value, document.querySelector("#diagnosticOutcome").value, document.querySelector("#diagnosticLaunch").checked]',
    ),
    ['download', 'failed', true],
  )
  await text('No later events for this action.')
  assert.ok(await js('!document.querySelector("[data-action=allOutcomes]")'))
  assert.match(
    await js('document.querySelector(".diagnostic-log").textContent'),
    /  download  failed$/,
  )
  await click('[data-section=updates]')
  await text('did not match')
  await text('Retry download')
  await click('[data-action=updateLog]')
  await expect('document.activeElement.id === "diagnosticAction"')
  assert.deepEqual(
    await js(
      '[document.activeElement.value, document.querySelector("#diagnosticOutcome").value, document.querySelector("#diagnosticLaunch").checked]',
    ),
    ['@updates', '', true],
  )
  const updates = await js(
    'document.querySelector(".diagnostic-log").textContent',
  )
  assert.match(updates, /  check  complete/)
  assert.match(updates, /  download  failed/)
  assert.ok(
    updates.split('\n').every((event) => /  (check|download)  /.test(event)),
  )
  await fits()
  await screenshot('update-activity')
  await click('[data-section=updates]')
  await text('Retry download')
}

async function exercise({
  js,
  click,
  fill,
  expect,
  text,
  fits,
  screenshot,
  clipboardText,
}) {
  const settled = () =>
    expect('document.querySelector("main").getAttribute("aria-busy")==="false"')
  const key = (key, modifier = false, shift = false) =>
    js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
      key: ${JSON.stringify(key)}, bubbles:true, cancelable:true, shiftKey:${shift},
      ${process.platform === 'darwin' ? 'metaKey' : 'ctrlKey'}: ${modifier}
    }))`,
    )
  const find = async (value) => {
    await key('f', true)
    await expect('document.activeElement.id === "settingsQuery"')
    await fill('#settingsQuery', value)
  }
  const select = (id, value) =>
    js(`{
    const control = document.getElementById(${JSON.stringify(id)})
    control.value = ${JSON.stringify(value)}
    control.dispatchEvent(new Event('change',{bubbles:true}))
  }`)
  const preferences = () => js('window.autopen.state().then(s=>s.preferences)')
  const before = await preferences()

  // The log already contains a failed transfer and a successful retry.
  await find('this launch')
  await key('Enter')
  await expect(
    'document.activeElement.id === "diagnosticLaunch" && !document.activeElement.checked',
  )
  await click('#diagnosticLaunch')
  await click('[data-failed-action=download]')
  await expect('document.activeElement.id === "diagnosticAction"')
  assert.deepEqual(
    await js(
      '[...document.querySelectorAll(".diagnostic-filters select")].map(el=>el.value)',
    ),
    ['download', 'failed'],
  )
  assert.ok(await js('document.querySelector("[data-failed-action]").hidden'))
  await expect(
    'document.querySelector("[data-action=copyLog]").getBoundingClientRect().bottom <= innerHeight',
  )
  await screenshot('latest-failure')
  await text('Since the latest failure · 1 complete · 0 canceled')
  await click('[data-action=refreshLog]')
  await settled()
  assert.ok(await js('document.querySelector("#diagnosticLaunch").checked'))
  await click('[data-action=allOutcomes]')
  await expect('document.activeElement.id === "diagnosticOutcome"')
  const log = 'document.querySelector(".diagnostic-log").textContent'
  const attempts = await js(log)
  assert.deepEqual(
    attempts.split('\n').map((line) => line.split('  ').slice(1)),
    [
      ['download', 'complete'],
      ['download', 'failed'],
    ],
  )
  await click('[data-action=copyLog]')
  await settled()
  assert.equal(clipboardText(), attempts)
  assert.ok(await js('document.querySelector("#diagnosticLaunch").checked'))
  await click('[data-action=clearLogFilters]')
  assert.ok(await js('!document.querySelector("#diagnosticLaunch").checked'))
  assert.ok(await js('!document.querySelector("[data-failed-action]").hidden'))
  await select('diagnosticAction', 'download')
  assert.deepEqual(
    await js(
      '[...document.querySelector("#diagnosticOutcome").options].map(o=>o.text)',
    ),
    ['All outcomes', 'Failed (1)', 'Canceled (0)', 'Complete (1)'],
  )
  await select('diagnosticOutcome', 'failed')
  const shown = await js(log)
  assert.match(shown, /download  failed/)
  assert.ok(
    shown.split('\n').every((line) => line.endsWith('  download  failed')),
  )
  await click('[data-action=copyLog]')
  await settled()
  assert.equal(clipboardText(), shown)
  await click('[data-action=copySupport]')
  await expect(
    'document.querySelector("#toast").innerText.includes("Support summary copied")',
  )
  const build = await js('document.querySelector("#supportBuild").textContent')
  assert.match(build, /^Git Autopen Stable v[\d.]+ · Update channel Nightly$/)
  assert.equal(clipboardText(), build + '\n\n' + shown)
  const eventSearch = 'document.querySelector("#diagnosticQuery")'
  await js(eventSearch + '.focus()')
  await fill('#diagnosticQuery', '<img src=x>')
  await text('No matching events')
  assert.ok(
    await js(
      '!document.querySelector("#diagnosticReport img") && document.querySelector("[data-action=copyLog]").disabled',
    ),
  )
  await click('[data-action=copySupport]')
  await expect(
    'document.querySelector("#toast").innerText.includes("Support summary copied")',
  )
  assert.equal(clipboardText(), build)
  await key('Escape')
  assert.equal(await js(eventSearch + '.value'), '')
  assert.equal(await js(log), shown)
  const query = 'DOWN ' + shown.slice(0, 10)
  await fill('#diagnosticQuery', query)
  assert.equal(await js(log), shown)
  assert.ok(await js('!document.querySelector(".diagnostic-context")'))
  await click('[data-action=refreshLog]')
  await settled()
  assert.equal(await js(eventSearch + '.value'), query)
  assert.equal(await js(log), shown)
  await click('[data-action=copyLog]')
  await settled()
  assert.equal(clipboardText(), shown)
  assert.equal(await js(eventSearch + '.value'), query)
  await fill('#diagnosticQuery', '')
  await js('document.querySelector(".diagnostic-log").focus()')
  await fits()
  await screenshot('filtered-diagnostics')
  await select('diagnosticOutcome', 'canceled')
  await text('No matching events')
  assert.ok(
    await js('document.querySelector("[data-action=copyLog]").disabled'),
  )

  await find('<img src=x>')
  await text('No matching settings')
  assert.ok(await js('!document.querySelector("#settingsResults img")'))
  await key('Escape')
  assert.equal(await js('document.activeElement.value'), '')
  assert.equal(
    await js('document.querySelector("#diagnosticAction").value'),
    'download',
  )
  await click('[data-action=clearLogFilters]')
  assert.ok(
    await js('!document.querySelector("[data-action=copyLog]").disabled'),
  )
  assert.equal(await js('document.activeElement.id'), 'diagnosticAction')
  await find('filter events')
  await key('Enter')
  await expect('document.activeElement.id === "diagnosticQuery"')
  await fill('#diagnosticQuery', 'DOWNload')
  await text('Latest matching failure')
  assert.equal(await js(log), attempts)
  await click('[data-action=copyLog]')
  await settled()
  assert.equal(clipboardText(), attempts)
  await click('[data-failed-action=download]')
  assert.equal(await js(eventSearch + '.value'), 'DOWNload')
  assert.equal(await js(log), shown)
  await click('[data-action=clearLogFilters]')
  assert.equal(await js(eventSearch + '.value'), '')
  await fits()
  await find('UTC')
  assert.equal(
    await js('document.querySelectorAll("[data-setting-index]").length'),
    2,
  )
  await key('ArrowDown')
  await key('ArrowDown')
  await expect('document.activeElement.dataset.settingIndex === "1"')
  await screenshot('settings-search')
  await js('document.activeElement.click()')
  await expect(
    'document.activeElement.dataset.option === "dates" && document.activeElement.dataset.scope === "project"',
  )
  await expect(
    'document.querySelector("#settingPosition").textContent==="2 of 2"',
  )
  await js(
    'document.querySelector("main").scrollTop = document.querySelector("main").scrollHeight',
  )
  await expect(`document.querySelector('#settingsTrail bdi').textContent === 'UTC' &&
    document.querySelector('#settingsReturn').getBoundingClientRect().top >= document.querySelector('.topbar').getBoundingClientRect().bottom &&
    document.querySelector('[data-setting-step=next]').getBoundingClientRect().bottom <= innerHeight`)
  await screenshot('settings-project-search')
  await key('F3')
  await expect(
    'document.activeElement.matches("select[data-option=dates][data-scope=global]")',
  )
  await key('F3', false, true)
  await expect(
    'document.activeElement.matches("select[data-option=dates][data-scope=project]")',
  )
  await fits()
  await click('#settingsReturn')
  await expect(
    'document.querySelector("#settingsQuery").value === "UTC" && document.activeElement.dataset.settingIndex === "1"',
  )
  await key('ArrowUp')
  await js('document.activeElement.click()')
  await expect(
    'document.activeElement.matches("select[data-option=dates][data-scope=global]")',
  )
  await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
    key:'ArrowLeft', altKey:true, bubbles:true, cancelable:true
  }))`)
  await expect('document.activeElement.dataset.settingIndex === "0"')
  await key('Escape')
  await text('1 override')
  await fits()
  assert.equal(
    await js('document.querySelector(".settings-customized span").textContent'),
    '5',
  )
  await click('[data-action=showCustomized]')
  await expect(
    'document.activeElement.id==="settingsQuery" && document.activeElement.value==="customized"',
  )
  assert.deepEqual(
    await js(
      '[...document.querySelectorAll("[data-setting-index] strong")].map(el=>el.textContent)',
    ),
    [
      'Global · Interface density',
      'Project · Interface density',
      'Release channel',
      'Update notifications',
      'Shortcut · Open repository',
    ],
  )
  await text('Compact · Default Comfortable')
  await text('Nightly · Default Stable')
  await text('Off · Default On')
  await screenshot('settings-customized')
  // A policy update can remove a result above the selected one. Go through
  // the sandbox bridge without a foreground edit so only the push runs.
  await js(`{
    const last = document.querySelector('#settingsResults button:last-of-type')
    last.focus()
    getSelection().selectAllChildren(last.querySelector('strong'))
  }`)
  for (const [notify, index] of [
    [true, 3],
    [false, 4],
  ]) {
    await js(`window.autopen.preferences('global', 'notify', ${notify})`)
    await expect(
      `document.querySelector('.settings-customized span').textContent === '${index + 1}'`,
    )
    assert.equal(
      await js('document.activeElement.dataset.settingIndex'),
      String(index),
    )
    assert.equal(
      await js('getSelection().toString()'),
      'Shortcut · Open repository',
    )
  }
  await js(
    'getSelection().removeAllRanges();document.querySelector("#settingsQuery").focus()',
  )
  await key('Enter')
  await expect(
    'document.activeElement.matches("select[data-option=density][data-scope=global]")',
  )
  await click('[data-setting-step=previous]')
  await expect(
    'document.activeElement.dataset.binding==="pick" && document.activeElement.ariaPressed==="false"',
  )
  await expect(
    'document.querySelector("#settingPosition").textContent==="5 of 5"',
  )
  await js("window.autopen.preferences('global', 'notify', true)")
  await expect(
    'document.querySelector("#settingPosition").textContent==="4 of 4" && document.activeElement.dataset.binding==="pick"',
  )
  await js("window.autopen.preferences('global', 'notify', false)")
  await expect(
    'document.querySelector("#settingPosition").textContent==="5 of 5"',
  )
  await click('[data-setting-step=next]')
  await expect(
    'document.activeElement.matches("select[data-option=density][data-scope=global]")',
  )
  await screenshot('settings-next')
  await find('customized project')
  await key('Enter')
  await expect(
    'document.activeElement.dataset.option === "density" && document.activeElement.dataset.scope === "project"',
  )
  await text('Overrides the global setting of Compact')
  assert.deepEqual(await preferences(), before)

  // Restoring one global value leaves even a matching explicit override in place.
  await click('[data-restore-option=density][data-scope=global]')
  await expect(
    'document.activeElement.matches("select[data-option=density][data-scope=global]")',
  )
  await text('Matches global now')
  const restored = await preferences()
  assert.deepEqual(restored.global, {
    ...before.global,
    density: 'comfortable',
  })
  assert.deepEqual(restored.overrides, before.overrides)
  assert.equal(
    await js('document.querySelector(".settings-customized span").textContent'),
    '4',
  )
  await click('[data-restore-option=density][data-scope=project]')
  await expect(
    'document.activeElement.matches("select[data-option=density][data-scope=project]")',
  )
  await text('Using global settings')
  assert.deepEqual((await preferences()).overrides, {})
  await expect(
    'document.querySelector("#settingPosition").textContent==="0 matches left" && document.querySelector("[data-setting-step=next]").ariaDisabled==="true"',
  )
  await click('#settingsReturn')
  await expect(
    'document.activeElement.id === "settingsQuery" && document.activeElement.value === "customized project" && !document.querySelector("[data-setting-index]")',
  )
  await key('Escape')
  assert.ok(
    await js('!document.querySelector("[data-restore-option=density]")'),
  )
  for (const [scope, value] of [
    ['global', 'compact'],
    ['project', 'comfortable'],
  ]) {
    await js(`{
      const select = document.querySelector('select[data-option=density][data-scope=${scope}]')
      select.value = '${value}'
      select.dispatchEvent(new Event('change', {bubbles:true}))
    }`)
    await settled()
    assert.equal((await preferences()).effective.density, value)
  }
  assert.deepEqual(await preferences(), before)

  // Opening a search result only focuses the switch. No new consent,
  // requests, file dialogs or installation prompts are expected.
  await find('background downloads')
  await key('Enter')
  await expect('document.activeElement.dataset.switch === "autoDownload"')
  await text('Manual checks only')
  await text('notifications off')
  await text('bytes')
  await js("window.autopen.preferences('global', 'notify', true)")
  await expect(
    'document.querySelector("#notifyState").textContent==="Paused" && document.activeElement.dataset.switch==="autoDownload"',
  )
  await js("window.autopen.preferences('global', 'notify', false)")
  await expect('document.querySelector("#notifyState").textContent===""')
  await find('automatically')
  await key('Enter')
  await expect('document.activeElement.dataset.switch === "autoCheck"')
  await click('#updateStatus summary')
  await key('F3')
  await expect('document.activeElement.dataset.switch === "autoDownload"')
  assert.ok(await js('document.querySelector("#updateStatus details").open'))
  await click('[data-action=copyDigest]')
  await expect(
    'document.querySelector("#toast").innerText.includes("SHA-256 copied")',
  )
  const digest = await js(
    'document.querySelector("#updateStatus details code").textContent',
  )
  assert.match(digest, /^[0-9a-f]{64}$/)
  assert.equal(clipboardText(), digest)
  assert.ok(await js('document.querySelector("#updateStatus details").open'))

  await click('[data-action=offeredNotes]')
  await expect(
    'document.querySelector("#releaseNotes").open && document.querySelector("#notesVersion").innerText.includes("Nightly")',
  )
  await key('f', true)
  await expect('document.activeElement.id === "notesFind"')
  await fill('#notesFind', '<IMG SRC=X>')
  await expect(
    'document.querySelector("#notesText mark")?.textContent === "<img src=x>" && !document.querySelector("#notesText img")',
  )
  await click('#switchNotes')
  await expect(
    'document.querySelector("#notesVersion").textContent.includes("Stable") && document.querySelector("#notesCount").textContent === "No matches"',
  )
  await click('#switchNotes')
  await expect(
    'document.querySelector("#notesText mark")?.textContent === "<img src=x>" && document.querySelector("#notesCount").textContent === "1 of 1"',
  )
  await fill('#notesFind', 'e')
  await key('Enter')
  await expect(
    'document.querySelector("#notesCount").textContent.startsWith("2 of ")',
  )
  const noteMatch = () =>
    js(
      '[document.querySelector("#notesCount").textContent, document.querySelector("#notesText mark")?.previousSibling?.textContent]',
    )
  const second = await noteMatch()
  await click('#switchNotes')
  await js('document.querySelector("#notesText").focus()')
  await key('F3')
  await key('F3')
  const third = await noteMatch()
  assert.match(third[0], /^3 of /)
  await click('#switchNotes')
  assert.deepEqual(await noteMatch(), second)
  await click('#switchNotes')
  assert.deepEqual(await noteMatch(), third)
  await click('#switchNotes')
  await js('document.querySelector("#notesFind").focus()')
  await key('Enter', false, true)
  await expect(
    'document.querySelector("#notesCount").textContent.startsWith("1 of ")',
  )
  await screenshot('find-release-notes')
  await key('Escape')
  await expect(
    'document.querySelector("#releaseNotes").open && document.activeElement.value === "" && !document.querySelector("#notesText mark")',
  )
  // Reopen before the close event runs. Start at the first match, then
  // verify that the delayed event leaves the new search position intact.
  await js(`(async () => {
    const notes = document.querySelector('#releaseNotes')
    const closed = new Promise(resolve => notes.addEventListener('close', resolve, { once: true }))
    notes.close()
    document.querySelector('[data-action=offeredNotes]').click()
    const search = notes.querySelector('#notesFind')
    search.value = 'e'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    notes.querySelector('[data-notes-step="1"]').click()
    notes.querySelector('#switchNotes').click()
    await closed
  })()`)
  await expect(
    'document.querySelector("#releaseNotes").open && document.querySelector("#notesVersion").textContent.includes("Stable")',
  )
  assert.match((await noteMatch())[0], /^1 of /)
  await click('#switchNotes')
  assert.deepEqual(await noteMatch(), second)
  await click('[data-action=closeNotes]')
  assert.ok(await js('document.querySelector("#updateStatus details").open'))

  // Simulate the other channel withdrawing this offer. The displayed notes
  // and search result stay readable until the user switches versions.
  await click('[data-action=offeredNotes]')
  await key('f', true)
  await fill('#notesFind', 'e')
  await key('Enter')
  await js(`{
    document.querySelector('[data-notes-step="1"]').focus()
    getSelection().selectAllChildren(document.querySelector('#notesText'))
  }`)
  const reading = () =>
    js(`[document.querySelector('#notesVersion').textContent,
      getSelection().toString(), document.querySelector('#notesCount').textContent,
      document.querySelector('#notesFind').value, document.activeElement.dataset.notesStep]`)
  const pinned = await reading()
  assert.match(pinned[0], /Nightly/)
  assert.match(pinned[1], /Review edits/)
  assert.match(pinned[2], /^2 of /)
  await js("window.autopen.preferences('global', 'channel', 'stable')")
  await expect(
    'document.querySelector("#notesOffer").textContent.includes("changed")',
  )
  assert.deepEqual(await reading(), pinned)
  await click('#switchNotes')
  await expect(`document.querySelector('#notesVersion').textContent.includes('Stable') &&
    !document.querySelector('#notesOffer').textContent &&
    document.querySelector('#switchNotes').hidden`)
  assert.match((await noteMatch())[0], /^1 of /)
  await click('[data-action=closeNotes]')
  await js("window.autopen.preferences('global', 'channel', 'nightly')")
  await expect(
    'document.querySelector("[data-channel=nightly]").ariaPressed === "true"',
  )
  assert.deepEqual(await preferences(), before)

  const primary = process.platform === 'darwin' ? 'Cmd+' : 'Ctrl+'
  await find('find by key')
  await key('Enter')
  await expect(
    'document.activeElement.id === "findShortcut" && document.activeElement.ariaPressed === "false"',
  )
  const listen = async () => {
    await click('#findShortcut')
    await expect(
      'document.activeElement.id === "findShortcut" && document.activeElement.ariaPressed === "true"',
    )
  }
  await listen()
  await key('o', true)
  await text('has no binding here')
  await fits()
  await screenshot('find-by-key')
  await key('Escape')
  await expect(
    'document.activeElement.id === "findShortcut" && document.activeElement.ariaPressed === "false"',
  )
  await listen()
  await js('document.querySelector("#shortcutFilter").focus()')
  await expect(
    'document.querySelector("#findShortcut").ariaPressed === "false"',
  )
  await select('shortcutFilter', 'customized')
  await listen()
  await key('P', true, true)
  await expect(
    'document.activeElement.dataset.binding === "preview" && document.activeElement.ariaPressed === "false"',
  )
  assert.equal(await js('document.querySelector("#shortcutFilter").value'), '')
  await listen()
  await key('f', true)
  await expect('document.activeElement.dataset.builtin === "F"')
  await listen()
  await key('p', true)
  await expect('document.activeElement.dataset.builtin === "P"')
  await listen()
  await key('l', true)
  await expect('document.activeElement.dataset.builtin === "L"')
  await listen()
  await key('k', true)
  await expect(
    'document.activeElement.dataset.binding === "pick" && document.activeElement.ariaPressed === "false"',
  )
  assert.ok(await js('!document.querySelector("dialog[open]")'))
  assert.deepEqual(await preferences(), before)
  await find(primary + 'P')
  await key('Enter')
  await expect('document.activeElement.dataset.builtin === "P"')
  await find(primary + 'K')
  await key('Enter')
  await expect('document.activeElement.dataset.binding === "pick"')
  await select('shortcutFilter', 'customized')
  const visibleBindings = () =>
    js(
      '[...document.querySelectorAll("[data-binding]")].filter(b => b.getClientRects().length).map(b=>b.dataset.binding)',
    )
  assert.deepEqual(await visibleBindings(), ['pick'])
  await select('shortcutFilter', 'reassigned')
  assert.deepEqual(await visibleBindings(), ['pick'])
  await click('[data-action=copyShortcuts]')
  await expect(
    'document.querySelector("#toast").innerText.includes("Shortcuts copied")',
  )
  const modifier = process.platform === 'darwin' ? '⌘' : 'Ctrl'
  assert.equal(clipboardText(), modifier + ' K\tOpen repository')
  await select('shortcutFilter', '')
  await click('[data-action=copyShortcuts]')
  await expect(
    'document.querySelector("#toast").innerText.includes("Shortcuts copied")',
  )
  assert.ok(clipboardText().includes(modifier + ' P\tGo to'))
  assert.ok(!clipboardText().includes('Actions'))
  await select('shortcutFilter', 'customized')
  await fits()
  await text('Clear this shortcut to restore Actions.')
  await click('[data-builtin=K] [data-show-binding=pick]')
  await expect(
    'document.activeElement.dataset.binding === "pick" && document.activeElement.ariaPressed === "false"',
  )
  await key('ArrowDown')
  assert.equal(await js('document.activeElement.dataset.binding'), 'pick')
  // A duplicate can belong to a default command hidden by the current filter.
  await click('[data-binding=pick]')
  await key('1', true)
  await text('already in use by Show overview')
  await click('.shortcut-conflict [data-show-binding=workspace]')
  await expect(
    'document.activeElement.dataset.binding === "workspace" && document.activeElement.ariaPressed === "false"',
  )
  assert.equal(await js('document.querySelector("#shortcutFilter").value'), '')
  await select('shortcutFilter', 'customized')
  await find('shortcut toggle sidebar')
  await key('Enter')
  await expect('document.activeElement.dataset.binding === "toggleRail"')
  assert.equal(await js('document.querySelector("#shortcutFilter").value'), '')
  await key('Home')
  await expect('document.activeElement.dataset.binding === "pick"')
  await key('ArrowDown')
  await expect('document.activeElement.dataset.binding === "workspace"')
  await key('End')
  await expect('document.activeElement.dataset.binding === "toggleRail"')
  await key('ArrowUp')
  await expect('document.activeElement.dataset.binding === "guide"')
  assert.deepEqual(await preferences(), before)
  await find('shortcut open repository')
  await key('Enter')
  await expect('document.activeElement.dataset.binding === "pick"')
  await click('[data-binding=settings]')
  await key('k', true)
  await text('already in use by Open repository')
  await expect(
    'document.activeElement.dataset.binding === "settings" && document.activeElement.ariaPressed === "true"',
  )
  await js(
    'document.querySelector(".shortcut-conflict [data-show-binding=pick]").focus()',
  )
  await click('.shortcut-conflict [data-show-binding=pick]')
  await expect(
    'document.activeElement.dataset.binding === "pick" && !document.querySelector("[data-binding][aria-pressed=true]")',
  )
  assert.deepEqual(await preferences(), before)
  await click('[data-binding=settings]')
  await key('k', true)
  await key('Escape')
  await expect(
    'document.activeElement.dataset.binding === "settings" && !document.querySelector(".shortcut-conflict:not(:empty)")',
  )
  // Nothing changes until a conflict's explicit swap action is selected.
  await click('[data-binding=settings]')
  await key('k', true)
  assert.deepEqual(await preferences(), before)
  await click('[data-swap-binding=settings]')
  await expect(
    'document.activeElement.dataset.binding === "settings" && document.activeElement.ariaPressed === "false"',
  )
  assert.deepEqual((await preferences()).global.shortcuts, {
    ...before.global.shortcuts,
    settings: 'K',
    pick: ',',
  })
  await click('[data-binding=settings]')
  await key(',', true)
  await click('[data-swap-binding=settings]')
  await settled()
  assert.deepEqual(await preferences(), before)
  // A single-command reset must not steal a key used by another command.
  await click('[data-binding=settings]')
  await key('o', true)
  await settled()
  await text('Default assigned to Open settings')
  assert.ok(
    await js('document.querySelector("[data-restore-binding=pick]").disabled'),
  )
  await click('[data-show-binding=settings]')
  await expect(
    'document.activeElement.dataset.binding === "settings" && document.activeElement.ariaPressed === "false"',
  )
  await select('shortcutFilter', 'customized')
  assert.deepEqual(await visibleBindings(), ['pick', 'settings'])
  await click('[data-restore-binding=settings]')
  await settled()
  await expect('document.activeElement.dataset.binding === "settings"')
  assert.ok((await visibleBindings()).includes('settings'))
  assert.ok(
    await js('!document.querySelector("[data-restore-binding=pick]").disabled'),
  )
  await click('[data-clear-binding=pick]')
  await settled()
  await text('Unassigned')
  await expect('document.activeElement.dataset.binding === "pick"')
  assert.ok(
    await js('document.querySelector("[data-clear-binding=pick]").disabled'),
  )
  await select('shortcutFilter', 'unassigned')
  assert.deepEqual(await visibleBindings(), ['pick'])
  await screenshot('unassigned-shortcuts')
  await click('[data-binding=pick]')
  await key('1', true)
  await text('Show overview will become unassigned.')
  await click('[data-swap-binding=pick]')
  await settled()
  assert.deepEqual((await preferences()).global.shortcuts, {
    ...before.global.shortcuts,
    pick: '1',
    workspace: '',
  })
  assert.equal(await js('document.querySelector("#shortcutFilter").value'), '')
  await click('[data-binding=workspace]')
  await key('1', true)
  await click('[data-swap-binding=workspace]')
  await settled()
  await select('shortcutFilter', 'unassigned')
  assert.deepEqual(await visibleBindings(), ['pick'])
  await click('[data-restore-binding=pick]')
  await settled()
  await expect('document.activeElement.dataset.binding === "pick"')
  assert.equal(
    (await visibleBindings()).length,
    Object.keys(before.global.shortcuts).length,
  )
  assert.equal((await preferences()).global.shortcuts.pick, 'O')
  assert.ok(await js('!document.querySelector("[data-restore-binding=pick]")'))
  await click('[data-binding=pick]')
  await key('k', true)
  await settled()
  await fits()
  assert.deepEqual(await preferences(), before)
  await click('[data-section=support]')
  await settled()
  await text('Diagnostic log')
}

async function duringCheck({ js, fill, expect, periodicCheck }) {
  await fill('#settingsQuery', 'automatic')
  await js(
    'document.querySelector("#settingsQuery").focus();document.activeElement.setSelectionRange(2,6)',
  )
  await periodicCheck()
  await expect('!document.querySelector(".rechecking")')
  assert.deepEqual(
    await js(
      '[document.activeElement.id, document.activeElement.value,document.activeElement.selectionStart,document.activeElement.selectionEnd]',
    ),
    ['settingsQuery', 'automatic', 2, 6],
  )
  await fill('#settingsQuery', '')
  assert.ok(await js('document.querySelector("#updateStatus details").open'))
  assert.match(
    await js('document.querySelector("#updateChecked").textContent'),
    /Checked/,
  )
}

module.exports = { exercise, duringCheck, afterDownloadFailure }
