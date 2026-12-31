'use strict'

function dictionarySize(bytes) {
  return bytes < 1000000
    ? Math.round(bytes / 1000) + ' KB'
    : (bytes / 1000000).toFixed(2) + ' MB'
}

function dictionarySummary({ spellLanguages, system }, dictionaries) {
  const chosen = spellLanguages.length ? spellLanguages : [system]
  const selected = dictionaries.filter((item) => chosen.includes(item.code))
  const total = selected.reduce((bytes, item) => bytes + item.bytes, 0)
  const names = selected
    .slice(0, 3)
    .map((item) => item.name)
    .join(', ')
  return (
    (spellLanguages.length ? '' : 'System language · ') +
    names +
    (selected.length > 3 ? ' and ' + (selected.length - 3) + ' more' : '') +
    ' · ' +
    dictionarySize(total)
  )
}

function spellingStatus({ spellCheck, downloads }, dictionaries) {
  if (!spellCheck)
    return 'Your choices are saved. Missing dictionaries download when you turn spell checking on.'
  if (Object.values(downloads).includes('downloading'))
    return 'Downloading dictionaries…'
  const failed = dictionaries.filter(
    (item) => downloads[item.code] === 'failed',
  )
  if (failed.length)
    return (
      'Couldn’t download ' +
      (failed.length > 3
        ? failed.length + ' dictionaries'
        : failed.map((item) => item.name).join(', ')) +
      '. Check your connection and try again.'
    )
  return 'Missing dictionaries download automatically from Google. Turning off spell checking keeps the files on this device.'
}

function canRetrySpelling({ downloads }) {
  const states = Object.values(downloads)
  return states.includes('failed') && !states.includes('downloading')
}

function editorSettings() {
  const { spelling, dictionaries } = model
  const toggle = switchRow(
    'spellCheck',
    'Check spelling as you type',
    spelling.system
      ? 'Underline possible mistakes in commit messages and other text fields. Your text stays on this device.'
      : 'macOS manages spelling languages and dictionaries in Keyboard settings.',
  )
  const picker = spelling.system
    ? settingRow(
        'spellLanguages',
        'Spelling languages',
        dictionarySummary(spelling, dictionaries),
        '<button type="button" class="button mini" data-action="chooseLanguages" aria-haspopup="dialog" aria-describedby="spellLanguagesHint">Choose languages…</button>',
        `<button type="button" class="link" data-action="systemLanguage" ${spelling.spellLanguages.length ? '' : 'hidden'}>Use system language</button>`,
      ) +
      `<div class="settings-foot spelling-foot"><p role="status" id="spellingStatus" tabindex="-1">${escape(spellingStatus(spelling, dictionaries))}</p><button type="button" class="button mini" data-action="retryDictionaries" ${canRetrySpelling(spelling) ? '' : 'hidden'}>Retry download</button></div>`
    : ''
  return `<section class="panel">${panelHead('Spell checking', 'book-open')}${toggle}${picker}</section>`
}

// Download events may arrive before the save response or while a picker is open.
// Update just the summary and leave the in-progress selection alone.
function readSpelling(state) {
  const previous = model.spelling
  if (!previous || previous.revision < state.revision) model.spelling = state
  const { spellCheck, spellLanguages } = model.spelling
  if (model.preferences) {
    for (const values of [
      model.preferences.global,
      model.preferences.effective,
    ])
      Object.assign(values, { spellCheck, spellLanguages })
  }
  return previous
}

