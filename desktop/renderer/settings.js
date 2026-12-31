'use strict'

const sections = {
  general: 'General',
  editor: 'Editor',
  updates: 'Updates',
  shortcuts: 'Shortcuts',
  support: 'Support',
}
const commandNames = {
  pick: 'Open repository',
  workspace: 'Show overview',
  history: 'Browse history',
  profile: 'Edit signing profile',
  backups: 'View backups',
  preview: 'Preview history',
  settings: 'Open settings',
  guide: 'Open history guide',
  toggleRail: 'Toggle sidebar',
}
// An object would list the 0 key first.
const builtInShortcuts = new Map([
  ['P', 'Go to'],
  ['K', 'Actions'],
  ['F', 'Find'],
  ['Shift+O', 'Switch repository'],
  ['L', 'Open by path'],
  ['+', 'Zoom in'],
  ['-', 'Zoom out'],
  ['0', 'Reset zoom'],
])
const optionNames = {
  match: [
    'New profile default',
    { author: 'Author', committer: 'Committer', either: 'Author or committer' },
  ],
  density: [
    'Interface density',
    { comfortable: 'Comfortable', compact: 'Compact' },
  ],
  dates: ['History and backup dates', { local: 'Local time', utc: 'UTC' }],
}
const labelChannel = (value) => (value === 'nightly' ? 'Nightly' : 'Stable')
const shortcutLabel = (value, isMac = mac) =>
  value
    ? (isMac ? '⌘ ' : 'Ctrl ') +
      value.replace('Shift+', isMac ? '⇧ ' : 'Shift ')
    : 'Unassigned'
function shortcutOwner(key, shortcuts = model.preferences?.global.shortcuts) {
  return Object.keys(commandNames).find((name) => shortcuts?.[name] === key)
}

