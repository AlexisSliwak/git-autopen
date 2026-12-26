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
const shortcutLabel = (value) =>
  value
    ? (mac ? '⌘ ' : 'Ctrl ') + value.replace('Shift+', mac ? '⇧ ' : 'Shift ')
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
  const project = model.repo
    ? `<div class="project-name">${escape(model.repo.name)}</div>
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
      <details><summary>Verified SHA-256</summary><code>${escape(available.sha256)}</code></details>`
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
      for (const button of status.querySelectorAll('.actions button'))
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
    for (const button of status.querySelectorAll('.actions button'))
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
    <div class="release-head"><img src="icon.png" width="48" height="48" alt=""><div><h2>Git Autopen <span class="channel-chip">${labelChannel(running)}</span></h2><p>Running v${escape(version)}</p></div>
    <div class="release-links">${button('runningNotes', 'What’s New', 'book-open', 'mini')}${button('releases', 'All releases', 'chevron-right', 'quiet mini')}</div></div>
    <div class="setting-row"><div><h3>Release channel</h3><p>Stable is recommended. Nightly offers early builds for testing.</p></div><div class="channel-picker" role="group" aria-label="Release channel">${channelButton('stable')}${channelButton('nightly')}</div></div>
    <div class="switch-pending" ${running === channel ? 'hidden' : ''}>${icon('history')}<span>${selected} selected. You’re still running ${labelChannel(running)}.</span></div>
    <div id="updateStatus" tabindex="-1" aria-label="Release status" role="group">${updateStatus()}</div>
  </section>
  <section class="panel section">${panelHead('Update preferences', 'refresh-cw')}
    ${switchRow('autoCheck', 'Check automatically', 'Contact GitHub at startup and every six hours while open.')}
    ${switchRow('autoDownload', 'Download automatically', 'Requires automatic checks. You decide when to install. Older installers stay in Downloads until you remove them.')}
    ${switchRow('notify', 'Update notifications', 'Show a banner and a dot next to Settings when an automatic check finds an update.')}
  </section>
  <p class="settings-note">${icon('lock-keyhole')}GitHub receives requests only for release information and installers. Repository and key data stay on this device.</p>`
}
function shortcutSettings() {
  const items = Object.entries(commandNames).map(([action, name]) => {
    const active = model.recording === action
    const label = active
      ? 'Press a shortcut…'
      : shortcutLabel(model.preferences.global.shortcuts[action])
    return settingRow(
      name,
      '',
      `<button class="shortcut-edit" aria-label="Change shortcut for ${escape(name)}" aria-pressed="${active}" data-binding="${action}"><kbd>${escape(label)}</kbd></button>`,
    )
  })
  const hints = [
    ['P', 'Go to'],
    ['F', 'Find in History'],
  ].map(([key, name]) => {
    const owner = shortcutOwner(key)
    return owner
      ? `${shortcutLabel(key)} is assigned to ${commandNames[owner]}. Clear it to restore ${name}.`
      : `${shortcutLabel(key)} opens ${name}.`
  })
  return `<section class="panel">${panelHead('Keyboard shortcuts', 'keyboard', button('resetShortcuts', 'Restore shortcuts', 'refresh-cw', 'mini quiet'))}<p class="settings-note" id="recordHint">Select a shortcut, then press ${mac ? '⌘' : 'Ctrl'} with a letter, number or comma. Add Shift if you like. Backspace removes the shortcut. Escape cancels.</p><p class="settings-note">${hints.join(' ')}</p>${items.join('')}</section>`
}
function supportSettings() {
  return `<section class="panel">${panelHead('Help and feedback', 'book-open')}
    <div class="settings-foot"><p>Open a GitHub issue in your browser. Review what you share before posting. No diagnostics are attached automatically.</p>
      <div class="actions">${button('bug', 'Report a bug', 'alert-circle', 'mini')}${button('idea', 'Suggest an improvement', 'plus', 'mini')}</div></div></section>
    <section class="panel section">${panelHead('Diagnostic log', 'history', button('refreshLog', 'Refresh', 'refresh-cw', 'mini quiet'))}
      <p class="settings-note">Last 80 events in UTC. Only the time, action and outcome are recorded. Paths, identities, keys, Git output and error text are excluded.</p>
      ${model.logWarning ? '<p class="settings-note issue">' + escape(model.logWarning) + '</p>' : ''}
      <pre class="diagnostic-log" tabindex="0" aria-label="Diagnostic events">${escape(model.diagnostics || 'No events yet.')}</pre>
      <div class="form-foot">${button('copyLog', 'Copy diagnostics', 'copy', 'mini')}</div>
    </section>`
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
  return (
    title('Settings', 'Manage Git Autopen on this device.') +
    `<nav class="settings-nav" aria-label="Settings sections">${tabs}</nav>` +
    renderSection[model.section]()
  )
}
