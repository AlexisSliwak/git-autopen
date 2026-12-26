const { strict: assert } = require('node:assert')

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
  const key = (key, modifier = false) =>
    js(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
      key: ${JSON.stringify(key)}, bubbles:true, cancelable:true,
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
  await click('[data-action=clearLogFilters]')
  assert.ok(await js('!document.querySelector("[data-failed-action]").hidden'))
  await select('diagnosticAction', 'download')
  assert.deepEqual(
    await js(
      '[...document.querySelector("#diagnosticOutcome").options].map(o=>o.text)',
    ),
    ['All outcomes', 'Failed (1)', 'Canceled (0)', 'Complete (1)'],
  )
  await select('diagnosticOutcome', 'failed')
  const log = 'document.querySelector(".diagnostic-log").textContent'
  const shown = await js(log)
  assert.match(shown, /download  failed/)
  assert.ok(
    shown.split('\n').every((line) => line.endsWith('  download  failed')),
  )
  await click('[data-action=copyLog]')
  await settled()
  assert.equal(clipboardText(), shown)
  await click('[data-action=refreshLog]')
  await settled()
  assert.equal(await js(log), shown)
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
  await text('1 override')
  await fits()
  await click('[data-action=showCustomized]')
  await expect(
    'document.activeElement.id==="settingsQuery" && document.activeElement.value==="customized"',
  )
  assert.deepEqual(
    await js(
      '[...document.querySelectorAll("[data-setting-index] strong")].map(el=>el.textContent)',
    ),
    ['Project · Interface density', 'Shortcut · Open repository'],
  )
  await text('Comfortable')
  await text('Compact')
  await screenshot('settings-customized')
  await key('Enter')
  await expect(
    'document.activeElement.dataset.option === "density" && document.activeElement.dataset.scope === "project"',
  )
  await text('Overrides the global setting of Compact')
  assert.deepEqual(await preferences(), before)

  // Opening a search result only focuses the switch. No new consent,
  // requests, file dialogs or installation prompts are expected.
  await find('background downloads')
  await key('Enter')
  await expect('document.activeElement.dataset.switch === "autoDownload"')
  await text('Manual checks only')
  await text('notifications off')
  await text('bytes')
  await click('#updateStatus summary')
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

  const primary = process.platform === 'darwin' ? 'Cmd+' : 'Ctrl+'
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

module.exports = { exercise, duringCheck }