// Lookup, recording and normal dispatch must interpret shifted punctuation
// identically, including layouts where a number key produces a symbol.
function shortcutCombination(event, isMac = mac) {
  if (
    event.altKey ||
    !(isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  )
    return
  const key =
    event.code === 'Comma'
      ? ','
      : event.code?.startsWith('Digit')
        ? event.code.slice(5)
        : event.key.toUpperCase()
  if (/^[A-Z0-9,]$/.test(key)) return (event.shiftKey ? 'Shift+' : '') + key
}

function shortcutCommands({ global, defaultShortcuts = {} }) {
  return Object.entries(commandNames).map(([action, name]) => {
    const current = global.shortcuts[action]
    const original = defaultShortcuts[action] ?? current
    return { action, name, current, original, changed: current !== original }
  })
}

function settingRow(id, label, hint, control, restore = '') {
  return `<div class="setting-row"><div><div class="setting-label"><h3>${escape(label)}</h3>${restore}</div>${hint ? '<p id="' + id + 'Hint">' + escape(hint) + '</p>' : ''}</div>${control}</div>`
}
const dependsOnChecks = ['autoDownload', 'notify']
function switchRow(key, label, hint) {
  const on = model.preferences.global[key]
  const dependent = dependsOnChecks.includes(key)
  return settingRow(
    key,
    label,
    hint,
    `<button type="button" class="switch" role="switch" aria-checked="${on}" aria-label="${escape(label)}" aria-describedby="${key}Hint${dependent ? ' ' + key + 'State' : ''}" data-switch="${key}"><span></span></button>`,
    dependent
      ? `<span id="${key}State" class="paused-setting">${pausedSetting(key, model.preferences.global) ? 'Paused' : ''}</span>`
      : '',
  )
}
function pausedSetting(key, values) {
  return dependsOnChecks.includes(key) && values[key] && !values.autoCheck
}
function selectRow(key, hint, local = false) {
  const { global, overrides, defaultGlobal } = model.preferences
  const [label, options] = optionNames[key]
  const value = local ? overrides[key] : global[key]
  if (!local && Object.hasOwn(overrides, key))
    hint += ' This worktree uses ' + options[overrides[key]] + '.'
  if (local && Object.hasOwn(overrides, key))
    hint =
      value === global[key]
        ? 'Matches global now. This override stays fixed if the global setting changes.'
        : 'Overrides the global setting of ' + options[global[key]] + '.'
  const inherit = local
    ? `<option value="">Use global · ${options[global[key]]}</option>`
    : ''
  const scope = local ? 'project' : 'global'
  const changed = local
    ? Object.hasOwn(overrides, key)
    : value !== defaultGlobal[key]
  const reset = local ? 'Use global' : 'Restore ' + options[defaultGlobal[key]]
  return settingRow(
    scope + key,
    label,
    hint,
    `<select aria-label="${local ? 'Project' : 'Global'} ${label.toLowerCase()}" ${hint ? 'aria-describedby="' + scope + key + 'Hint"' : ''} data-option="${key}" data-scope="${scope}">${inherit}${Object.entries(
      options,
    )
      .map(
        ([id, name]) =>
          `<option value="${id}" ${value === id ? 'selected' : ''}>${name}</option>`,
      )
      .join('')}</select>`,
    changed
      ? `<button type="button" class="link" data-restore-option="${key}" data-scope="${scope}" aria-label="${escape(reset + ' for ' + label)}">${escape(reset)}</button>`
      : '',
  )
}
function generalSettings() {
  const count = Object.keys(model.preferences.overrides).length
  const project = model.repo
    ? `<div class="project-name"><bdi>${escape(model.repo.name)}</bdi><span>${count ? count + (count === 1 ? ' override' : ' overrides') : 'Using global settings'}</span></div>
      ${selectRow('density', '', true)}${selectRow('dates', '', true)}${selectRow('match', '', true)}
      <p class="settings-note">These choices apply only to this worktree. They never change a saved profile.</p>`
    : `<div class="list-empty"><span class="tile">${icon('folder-git-2')}</span><h3>No repository open</h3><p>Open a workspace to override its display and signing defaults.</p>${button('pick', 'Open repository', 'folder-open', 'mini')}</div>`
  return `<div class="preference-grid">
    <section class="panel">${panelHead('Workspace', 'panels-top-left')}
      ${switchRow('restore', 'Reopen last workspace', 'Save this window’s repository, history filters and selection locally. Restore them only if the folder and history still match.')}
      ${selectRow('density', 'Adjust spacing in the workspace.')}
      ${settingRow(
        'windowZoom',
        'Zoom',
        'Saved with the window layout on this device.',
        `<select id="windowZoom" aria-label="Zoom" aria-describedby="windowZoomHint">${model.zoomLevels
          .map(
            (level) =>
              `<option value="${level}" ${model.zoom === level ? 'selected' : ''}>${level}%</option>`,
          )
          .join('')}</select>`,
      )}
      ${selectRow('dates', 'Time zone for commits and backups.')}
      ${selectRow('match', 'Used for new signing profiles only.')}
    </section>
    <section class="panel project-options">${panelHead('Project overrides', 'folder-git-2')}${project}</section>
  </div><section class="panel section">${panelHead('Manage preferences', 'sliders')}
    <div class="settings-foot"><p>Both channels use these preferences. Exports include spelling choices, shortcuts and worktree overrides. Signing profiles are separate.</p>
    <div class="actions">${button('exportPreferences', 'Export', 'download', 'mini')}${button('importPreferences', 'Import…', null, 'mini')}${button('reset', 'Restore defaults', null, 'quiet mini')}</div></div>
  </section>`
}

function updatePolicy({ autoCheck, autoDownload, notify }) {
  const policy = autoCheck
    ? autoDownload
      ? 'Automatic checks and downloads'
      : 'Automatic checks · manual downloads'
    : autoDownload
      ? 'Manual checks · automatic downloads paused'
      : 'Manual checks only'
  if (notify === false) return policy + ' · notifications off'
  if (notify && !autoCheck) return policy + ' · notifications paused'
  return policy
}
function installerSize(bytes) {
  if (bytes < 1024) return bytes + (bytes === 1 ? ' byte' : ' bytes')
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KiB'
  return (bytes / 1048576).toFixed(1) + ' MiB'
}
function checkedLabel({ checked, running, channel }) {
  if (!checked) return ''
  const target = running === channel ? '' : labelChannel(channel) + ' '
  return ' · Checked ' + target + new Date(checked).toLocaleString()
}

// A fast check or transfer can finish before its initial IPC reply arrives.
// Only prefer a status pushed during this command, never an older offer.
function updateCommandResult(snapshot, before, latest) {
  if (
    before === latest ||
    !['checking', 'downloading'].includes(snapshot.update.phase)
  )
    return snapshot
  const { preferences } = snapshot
  const policy = { ...latest.permissions, channel: latest.channel }
  return {
    ...snapshot,
    update: latest,
    preferences: {
      ...preferences,
      global: { ...preferences.global, ...policy },
      effective: { ...preferences.effective, ...policy },
    },
  }
}
async function readUpdateCommand(method) {
  const before = model.update
  const snapshot = await api[method]()
  readSettings(updateCommandResult(snapshot, before, model.update))
}

async function copyDigest() {
  if (model.update.phase !== 'ready') return
  try {
    await api.copy(model.update.available.sha256)
    toast('Verified SHA-256 copied.')
  } catch {
    toast('Could not copy the digest. Select and copy the text instead.')
  }
}

// Incompatible releases and unsaved receipts can have warnings even
// though the check or transfer itself completed successfully.
function updateFailureAction({ phase, error }) {
  if (phase === 'failed') return 'check'
  if (phase === 'available' && error) return 'download'
}

function updateStatus(update = model.update) {
  const { phase, available, error, percent, channel, previous, later } = update
  const name = labelChannel(channel)
  const check = button('check', 'Check for updates', 'refresh-cw', 'mini')
  let message = 'Check GitHub for the newest ' + name + ' release.'
  let actions = check
  let detail = previous
    ? `<p>Check again to verify the saved v${escape(previous)} installer in Downloads.</p>`
    : ''
  if (phase === 'checking' || phase === 'downloading') {
    message =
      phase === 'checking'
        ? 'Checking ' + name + ' releases…'
        : 'Downloading ' + available.name + ' · ' + percent + '%'
    actions = button('cancelUpdate', 'Cancel', null, 'mini')
    if (phase === 'downloading')
      detail = `<progress value="${percent}" max="100" aria-label="Download progress"></progress><p>${installerSize(available.size)} · Git Autopen will verify the download before installation.</p>`
  } else if (phase === 'current') {
    message = 'You’re up to date on ' + name + '.'
    detail = ''
  } else if (phase === 'failed') {
    message = 'Couldn’t check for updates'
    actions = button('check', 'Try again', 'refresh-cw', 'mini')
  } else if (available) {
    message =
      name +
      ' v' +
      available.version +
      (phase === 'ready' ? ' is verified' : ' is available')
    if (phase === 'blocked') {
      message = name + ' v' + available.version + ' · Installation paused'
    } else if (phase === 'ready') {
      detail = `<p>${escape(available.name)} · ${installerSize(available.size)}</p>
      <p>${later ? 'Saved for later. ' : ''}Finish your edits before restarting. Git Autopen keeps a recovery copy until the new version starts.</p>
      <details><summary>Verified SHA-256</summary><code>${escape(available.sha256)}</code>${button('copyDigest', 'Copy SHA-256', 'copy', 'mini quiet')}</details>`
      actions =
        button('install', 'Update and Restart', 'check', 'primary mini') +
        (later ? '' : button('later', 'Later', null, 'mini')) +
        button('reveal', 'Show in folder', 'folder-open', 'mini') +
        check
    } else {
      detail = `<p>${escape(available.name)} · ${installerSize(available.size)}</p>`
      actions =
        button(
          'download',
          error ? 'Retry download' : 'Download and verify',
          'download',
          'primary mini',
        ) + check
    }
  }
  if (available && phase !== 'checking')
    detail += button(
      'offeredNotes',
      'What’s New in v' + available.version,
      null,
      'quiet mini notes-link',
    )
  const failure = updateFailureAction(update)
  const diagnostics = failure
    ? `<button type="button" class="link" data-update-failure="${failure}">View ${failure} failures</button>`
    : ''
  return `<div class="setting-row release-state"><div role="status"><h3>${escape(message)}</h3>${detail}${error ? '<p class="issue" role="alert">' + escape(error) + '</p>' : ''}${diagnostics}</div><div class="actions">${actions}</div></div>`
}

let beforeCheck
function refreshStatus(status, previous) {
  const update = model.update
  const notes = document.querySelector('#releaseNotes[open]')
  if (
    notes &&
    (previous?.channel !== update.channel ||
      previous?.available?.version !== update.available?.version ||
      previous?.available?.notes !== update.available?.notes)
  )
    refreshNoteControls(notes)
  const policy = document.querySelector('#updatePolicy')
  const summary = updatePolicy(update.permissions)
  if (policy.textContent !== summary) policy.textContent = summary
  const progress = status.querySelector('progress')
  if (update.phase === 'downloading' && progress) {
    progress.value = update.percent
    status.querySelector('h3').textContent =
      'Downloading ' + update.available.name + ' · ' + update.percent + '%'
    return
  }
  // A fresh timestamp alone must not rebuild a selected or expanded digest.
  if (update.phase !== 'checking') {
    const checked = document.querySelector('#updateChecked')
    const label = checkedLabel(update)
    if (checked.textContent !== label) checked.textContent = label
  }
  // A periodic check should leave a readable result in place. Keep its DOM
  // intact, including an expanded digest, text selection and keyboard focus.
  const checking = status.querySelector('.rechecking')
  if (
    update.phase === 'checking' &&
    previous?.channel === update.channel &&
    status.querySelector('[data-action="check"]')
  ) {
    if (!checking) {
      beforeCheck = previous
      for (const button of status.querySelectorAll(
        '.actions button, [data-action=copyDigest]',
      ))
        button.setAttribute('aria-disabled', 'true')
      status.insertAdjacentHTML(
        'beforeend',
        `<div class="setting-row rechecking"><span role="status">Checking for updates…</span>${button('cancelUpdate', 'Cancel', null, 'mini')}</div>`,
      )
    }
    return
  }
  const focus =
    status.contains(document.activeElement) && document.activeElement
  if (checking) {
    previous = beforeCheck
    checking.remove()
    for (const button of status.querySelectorAll(
      '.actions button, [data-action=copyDigest]',
    ))
      button.removeAttribute('aria-disabled')
  }
  const next = updateStatus()
  if (!previous || updateStatus(previous) !== next) status.innerHTML = next
  if (focus && !focus.isConnected) {
    const action = focus.dataset.action
    const target =
      action && status.querySelector('[data-action="' + action + '"]')
    // A disappearing action must not move Enter to a different command.
    ;(target || status).focus({ preventScroll: true })
  }
}
function releaseNoteSource({ update, runningNotes }, offered) {
  const { version, running, available, channel } = update
  const hasOffer =
    available &&
    (available.version.includes('-nightly.') ? 'nightly' : 'stable') === channel
  if (offered && !hasOffer) return null
  return {
    title:
      'Git Autopen ' +
      labelChannel(offered ? channel : running) +
      ' · v' +
      (offered ? available.version : version),
    text: offered ? available.notes : runningNotes,
    other: !hasOffer
      ? ''
      : offered
        ? 'View running v' + version
        : 'View offered v' + available.version,
  }
}
function releaseNoteMatch(text, query, position = 0) {
  const term = query.trim()
  if (!term) return { count: 0 }
  const pattern = new RegExp(term.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), 'giu')
  // A one-letter search can match the entire 16K note. Hold only offsets
  // instead of retaining a RegExp result object for every occurrence.
  const offsets = []
  let hit
  while ((hit = pattern.exec(text))) offsets.push(hit.index, pattern.lastIndex)
  const count = offsets.length / 2
  if (!count) return { count }
  const index = ((position % count) + count) % count
  return {
    count,
    index,
    start: offsets[index * 2],
    end: offsets[index * 2 + 1],
  }
}
function findNote(dialog, step = 0, initial = 0) {
  const query = dialog.querySelector('#notesFind').value.trim()
  const body = dialog.querySelector('#notesText')
  const text = body.textContent
  const position = step ? Number(body.dataset.index) + step : initial
  const { count, index, start, end } = releaseNoteMatch(text, query, position)
  body.dataset.index = index ?? 0
  dialog.querySelector('#notesCount').textContent = !query
    ? ''
    : count
      ? `${index + 1} of ${count}`
      : 'No matches'
  for (const control of dialog.querySelectorAll('[data-notes-step]'))
    control.disabled = count < 2
  if (!count) {
    body.textContent = text
    body.scrollTop = 0
    return
  }
  // Render one hit as inert text, even for a release containing markup or
  // thousands of occurrences of a single character.
  const mark = document.createElement('mark')
  mark.textContent = text.slice(start, end)
  body.replaceChildren(text.slice(0, start), mark, text.slice(end))
  mark.scrollIntoView({ block: 'nearest' })
}
// A background check can withdraw or replace an offer while the user is
// reading it. Only an explicit version switch should change the document.
function refreshNoteControls(dialog) {
  const offered = dialog.dataset.offered === 'true'
  const source = releaseNoteSource(model, offered)
  const stale =
    offered &&
    (!source ||
      dialog.querySelector('#notesVersion').textContent !== source.title ||
      dialog.querySelector('#notesText').textContent !== source.text)
  dialog.querySelector('#notesOffer').textContent = stale
    ? 'The update offer changed. These notes are for the version shown above.'
    : ''
  const label = source?.other ?? 'View running v' + model.update.version
  const toggle = dialog.querySelector('#switchNotes')
  toggle.hidden = !label && document.activeElement !== toggle
  toggle.ariaDisabled = String(!label)
  toggle.textContent = label || 'Offer unavailable'
}
function displayNotes(dialog, offered, bookmark) {
  const source = releaseNoteSource(model, offered)
  if (!source) return
  dialog.dataset.offered = offered
  dialog.querySelector('#notesVersion').textContent = source.title
  dialog.querySelector('#notesText').textContent = source.text
  if (
    !source.other &&
    document.activeElement === dialog.querySelector('#switchNotes')
  )
    dialog.querySelector('#notesFind').focus()
  refreshNoteControls(dialog)
  const restore =
    bookmark &&
    bookmark.title === source.title &&
    bookmark.text === source.text &&
    bookmark.query === dialog.querySelector('#notesFind').value
  findNote(dialog, 0, restore ? bookmark.index : 0)
  if (restore) dialog.querySelector('#notesText').scrollTop = bookmark.scroll
}
function showNotes(offered) {
  const dialog = document.querySelector('#releaseNotes')
  if (offered && !releaseNoteSource(model, true)) return
  const input = dialog.querySelector('#notesFind')
  const toggle = dialog.querySelector('#switchNotes')
  const body = dialog.querySelector('#notesText')
  // Each opening owns its bookmark. A queued close event from the previous
  // opening can arrive after the reader has already switched versions again.
  let bookmark
  dialog.onclose = () => {
    if (!dialog.open) toggle.onclick = dialog.onclose = null
  }
  toggle.onclick = () => {
    if (toggle.ariaDisabled === 'true') return
    const current = {
      title: dialog.querySelector('#notesVersion').textContent,
      text: body.textContent,
      query: input.value,
      index: Number(body.dataset.index),
      scroll: body.scrollTop,
    }
    displayNotes(dialog, dialog.dataset.offered !== 'true', bookmark)
    bookmark = current
  }
  input.value = ''
  displayNotes(dialog, offered)
  dialog.showModal()
}
function setupNotes(dialog) {
  const input = dialog.querySelector('#notesFind')
  const toggle = dialog.querySelector('#switchNotes')
  dialog
    .querySelector('.notes-version')
    .insertAdjacentHTML('afterend', '<div id="notesOffer" role="status"></div>')
  toggle.onblur = () => {
    if (toggle.ariaDisabled === 'true') toggle.hidden = true
  }
  for (const control of dialog.querySelectorAll('[data-notes-step]'))
    control.onclick = () => findNote(dialog, Number(control.dataset.notesStep))
  input.oninput = () => findNote(dialog)
  dialog.onkeydown = (event) => {
    if (event.isComposing || event.altKey) return
    if (shortcutCombination(event) === 'F' && !shortcutOwner('F')) {
      event.preventDefault()
      input.focus()
      input.select()
    } else if (event.ctrlKey || event.metaKey) return
    else if (
      (event.target === input && event.key === 'Enter') ||
      (event.key === 'F3' && input.value.trim())
    ) {
      event.preventDefault()
      findNote(dialog, event.shiftKey ? -1 : 1)
    } else if (event.key === 'Escape' && input.value) {
      event.preventDefault()
      input.value = ''
      findNote(dialog)
      input.focus()
    }
  }
}
function updateSettings() {
  const { running, version, channel } = model.update
  const selected = labelChannel(running === 'stable' ? 'nightly' : 'stable')
  const channelButton = (id) =>
    `<button data-channel="${id}" aria-pressed="${channel === id}">${labelChannel(id)}</button>`
  return `<section class="panel release-panel">
    <div class="release-head"><img src="icon.png" width="48" height="48" alt=""><div><h2>Git Autopen <span class="channel-chip">${labelChannel(running)}</span></h2><p>Running v${escape(version)}<span id="updateChecked">${escape(checkedLabel(model.update))}</span></p><p id="updatePolicy">${updatePolicy(model.update.permissions)}</p></div>
    <div class="release-links">${button('runningNotes', 'What’s New', 'book-open', 'mini')}${button('releases', 'All releases', 'chevron-right', 'quiet mini')}</div></div>
    <div class="setting-row"><div><h3>Release channel</h3><p>Stable is recommended. Nightly offers early builds for testing.</p></div><div class="channel-picker" role="group" aria-label="Release channel">${channelButton('stable')}${channelButton('nightly')}</div></div>
    <div class="switch-pending" ${running === channel ? 'hidden' : ''}>${icon('history')}<span>${selected} selected. You’re still running ${labelChannel(running)}.</span></div>
    <div id="updateStatus" tabindex="-1" aria-label="Release status" role="group">${updateStatus()}</div>
  </section>
  <section class="panel section">${panelHead('Update preferences', 'refresh-cw', button('updateLog', 'View update activity', 'history', 'mini quiet'))}
    ${switchRow('autoCheck', 'Check automatically', 'Contact GitHub at startup and every six hours while open.')}
    ${switchRow('autoDownload', 'Download automatically', 'Only runs during automatic checks. You decide when to install. Older installers stay in Downloads until you remove them.')}
    ${switchRow('notify', 'Update notifications', 'Show a banner and a dot next to Settings when an automatic check finds an update.')}
  </section>
  <p class="settings-note">${icon('lock-keyhole')}GitHub receives requests only for release information and installers. Repository and key data stay on this device.</p>`
}

