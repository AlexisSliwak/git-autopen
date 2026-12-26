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
  await select('diagnosticAction', 'download')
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

  // Opening a search result only focuses the switch. No new consent,
  // requests, file dialogs or installation prompts are expected.
  await find('background downloads')
  await key('Enter')
  await expect('document.activeElement.dataset.switch === "autoDownload"')
  await text('Manual checks only')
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

  await find('shortcut open repository')
  await key('Enter')
  await expect('document.activeElement.dataset.binding === "pick"')
  await click('[data-binding=settings]')
  await key('k', true)
  await text('already in use by Open repository')
  await expect(
    'document.activeElement.dataset.binding === "settings" && document.activeElement.ariaPressed === "true"',
  )
  await key('Escape')
  // A single-command reset must not steal a key used by another command.
  await click('[data-binding=settings]')
  await key('o', true)
  await settled()
  await text('Default assigned to Open settings')
  assert.ok(
    await js('document.querySelector("[data-restore-binding=pick]").disabled'),
  )
  await click('[data-restore-binding=settings]')
  await settled()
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
  await click('[data-restore-binding=pick]')
  await settled()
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
}

module.exports = { exercise, duringCheck }
