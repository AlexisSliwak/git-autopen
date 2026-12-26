'use strict'

const sections = {
  general: 'General',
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
function shortcutOwner(key) {
  return Object.keys(commandNames).find(
    (name) => model.preferences?.global.shortcuts[name] === key,
  )
}

function settingRow(label, hint, control) {
  return `<div class="setting-row"><div><h3>${escape(label)}</h3>${hint ? '<p>' + escape(hint) + '</p>' : ''}</div>${control}</div>`
}
function switchRow(key, label, hint) {
  const on = model.preferences.global[key]
  return settingRow(
    label,
    hint,
    `<button type="button" class="switch" role="switch" aria-checked="${on}" aria-label="${escape(label)}" data-switch="${key}"><span></span></button>`,
  )
}
function selectRow(key, hint, local = false) {
  const { global, overrides } = model.preferences
  const [label, options] = optionNames[key]
  const value = local ? overrides[key] : global[key]
  if (!local && Object.hasOwn(overrides, key))
    hint += ' This worktree uses ' + options[overrides[key]] + '.'
  const inherit = local
    ? `<option value="">Use global · ${options[global[key]]}</option>`
    : ''
  return settingRow(
    label,
    hint,
    `<select aria-label="${local ? 'Project' : 'Global'} ${label.toLowerCase()}" data-option="${key}" data-scope="${local ? 'project' : 'global'}">${inherit}${Object.entries(
      options,
    )
      .map(
        ([id, name]) =>
          `<option value="${id}" ${value === id ? 'selected' : ''}>${name}</option>`,
      )
      .join('')}</select>`,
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
      ${selectRow('dates', 'Time zone for commits and backups.')}
      ${selectRow('match', 'Used for new signing profiles only.')}
    </section>
    <section class="panel project-options">${panelHead('Project overrides', 'folder-git-2')}${project}</section>
  </div><section class="panel section">${panelHead('Manage preferences', 'sliders')}
    <div class="settings-foot"><p>Both channels use these preferences. Exports include shortcuts and worktree overrides. Signing profiles are separate.</p>
    <div class="actions">${button('exportPreferences', 'Export', 'download', 'mini')}${button('importPreferences', 'Import…', null, 'mini')}${button('reset', 'Restore defaults', null, 'quiet mini')}</div></div>
  </section>`
}

function updatePolicy({ autoCheck, autoDownload }) {
  if (!autoCheck)
    return autoDownload
      ? 'Manual checks · automatic downloads paused'
      : 'Manual checks only'
  return autoDownload
    ? 'Automatic checks and downloads'
    : 'Automatic checks · manual downloads'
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

function updateStatus(update = model.update) {
  const {
    phase,
    checked,
    available,
    error,
    percent,
    channel,
    previous,
    later,
  } = update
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
      detail = `<progress value="${percent}" max="100" aria-label="Download progress"></progress>`
  } else if (phase === 'current') {
    message = 'You’re up to date on ' + name + '.'
    detail = `<p>Checked ${escape(new Date(checked).toLocaleString())}</p>`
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
      detail = `<p>${escape(available.name)}</p>
      <p>${later ? 'Saved for later. ' : ''}Finish your work, follow the system installer prompts, then open the installed app.</p>
      <details><summary>Verified SHA-256</summary><code>${escape(available.sha256)}</code>${button('copyDigest', 'Copy SHA-256', 'copy', 'mini quiet')}</details>`
      actions =
        button('install', 'Open installer', 'check', 'primary mini') +
        (later ? '' : button('later', 'Later', null, 'mini')) +
        button('reveal', 'Show in folder', 'folder-open', 'mini') +
        check
    } else {
      detail = `<p>${escape(available.name)} · ${(available.size / 1048576).toFixed(1)} MB</p>`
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
  return `<div class="setting-row release-state"><div role="status"><h3>${escape(message)}</h3>${detail}${error ? '<p class="issue" role="alert">' + escape(error) + '</p>' : ''}</div><div class="actions">${actions}</div></div>`
}

let beforeCheck
function refreshStatus(status, previous) {
  const update = model.update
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
function showNotes(offered) {
  const { version, running, available, channel } = model.update
  const dialog = document.querySelector('#releaseNotes')
  if (offered && !available) return
  dialog.querySelector('h3').textContent =
    'Git Autopen ' +
    labelChannel(offered ? channel : running) +
    ' · v' +
    (offered ? available.version : version)
  dialog.querySelector('p').textContent = offered
    ? available.notes
    : model.runningNotes
  dialog.showModal()
}
function updateSettings() {
  const { running, version, channel } = model.update
  const selected = labelChannel(running === 'stable' ? 'nightly' : 'stable')
  const channelButton = (id) =>
    `<button data-channel="${id}" aria-pressed="${channel === id}">${labelChannel(id)}</button>`
  return `<section class="panel release-panel">
    <div class="release-head"><img src="icon.png" width="48" height="48" alt=""><div><h2>Git Autopen <span class="channel-chip">${labelChannel(running)}</span></h2><p>Running v${escape(version)}</p><p id="updatePolicy">${updatePolicy(model.update.permissions)}</p></div>
    <div class="release-links">${button('runningNotes', 'What’s New', 'book-open', 'mini')}${button('releases', 'All releases', 'chevron-right', 'quiet mini')}</div></div>
    <div class="setting-row"><div><h3>Release channel</h3><p>Stable is recommended. Nightly offers early builds for testing.</p></div><div class="channel-picker" role="group" aria-label="Release channel">${channelButton('stable')}${channelButton('nightly')}</div></div>
    <div class="switch-pending" ${running === channel ? 'hidden' : ''}>${icon('history')}<span>${selected} selected. You’re still running ${labelChannel(running)}.</span></div>
    <div id="updateStatus" tabindex="-1" aria-label="Release status" role="group">${updateStatus()}</div>
  </section>
  <section class="panel section">${panelHead('Update preferences', 'refresh-cw')}
    ${switchRow('autoCheck', 'Check automatically', 'Contact GitHub at startup and every six hours while open.')}
    ${switchRow('autoDownload', 'Download automatically', 'Only runs during automatic checks. You decide when to install. Older installers stay in Downloads until you remove them.')}
    ${switchRow('notify', 'Update notifications', 'Show a banner and a dot next to Settings when an automatic check finds an update.')}
  </section>
  <p class="settings-note">${icon('lock-keyhole')}GitHub receives requests only for release information and installers. Repository and key data stay on this device.</p>`
}

// A duplicate can be corrected in place. The main process still validates
// each write against the latest preferences from both channels.
function assignShortcut(binding, key) {
  const target = content.querySelector('[data-binding="' + binding + '"]')
  if (!target || model.busy) return
  target.focus({ preventScroll: true })
  const owner = key && shortcutOwner(key)
  if (owner && owner !== binding) {
    const row = target.closest('.setting-row')
    row.querySelector('.shortcut-conflict').textContent =
      shortcutLabel(key) +
      ' is already in use by ' +
      commandNames[owner] +
      '. Try another shortcut or press Escape.'
    row.scrollIntoView({ block: 'nearest' })
    return
  }
  return editSettings('preferences', 'shortcut', binding, key)
}
function shortcutSettings() {
  const { global, defaultShortcuts } = model.preferences
  const items = Object.entries(commandNames).map(([action, name]) => {
    const current = global.shortcuts[action]
    const original = defaultShortcuts[action]
    const active = model.recording === action
    const label = active ? 'Press a shortcut…' : shortcutLabel(current)
    const changed = current !== original
    const owner = changed && shortcutOwner(original)
    const restore = changed
      ? `<button type="button" class="button mini quiet" data-restore-binding="${action}" aria-label="Restore ${escape(shortcutLabel(original))} for ${escape(name)}" ${owner ? 'data-block disabled' : ''}>Restore ${escape(shortcutLabel(original))}</button>`
      : ''
    const clear = `<button type="button" class="icon-button" data-clear-binding="${action}" aria-label="Clear shortcut for ${escape(name)}" title="Clear shortcut" ${current ? '' : 'data-block disabled'}>${icon('x')}</button>`
    return `<div class="setting-row shortcut-row">
      <div><h3>${escape(name)}</h3>
      ${owner ? `<p>Default assigned to ${escape(commandNames[owner])}. Clear it there first.</p>` : ''}
      <p class="shortcut-conflict issue" role="alert"></p></div>
      <div class="binding-controls">${restore}
        <button class="shortcut-edit" aria-label="Change shortcut for ${escape(name)}, ${escape(shortcutLabel(current))}" aria-pressed="${active}" data-binding="${action}"><kbd>${escape(label)}</kbd></button>
        ${clear}</div></div>`
  })
  const hints = [
    ['P', 'Go to'],
    ['K', 'Actions'],
    ['F', 'Find in History, Backups, Settings or the guide'],
  ].map(([key, name]) => {
    const owner = shortcutOwner(key)
    return owner
      ? `${shortcutLabel(key)} is assigned to ${commandNames[owner]}. Clear it to restore ${name}.`
      : `${shortcutLabel(key)} opens ${name}.`
  })
  return `<section class="panel">${panelHead('Keyboard shortcuts', 'keyboard', button('resetShortcuts', 'Restore shortcuts', 'refresh-cw', 'mini quiet'))}<p class="settings-note" id="recordHint">Select a shortcut, then press ${mac ? '⌘' : 'Ctrl'} with a letter, number or comma. Add Shift if you like. Backspace removes the shortcut. Escape cancels.</p><p class="settings-note">${hints.join(' ')}</p>${items.join('')}</section>`
}

function diagnosticView(log, action = '', outcome = '') {
  const rows = log ? log.split('\n').reverse() : []
  // Keep a selected action even if it rolls out of the latest 80 records.
  // Refresh must never broaden a filtered clipboard export.
  const actions = new Set(action ? [action] : [])
  const shown = rows.filter((line) => {
    const [, name, result] = line.split('  ')
    actions.add(name)
    return (!action || action === name) && (!outcome || outcome === result)
  })
  return {
    action,
    outcome,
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
  )
}
function visibleDiagnostics() {
  return currentDiagnostics().text
}
function diagnosticReport({ action, outcome, text, count, total }) {
  const empty = total
    ? 'No matching events. Change the filters to see more.'
    : 'No events yet.'
  const filtered = action || outcome
  const copyLabel = filtered ? 'Copy shown events' : 'Copy diagnostics'
  return `<pre class="diagnostic-log" tabindex="0" aria-label="Diagnostic events">${escape(text || empty)}</pre>
    <div class="form-foot diagnostic-footer"><span role="status">${count} of ${total} ${total === 1 ? 'event' : 'events'}</span>
    ${filtered ? button('clearLogFilters', 'Clear filters', null, 'mini quiet') : ''}
    <button type="button" class="button mini" data-action="copyLog" ${count ? '' : 'data-block disabled'}>${icon('copy')}${copyLabel}</button></div>`
}
function updateDiagnosticReport() {
  content.querySelector('#diagnosticReport').innerHTML =
    diagnosticReport(currentDiagnostics())
}
function supportSettings() {
  const filters = currentDiagnostics()
  const { actions } = filters
  return `<section class="panel">${panelHead('Help and feedback', 'book-open')}
    <div class="settings-foot"><p>Open a GitHub issue in your browser. Review what you share before posting. No diagnostics are attached automatically.</p>
      <div class="actions">${button('bug', 'Report a bug', 'alert-circle', 'mini')}${button('idea', 'Suggest an improvement', 'plus', 'mini')}</div></div></section>
    <section class="panel section">${panelHead('Diagnostic log', 'history', button('refreshLog', 'Refresh', 'refresh-cw', 'mini quiet'))}
      <p class="settings-note">Last 80 events in UTC, newest first. Only the time, action and outcome are recorded. Paths, identities, keys, Git output and error text are excluded.</p>
      ${model.logWarning ? '<p class="settings-note issue">' + escape(model.logWarning) + '</p>' : ''}
      <div class="diagnostic-filters">
        <select id="diagnosticAction" aria-label="Filter by action">${htmlOptions([['', 'All actions'], ...actions.map((name) => [name, name])], filters.action)}</select>
        <select id="diagnosticOutcome" aria-label="Filter by outcome">${htmlOptions(
          [
            ['', 'All outcomes'],
            ['failed', 'Failed'],
            ['canceled', 'Canceled'],
            ['complete', 'Complete'],
          ],
          filters.outcome,
        )}</select>
      </div>
      <div id="diagnosticReport">${diagnosticReport(filters)}</div>
    </section>`
}

// The local search and Go to share the same destinations. A result can
// only focus a control, including for imports, resets and online checks.
function settingsDestinations({ repo, preferences } = model, isMac = mac) {
  const entries = []
  function add(section, label, selector, hint) {
    entries.push({
      section,
      label,
      hint,
      kind: 'Settings',
      graphic: 'sliders',
      open: () => focusSetting(section, selector),
    })
  }
  add(
    'general',
    'Reopen last workspace',
    '[data-switch=restore]',
    'Restore the repository and history selection at startup',
  )
  for (const [key, [label, options]] of Object.entries(optionNames)) {
    const values = Object.values(options).join(' · ')
    const hint =
      {
        match: 'Signing identity',
        dates: 'Time zone',
        density: 'Workspace spacing',
      }[key] +
      ' · ' +
      values
    for (const scope of repo ? ['global', 'project'] : ['global']) {
      const prefix = scope === 'global' ? 'Global' : 'Project'
      add(
        'general',
        prefix + ' · ' + label,
        `[data-scope="${scope}"][data-option="${key}"]`,
        hint,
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
  add(
    'updates',
    'Release channel',
    '[data-channel][aria-pressed=true]',
    'Stable or Nightly builds',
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
    'Check automatically',
    '[data-switch=autoCheck]',
    'Automatic GitHub checks at startup',
  )
  add(
    'updates',
    'Download automatically',
    '[data-switch=autoDownload]',
    'Background installer downloads',
  )
  add(
    'updates',
    'Update notifications',
    '[data-switch=notify]',
    'Banner and sidebar indicator',
  )
  for (const [action, name] of Object.entries(commandNames))
    add(
      'shortcuts',
      'Shortcut · ' + name,
      `[data-binding="${action}"]`,
      shortcutLabel(preferences.global.shortcuts[action], isMac),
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
  )
  return entries
}
async function focusSetting(section, selector) {
  const input = content.querySelector('#settingsQuery')
  if (input) input.value = ''
  await settingsSection(section)
  if (model.error || model.page !== 'settings' || model.section !== section)
    return
  const target = content.querySelector(selector)
  target?.focus({ preventScroll: true })
  target?.scrollIntoView({ block: 'center' })
}
function matchingSettings(query, entries) {
  const normalize = (text) =>
    text
      .toLowerCase()
      .replaceAll('⌘', 'cmd ')
      .replaceAll('⇧', 'shift ')
      .replace(/[+\s]+/g, ' ')
      .trim()
  const normalized = normalize(query)
  if (!normalized) return []
  if (/^(ctrl|cmd) (shift )?[a-z0-9,]$/.test(normalized))
    return entries.filter(
      ({ section, hint }) =>
        section === 'shortcuts' && normalize(hint) === normalized,
    )
  const terms = /^(ctrl|cmd) /.test(normalized)
    ? [normalized]
    : normalized.split(' ')
  return entries.filter(({ label, hint, section }) => {
    const text = normalize([label, hint, sections[section]].join(' '))
    return terms.every((term) => text.includes(term))
  })
}

function settingResults(query) {
  if (!query.trim()) return ''
  const entries = matchingSettings(query, settingsDestinations())
  const summary = entries.length
    ? entries.length +
      (entries.length === 1 ? ' match' : ' matches') +
      ' · Enter to open · Esc to clear'
    : 'No matching settings. Try “UTC” or “shortcut”.'
  return (
    `<p class="settings-note" role="status">${summary}</p>` +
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
  results.hidden = !searching
  content.querySelector('#settingsBody').hidden = searching
  results.innerHTML = settingResults(input.value)
}
function settingsKey(event) {
  if (
    model.page !== 'settings' ||
    model.busy ||
    model.recording ||
    event.isComposing ||
    event.altKey
  )
    return
  const input = content.querySelector('#settingsQuery')
  if (!input || document.querySelector('dialog[open]')) return
  if (event.ctrlKey || event.metaKey) {
    if (
      !event.repeat &&
      (mac
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'f' &&
      !shortcutOwner('F')
    ) {
      event.preventDefault()
      input.focus()
      input.select()
    }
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
  const { settingIndex, clearBinding, restoreBinding, action } = item.dataset
  if (settingIndex !== undefined) {
    const query = content.querySelector('#settingsQuery').value
    matchingSettings(query, settingsDestinations())[
      Number(settingIndex)
    ]?.open()
  } else if (clearBinding) assignShortcut(clearBinding, '')
  else if (restoreBinding)
    assignShortcut(
      restoreBinding,
      model.preferences.defaultShortcuts[restoreBinding],
    )
  else if (action === 'copyDigest') copyDigest()
  else if (action === 'clearLogFilters') {
    for (const control of content.querySelectorAll(
      '.diagnostic-filters select',
    ))
      control.value = ''
    updateDiagnosticReport()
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
    updates: updateSettings,
    shortcuts: shortcutSettings,
    support: supportSettings,
  }

  const previous = content.querySelector('#settingsQuery')
  const query = previous?.dataset.tab === model.section ? previous.value : ''
  const hint = shortcutOwner('F') ? '' : `<kbd>${shortcutLabel('F')}</kbd>`
  return `<div class="settings-heading">
    ${title('Settings', 'Manage Git Autopen on this device.')}
    <label class="settings-search">${glyph('search')}
      <input id="settingsQuery" data-tab="${model.section}" type="search" placeholder="Find a setting…" aria-label="Find a setting" aria-controls="settingsResults" spellcheck="false" autocomplete="off" maxlength="128" value="${escape(query)}">${hint}
    </label>
  </div>
  <section id="settingsResults" aria-label="Matching settings" class="panel" ${query.trim() ? '' : 'hidden'}>${settingResults(query)}</section>
  <div id="settingsBody" ${query.trim() ? 'hidden' : ''}>
    <nav class="settings-nav" aria-label="Settings sections">${tabs}</nav>
    ${renderSection[model.section]()}
  </div>`
}

if (typeof module !== 'undefined') {
  module.exports = {
    settingsDestinations,
    matchingSettings,
    diagnosticView,
    updatePolicy,
  }
} else {
  const root = document.getElementById('content')
  root.addEventListener('click', settingsClick)
  root.addEventListener('input', (event) => {
    if (event.target.id === 'settingsQuery') searchSettings(event.target)
  })
  root.addEventListener('change', (event) => {
    if (event.target.closest('.diagnostic-filters')) updateDiagnosticReport()
  })
  document.addEventListener('keydown', settingsKey)
}