function shortcutMatches(filter, current, original) {
  if (filter === 'customized') return current !== original
  if (filter === 'unassigned') return !current
  if (filter === 'reassigned') return builtInShortcuts.has(current)
  return true
}
function shortcutReference(preferences, filter, isMac = mac) {
  const lines = []
  const add = (key, name) => lines.push(shortcutLabel(key, isMac) + '\t' + name)
  for (const { current, original, name } of shortcutCommands(preferences))
    if (shortcutMatches(filter, current, original)) add(current, name)
  if (!filter)
    for (const [key, name] of builtInShortcuts)
      if (!shortcutOwner(key, preferences.global.shortcuts)) add(key, name)
  if (!filter) lines.push('F5\tRefresh the current view')
  return lines.join('\n')
}
function filterShortcuts(filter) {
  content.querySelector('#shortcutFilter').value = filter
  content.querySelector('[data-action=copyShortcuts]').textContent = filter
    ? 'Copy shown shortcuts'
    : 'Copy shortcuts'
  for (const { action, current, original } of shortcutCommands(
    model.preferences,
  )) {
    const row = content
      .querySelector(`[data-binding="${action}"]`)
      .closest('.shortcut-row')
    row.hidden = !shortcutMatches(filter, current, original)
  }
}
function shortcutLink(owner, assigned = false) {
  const name = commandNames[owner]
  const label = assigned ? 'assigned to ' + name : 'Show command'
  return `<button type="button" class="link" data-show-binding="${owner}" aria-label="${escape(assigned ? 'Show shortcut ' + label : label + ' · ' + name)}">${escape(label)}</button>`
}

