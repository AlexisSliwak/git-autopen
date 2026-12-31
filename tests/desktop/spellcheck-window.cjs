const assert = require('node:assert/strict')
const { dictionaries } = require('../../desktop/spellcheck.cjs')

async function exercise({
  win,
  js,
  click,
  fill,
  expect,
  text,
  fits,
  screenshot,
}) {
  const session = win.webContents.session
  const picker = '[data-action=chooseLanguages]'
  const toggle = '[data-switch=spellCheck]'
  const editor = '[data-section=editor]'
  const settled = () =>
    expect('document.querySelector("main").ariaBusy==="false"')
  const saved = () => js('window.autopen.state().then(s=>s.preferences.global)')
  const select = (code) => click('#dictionaryList input[value="' + code + '"]')
  const key = (key) =>
    js(
      `document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:${JSON.stringify(key)},bubbles:true,cancelable:true}))`,
    )
  await click(editor)
  await text('Check spelling as you type')
  assert.equal(session.isSpellCheckerEnabled(), true)
  await key('F1')
  await expect(
    'document.querySelector("#contextHelp").open && document.querySelector("#helpText").innerText.includes("Retry download")',
  )
  await click('#helpReturn')
  if (process.platform === 'darwin') {
    assert.equal(
      await js('!!document.querySelector("[data-action=chooseLanguages]")'),
      false,
    )
    await click(toggle)
    await settled()
    assert.equal(session.isSpellCheckerEnabled(), false)
    return
  }
  const supported = new Set(session.availableSpellCheckerLanguages)
  assert.ok(dictionaries.every(({ code }) => supported.has(code)))
  const system = await js('window.autopen.state().then(s=>s.spelling.system)')
  assert.deepEqual(session.getSpellCheckerLanguages(), [system])
  await text('System language')
  await fits()
  await screenshot('editor-settings')
  await fill('#settingsQuery', 'dictionary')
  await click('#settingsResults button')
  await expect('document.activeElement.dataset.action==="chooseLanguages"')
  await click(picker)
  await expect('document.activeElement.id==="languageQuery"')
  assert.equal(
    await js('document.querySelectorAll("#dictionaryList input").length'),
    47,
  )
  assert.match(
    await js(
      'document.querySelector("#dictionaryList input[value=en-US]").parentElement.innerText',
    ),
    /452 KB/,
  )
  await select(system)
  assert.ok(await js('document.querySelector("#saveLanguages").disabled'))
  await fill('#languageQuery', 'no match <img>')
  assert.ok(await js('!document.querySelector("#noLanguages").hidden'))
  await key('Escape')
  await expect(
    'document.querySelector("#languageQuery").value==="" && document.querySelector("#spellingPicker").open',
  )
  await select('fr')
  await click('#spellingPicker button[type=submit]')
  await expect(
    '!document.querySelector("#spellingPicker").open && document.activeElement.dataset.action==="chooseLanguages"',
  )
  await expect(
    'document.querySelector("#dictionaryList").childElementCount===0',
  )
  assert.deepEqual((await saved()).spellLanguages, [])
  assert.deepEqual(session.getSpellCheckerLanguages(), [system])

  await click(toggle)
  await settled()
  assert.equal(session.isSpellCheckerEnabled(), false)
  assert.deepEqual(session.getSpellCheckerLanguages(), [])
  const zoom = win.webContents.getZoomFactor()
  win.webContents.setZoomFactor(1.5)
  await expect('innerWidth<600')
  await click(picker)
  await select(system)
  await fill('#languageQuery', 'french')
  await key('Enter')
  await expect('document.activeElement.value==="fr"')
  await select('fr')
  await fill('#languageQuery', 'german')
  await select('de')
  await expect(
    'document.querySelector("#languageCount").innerText.includes("2 selected · 7.89 MB")',
  )
  await expect(`(()=>{
    const dialog=document.querySelector("#spellingPicker")
    const save=document.querySelector("#saveLanguages").getBoundingClientRect()
    return dialog.scrollWidth<=dialog.clientWidth+1 && dialog.scrollHeight<=dialog.clientHeight+1 &&
      save.bottom<=innerHeight && document.querySelector("#dictionaryList").clientHeight>64
  })()`)
  await screenshot('dictionary-picker')
  await click('#saveLanguages')
  await text('French, German')
  assert.deepEqual((await saved()).spellLanguages, ['fr', 'de'])
  assert.deepEqual(session.getSpellCheckerLanguages(), [])
  win.webContents.setZoomFactor(zoom)
  await expect('innerWidth>600')
  await click(toggle)
  await settled()
  assert.equal(session.isSpellCheckerEnabled(), true)
  assert.deepEqual(session.getSpellCheckerLanguages(), ['fr', 'de'])

  // Even on hosts with native language packs, simulate a late failure while
  // editing another selection. No spelling event may rebuild the open picker.
  await click(picker)
  await fill('#languageQuery', 'Korean')
  await js('document.querySelector("#languageQuery").select()')
  session.emit('spellcheck-dictionary-download-failure', {}, 'fr')
  await expect(
    'document.querySelector("#spellingStatus").textContent.includes("French")',
  )
  assert.deepEqual(
    await js(
      '[document.activeElement.id,document.activeElement.value,document.activeElement.selectionEnd]',
    ),
    ['languageQuery', 'Korean', 6],
  )
  await click('#spellingPicker button[type=submit]')
  await expect(
    '!document.querySelector("[data-action=retryDictionaries]").hidden',
  )
  await click('[data-action=retryDictionaries]')
  await settled()
  assert.deepEqual(session.getSpellCheckerLanguages(), ['fr', 'de'])
  await click('[data-action=systemLanguage]')
  await text('System language')
  assert.deepEqual((await saved()).spellLanguages, [])
  assert.deepEqual(session.getSpellCheckerLanguages(), [system])
  await click(toggle)
  await settled()
  await click(picker)
  await select(system)
  await select('fr')
  await select('de')
  await click('#saveLanguages')
  await settled()
}

async function sharedChanges({ win, js, click, fill, expect, text, second }) {
  const session = win.webContents.session
  await click('[data-section=editor]')
  await text('Check spelling as you type')
  await second.change('global', 'spellCheck', false)
  await expect(
    'document.querySelector("[data-switch=spellCheck]").ariaChecked==="false"',
  )
  assert.equal(session.isSpellCheckerEnabled(), false)
  if (process.platform !== 'darwin') {
    assert.deepEqual(session.getSpellCheckerLanguages(), [])
    await second.change('global', 'spellLanguages', ['fr', 'de'])
    await text('French, German')
    assert.deepEqual(session.getSpellCheckerLanguages(), [])
    await click('[data-action=chooseLanguages]')
    await fill('#languageQuery', 'korean')
    await js('document.querySelector("#languageQuery").select()')
  }
  await second.change('global', 'spellCheck', true)
  await expect(
    'document.querySelector("[data-switch=spellCheck]").ariaChecked==="true"',
  )
  assert.equal(session.isSpellCheckerEnabled(), true)
  if (process.platform !== 'darwin') {
    assert.deepEqual(session.getSpellCheckerLanguages(), ['fr', 'de'])
    await expect(
      'document.querySelector("#dictionaryNote").innerText.includes("Save")',
    )
    assert.deepEqual(
      await js(
        '[document.activeElement.id,document.activeElement.value,document.activeElement.selectionEnd]',
      ),
      ['languageQuery', 'korean', 6],
    )
    await click('#spellingPicker button[type=submit]')
  }
}

module.exports = { exercise, sharedChanges }