function spellingChanged(state) {
  const previous = readSpelling(state)
  if (model.busy || model.page !== 'settings' || previous === model.spelling)
    return
  const { spellCheck, spellLanguages } = state
  if (
    previous?.spellCheck !== spellCheck ||
    previous?.spellLanguages.join() !== spellLanguages.join()
  ) {
    refreshSettingsPolicy()
    const toggle = content.querySelector('[data-switch=spellCheck]')
    if (toggle) toggle.ariaChecked = String(spellCheck)
    const note = document.querySelector('#spellingPicker[open] #dictionaryNote')
    if (note) note.textContent = dictionaryNote(spellCheck)
    const hint = content.querySelector('#spellLanguagesHint')
    if (hint) {
      hint.textContent = dictionarySummary(state, model.dictionaries)
      content.querySelector('[data-action=systemLanguage]').hidden =
        !spellLanguages.length
    }
  }
  const status = content.querySelector('#spellingStatus')
  if (status) {
    const message = spellingStatus(state, model.dictionaries)
    if (status.textContent !== message) status.textContent = message
    const retry = content.querySelector('[data-action=retryDictionaries]')
    const showRetry = canRetrySpelling(state)
    if (retry === document.activeElement && !showRetry)
      status.focus({ preventScroll: true })
    retry.hidden = !showRetry
  }
}

function dictionaryNote(enabled) {
  return enabled
    ? 'Save to use these languages and download missing dictionaries.'
    : 'Downloads start when you turn spell checking on.'
}

function chooseLanguages() {
  const dialog = document.getElementById('spellingPicker')
  const query = dialog.querySelector('input[type=search]')
  const list = dialog.querySelector('#dictionaryList')
  const save = dialog.querySelector('#saveLanguages')
  const { spellLanguages, system, spellCheck } = model.spelling
  const selected = new Set(spellLanguages.length ? spellLanguages : [system])
  const checked = (item) => selected.has(item.code)
  const items = model.dictionaries.toSorted(
    (a, b) => Number(checked(b)) - Number(checked(a)),
  )
  list.innerHTML = items
    .map(
      (item) =>
        `<label><input type="checkbox" value="${escape(item.code)}" ${checked(item) ? 'checked' : ''}><span>${escape(item.name)}</span><small>${dictionarySize(item.bytes)}</small></label>`,
    )
    .join('')
  const rows = [...list.children]
  list.insertAdjacentHTML(
    'beforeend',
    '<p id="noLanguages" role="status" hidden>No matching languages.</p>',
  )
  const count = dialog.querySelector('#languageCount')
  const update = () => {
    const total = items.reduce(
      (bytes, item) => bytes + (checked(item) ? item.bytes : 0),
      0,
    )
    count.textContent = selected.size
      ? selected.size + ' selected · ' + dictionarySize(total)
      : 'Select at least one language'
    save.disabled = !selected.size
  }
  const filter = () => {
    const term = query.value.trim().toLowerCase()
    let shown = 0
    rows.forEach((row, i) => {
      const item = items[i]
      row.hidden = !(item.name + ' ' + item.code).toLowerCase().includes(term)
      if (!row.hidden) shown++
    })
    dialog.querySelector('#noLanguages').hidden = !!shown
    list.scrollTop = 0
  }
  list.onchange = ({ target }) => {
    if (target.checked) selected.add(target.value)
    else selected.delete(target.value)
    update()
  }
  query.value = ''
  query.oninput = filter
  dialog.onkeydown = (event) => {
    if (event.isComposing) return
    if (event.key === 'Escape' && query.value) {
      event.preventDefault()
      query.value = ''
      filter()
      query.focus()
    } else if (event.target === query && event.key === 'Enter') {
      event.preventDefault()
      list.querySelector('label:not([hidden]) input')?.focus()
    } else if (shortcutCombination(event) === 'F' && !shortcutOwner('F')) {
      event.preventDefault()
      query.focus()
      query.select()
    }
  }
  save.onclick = () => {
    if (!selected.size) return
    dialog.close()
    editSettings(
      'preferences',
      'global',
      'spellLanguages',
      model.dictionaries.filter(checked).map((item) => item.code),
    )
  }
  dialog.onclose = () => {
    if (dialog.open) return
    list.replaceChildren()
    list.onchange = null
    query.oninput = null
    save.onclick = null
    dialog.onkeydown = null
    dialog.onclose = null
    query.value = ''
  }
  dialog.querySelector('#dictionaryNote').textContent =
    dictionaryNote(spellCheck)
  filter()
  update()
  dialog.showModal()
}