function setShortcutLookup(control, listening) {
  control.ariaPressed = String(listening)
  content.querySelector('#shortcutLookup').textContent = listening
    ? `Press ${mac ? '⌘' : 'Ctrl'} with a letter, number, comma, plus or minus to find its command. Shift is optional. Esc cancels.`
    : ''
}

function lookupShortcut(event) {
  if (event.key === 'Escape') {
    event.preventDefault()
    setShortcutLookup(event.target, false)
    return
  }
  const key =
    shortcutCombination(event) ||
    { in: '+', out: '-', reset: '0' }[windowTools.zoomKey(event, mac)]
  if (!key) return
  event.preventDefault()
  if (event.repeat) return
  const owner = shortcutOwner(key)
  if (!owner && !builtInShortcuts.has(key)) {
    content.querySelector('#shortcutLookup').textContent =
      shortcutLabel(key) +
      ' has no binding here. Try another shortcut or press Esc.'
    return
  }
  setShortcutLookup(event.target, false)
  revealSetting(owner ? `[data-binding="${owner}"]` : `[data-builtin="${key}"]`)
  announce(
    shortcutLabel(key) +
      ' · ' +
      (commandNames[owner] || builtInShortcuts.get(key)),
  )
}

// A duplicate can be corrected in place. The main process still validates
// each write against the latest preferences from both channels.
function assignShortcut(binding, key, swap) {
  const target = content.querySelector('[data-binding="' + binding + '"]')
  if (!target || model.busy) return
  target.focus({ preventScroll: true })
  const owner = key && shortcutOwner(key)
  if (!swap && owner && owner !== binding) {
    const row = target.closest('.setting-row')
    const current = model.preferences.global.shortcuts[binding]
    const effect = current
      ? commandNames[owner] + ' will use ' + shortcutLabel(current) + '.'
      : commandNames[owner] + ' will become unassigned.'
    row.querySelector('.shortcut-conflict').innerHTML =
      escape(
        shortcutLabel(key) + ' is already in use by ' + commandNames[owner],
      ) +
      '. ' +
      shortcutLink(owner) +
      `<span>${escape(effect)} <button type="button" class="link" data-swap-binding="${binding}" data-owner="${owner}" data-current="${escape(current)}" data-requested="${escape(key)}">${current ? 'Swap shortcuts' : 'Move shortcut here'}</button></span>`
    row.scrollIntoView({ block: 'nearest' })
    return
  }
  // Keep the command visible for focus restoration after a clear or reset.
  const filter = content.querySelector('#shortcutFilter')
  if (
    !shortcutMatches(
      filter.value,
      key,
      model.preferences.defaultShortcuts[binding],
    )
  )
    filter.value = ''
  return editSettings(
    'preferences',
    swap ? 'swapShortcuts' : 'shortcut',
    binding,
    swap ?? key,
  )
}
function shortcutSettings() {
  const commands = shortcutCommands(model.preferences)
  const filters = [
    ['', 'All commands'],
    ['customized', 'Customized'],
    ['unassigned', 'Unassigned'],
    ['reassigned', 'Replaces built-in'],
  ]
  const requested = content.querySelector('#shortcutFilter')?.value || ''
  const filter = commands.some(({ current, original }) =>
    shortcutMatches(requested, current, original),
  )
    ? requested
    : ''
  const choices = filters.map(([value, name]) => {
    const count = commands.filter(({ current, original }) =>
      shortcutMatches(value, current, original),
    ).length
    return `<option value="${value}" ${filter === value ? 'selected' : ''} ${count ? '' : 'disabled'}>${name} (${count})</option>`
  })
  const items = commands.map(({ action, name, current, original, changed }) => {
    const active = model.recording === action
    const label = active ? 'Press a shortcut…' : shortcutLabel(current)
    const owner = changed && shortcutOwner(original)
    const builtIn = builtInShortcuts.get(current)
    const restore = changed
      ? `<button type="button" class="button mini quiet" data-restore-binding="${action}" aria-label="Restore ${escape(shortcutLabel(original))} for ${escape(name)}" ${owner ? 'data-block disabled' : ''}>Restore ${escape(shortcutLabel(original))}</button>`
      : ''
    const clear = `<button type="button" class="icon-button" data-clear-binding="${action}" aria-label="Clear shortcut for ${escape(name)}" title="Clear shortcut" ${current ? '' : 'data-block disabled'}>${icon('x')}</button>`
    return `<div class="setting-row shortcut-row" ${shortcutMatches(filter, current, original) ? '' : 'hidden'}>
      <div><h3>${escape(name)}</h3>
      ${builtIn ? `<p>Clear this shortcut to restore ${builtIn}.</p>` : ''}
      ${owner ? `<p>Default assigned to ${escape(commandNames[owner])}. ${shortcutLink(owner)}</p>` : ''}</div>
      <div class="binding-controls">${restore}
        <button class="shortcut-edit" aria-label="Change shortcut for ${escape(name)}, ${escape(shortcutLabel(current))}" aria-describedby="recordHint" aria-pressed="${active}" data-binding="${action}"><kbd>${escape(label)}</kbd></button>
        ${clear}</div>
      <p class="shortcut-conflict issue" role="alert"></p></div>`
  })
  const hints = Array.from(builtInShortcuts, ([key, name]) => {
    const owner = shortcutOwner(key)
    return `<span tabindex="-1" data-builtin="${key}"><kbd>${shortcutLabel(key)}</kbd> ${owner ? '<s>' + name + '</s> · ' + shortcutLink(owner, true) : name}</span>`
  })
  const controls =
    `<select id="shortcutFilter" aria-label="Filter shortcuts">${choices.join('')}</select>` +
    `<div class="shortcut-actions"><button type="button" id="findShortcut" class="button mini" aria-pressed="false" aria-describedby="shortcutLookup">${glyph('search')}Find by key</button>` +
    button(
      'copyShortcuts',
      filter ? 'Copy shown shortcuts' : 'Copy shortcuts',
      null,
      'mini quiet',
    ) +
    button('resetShortcuts', 'Restore shortcuts', 'refresh-cw', 'mini quiet') +
    '</div>'
  return `<section class="panel shortcut-panel">${panelHead('Keyboard shortcuts', 'keyboard', controls)}
    <div class="shortcut-guidance">
      <p class="settings-note" id="shortcutLookup" role="status"></p>
      <p class="settings-note" id="recordHint">Use ↑ ↓ to move. Select a shortcut and press ${mac ? '⌘' : 'Ctrl'} with a letter, number or comma. Shift is optional. Backspace clears. Esc cancels.</p>
    </div>
    <div class="builtin-shortcuts" role="group" aria-label="Built-in shortcuts">${hints.join('')}<span tabindex="-1" data-builtin="F5"><kbd>F5</kbd> Refresh the current view</span></div>
    ${items.join('')}</section>`
}

const updateEvents = new Set(['check', 'download', 'later', 'install'])
function diagnosticView(
  log,
  action = '',
  outcome = '',
  thisLaunch = false,
  query = '',
) {
  const rows = log ? log.split('\n').reverse() : []
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  const updates = action === '@updates'
  // A launch always records start. If it has rolled off, all remaining
  // events are newer. Use log order even when timestamps are identical.
  const start = thisLaunch
    ? rows.findIndex((line) => line.endsWith('  start  complete'))
    : -1
  // Keep a selected action even if it rolls out of the latest 80 records.
  // Refresh must never broaden a filtered clipboard export.
  const actions = new Set(action && !updates ? [action] : [])
  const counts = { failed: 0, canceled: 0, complete: 0 }
  let latestFailure = ''
  let later = null
  const shown = rows.filter((line, index) => {
    if (start >= 0 && index > start) return false
    const [, name, result] = line.split('  ')
    actions.add(name)
    if (updates && !updateEvents.has(name)) return false
    if (terms.length) {
      const text = line.toLowerCase()
      if (!terms.every((term) => text.includes(term))) return false
    }
    if (result === 'failed') latestFailure ||= name
    if (action && !updates && action !== name) return false
    // A text filter can hide a retry. Only summarize a complete action history.
    if (action && !updates && !terms.length && result === 'failed' && !later)
      later = { complete: counts.complete, canceled: counts.canceled }
    counts[result]++
    return !outcome || outcome === result
  })
  return {
    action,
    outcome,
    thisLaunch,
    query,
    counts,
    latestFailure,
    later,
    text: shown.join('\n'),
    total: rows.length,
    count: shown.length,
    actions: [...actions].sort(),
  }
}
function currentDiagnostics() {
  return diagnosticView(
    model.diagnostics,
    content.querySelector('#diagnosticAction')?.value,
    content.querySelector('#diagnosticOutcome')?.value,
    content.querySelector('#diagnosticLaunch')?.checked,
    content.querySelector('#diagnosticQuery')?.value,
  )
}
function visibleDiagnostics() {
  return currentDiagnostics().text
}
function supportSummary({ running, version, channel }, shown = '') {
  const build = `Git Autopen ${labelChannel(running)} v${version} · Update channel ${labelChannel(channel)}`
  return shown ? build + '\n\n' + shown : build
}
function diagnosticActions({ actions, action }) {
  return htmlOptions(
    [
      ['', 'All actions'],
      ['@updates', 'Update activity'],
      ...actions.map((name) => [name, name]),
    ],
    action,
  )
}
function latestFailureLink({ latestFailure: failure, action, outcome, query }) {
  if (!failure) return ''
  const label = query.trim() ? 'Latest matching failure' : 'Latest failure'
  return `<button type="button" class="link" data-failed-action="${escape(failure)}" title="Show failed ${escape(failure)} events" ${(action && action !== '@updates') || outcome ? 'hidden' : ''}>${label} · ${escape(failure)}</button>`
}
function diagnosticOutcomes({ counts, outcome }) {
  return htmlOptions(
    [
      ['', 'All outcomes'],
      ['failed', 'Failed (' + counts.failed + ')'],
      ['canceled', 'Canceled (' + counts.canceled + ')'],
      ['complete', 'Complete (' + counts.complete + ')'],
    ],
    outcome,
  )
}
function diagnosticReport({
  action,
  outcome,
  thisLaunch,
  query,
  text,
  count,
  total,
  later,
  counts,
}) {
  const empty = total
    ? 'No matching events. Change the filters to see more.'
    : 'No events yet.'
  const filtered = action || outcome || thisLaunch || query.trim()
  const copyLabel = filtered ? 'Copy shown events' : 'Copy diagnostics'
  let context = ''
  if (later && outcome === 'failed') {
    const summary =
      later.complete || later.canceled
        ? `Since the latest failure · ${later.complete} complete · ${later.canceled} canceled`
        : 'No later events for this action.'
    const showAll =
      counts.complete || counts.canceled
        ? '<button type="button" class="link" data-action="allOutcomes">Show all outcomes</button>'
        : ''
    context = `<div class="diagnostic-context"><span>${summary}</span>${showAll}</div>`
  }
  const events = text.split('\n').map((line) => {
    if (line.endsWith('  failed'))
      return '<span class="failed">' + escape(line) + '</span>'
    if (line.endsWith('  canceled'))
      return '<span class="issue">' + escape(line) + '</span>'
    return escape(line)
  })
  return `${context}<pre class="diagnostic-log" tabindex="0" aria-label="Diagnostic events">${text ? events.join('\n') : empty}</pre>
    <div class="form-foot diagnostic-footer"><span role="status">${count} of ${total} ${total === 1 ? 'event' : 'events'}</span>
    ${filtered ? button('clearLogFilters', 'Clear filters', null, 'mini quiet') : ''}
    <button type="button" class="button mini quiet" data-action="copySupport" title="Copy version, channels and only the visible events">Copy support summary</button>
    <button type="button" class="button mini" data-action="copyLog" ${count ? '' : 'data-block disabled'}>${icon('copy')}${copyLabel}</button></div>`
}
function updateDiagnosticReport(filters = currentDiagnostics()) {
  content.querySelector('#diagnosticAction').innerHTML =
    diagnosticActions(filters)
  content.querySelector('#diagnosticOutcome').innerHTML =
    diagnosticOutcomes(filters)
  content.querySelector('#diagnosticLaunch').checked = filters.thisLaunch
  const query = content.querySelector('#diagnosticQuery')
  if (query.value !== filters.query) query.value = filters.query
  content.querySelector('.diagnostic-latest').innerHTML =
    latestFailureLink(filters)
  content.querySelector('#diagnosticReport').innerHTML =
    diagnosticReport(filters)
}
function revealDiagnostics(filters) {
  updateDiagnosticReport(filters)
  content.querySelector('#diagnosticAction').focus()
  content
    .querySelector('#diagnosticReport')
    .scrollIntoView({ block: 'nearest' })
}
async function showUpdateLog(action) {
  await settingsSection('support')
  if (!model.error && model.page === 'settings' && model.section === 'support')
    revealDiagnostics(
      diagnosticView(
        model.diagnostics,
        action || '@updates',
        action ? 'failed' : '',
        true,
      ),
    )
}
function supportSettings() {
  const filters = currentDiagnostics()
  const controls =
    `<div class="diagnostic-latest">${latestFailureLink(filters)}</div>` +
    button('refreshLog', 'Refresh', 'refresh-cw', 'mini quiet')
  return `<section class="panel">${panelHead('Help and feedback', 'book-open')}
    <div class="settings-foot"><p><strong id="supportBuild">${escape(supportSummary(model.update))}</strong><br>Open a GitHub issue in your browser. Review what you share before posting. No diagnostics are attached automatically.</p>
      <div class="actions">${button('bug', 'Report a bug', 'alert-circle', 'mini')}${button('idea', 'Suggest an improvement', 'plus', 'mini')}</div></div></section>
    <section class="panel section diagnostic-panel">${panelHead('Diagnostic log', 'history', controls)}
      <p class="settings-note">Last 80 events in UTC, newest first. Only the time, action and outcome are recorded. Paths, identities, keys, Git output and error text are excluded.</p>
      ${model.logWarning ? '<p class="settings-note issue">' + escape(model.logWarning) + '</p>' : ''}
      <div class="diagnostic-filters">
        <label class="diagnostic-search">${glyph('search')}<input type="search" id="diagnosticQuery" aria-label="Filter events" placeholder="Filter by time or text…" title="Match words from the time, action or outcome in any order" aria-controls="diagnosticReport" autocomplete="off" spellcheck="false" maxlength="128" value="${escape(filters.query)}"></label>
        <select id="diagnosticAction" aria-label="Filter by action">${diagnosticActions(filters)}</select>
        <select id="diagnosticOutcome" aria-label="Filter by outcome">${diagnosticOutcomes(filters)}</select>
        <label class="diagnostic-launch"><input type="checkbox" id="diagnosticLaunch" ${filters.thisLaunch ? 'checked' : ''}>This launch</label>
      </div>
      <div id="diagnosticReport">${diagnosticReport(filters)}</div>
    </section>`
}

// The local search and Go to share the same destinations. A result can
// only focus a control, including for imports, resets and online checks.
function settingsDestinations(
  { repo, preferences, dictionaries = [] } = model,
  isMac = mac,
) {
  const { global, overrides = {}, defaultGlobal = global } = preferences
  const entries = []
  function add(section, label, selector, hint, details = {}) {
    entries.push({
      section,
      label,
      hint,
      ...details,
      keywords:
        (details.keywords || '') +
        (details.customized
          ? ' customized customizations modified changed'
          : ''),
      kind: 'Settings',
      graphic: 'sliders',
      open: () => focusSetting(section, selector),
    })
  }
  function addGlobal(section, key, label, selector, hint, keywords = '') {
    const name = (value) => {
      if (key === 'channel') return labelChannel(value)
      if (optionNames[key]) return optionNames[key][1][value]
      return value ? 'On' : 'Off'
    }
    const customized = global[key] !== defaultGlobal[key]
    const values = [name(global[key])]
    if (customized) values.push('Default ' + name(defaultGlobal[key]))
    if (pausedSetting(key, global))
      values.push('Paused while automatic checks are off')
    if (hint) values.push(hint)
    add(section, label, selector, values.join(' · '), {
      scope: 'global',
      customized,
      keywords,
    })
  }
  addGlobal(
    'general',
    'restore',
    'Reopen last workspace',
    '[data-switch=restore]',
    'Restore the repository and history selection at startup',
  )
  add('general', 'Zoom', '#windowZoom', 'Window magnification · 80% to 150%')
  for (const [key, [label, options]] of Object.entries(optionNames)) {
    const values = Object.values(options).join(' · ')
    const keywords =
      {
        match: 'Signing identity',
        dates: 'Time zone',
        density: 'Workspace spacing',
      }[key] +
      ' · ' +
      values
    const overridden = repo && Object.hasOwn(overrides, key)
    addGlobal(
      'general',
      key,
      'Global · ' + label,
      `[data-scope="global"][data-option="${key}"]`,
      overridden ? 'This worktree uses ' + options[overrides[key]] : '',
      keywords,
    )
    if (repo) {
      const selected = options[global[key]]
      add(
        'general',
        'Project · ' + label,
        `[data-scope="project"][data-option="${key}"]`,
        overridden
          ? 'Override · ' +
              options[overrides[key]] +
              ' · Global setting is ' +
              selected
          : 'Inherited from global · ' + selected,
        {
          scope: 'project',
          keywords: keywords + ' worktree overrides',
          customized: overridden,
        },
      )
    }
  }
  add(
    'general',
    'Export preferences',
    '[data-action=exportPreferences]',
    'Back up settings and worktree overrides',
  )
  add(
    'general',
    'Import preferences',
    '[data-action=importPreferences]',
    'Load a settings backup',
  )
  add(
    'general',
    'Restore defaults',
    '[data-action=reset]',
    'Reset preferences in both channels',
  )
  const spellingTerms = 'spellchecker spell-checker spelling'
  addGlobal(
    'editor',
    'spellCheck',
    'Check spelling as you type',
    '[data-switch=spellCheck]',
    isMac
      ? 'macOS manages spelling languages'
      : 'Check commit messages locally',
    spellingTerms,
  )
  if (!isMac) {
    const { spellLanguages = [] } = global
    const names = dictionaries
      .filter((item) => spellLanguages.includes(item.code))
      .map((item) => item.name)
    const summary =
      names.length > 3 ? names.length + ' languages' : names.join(', ')
    add(
      'editor',
      'Spelling languages',
      '[data-action=chooseLanguages]',
      summary ? summary + ' · Default System language' : 'System language',
      {
        scope: 'global',
        customized: spellLanguages.length > 0,
        keywords:
          spellingTerms +
          ' dictionaries dictionary ' +
          dictionaries.map((item) => item.name).join(' '),
      },
    )
  }
  addGlobal(
    'updates',
    'channel',
    'Release channel',
    '[data-channel][aria-pressed=true]',
    'Choose which builds to check for',
    'Stable Nightly',
  )
  add(
    'updates',
    'Check for updates',
    '#updateStatus',
    'Release status, downloads and installation',
  )
  add(
    'updates',
    'What’s New',
    '[data-action=runningNotes]',
    'Release notes for the running version',
  )
  add(
    'updates',
    'View update activity',
    '[data-action=updateLog]',
    'Checks, downloads and installer actions from this session',
    { keywords: 'update history log' },
  )
  addGlobal(
    'updates',
    'autoCheck',
    'Check automatically',
    '[data-switch=autoCheck]',
    'Automatic GitHub checks at startup',
  )
  addGlobal(
    'updates',
    'autoDownload',
    'Download automatically',
    '[data-switch=autoDownload]',
    'Background installer downloads',
  )
  addGlobal(
    'updates',
    'notify',
    'Update notifications',
    '[data-switch=notify]',
    'Banner and sidebar indicator',
  )
  function shortcut(name, selector, value, detail, customized = false) {
    const key = shortcutLabel(value, isMac)
    const keys = value
      ? isMac
        ? 'Cmd+' + value + ' ' + key.replaceAll(' ', '')
        : 'Ctrl+' + value
      : ''
    add('shortcuts', 'Shortcut · ' + name, selector, key + detail, {
      key,
      customized,
      keywords: keys,
    })
  }
  for (const { action, name, current, original, changed } of shortcutCommands(
    preferences,
  )) {
    const builtIn = builtInShortcuts.get(current)
    shortcut(
      name,
      `[data-binding="${action}"]`,
      current,
      (changed ? ' · Default ' + shortcutLabel(original, isMac) : '') +
        (builtIn ? ' · Replaces ' + builtIn : ''),
      changed,
    )
  }
  for (const [key, name] of builtInShortcuts) {
    if (shortcutOwner(key, global.shortcuts)) continue
    shortcut(
      name,
      `[data-builtin="${key}"]`,
      key,
      key === 'F'
        ? ' · Built-in for History, Backups, Settings and the guide'
        : ' · Built-in',
    )
  }
  add(
    'shortcuts',
    'Shortcut · Refresh the current view',
    '[data-builtin="F5"]',
    'F5',
  )
  add(
    'shortcuts',
    'Find by key',
    '#findShortcut',
    'Press a shortcut to identify its command',
  )
  add(
    'shortcuts',
    'Copy shortcuts',
    '[data-action=copyShortcuts]',
    'Copy a keyboard reference for all or filtered commands',
  )
  add(
    'shortcuts',
    'Restore shortcuts',
    '[data-action=resetShortcuts]',
    'Reset all key bindings',
  )
  add('support', 'Report a bug', '[data-action=bug]', 'Open a GitHub issue')
  add(
    'support',
    'Suggest an improvement',
    '[data-action=idea]',
    'Share feedback on GitHub',
  )
  add(
    'support',
    'Diagnostic log',
    '#diagnosticOutcome',
    'Filter diagnostics and copy failed or canceled events',
    { keywords: 'latest failure' },
  )
  add(
    'support',
    'Filter events',
    '#diagnosticQuery',
    'Search the log by time, action or outcome',
  )
  add(
    'support',
    'This launch',
    '#diagnosticLaunch',
    'Show only events since Git Autopen last started',
    { keywords: 'current session' },
  )
  add(
    'support',
    'Copy support summary',
    '[data-action=copySupport]',
    'Running version, channels and visible log events',
    { keywords: 'troubleshooting app details' },
  )
  return entries
}
async function focusSetting(section, selector) {
  const input = content.querySelector('#settingsQuery')
  if (input) input.value = ''
  // Stepping within the open section needs no IPC or page replacement.
  // In particular, leave an expanded installer digest and log filters intact.
  if (
    model.section !== section ||
    model.error ||
    !content.querySelector('#settingsReturn')
  )
    await settingsSection(section)
  if (model.error || model.page !== 'settings' || model.section !== section)
    return
  revealSetting(selector)
}
function revealSetting(selector) {
  const target = content.querySelector(selector)
  if (target?.closest('.shortcut-row[hidden]')) filterShortcuts('')
  target?.focus({ preventScroll: true })
  const row = target?.closest('.setting-row')
  if (row) row.scrollIntoView({ block: 'nearest' })
  else target?.scrollIntoView({ block: 'center' })
}
function matchingSettings(query, entries) {
  const normalize = (text) =>
    text
      .toLowerCase()
      .replaceAll('⌘', 'cmd ')
      .replaceAll('⇧', 'shift ')
      .replace(/['’]/g, '')
      .replace(/[+\s]+/g, ' ')
      .trim()
      .replace(/\bcontrol /g, 'ctrl ')
      .replace(/\bcommand /g, 'cmd ')
  const normalized = normalize(query)
  if (!normalized) return []
  // Hints can mention both the original key and the other setting scope.
  // Treat a complete key or a scope as a request for the actual control.
  const chord = normalized.match(
    /\b(?:ctrl|cmd) (?:shift )?[a-z0-9,](?= |$)/,
  )?.[0]
  const rest = chord ? normalized.replace(chord, '').trim() : normalized
  const terms = /^(ctrl|cmd) /.test(rest) ? [rest] : rest.split(' ')
  const matches = entries.filter(
    ({ key, label, hint, section, keywords, scope }) => {
      if (chord && (!key || normalize(key) !== chord)) return false
      const text = normalize(
        [label, hint, sections[section], keywords].join(' '),
      )
      return terms.every((term) => {
        // UTC names a time zone, even when hints mention an outcome.
        if (term === 'utc') return /\butc\b/.test(text)
        if (scope && term === 'global') return scope === 'global'
        if (scope && (term === 'project' || term === 'worktree'))
          return scope === 'project'
        return text.includes(term)
      })
    },
  )
  // "Check for updates" should open that control even if a channel hint
  // contains all three words. Keep the other matches in section order.
  const exact = matches.findIndex(
    ({ label }) => normalize(label) === normalized,
  )
  if (exact > 0) matches.unshift(...matches.splice(exact, 1))
  return matches
}

// Prefer the named setting over its former position. If a reset removes a
// match, step from the gap it left instead of skipping the following match.
function settingNeighbors(destinations, { query, label, index: saved }) {
  const matches = matchingSettings(query, destinations)
  const count = matches.length
  const index = matches.findIndex((entry) => entry.label === label)
  if (!count) return { index, count, previous: -1, next: -1 }
  let pivot = index
  if (index < 0) {
    const position = destinations.findIndex((entry) => entry.label === label)
    pivot =
      position < 0
        ? Math.min(Number(saved), count)
        : matches.filter((entry) => destinations.indexOf(entry) < position)
            .length
  }
  return {
    index,
    count,
    previous: (pivot + count - 1) % count,
    next: (pivot + Number(index >= 0)) % count,
  }
}
function settingPosition({ count, index }) {
  if (index >= 0) return `${index + 1} of ${count}`
  return count + (count === 1 ? ' match left' : ' matches left')
}
function settingsTrail(back, entries) {
  if (!back) return ''
  const position = settingNeighbors(entries, back)
  const step = (direction, label, shortcut, graphic) =>
    `<button type="button" class="icon-button" data-setting-step="${direction}" aria-label="${label}" title="${label} (${shortcut})" aria-keyshortcuts="${shortcut}" aria-disabled="${position.next === position.index}">${glyph(graphic)}</button>`
  return `<button type="button" id="settingsReturn" class="link" title="Back to results (Alt+Left)" aria-keyshortcuts="Alt+ArrowLeft" data-query="${escape(back.query)}" data-label="${escape(back.label)}" data-index="${escape(back.index)}">${glyph('previous')}Back to results</button>
    <bdi>${escape(back.query)}</bdi>
    ${step('previous', 'Previous setting', 'Shift+F3', 'up')}
    <span id="settingPosition" role="status">${settingPosition(position)}</span>
    ${step('next', 'Next setting', 'F3', 'down')}`
}
function stepSetting(direction) {
  const back = content.querySelector('#settingsReturn')
  if (!back) return false
  const position = settingNeighbors(settingsDestinations(), back.dataset)
  if (position.next === position.index) return false
  openSettingResult(position[direction], back.dataset.query)
  return true
}
function settingResults(query, destinations = settingsDestinations()) {
  if (!query.trim()) return ''
  const entries = matchingSettings(query, destinations)
  const custom = query.trim().toLowerCase() === 'customized'
  const summary = entries.length
    ? entries.length +
      (entries.length === 1 ? ' match' : ' matches') +
      ' · Enter to open · Esc to clear'
    : custom
      ? 'No customized settings to show.'
      : 'No matching settings. Try “UTC” or “shortcut”.'
  const context = model.repo
    ? 'Global preferences, shortcuts and overrides for this worktree.'
    : 'Global preferences and shortcuts. Open a worktree to see its overrides.'
  return (
    `<p class="settings-note" role="status">${summary}${custom && entries.length ? '<br>' + context : ''}</p>` +
    entries
      .map(
        ({ label, hint, section }, i) =>
          `<button type="button" data-setting-index="${i}">
            <span><strong>${escape(label)}</strong><small>${escape(hint)}</small></span>
            <span>${sections[section]}${icon('chevron-right')}</span>
          </button>`,
      )
      .join('')
  )
}
function searchSettings(input) {
  const results = content.querySelector('#settingsResults')
  const searching = !!input.value.trim()
  content.querySelector('#settingsTrail').replaceChildren()
  results.hidden = !searching
  content.querySelector('#settingsBody').hidden = searching
  results.innerHTML = settingResults(input.value)
}
async function openSettingResult(
  index,
  query = content.querySelector('#settingsQuery').value,
) {
  const entry = matchingSettings(query, settingsDestinations())[index]
  if (!entry) return
  await entry.open()
  const trail = content.querySelector('#settingsTrail')
  if (!trail || model.error || model.section !== entry.section) return
  trail.innerHTML = settingsTrail(
    { query, label: entry.label, index },
    settingsDestinations(),
  )
}
function returnToSettingsResults() {
  const back = content.querySelector('#settingsReturn')
  if (!back) return false
  const { query, label, index } = back.dataset
  const input = content.querySelector('#settingsQuery')
  input.value = query
  searchSettings(input)
  // Customized results can disappear or move as the user makes changes.
  const rows = [...content.querySelectorAll('[data-setting-index]')]
  const match = rows.find(
    (row) => row.querySelector('strong').textContent === label,
  )
  const next = match || rows[Math.min(Number(index), rows.length - 1)] || input
  next.focus()
  return true
}
// An external preference change can add or remove a Customized
// result on any tab. Keep the focused destination, even if its index moves.
function refreshSettingsPolicy(previous) {
  const { channel, permissions } = model.update
  if (
    previous?.channel === channel &&
    Object.entries(permissions).every(
      ([key, value]) => previous.permissions[key] === value,
    )
  )
    return
  const count = content.querySelector('.settings-customized span')
  if (!count) return
  for (const key of dependsOnChecks) {
    const badge = document.getElementById(key + 'State')
    const label = pausedSetting(key, permissions) ? 'Paused' : ''
    if (badge && badge.textContent !== label) badge.textContent = label
  }
  const build = content.querySelector('#supportBuild')
  if (build && previous?.channel !== channel)
    build.textContent = supportSummary(model.update)
  const entries = settingsDestinations()
  count.textContent = entries.filter((entry) => entry.customized).length
  const back = content.querySelector('#settingsReturn')
  if (back) {
    const position = settingNeighbors(entries, back.dataset)
    const indicator = content.querySelector('#settingPosition')
    const label = settingPosition(position)
    if (indicator.textContent !== label) indicator.textContent = label
    for (const button of content.querySelectorAll('[data-setting-step]'))
      button.ariaDisabled = String(position.next === position.index)
  }
  const input = content.querySelector('#settingsQuery')
  if (!input.value.trim()) return
  const results = content.querySelector('#settingsResults')
  // Labels are unique and their order is fixed. Insert new matches around
  // the existing buttons so a selection in an unchanged result survives.
  const next = document.createElement('div')
  next.innerHTML = settingResults(input.value, entries)
  const label = (row) => row.querySelector('strong')?.textContent
  const current = new Map([...results.children].map((row) => [label(row), row]))
  let before = null
  for (const row of [...next.children].reverse()) {
    const key = label(row)
    const old = current.get(key)
    if (old) {
      current.delete(key)
      if (old.dataset.settingIndex !== row.dataset.settingIndex)
        old.dataset.settingIndex = row.dataset.settingIndex
      if (old.innerHTML !== row.innerHTML) old.innerHTML = row.innerHTML
    } else results.insertBefore(row, before)
    before = old || row
  }
  for (const stale of current.values()) {
    if (stale === document.activeElement) input.focus({ preventScroll: true })
    stale.remove()
  }
}
function settingsKey(event) {
  if (
    model.page !== 'settings' ||
    event.defaultPrevented ||
    model.busy ||
    model.recording ||
    event.isComposing
  )
    return
  const input = content.querySelector('#settingsQuery')
  if (!input || document.querySelector('dialog[open]')) return
  if (event.altKey) {
    if (
      event.key === 'ArrowLeft' &&
      !event.repeat &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      !event.target.closest(
        'input:not([type=checkbox]),textarea,[contenteditable]',
      ) &&
      returnToSettingsResults()
    )
      event.preventDefault()
    return
  }
  if (event.target.id === 'findShortcut' && event.target.ariaPressed === 'true')
    return lookupShortcut(event)
  if (event.ctrlKey || event.metaKey) {
    if (
      !event.repeat &&
      shortcutCombination(event) === 'F' &&
      !shortcutOwner('F')
    ) {
      event.preventDefault()
      input.focus()
      input.select()
    }
    return
  }
  if (
    event.key === 'F3' &&
    !event.repeat &&
    stepSetting(event.shiftKey ? 'previous' : 'next')
  ) {
    event.preventDefault()
    return
  }
  if (
    event.target.id === 'diagnosticQuery' &&
    event.key === 'Escape' &&
    event.target.value
  ) {
    event.preventDefault()
    event.target.value = ''
    updateDiagnosticReport()
    return
  }
  if (
    event.target.dataset?.binding &&
    !event.shiftKey &&
    ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)
  ) {
    const buttons = [
      ...content.querySelectorAll('.shortcut-row:not([hidden]) [data-binding]'),
    ]
    const index = buttons.indexOf(event.target)
    event.preventDefault()
    const next = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: buttons.length - 1,
    }[event.key]
    buttons[next]?.focus()
    return
  }
  const item = event.target.dataset?.settingIndex
  if (!input.value.trim() || (event.target !== input && item === undefined))
    return
  if (event.key === 'Escape') {
    event.preventDefault()
    input.value = ''
    searchSettings(input)
    input.focus()
  } else if (event.key === 'Enter' && event.target === input) {
    event.preventDefault()
    content.querySelector('[data-setting-index]')?.click()
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const buttons = content.querySelectorAll('[data-setting-index]')
    const index = item === undefined ? -1 : Number(item)
    const next =
      event.key === 'ArrowDown'
        ? index + 1
        : index < 0
          ? buttons.length - 1
          : index - 1
    ;(buttons[next] || input).focus()
  }
}
function settingsClick(event) {
  if (model.page !== 'settings' || model.busy) return
  const item = event.target.closest('button')
  if (!item || item.disabled || item.getAttribute('aria-disabled') === 'true')
    return
  const { settingIndex, clearBinding, restoreBinding, showBinding, action } =
    item.dataset
  if (action === 'retryDictionaries') {
    content
      .querySelector('[data-action=chooseLanguages]')
      .focus({ preventScroll: true })
    run('Retrying dictionaries…', async () =>
      readSettings(await api.retryDictionaries()),
    )
  } else if (action === 'chooseLanguages') {
    item.focus()
    chooseLanguages()
  } else if (action === 'systemLanguage') {
    content
      .querySelector('[data-action=chooseLanguages]')
      .focus({ preventScroll: true })
    editSettings('preferences', 'global', 'spellLanguages', [])
  } else if (item.id === 'findShortcut') {
    item.focus()
    setShortcutLookup(item, item.ariaPressed !== 'true')
  } else if (item.dataset.restoreOption) {
    const { scope, restoreOption: key } = item.dataset
    item
      .closest('.setting-row')
      .querySelector('select')
      .focus({ preventScroll: true })
    editSettings(
      'preferences',
      scope,
      key,
      scope === 'project' ? null : model.preferences.defaultGlobal[key],
    )
  } else if (settingIndex !== undefined) {
    openSettingResult(Number(settingIndex))
  } else if (item.id === 'settingsReturn') {
    returnToSettingsResults()
  } else if (item.dataset.settingStep) {
    stepSetting(item.dataset.settingStep)
  } else if (showBinding) revealSetting(`[data-binding="${showBinding}"]`)
  else if (action === 'showCustomized') {
    const input = content.querySelector('#settingsQuery')
    input.value = 'customized'
    searchSettings(input)
    input.focus()
    input.select()
  } else if (item.dataset.swapBinding) {
    const { swapBinding, owner, current, requested } = item.dataset
    assignShortcut(swapBinding, requested, { owner, current, requested })
  } else if (clearBinding) assignShortcut(clearBinding, '')
  else if (restoreBinding)
    assignShortcut(
      restoreBinding,
      model.preferences.defaultShortcuts[restoreBinding],
    )
  else if (action === 'copyDigest') copyDigest()
  else if (action === 'copyShortcuts')
    copyWorkspaceText(
      shortcutReference(
        model.preferences,
        content.querySelector('#shortcutFilter').value,
      ),
      'Shortcuts',
    )
  else if (action === 'copySupport')
    copyWorkspaceText(
      supportSummary(model.update, visibleDiagnostics()),
      'Support summary',
    )
  else if (action === 'updateLog' || item.dataset.updateFailure)
    showUpdateLog(item.dataset.updateFailure)
  else if (item.dataset.failedAction)
    revealDiagnostics(
      diagnosticView(
        model.diagnostics,
        item.dataset.failedAction,
        'failed',
        content.querySelector('#diagnosticLaunch').checked,
        content.querySelector('#diagnosticQuery').value,
      ),
    )
  else if (action === 'allOutcomes') {
    const outcome = content.querySelector('#diagnosticOutcome')
    outcome.value = ''
    updateDiagnosticReport()
    outcome.focus()
  } else if (action === 'clearLogFilters') {
    updateDiagnosticReport(diagnosticView(model.diagnostics))
    content.querySelector('#diagnosticAction').focus()
  }
}
function settingsView() {
  if (!model.preferences) return title('Settings', 'Loading preferences…')
  const tabs = Object.entries(sections)
    .map(
      ([id, label]) =>
        `<button data-section="${id}" ${id === model.section ? 'aria-current="page"' : ''}>${label}</button>`,
    )
    .join('')
  const renderSection = {
    general: generalSettings,
    editor: editorSettings,
    updates: updateSettings,
    shortcuts: shortcutSettings,
    support: supportSettings,
  }

  const previous = content.querySelector('#settingsQuery')
  const query = previous?.dataset.tab === model.section ? previous.value : ''
  const back =
    previous?.dataset.tab === model.section && !query
      ? content.querySelector('#settingsReturn')?.dataset
      : null
  const hint = shortcutOwner('F') ? '' : `<kbd>${shortcutLabel('F')}</kbd>`
  const entries = settingsDestinations()
  const count = entries.filter((entry) => entry.customized).length
  const customized = `<button type="button" class="settings-customized" data-action="showCustomized" title="Review changed preferences, shortcuts and project overrides">Customized <span>${count}</span></button>`
  return `<div class="settings-heading">
    ${title('Settings', 'Manage Git Autopen on this device.')}
    <label class="settings-search">${glyph('search')}
      <input id="settingsQuery" data-tab="${model.section}" type="search" placeholder="Find a setting…" aria-label="Find a setting" aria-controls="settingsResults" spellcheck="false" autocomplete="off" maxlength="128" value="${escape(query)}">${hint}
    </label>
  </div>
  <section id="settingsResults" aria-label="Matching settings" class="panel" ${query.trim() ? '' : 'hidden'}>${settingResults(query, entries)}</section>
  <nav id="settingsTrail" aria-label="Search matches">${settingsTrail(back, entries)}</nav>
  <div id="settingsBody" ${query.trim() ? 'hidden' : ''}>
    <nav class="settings-nav" aria-label="Settings sections">${tabs}${customized}</nav>
    ${renderSection[model.section]()}
  </div>`
}

if (typeof module !== 'undefined') {
  module.exports = {
    settingsDestinations,
    matchingSettings,
    settingNeighbors,
    shortcutCombination,
    shortcutReference,
    diagnosticView,
    releaseNoteMatch,
    releaseNoteSource,
    supportSummary,
    installerSize,
    updateFailureAction,
    updateCommandResult,
    updatePolicy,
  }
} else {
  const root = document.getElementById('content')
  setupNotes(document.getElementById('releaseNotes'))
  root.addEventListener('click', settingsClick)
  root.addEventListener('input', (event) => {
    if (event.target.id === 'settingsQuery') searchSettings(event.target)
    if (event.target.id === 'diagnosticQuery') updateDiagnosticReport()
  })
  root.addEventListener('change', (event) => {
    if (event.target.matches('.diagnostic-filters select, #diagnosticLaunch'))
      updateDiagnosticReport()
    if (event.target.id === 'shortcutFilter')
      filterShortcuts(event.target.value)
  })
  root.addEventListener('focusout', (event) => {
    if (model.page !== 'settings' || model.section !== 'shortcuts') return
    if (event.target.id === 'findShortcut')
      setShortcutLookup(event.target, false)
    const row = event.target.closest('.shortcut-row')
    if (row && !row.contains(event.relatedTarget))
      row.querySelector('.shortcut-conflict').replaceChildren()
  })
  document.addEventListener('keydown', settingsKey)
}
