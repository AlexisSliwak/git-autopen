'use strict'

const api = window.autopen
const content = document.querySelector('#content')
const modal = document.querySelector('#modal')
const repositories = document.querySelector('#repositories')
const labelDialog = document.querySelector('#labelDialog')
const folderLocation = document.querySelector('#folderLocation')
const locationPath = document.querySelector('#locationPath')
// Keep positions only for recent folders in this window. The same binding
// and snapshot checks used for restart still apply when switching back.
const folderViews = new Map()
const pages = {
  workspace: 'Overview',
  history: 'History',
  profile: 'Signing profile',
  backups: 'Backups',
  guide: 'History guide',
  settings: 'Settings',
}
const model = {
  page: 'workspace',
  recent: [],
  repo: null,
  review: null,
  result: null,
  backups: null,
  pending: null,
  reversal: null,
  draft: null,
  draftKey: null,
  draftStatus: '',
  recoveryDraft: null,
  keys: null,
  busy: '',
  activity: 0,
  error: '',
  version: '',
  preferences: null,
  update: null,
  section: 'general',
  collapsed: false,
  inspectorWidth: null,
  diffSplit: false,
  recording: null,
  diagnostics: '',
  logWarning: '',
  sessionWarning: '',
}
let recovery
const notices = windowTools.notices(document.querySelector('#toast'))
const toast = notices.show
const workClock = windowTools.elapsed(document.querySelector('#elapsed'))

const escape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  )
const icon = (name) => '<i aria-hidden="true" class="icon i-' + name + '"></i>'
const button = (action, label, graphic, variant = '') =>
  `<button type="button" class="button ${variant}" data-action="${action}">${graphic ? icon(graphic) : ''}${escape(label)}</button>`
const panelHead = (label, graphic, end = '') =>
  `<div class="panel-head">${icon(graphic)}<h2>${escape(label)}</h2>${end}</div>`
const title = (heading, summary) =>
  `<div class="page-title"><h1 tabindex="-1">${escape(heading)}</h1><p>${escape(summary)}</p></div>`
const detail = (label, value, mono = false) =>
  `<div><dt>${label}</dt><dd class="${mono ? 'ref' : ''}">${escape(value)}</dd></div>`
const empty = (graphic, heading, copy, action = '') =>
  `<section class="panel list-empty"><span class="tile">${icon(graphic)}</span><h2>${heading}</h2><p>${copy}</p>${action}</section>`
const openButton = () =>
  button('pick', 'Open repository', 'folder-open', 'primary')
const shortBranch = (ref) => ref?.replace(/^refs\/heads\//, '')
// Clip display text without splitting the final Unicode code point.
const previewText = (value) =>
  value.slice(0, 4096).replace(/[\uD800-\uDBFF]$/, '')
function formatBackupDate(date) {
  return model.preferences?.effective.dates === 'utc'
    ? date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC'
    : date.toLocaleString()
}
function currentLayout() {
  return {
    page: model.page,
    section: model.section,
    collapsed: model.collapsed,
    inspectorWidth: model.inspectorWidth,
    diffSplit: model.diffSplit,
  }
}
function readSettings(state) {
  if (!state) return
  if (model.draftKey !== state.draftKey) {
    clearTimeout(draftTimer)
    draftTimer = null
    model.draftStatus = ''
    document.querySelector('#draftProblem').hidden = true
  }
  const { preferences, update, sessionWarning, logWarning, diagnostics } = state
  if (!preferences.global.restore) {
    folderViews.clear()
    model.historyView = null
  }
  Object.assign(model, {
    draftKey: state.draftKey,
    recoveryDraft: state.recoveryDraft,
    preferences,
    runningNotes: state.runningNotes,
    update,
    sessionWarning,
    logWarning,
    diagnostics,
  })
  readSpelling(state.spelling)
  if (!model.repo?.profile && !model.draft?.dirty && model.draft)
    model.draft.match = preferences.effective.match
}
function updateNotice() {
  const update = model.update
  const notice = document.querySelector('#updateNotice')
  const show =
    update?.announce &&
    update.available &&
    model.dismissed !== update.available.version &&
    !(model.page === 'settings' && model.section === 'updates')
  document.querySelector('#updateDot').hidden = !show
  notice.hidden = !show
  if (!show) {
    notice.replaceChildren()
    return
  }
  if (!notice.childElementCount)
    notice.innerHTML = `${icon('download')}<span></span><button class="link" data-section="updates">View update</button><button class="icon-button" aria-label="Dismiss update" data-action="dismissUpdate">${icon('x')}</button>`
  const label = notice.querySelector('span')
  const status = {
    ready: ' is ready to install.',
    downloading: ' is downloading.',
    blocked: ' cannot be installed safely yet.',
  }
  const message =
    labelChannel(update.channel) +
    ' v' +
    update.available.version +
    (status[update.phase] || ' is available.')
  if (label.textContent !== message) label.textContent = message
}
function editSettings(method, ...args) {
  return run('Saving preferences…', async () => {
    try {
      const result = await api[method](...args)
      if (!result) return
      readSettings(result)
      if (method === 'reset')
        toast(
          'Defaults restored. Your repositories and profiles are unchanged.',
        )
      if (method === 'importPreferences')
        toast(
          result.declined.length
            ? 'Preferences imported. Kept ' +
                result.declined.join(' and ') +
                ' off.'
            : 'Preferences imported.',
        )
      if (method === 'resetShortcuts') toast('Default shortcuts restored.')
    } catch (error) {
      readSettings(await api.settings())
      throw error
    }
  })
}
function saveFile(method, label) {
  return run('Choosing export location…', async () => {
    if (await api[method]()) toast(label + ' exported.')
  })
}
function openLink(kind) {
  return run('Opening GitHub in your browser…', () => api.feedback(kind))
}
function updateCommand(method) {
  return run('Updating release status…', async () => {
    await readUpdateCommand(method)
  })
}
function announce(message) {
  document.querySelector('#live').textContent = message
}
function branchOutcome(status, name) {
  return status === 'present'
    ? 'Verified that ' +
        name +
        ' already points to the requested commit. No retry is needed.'
    : 'Created ' + name + '. Your checkout is unchanged.'
}
function zoom(change) {
  if (!model.zoomLevels) return
  const level = windowTools.zoomLevel(model.zoomLevels, model.zoom, change)
  model.zoom = level
  api.zoom(level)
  const select = content.querySelector('#windowZoom')
  if (select) select.value = String(level)
  announce('Zoom ' + level + '%')
}
async function refreshAfterWrite(outcome, refresh) {
  toast(outcome)
  try {
    await refresh()
  } catch (error) {
    // The write has already succeeded, even if the user stops the next read.
    throw new Error(outcome + ' Could not refresh the view. ' + error.message)
  }
}
function adoptRecent(state) {
  // Updating pins or removing an entry never re-inspects the checkout.
  model.recent = state.recent
  model.recentWarning = state.recentWarning
  for (const dir of folderViews.keys())
    if (!model.recent.some((entry) => entry.dir === dir))
      folderViews.delete(dir)
}
function adopt(state) {
  const changed =
    JSON.stringify(model.repo?.profile) !==
      JSON.stringify(state.repo?.profile) ||
    model.repo?.profileError !== state.repo?.profileError
  model.repo = state.repo
  adoptRecent(state)
  model.pending = state.pending
  model.reversal = state.reversal
  if (state.preferences) readSettings(state)
  if (changed) historyWorkspace.savedProfileChanged()
  if (changed && model.draft?.dirty) {
    const d = model.draft
    // A "keep" binding referred to the previous local signer.
    if (d.mode === 'keep') d.mode = 'select'
    if (d.mode === 'ssh-keep') d.mode = 'ssh-select'
    if (d.gpgMode === 'keep') delete d.gpgMode
    d.conflict =
      'The saved profile changed. Review the saved profile and your edits before continuing.'
    model.proof = ''
    model.keys = null
  } else if (changed) resetDraft()
}
function resetPlan() {
  model.review = null
  model.result = null
}
function markDraftEdited() {
  model.proof = ''
  if (!model.draft.dirty) {
    model.review = null
    model.draft.dirty = true
    const discard = document.querySelector('#discardProfile')
    if (discard) discard.hidden = false
    historyWorkspace.changedDraft()
  } else scheduleDraft()
}
let draftTimer,
  draftRevision = 0
function draftSnapshot() {
  let profile = null
  if (model.draft?.dirty) {
    const { name, email, fingerprint, match } = model.draft
    profile = { name, email, fingerprint, match, ssh: signerIsSSH() }
  }
  const history = historyWorkspace.snapshot()
  return profile || history ? { profile, history } : null
}
let closeFocus
api.onCloseState(
  () => {
    closeFocus = document.activeElement
    document.body.inert = true
    return {
      key: model.draftKey,
      draft: draftSnapshot(),
      history: historyWorkspace.session(),
    }
  },
  () => {
    document.body.inert = false
    closeFocus?.focus({ preventScroll: true })
    closeFocus = null
  },
)
function scheduleDraft(immediate = false) {
  if (!model.draftKey || model.recoveryDraft) return
  draftRevision++
  if (hasDraft()) updateDraftStatus('Saving draft…')
  // Continuous typing must still reach disk. Clear finished work promptly.
  if (immediate) clearTimeout(draftTimer)
  else if (draftTimer) return
  draftTimer = setTimeout(saveDraft, immediate ? 0 : 250)
}
async function saveDraft() {
  clearTimeout(draftTimer)
  draftTimer = null
  const key = model.draftKey
  const revision = draftRevision
  if (!key || model.recoveryDraft) return
  const warning = document.querySelector('#draftProblem')
  try {
    await api.saveDraft(key, draftSnapshot())
    if (key === model.draftKey && revision === draftRevision) {
      warning.hidden = true
      updateDraftStatus(hasDraft() ? 'Saved locally' : '')
    }
  } catch (error) {
    if (key !== model.draftKey || revision !== draftRevision) return
    updateDraftStatus('Draft not saved')
    warning.querySelector('span').textContent = error.message
    warning.hidden = false
  }
}
function restoreWork(importing) {
  return run('Checking unfinished work…', async () => {
    if (model.pending)
      throw new Error(
        'Inspect the interrupted rewrite before recovering a draft.',
      )
    const draft = importing ? await api.importDraft() : await api.readDraft()
    if (!draft) return
    // Importing a decoded draft expires main's plan even if Git has moved.
    if (importing) model.review = null
    if (draft.history) {
      try {
        await historyWorkspace.restoreDraft(draft.history)
      } catch (error) {
        if (
          !(error instanceof HistoryDraftMismatch) ||
          !draft.profile ||
          !(await api.recoverProfileOnly())
        )
          throw error
        draft.history = null
      }
    }
    if (!importing) await api.acceptDraft()
    model.recoveryDraft = null
    resetPlan()
    if (draft.profile) {
      const { ssh, ...fields } = draft.profile
      model.draft = {
        ...fields,
        mode: ssh ? 'ssh-select' : 'select',
        picked: '',
        dirty: true,
      }
      model.keys = null
      model.proof = ''
    }
    historyWorkspace.changedDraft()
    await page(draft.history ? 'history' : 'profile')
    toast('Draft restored. Review your changes before saving or applying.')
  })
}
function resetDraft() {
  const p = model.repo?.profile
  model.draft = {
    name: p?.name || '',
    email: p?.email || '',
    fingerprint: p?.fingerprint || '',
    match: p?.match || model.preferences?.effective.match || 'author',
    mode: p
      ? p.fingerprint.startsWith('SHA256:')
        ? 'ssh-keep'
        : 'keep'
      : 'auto',
    picked: '',
  }
  model.keys = null
  model.proof = ''
  historyWorkspace.changedDraft()
}
function repositoryLabel() {
  return (
    model.recent.find(({ dir }) => dir === model.repo?.dir)?.label ||
    model.repo?.name
  )
}
function recentFolders(manage = false) {
  const pinCount = model.recent.filter((entry) => entry.pinned).length
  return recentEntries()
    .map(({ name, dir, index, pinned, pinPosition, label: custom }) => {
      const display = custom || name
      const current = dir === model.repo?.dir
      const duplicate = model.recent.some(
        (other) =>
          other.dir !== dir &&
          (other.name === name || (other.label || other.name) === display),
      )
      const label = escape(duplicate ? dir : display)
      const entry = `<button type="button" class="recent-btn${duplicate ? ' same-name' : ''}" title="${escape(dir)}" data-action="recent" data-index="${index}" ${current ? 'aria-current="true" disabled data-block' : ''}>
      ${pinned ? glyph('pin') : icon('folder-git-2')}<span><bdi>${escape(display)}</bdi><bdi class="folder-path">${escape(dir)}</bdi></span>${current ? icon('check') : glyph('arrow')}</button>`
      if (!manage) return entry
      const pin = pinned ? 'Unpin repository' : 'Pin repository'
      const position = pinPosition
        ? `<select class="pin-order" aria-label="Pin position for ${label}" title="Move pin · position ${pinPosition} of ${pinCount}" data-index="${index}">
          ${Array.from({ length: pinCount }, (_, i) => `<option ${pinPosition === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('')}</select>`
        : ''
      return `<div class="recent-entry">${entry}
      ${position}
      <button class="icon-button" data-action="editRecentLabel" data-index="${index}" aria-label="Edit label for ${label}" aria-haspopup="dialog" aria-keyshortcuts="F2" title="Edit display label (F2)">${glyph('edit')}</button>
      <button class="icon-button recent-pin" data-action="pinRecent" data-index="${index}" aria-label="${pin} ${label}" aria-pressed="${!!pinned}" title="${pin}">${glyph('pin')}</button>
      <button class="icon-button" data-action="forgetRecent" data-index="${index}" aria-label="Remove ${label} from recent repositories" title="Remove from recent repositories">${icon('x')}</button>
    </div>`
    })
    .join('')
}
function folderSearch(id, query) {
  if (model.recent.length < 2) return ''
  return `<label class="list-filter">${glyph('search')}<input id="${id}" type="search" autocomplete="off" spellcheck="false" ${id === 'folderQuery' ? 'autofocus' : ''} aria-label="Filter recent repositories" placeholder="Name, label or path" value="${escape(query)}"></label>`
}
function locationButton() {
  const hint = shortcutOwner('L') ? '' : `<kbd>${shortcutLabel('L')}</kbd>`
  return `<button type="button" class="link" data-action="location" aria-haspopup="dialog">Open by path${hint}</button>`
}
// Chromium refocuses the opener with the caret at zero. Restore the
// range synchronously so a selected action sees the original selection.
function showWorkspaceDialog(dialog) {
  const field = document.activeElement
  if (field?.selectionStart == null) return dialog.showModal()
  const { value, selectionStart, selectionEnd, selectionDirection } = field
  function restore() {
    if (dialog.open) return
    field.removeEventListener('focus', restore)
    dialog.removeEventListener('close', restore)
    if (
      document.activeElement === field &&
      field.value === value &&
      field.selectionStart !== null
    )
      field.setSelectionRange(selectionStart, selectionEnd, selectionDirection)
  }
  field.addEventListener('focus', restore)
  dialog.addEventListener('close', restore)
  dialog.showModal()
}
function showLocation() {
  if (repositories.open) repositories.close()
  locationPath.value = ''
  folderLocation.querySelector('.modal-error').textContent = ''
  showWorkspaceDialog(folderLocation)
}
folderLocation.addEventListener('cancel', (event) => {
  if (model.busy) event.preventDefault()
})
folderLocation.addEventListener('close', () => {
  if (!folderLocation.open) locationPath.value = ''
})
locationPath.addEventListener('paste', (event) => {
  // Single-line inputs silently join pasted lines. Refuse multiple paths.
  const text = event.clipboardData.getData('text/plain')
  const selected = locationPath.selectionEnd - locationPath.selectionStart
  if (
    /[\r\n]/.test(text) ||
    text.length + locationPath.value.length - selected > locationPath.maxLength
  ) {
    event.preventDefault()
    folderLocation.querySelector('.modal-error').textContent =
      'Paste one complete folder path on a single line.'
  }
})
locationPath.addEventListener('input', () => {
  folderLocation.querySelector('.modal-error').textContent = ''
})
function openFolder(input) {
  return run('Opening repository…', () => selectRepository('openFolder', input))
}
const folderDrop = document.querySelector('#folderDrop')
const canDrop = () => !model.busy && !document.querySelector('dialog[open]')
function endDrop() {
  folderDrop.hidden = true
}
document.addEventListener('dragover', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return
  event.preventDefault()
  const available = canDrop()
  event.dataTransfer.dropEffect = available ? 'copy' : 'none'
  if (folderDrop.hidden === available) folderDrop.hidden = !available
})
document.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) endDrop()
})
window.addEventListener('blur', endDrop)
document.addEventListener('dragend', endDrop)
document.addEventListener('drop', (event) => {
  endDrop()
  if (!event.dataTransfer.types.includes('Files')) return
  event.preventDefault()
  if (!canDrop()) return
  const { files } = event.dataTransfer
  if (files.length !== 1) return toast('Drop one repository folder at a time.')
  openFolder(files[0])
})
function showRepositories() {
  const query = repositories.querySelector('#folderQuery')?.value || ''
  repositories.innerHTML = `<div class="modal-head"><h2>Repositories</h2>
    <button class="icon-button" aria-label="Close">${icon('x')}</button></div>
    ${
      model.recent.length
        ? `${folderSearch('folderQuery', query)}
      <p>Pin up to seven folders. Choose a pin number to change the order.</p><div id="folderRows">${recentFolders(true)}</div>
      <p id="noFolders" class="no-folders" role="status" hidden>No matching repositories. Open a folder or clear the filter.</p>`
        : '<p>Open a local folder to get started.</p>'
    }
    <p class="modal-error" role="alert"></p>
    <div class="actions">${model.repo ? button('closeRepository', 'Close repository', null, 'quiet') : ''}${locationButton()}${openControl(model.recent.length < 2)}</div>`
  if (query && model.recent.length > 1) filterRecent(repositories, query)
  if (!repositories.open) showWorkspaceDialog(repositories)
}
function filterRecent(root, query) {
  const tokens = query.trim().toLowerCase().split(/\s+/)
  let count = 0
  for (const row of root.querySelectorAll('.recent-entry')) {
    const { dir, label } =
      model.recent[row.querySelector('.recent-btn').dataset.index]
    const search = [label, dir].join('\n').toLowerCase()
    row.hidden = !tokens.every((term) => search.includes(term))
    if (!row.hidden) count++
  }
  root.querySelector('.no-folders').hidden = count > 0
}
function togglePin(index) {
  const entry = model.recent[index]
  if (!entry) return
  return run(
    entry.pinned ? 'Unpinning folder…' : 'Pinning folder…',
    async () => {
      const state = await api.pinRecent(entry.dir, !entry.pinned)
      adoptRecent(state)
      if (repositories.open) showRepositories()
      announce(entry.pinned ? 'Repository unpinned.' : 'Repository pinned.')
    },
  )
}
async function movePin(select) {
  const { index } = select.dataset
  const entry = model.recent[index]
  const position = Number(select.value)
  if (model.busy || !entry?.pinned) return
  // Roll back the native control until the session write succeeds.
  select.value = String(entry.pinPosition)
  const root = repositories.open ? repositories : content
  await run('Moving pinned repository…', async () => {
    adoptRecent(await api.movePin(entry.dir, position))
    if (repositories.open) showRepositories()
    announce('Moved pinned repository to position ' + position + '.')
  })
  if (!model.error)
    root.querySelector(`.pin-order[data-index="${index}"]`)?.focus()
}
function editRecentLabel(index) {
  const entry = model.recent[index]
  if (!entry) return
  const input = labelDialog.querySelector('#recentLabel')
  labelDialog.querySelector('#labelPath').textContent = entry.dir
  labelDialog.querySelector('.modal-error').textContent = ''
  input.value = entry.label || ''
  input.placeholder = entry.name
  labelDialog.onsubmit = async (event) => {
    event.preventDefault()
    if (model.busy) return
    let saved = false
    await run('Saving repository label…', async () => {
      adoptRecent(await api.labelRecent(entry.dir, input.value))
      if (repositories.open) showRepositories()
      saved = true
    })
    if (!saved) return input.focus()
    labelDialog.close()
    const root = repositories.open ? repositories : content
    const target = root.querySelector(
      `.recent-entry:not([hidden]) [data-action="editRecentLabel"][data-index="${index}"]`,
    )
    ;(target || root.querySelector('#folderQuery, #welcomeQuery'))?.focus()
    announce(
      input.value.trim() ? 'Repository label saved.' : 'Using the folder name.',
    )
  }
  labelDialog.showModal()
  input.select()
}
labelDialog.addEventListener('cancel', (event) => {
  if (model.busy) event.preventDefault()
})
labelDialog.addEventListener('close', () => {
  if (!labelDialog.open) labelDialog.onsubmit = null
})
function recentKey(event) {
  const root = event.target.closest?.('#repositories, .welcome-recent')
  if (
    root === repositories &&
    !model.busy &&
    !event.isComposing &&
    shortcutCombination(event) === 'L' &&
    !shortcutOwner('L')
  ) {
    event.preventDefault()
    showLocation()
    return
  }
  if (
    !root ||
    model.busy ||
    event.isComposing ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey
  )
    return
  const input = root.querySelector('input[type=search]')
  const rows = [
    ...root.querySelectorAll('.recent-entry:not([hidden]) .recent-btn:enabled'),
  ]
  const i = rows.indexOf(event.target)
  if (event.key === 'F2' && event.target.closest('.recent-entry')) {
    event.preventDefault()
    editRecentLabel(Number(event.target.dataset.index))
  } else if (input && event.target === input && event.key === 'Enter') {
    event.preventDefault()
    rows[0]?.click()
  } else if (
    (i >= 0 || event.target === input) &&
    ['ArrowDown', 'ArrowUp'].includes(event.key)
  ) {
    event.preventDefault()
    if (event.key === 'ArrowDown')
      rows[Math.min(i + 1, rows.length - 1)]?.focus()
    else if (i > 0) rows[i - 1].focus()
    else input?.focus()
  }
}
repositories.addEventListener('keydown', recentKey)
content.addEventListener('keydown', recentKey)
function goToButton() {
  const hint = shortcutOwner('P') ? 'Go to' : 'Go to · ' + shortcutLabel('P')
  return `<button type="button" class="button mini quiet" data-action="goTo" aria-haspopup="dialog" title="${hint}">${glyph('search')}Go to</button>`
}
function actionsButton() {
  const hint = shortcutOwner('K')
    ? 'Actions'
    : 'Actions · ' + shortcutLabel('K')
  return `<button type="button" class="button mini quiet" data-action="findActions" aria-label="Actions" aria-haspopup="dialog" title="${hint}">${glyph('keyboard')}<span>Actions</span></button>`
}
function sidebar() {
  document.body.classList.toggle('rail-hidden', model.collapsed)
  document.body.classList.toggle(
    'compact',
    model.preferences?.effective.density === 'compact',
  )
  const context = document.querySelector('#railContext')
  context.innerHTML =
    model.page === 'history' && model.repo
      ? historyWorkspace.sources()
      : model.recent.length && (model.page !== 'workspace' || model.repo)
        ? `<div class="section-label">Recent repositories</div>${recentFolders()}`
        : ''
  document.querySelectorAll('[data-page]').forEach((el) => {
    if (el.dataset.page === model.page) el.setAttribute('aria-current', 'page')
    else el.removeAttribute('aria-current')
  })
  const version = document.querySelector('#version')
  const channel = labelChannel(model.update?.running)
  document.querySelector('#runningChannel').textContent = channel
  version.textContent = model.version ? 'v' + model.version : ''
  document.title = windowTools.title(
    repositoryLabel(),
    model.repo?.branch,
    channel,
    version.textContent,
  )
  updateNotice()
}
function openControl(inDialog = false) {
  const key = model.preferences?.global.shortcuts.pick
  return `<button type="button" class="button primary open-folder" data-action="pick" ${inDialog ? 'autofocus' : ''}>
    ${icon('folder-open')}Open repository${inDialog ? '' : `<kbd id="shortcut" ${key ? '' : 'hidden'}>${escape(shortcutLabel(key))}</kbd>`}</button>`
}
function workspaceHeader() {
  const inHistory = model.page === 'history' && model.repo
  const label = repositoryLabel() || 'Repositories'
  return `<header class="topbar">
    <button class="icon-button" id="toggleRail" data-action="toggleRail" title="Toggle sidebar" aria-label="Toggle sidebar" aria-controls="rail" aria-expanded="${!model.collapsed}">${icon('panel-left')}</button>
    <button class="repo-switch" data-action="repositories" aria-haspopup="dialog" aria-label="Switch repository, ${escape(model.repo?.dir || label)}" title="${escape(model.repo?.dir || 'Switch repository')}">
      ${icon('folder-git-2')}<bdi>${escape(label)}</bdi>${glyph('fold')}</button>
    ${inHistory ? historyWorkspace.header() : `<span class="grow"></span>${goToButton()}${actionsButton()}${openControl()}`}
  </header>`
}
function welcomeView() {
  const query = content.querySelector('#welcomeQuery')?.value || ''
  return `<div class="welcome">
    <section class="cover">
      <div class="brand"><img src="icon.png" width="34" height="34" alt=""><strong>Git Autopen</strong></div>
      <img class="cover-art" src="assets/ink.svg" alt="">
      <div class="edition">${escape(labelChannel(model.update?.running))}${model.version ? ' · v' + escape(model.version) : ''}</div>
    </section>
    <section class="welcome-body">
      <div class="welcome-tools">${goToButton()}${actionsButton()}${button('guide', 'History guide', 'book-open', 'mini quiet')}${button('settings', 'Settings', 'sliders', 'mini quiet')}</div>
      <div class="hero">
        <h1 tabindex="-1">Open a Git repository</h1>
        <p>Choose or drop a trusted folder to explore its history, compare changes and edit or sign commits.</p>
        <div class="open-options">${openControl()}${locationButton()}</div>
        ${
          model.recent.length
            ? `<div class="welcome-recent">
              <div class="recent-heading"><h2>Recent repositories</h2>${folderSearch('welcomeQuery', query)}</div>
              <div class="recent-rows">${recentFolders(true)}</div>
              <p class="no-folders hint" role="status" hidden>No matching repositories. Open a folder or clear the filter.</p>
            </div>`
            : `<div class="welcome-notes">
             <div>${icon('scan-line')}<div><h3>Review every change</h3><p>Preview edits and signatures before writing to Git.</p></div></div>
             <div>${icon('archive')}<div><h3>Keep the original history</h3><p>Every rewrite saves a backup of your branch.</p></div></div>
             </div>`
        }
      </div>
      <p class="page-foot">${icon('lock-keyhole')}Repositories and signing keys stay on this device.</p>
    </section>
  </div>`
}
function workspaceView() {
  const repo = model.repo
  if (!repo) return welcomeView()
  const p = repo.profile
  const plan = model.result || model.review
  const profile = p
    ? `<dl class="details pad">${detail('Identity', p.name + ' <' + p.email + '>')}${detail('Match by', p.match === 'either' ? 'Author or committer' : p.match)}${detail(p.fingerprint.startsWith('SHA256:') ? 'SSH key' : 'OpenPGP key', p.fingerprint, true)}</dl>`
    : repo.profileError
      ? '<p class="pad hint">The saved profile needs attention. ' +
        escape(repo.profileError) +
        '</p>'
      : '<p class="pad hint">Choose the historical name, email and key to use for signing. You can explore and edit unsigned commits without a key.</p>'
  return `<section class="hero overview">
    <div class="eyebrow">${icon('git-branch')}<bdi>${escape(repo.branch || 'Detached HEAD')}</bdi>${repo.branch ? `<button class="icon-button" data-action="copyBranch" aria-label="Copy branch name" title="Copy branch name">${icon('copy')}</button>` : ''}</div>
    <h1 tabindex="-1"><bdi>${escape(repositoryLabel())}</bdi></h1><div class="repo-path"><p class="mono"><bdi>${escape(repo.dir)}</bdi></p><button class="icon-button" data-action="copyPath" aria-label="Copy repository path" title="Copy repository path">${icon('copy')}</button><button class="icon-button" data-action="showInFolder" aria-label="Show in folder" title="Show in folder">${icon('folder-open')}</button></div>
    <div class="hero-actions">${button('history', 'Explore history', 'git-branch', plan ? '' : 'primary')}${p ? button('preview', plan ? 'Refresh preview' : 'Preview history', 'scan-line') : button('profile', repo.profileError ? 'Repair signing profile' : 'Set up signing profile', 'key-round')}${button('checkRepository', 'Check repository', 'list-checks', 'quiet')}${button('trackedFiles', 'Tracked changes', null, 'quiet')}</div>
    ${repositoryStatus()}</section>
    ${hasDraft() || historyWorkspace.hasEditor() ? draftTools() : ''}
    ${plan ? planView(plan) : ''}
    ${lastHistoryView()}
    <div class="lower">
    <section class="panel">${panelHead('Signing workspace', 'key-round', button('profile', p ? 'Edit profile' : 'Signing profile', null, 'mini quiet'))}${profile}</section>
    <section class="panel">${panelHead('Backups', 'archive')}<div class="pad">${overviewBackups()}</div></section></div>
      ${!hasDraft() && !historyWorkspace.hasEditor() ? draftTools() : ''}`
}
function overviewBackups() {
  const last = model.reversal
  const history = button('backups', 'View backup history', 'history', 'mini')
  if (!last || model.pending)
    return `<p class="hint">Each rewrite saves the original branch tip. Browse it or create a recovery branch.</p>${history}`
  return `<p class="hint">Last rewrite on <bdi>${escape(shortBranch(last.branch))}</bdi> · ${last.redo ? 'Redo' : 'Undo'} source <code>${escape(last.tip.slice(0, 12))}</code></p>
    <div class="actions">${button('showLastBackup', 'Show saved tip', 'archive', 'mini')}${history}</div>`
}
function viewStats(view) {
  return `${view.visible.toLocaleString()} shown of ${view.loaded.toLocaleString()} loaded · ${view.selected.toLocaleString()} selected`
}
function lastHistoryView() {
  const view = historyWorkspace.overview()
  if (!view?.loaded) return ''
  return `<section class="panel section last-history">
    <div class="draft-caption">${glyph('history')}<h2>Last history view</h2>
      <bdi title="${escape(view.sourceName || view.scope)}">${escape(view.scope)}</bdi>
      <span>${viewStats(view)}</span>
    </div>
    ${view.stale ? '<p class="view-stale">The branch or tip changed. These commits are from the previous view.</p>' : ''}
    ${view.focus ? `<button class="link view-focus" data-action="history" title="Return to History · ${escape(view.focus)}"><code>${escape(view.focus.slice(0, 12))}</code><bdi>${escape(previewText(view.subject) || '(no subject)')}</bdi>${glyph('arrow')}</button>` : ''}
    ${button('copyHistoryView', 'Copy view summary', 'copy', 'mini quiet')}
  </section>`
}
function copyHistoryView() {
  const view = historyWorkspace.overview()
  if (!view) return
  const summary = [
    'Last history view · ' + view.scope,
    view.stale && 'The branch or tip has changed since this view was loaded.',
    view.head &&
      `HEAD (${shortBranch(view.branch) || 'detached'}) · ${view.head}`,
    view.focus && `Focused commit · ${view.focus} ${view.subject}`,
    viewStats(view),
  ]
  return copyWorkspaceText(
    summary.filter(Boolean).join('\n'),
    'History view summary',
  )
}
function repositoryStatus() {
  const check = model.repositoryCheck
  if (!check) return ''
  const next = model.pending
    ? 'Inspect the interrupted rewrite before continuing.'
    : check.expired
      ? 'The branch or tip changed. Review a fresh preview.'
      : 'Preview still checks your proposed changes and signatures.'
  return `<section class="notice good repository-check" role="status">
    ${icon('circle-check')}<span><strong>Repository checks passed</strong> · <bdi>${escape(shortBranch(check.branch))}</bdi> at <code>${escape(check.tip.slice(0, 12))}</code> · ${escape(formatBackupDate(check.time))}
    <br>No tracked changes or unfinished Git operations found. ${next}</span>
    ${button('copyCheckedTip', 'Copy tip', 'copy', 'mini')}</section>`
}
function planView(s) {
  const done = !!s.newTip
  const signing = model.signing && !done
  const warning = s.replacements
    ? `<div class="notice">${icon('alert-circle')}<span>${done ? 'Replaced' : 'This will replace'} signatures on ${s.replacements} matching commit${s.replacements === 1 ? '' : 's'} that did not verify with this key. They may be valid signatures from another key.</span>${button('inspectReplacements', 'Inspect replacements', 'scan-line', 'mini')}</div>`
    : ''
  const stat = (label, count, accent = false) =>
    `<div class="stat ${accent ? 'accent' : ''}"><strong>${count.toLocaleString()}</strong><span>${label}</span></div>`
  const heading = done
    ? 'History signed'
    : signing
      ? 'Signing review'
      : 'History preview'
  const status = done ? 'Verified' : signing ? 'In progress' : 'Read-only'
  const action = done
    ? button('showSignedBackup', 'Show backup', 'archive')
    : !s.toSign
      ? '<p class="hint">No history changes are needed for this profile.</p>'
      : model.pending
        ? '<p class="hint">Inspect the previous rewrite outcome first.</p>'
        : button('apply', 'Review and sign', 'fingerprint', 'primary')
  return `<section id="plan" class="panel section" tabindex="-1" aria-label="${heading}">${panelHead(heading, done ? 'shield-check' : 'scan-line', '<span class="status-chip">' + status + '</span>')}
  <div class="stats">${stat('Reachable commits', s.reachable)}${stat('Identity matches', s.matching)}${stat(done ? 'Commits signed' : 'Commits to sign', s.toSign, true)}${stat(done ? 'Descendants recreated' : 'Descendants to recreate', s.descendants)}</div>
  <div class="pad">${warning}<dl class="details">
  ${detail('Branch', shortBranch(s.branch), true)}
  ${detail(done ? 'Original tip' : 'Reviewed tip', s.tip, true)}
  ${detail('Signing identity', s.name + ' <' + s.email + '> · ' + s.match)}
  ${detail(s.fingerprint.startsWith('SHA256:') ? 'SSH fingerprint' : 'Primary fingerprint', s.fingerprint, true)}
  ${detail('Verified and unchanged', String(s.verified - s.resignatures))}
  ${detail('First signatures', String(s.toSign - s.replacements - s.resignatures))}
  ${s.resignatures ? detail('Re-signed after parent changes', String(s.resignatures)) : ''}
  ${done ? detail('New tip', s.newTip, true) + detail('Backup', s.backup, true) : ''}</dl>
  <div class="result-actions">${action}${s.changes.length ? button('inspectSigning', done ? 'Inspect original commits' : 'Inspect commits', 'scan-line', 'mini') : ''}${button('copyPlan', 'Copy summary', 'copy', 'mini quiet')}</div></div></section>`
}
function profileView() {
  const heading = title(
    'Signing profile',
    'Match an identity to a local OpenPGP or SSH key. This profile stays in the repository.',
  )
  if (!model.repo)
    return (
      heading +
      empty(
        'key-round',
        'Choose a repository first',
        'Each repository keeps its own signing profile.',
        openButton(),
      )
    )
  if (!model.draft) resetDraft()
  const d = model.draft
  if (model.recoveryDraft)
    return (
      heading +
      (model.recoveryDraft.unreadable
        ? '<p class="hint">Resolve the unreadable draft before editing this profile.</p>'
        : '<p class="hint">Recover or discard the earlier draft before editing this profile.</p>')
    )
  const options = (values, selected) =>
    values
      .map(
        ([value, label]) =>
          `<option value="${escape(value)}" ${selected === value ? 'selected' : ''}>${escape(label)}</option>`,
      )
      .join('')
  return (
    heading +
    (d.conflict
      ? `<div class="notice profile-conflict" role="alert" tabindex="-1"><span>${escape(d.conflict)} Your edits are still below.${
          model.repo.profile
            ? '\nSaved now · ' +
              escape(
                [
                  model.repo.profile.name +
                    ' <' +
                    model.repo.profile.email +
                    '>',
                  model.repo.profile.match,
                  model.repo.profile.fingerprint,
                  model.repo.profile.program,
                ].join(' · '),
              )
            : ''
        }</span><div class="actions">${button('keepProfileEdits', 'Keep my edits', null, 'mini')}${button('reloadDraft', 'Reload profile', 'refresh-cw', 'mini')}</div></div>`
      : '') +
    (model.repo.profileError
      ? `<div class="notice">${icon('alert-circle')}<span>The saved profile needs attention. ${escape(model.repo.profileError)}</span></div>`
      : '') +
    (d.importedProgram
      ? `<div class="notice">${icon('shield-check')}<span>Imported draft. Review the identity and key before saving. The original program was ${escape(d.importedProgram)}. Only a trusted local selection can run.</span></div>`
      : '') +
    `<form class="panel" id="profileForm"><div class="profile-columns">
    <section>${panelHead('Commit identity', 'git-branch')}<div class="pad form-grid">
    ${identityPicker()}
    <div><label for="identityName">Identity name</label><input id="identityName" name="name" maxlength="4096" required placeholder="Name on historical commits" value="${escape(d.name)}"></div>
    <div><label for="identityEmail">Email address</label><input id="identityEmail" name="email" maxlength="4096" required placeholder="you@example.com" value="${escape(d.email)}"></div>
    <div class="match-rule"><label for="matchField">Match commits by</label><select id="matchField" name="match">${options(
      [
        ['author', 'Author'],
        ['committer', 'Committer'],
        ['either', 'Author or committer'],
      ],
      d.match,
    )}</select></div>
    <p class="hint" id="identityMatches">${identityMatches()}</p>
    </div></section>
    <section>${panelHead('Signing key', 'key-round')}${signingFields()}</section></div>
    <div class="form-foot signing-actions"><button type="button" id="discardProfile" class="button quiet" data-action="reloadDraft" ${d.dirty && !d.conflict ? '' : 'hidden'}>Discard edits</button>${button('testSign', 'Test signing', 'shield-check')}<button class="button primary" type="submit" ${d.conflict ? 'data-block' : ''}>${icon('check')}Save signing profile</button></div></form>
    <div class="transfer-row">${button('importProfile', 'Import profile…', 'folder-open', 'mini')}${model.repo.profile ? button('exportProfile', 'Export saved profile', 'download', 'mini') : ''}
    <p>Exports include the identity, fingerprint and match rule. GPG profiles include a program hint. Private keys stay with your signing tool.</p></div>`
  )
}
function hasDraft() {
  return !!model.draft?.dirty || historyWorkspace.hasDraft()
}
function updateDraftStatus(status) {
  model.draftStatus = status
  const label = content.querySelector('#draftStatus')
  if (label && label.textContent !== status) label.textContent = status
}
function draftTools() {
  if (!model.repo || model.recoveryDraft) return ''
  const profile = model.draft?.dirty
  const editing = historyWorkspace.hasEditor()
  const dirty = hasDraft()
  const label = dirty
    ? [
        profile && 'Signing profile',
        historyWorkspace.hasDraft() && 'History edits',
      ]
        .filter(Boolean)
        .join(' · ')
    : editing
      ? 'History editor open'
      : 'Drafts'
  const description = dirty
    ? 'Unfinished changes are separate from your saved profile and Git history. Keep exported files private.'
    : editing
      ? 'Return to the editor to make changes or close it before importing a draft.'
      : model.pending
        ? 'Inspect the interrupted rewrite before importing a draft.'
        : 'Resume edits from a private JSON file. Review imported changes before applying them. Imported signing profiles require a local signer.'
  return `<section class="panel draft-tools section">
    <div class="draft-caption">${glyph('edit')}<h2>${label}</h2>${dirty ? `<span id="draftStatus" role="status">${escape(model.draftStatus)}</span>` : ''}</div>
    <p class="hint">${description}</p><div class="actions">
      ${editing ? button('resumeEditor', historyWorkspace.hasReview() ? 'Resume review' : 'Resume edit', null, 'mini') : ''}
      ${profile ? button('profile', 'Resume profile', null, 'mini') : ''}
      ${dirty ? button('viewCurrentDraft', 'View current draft', null, 'mini') + button('exportDraft', 'Export draft', 'download', 'mini') : !editing && !model.pending ? button('importDraft', 'Import draft…', 'folder-open', 'mini') : ''}
    </div></section>`
}
function previewRestriction() {
  if (model.pending)
    return 'Inspect the interrupted rewrite before starting another signing plan.'
  if (model.recoveryDraft)
    return model.recoveryDraft.unreadable
      ? 'Resolve the unreadable draft before previewing history.'
      : 'Recover or discard the earlier draft before previewing history.'
  if (model.draft?.dirty)
    return 'Preview uses the saved profile. Save or discard your profile edits first.'
  if (historyWorkspace.hasEditor())
    return 'Finish or close the history editor before previewing the whole branch.'
  return ''
}
async function revealPreviewRestriction(message) {
  if (model.pending) revealControl('[data-action=acknowledge]')
  else if (model.recoveryDraft) revealDraftNotice()
  else if (model.draft?.dirty) {
    if (model.page !== 'profile') await actions.profile()
  } else await resumeEditor()
  toast(message)
}
function previewAction() {
  const blocked = previewRestriction()
  if (blocked) return revealPreviewRestriction(blocked)
  return run(
    'Inspecting commit history…',
    async () => {
      if (!model.repo) {
        await selectRepository('pick')
        if (!model.repo) return
        const blocked = previewRestriction()
        if (blocked) return toast(blocked)
      }
      if (!model.repo.profile) {
        await page('profile')
        return
      }
      resetPlan()
      const result = await api.preview()
      adopt(result)
      model.review = result.summary
      model.page = 'workspace'
      announce(
        'Preview complete. ' + result.summary.toSign + ' commits to sign.',
      )
    },
    { focusPlan: true },
  )
}
async function copyWorkspaceText(value, label, message = label + ' copied.') {
  if (!value || model.busy) return
  try {
    await api.copy(value)
    toast(message)
  } catch (error) {
    toast(error.message)
  }
}
function draftNotice() {
  const offer = model.recoveryDraft
  if (!offer) return ''
  const kind = [
    offer.profile && 'signing profile',
    offer.history && 'history edits',
  ]
    .filter(Boolean)
    .join(' and ')
  const message =
    offer.problem ||
    (offer.unreadable
      ? 'The local recovery copy is unreadable. Keep a private copy before making changes. Restore file access or use the app version that saved it.'
      : 'Unfinished ' +
        kind +
        ' found for this repository. Saved work is unchanged.')
  const controls = offer.unreadable
    ? button('recheckDraft', 'Check again', 'refresh-cw', 'primary mini') +
      button('revealDraft', 'Show in folder', 'folder-open', 'mini')
    : (model.pending
        ? '<span>Inspect outcome first.</span>'
        : button('restoreWork', 'Recover draft', null, 'primary mini')) +
      button('viewDraft', 'View draft', null, 'mini') +
      button('exportDraft', 'Export', null, 'mini')
  return `<section class="notice draft-notice" tabindex="-1"${offer.problem ? ' role="alert"' : ''}>${icon('history')}
    <span>${escape(message)}</span>
    <div class="actions">${controls}
    ${button('discardRecovery', 'Discard…', null, 'mini quiet')}</div></section>`
}
function recoveryRefs(r) {
  return `${r.branch}\nOriginal tip  ${r.tip}\nPlanned tip  ${r.newTip}\n${r.backup}`
}
function recoveryNotice() {
  const r = model.pending
  if (!r) return ''
  const message = r.incomplete
    ? 'The previous rewrite record is incomplete. Check the branch and Backups before retrying.'
    : r.confirmed
      ? 'Git confirmed the rewrite and backup. The local recovery record could not be removed. Inspect the outcome to dismiss it. Do not repeat the rewrite.'
      : 'A history update was interrupted. Check both refs before retrying.'
  return `<section class="notice recovery-notice">${icon('alert-circle')}<span>${escape(message)}${r.incomplete ? '' : '<code>' + escape(recoveryRefs(r)) + '</code>'}</span>
    <div class="actions">${button('acknowledge', 'Inspect outcome', 'scan-line', 'mini')}${r.incomplete ? '' : button('showPendingBackup', 'Show backup', 'archive', 'mini quiet') + button('copyRecovery', 'Copy refs and tips', 'copy', 'mini quiet')}</div></section>`
}
function render() {
  diffViewer.remember()
  sidebar()
  const welcome = model.page === 'workspace' && !model.repo
  document.body.classList.toggle('starting', welcome)
  content.classList.toggle(
    'show-history',
    model.page === 'history' && !!model.repo,
  )
  const views = {
    workspace: workspaceView,
    history: historyWorkspace.render,
    profile: profileView,
    backups: backupView,
    guide: guideView,
    settings: settingsView,
  }
  const progress = document.querySelector('.busy-line')
  progress.hidden = !model.busy
  progress.querySelector('span').textContent = model.busy
  const issue =
    model.error ||
    model.sessionWarning ||
    model.preferences?.warning ||
    model.recentWarning
  const help =
    model.error && model.checkFailed
      ? button('checkRepository', 'Check again', 'refresh-cw', 'mini') +
        button('trackedFiles', 'Tracked changes', null, 'mini quiet') +
        button('blockedGuide', 'Troubleshoot', 'book-open', 'mini quiet')
      : ''
  const controls = model.error
    ? `<div class="issue-tools">${help}${button('copyError', 'Copy error', 'copy', 'mini quiet')}</div>`
    : ''
  const alert = issue
    ? `<div class="notice issue" role="alert" tabindex="-1">${icon('alert-circle')}<span>${escape(issue)}</span>${controls}</div>`
    : ''
  content.innerHTML = `${welcome ? '' : workspaceHeader()}<div class="page">${alert}${recoveryNotice()}${draftNotice()}${views[model.page]()}</div>`
  if (model.page === 'history') historyWorkspace.mount()
  const recent = content.querySelector('#welcomeQuery')
  if (recent?.value)
    filterRecent(recent.closest('.welcome-recent'), recent.value)
  if (model.page === 'guide')
    filterGuide(content.querySelector('#guideQuery').value)
  document.querySelectorAll('button, input, select,textarea').forEach((el) => {
    el.disabled = !!model.busy || el.hasAttribute('data-block')
  })
  content.setAttribute('aria-busy', String(!!model.busy))
}
async function run(
  label,
  work,
  {
    signing = false,
    focusPlan = false,
    focusDiff = false,
    checking = false,
  } = {},
) {
  if (model.busy) return
  // Capture before an operation can switch folders and clear workspace state.
  if (model.page === 'guide') rememberGuide()
  model.repositoryCheck = null
  notices.hide()
  const previousPage = model.page
  const previousLayout = currentLayout()
  const previousFolder = model.repo?.dir
  const previousControl = document.activeElement
  const focus = previousControl?.dataset
  const action = focus?.action
  const rowRef = previousControl?.closest('.backup-item')?.dataset.ref
  const selection =
    previousControl?.selectionStart == null
      ? null
      : [
          previousControl.selectionStart,
          previousControl.selectionEnd,
          previousControl.selectionDirection,
        ]
  model.recording = null
  model.signing = signing
  model.busy = label
  model.activity++
  workClock.start()
  readStarted = null
  model.error = ''
  render()
  try {
    await work()
    if (JSON.stringify(previousLayout) !== JSON.stringify(currentLayout()))
      model.sessionWarning = await api.layout(
        currentLayout(),
        historyWorkspace.session(),
      )
  } catch (error) {
    const dialog = [labelDialog, folderLocation, modal, repositories].find(
      (el) => el.open,
    )
    if (dialog) dialog.querySelector('.modal-error').textContent = error.message
    else {
      model.error = error.message
      model.checkFailed = checking
      content.scrollTop = 0
    }
  } finally {
    workClock.stop()
    model.busy = ''
    model.signing = false
    render()
    let target
    if (model.error) target = content.querySelector('[role="alert"]')
    else if (model.page === 'profile' && model.draft?.conflict)
      target = content.querySelector('.profile-conflict')
    else if (focusPlan) target = content.querySelector('#plan, .edit-review h2')
    else if (focusDiff) target = historyWorkspace.patchTarget()
    else if (focus?.h === 'source')
      target = document.querySelector('.source[aria-current]')
    else if (previousControl?.id === 'historyScope')
      target = content.querySelector('#historyScope')
    if (
      !target &&
      (model.page !== previousPage || previousFolder !== model.repo?.dir)
    )
      target = content.querySelector('h1')
    if (
      !target &&
      previousControl?.id &&
      previousControl.matches('input,textarea,select')
    ) {
      const input = document.getElementById(previousControl.id)
      if (input?.value === previousControl.value && !input.disabled) {
        target = input
        if (selection && input.selectionStart !== null)
          input.setSelectionRange(...selection)
      }
    }
    if (!target && action) {
      const root = repositories.open ? repositories : content
      const controls = root.querySelectorAll('[data-action="' + action + '"]')
      target =
        Array.from(controls).find((control) =>
          rowRef
            ? control.closest('.backup-item')?.dataset.ref === rowRef
            : control.dataset.index === focus.index,
        ) || document.querySelector('#updateStatus button')
    }
    if (!target && focus) {
      for (const key of ['section', 'channel', 'switch', 'binding', 'option']) {
        if (focus[key]) {
          const scope = focus.scope ? '[data-scope="' + focus.scope + '"]' : ''
          target = content.querySelector(
            '[data-' + key + '="' + focus[key] + '"]' + scope,
          )
          break
        }
      }
    }
    if (folderLocation.open) locationPath.focus()
    else if (modal.open) modal.querySelector('#branchName').focus()
    else if (target) {
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'nearest' })
    }
  }
}
async function page(name) {
  model.page = name
  content.scrollTop = 0
  if (name === 'settings') readSettings(await api.settings())
  if (name === 'history') await historyWorkspace.open()
  if (
    name === 'profile' &&
    model.repo &&
    !model.recoveryDraft &&
    !model.keys &&
    !model.draft?.importedProgram
  ) {
    if (!model.draft) resetDraft()
    await discoverKeys({ automatic: true })
  }
  if (name === 'backups' && model.repo) {
    model.backups = null
    model.backups = await api.backups()
  }
  announce(pages[name])
}
async function selectRepository(method, arg) {
  const state = await api[method](
    ...(arg === undefined ? [] : [arg]),
    draftSnapshot(),
  )
  if (!state) return
  if (folderLocation.open) folderLocation.close()
  const previous = model.repo?.dir
  if (previous && model.recent.some(({ dir }) => dir === previous)) {
    const view = historyWorkspace.session()
    if (view?.count && model.draftKey)
      folderViews.set(previous, { key: model.draftKey, view })
  }
  model.draft = null
  historyWorkspace.reset()
  adopt(state)
  resetPlan()
  if (state.repo) resetDraft()
  model.backups = null
  backupList.reset()
  guideMemory = null
  if (!state.repo) {
    model.keys = null
    model.proof = ''
    await page('workspace')
    return
  }
  const saved = folderViews.get(state.repo.dir)
  folderViews.delete(state.repo.dir)
  if (
    saved &&
    saved.key === model.draftKey &&
    !model.recoveryDraft &&
    !model.pending
  )
    model.historyView = saved.view
  await page(
    ['profile', 'backups'].includes(model.page) ? model.page : 'history',
  )
  announce('Opened ' + state.repo.name)
}
function settingsSection(section) {
  const query = content.querySelector('#settingsQuery')
  if (query) query.value = ''
  return run('Opening settings…', async () => {
    model.section = section
    await page('settings')
    if (section === 'updates' && model.update.available)
      model.dismissed = model.update.available.version
  })
}
async function showBackup(record) {
  if (!record?.backup) return
  await run('Reading backups…', () => page('backups'))
  if (!model.error) backupList.locate({ ref: record.backup, tip: record.tip })
}
const actions = {
  goTo: () => historyWorkspace.finder('jump'),
  findActions: () => historyWorkspace.finder('actions'),
  resumeEditor,
  toggleGuide,
  contextHelp: showContextHelp,
  inspectSigning: () => signingReview.show(model.result || model.review),
  inspectReplacements: () =>
    signingReview.show(model.result || model.review, 'replace'),
  copyPlan: () => {
    const plan = content.querySelector('#plan')
    if (!plan) return
    const rows = [...plan.querySelectorAll('.stat, .details > div')].map(
      (el) => {
        const [a, b] = el.children
        return el.matches('.stat')
          ? b.textContent + ' · ' + a.textContent
          : a.textContent + ' · ' + b.textContent
      },
    )
    const summary = [
      plan.querySelector('h2').textContent,
      ...rows,
      plan.querySelector('.notice span')?.textContent,
    ].filter(Boolean)
    return copyWorkspaceText(summary.join('\n'), 'Signing summary')
  },
  copyPath: () => copyWorkspaceText(model.repo?.dir, 'Repository path'),
  showInFolder: () => run('Locating the repository…', () => api.showInFolder()),
  copyHistoryView,
  copyBranch: () => copyWorkspaceText(model.repo?.branch, 'Branch name'),
  copyError: () => copyWorkspaceText(model.error, 'Error message'),
  blockedGuide: () =>
    openGuideTopic(guideTopics.findIndex((topic) => topic.key === 'blocked')),
  copyRecovery: () => {
    if (model.pending && !model.pending.incomplete)
      return copyWorkspaceText(recoveryRefs(model.pending), 'Refs and tips')
  },
  copyCheckedTip: () =>
    copyWorkspaceText(model.repositoryCheck?.tip, 'Commit ID'),
  trackedFiles: trackedFiles.show,
  checkRepository: () =>
    run(
      'Checking the current branch and tracked changes…',
      async () => {
        if (!model.repo) return
        const check = await api.checkRepository()
        if (model.page !== 'workspace') await page('workspace')
        else content.scrollTop = 0
        model.repo.branch = shortBranch(check.branch)
        if (check.expired) model.review = null
        historyWorkspace.checkHead(check.branch, check.tip)
        model.repositoryCheck = { ...check, time: new Date() }
        announce('Repository checks passed on ' + model.repo.branch)
      },
      { checking: true },
    ),
  workspace: () => run('Opening overview…', () => page('workspace')),
  history: () => run('Reading local history…', () => page('history')),
  historyAt: (index) =>
    run('Opening original history…', async () => {
      if (!(await historyWorkspace.discard())) return
      const { tip, ref } = model.backups[index]
      await historyWorkspace.showAt(tip, ref)
      await page('history')
    }),
  settings: () => run('Opening settings…', () => page('settings')),
  guide: () => run('Opening history guide…', () => page('guide')),
  toggleRail: () =>
    run('Saving layout…', () => {
      model.collapsed = !model.collapsed
    }),
  check: () => updateCommand('check'),
  download: () => updateCommand('download'),
  cancelUpdate: () => updateCommand('cancelUpdate'),
  runningNotes: () => showNotes(false),
  offeredNotes: () => showNotes(true),
  closeNotes: () => document.querySelector('#releaseNotes').close(),
  later: () => updateCommand('later'),
  install: () =>
    run('Preparing the update…', async () => {
      if (await api.install(false)) toast('Restarting Git Autopen…')
    }),
  reveal: () => run('Verifying the download…', () => api.install(true)),
  dismissUpdate: () => {
    model.dismissed = model.update.available.version
    updateNotice()
  },
  bug: () => openLink('bug'),
  idea: () => openLink('idea'),
  releases: () => openLink('releases'),
  refreshLog: () =>
    run('Reading diagnostics…', async () => readSettings(await api.settings())),
  copyLog: () =>
    run('Copying diagnostics…', async () => {
      await api.copy(visibleDiagnostics())
      toast('Diagnostics copied.')
    }),
  reset: () => editSettings('reset'),
  resetShortcuts: () => editSettings('resetShortcuts'),
  exportPreferences: () => saveFile('exportPreferences', 'Preferences'),
  importPreferences: () => editSettings('importPreferences'),
  retryDraft: () => saveDraft(),
  recheckDraft: async () => {
    await run('Checking the recovery copy…', async () => {
      try {
        model.recoveryDraft = await api.recheckDraft()
      } catch (error) {
        model.recoveryDraft = { ...model.recoveryDraft, problem: error.message }
      }
    })
    if (!model.error) revealDraftNotice()
  },
  revealDraft: () =>
    run('Locating the recovery copy…', () => api.revealDraft()),
  restoreWork: () => restoreWork(false),
  viewCurrentDraft: () => {
    const draft = draftSnapshot()
    if (draft) draftPreview.show(draft, 'Current draft')
  },
  viewDraft: async () => {
    let draft
    await run('Reading saved draft…', async () => {
      if (model.recoveryDraft && !model.recoveryDraft.unreadable)
        draft = await api.readDraft()
    })
    if (draft) draftPreview.show(draft)
  },
  importDraft: () => restoreWork(true),
  exportDraft: () =>
    run('Exporting draft…', async () => {
      const draft = draftSnapshot()
      if (!model.recoveryDraft && !draft)
        throw new Error('Make a change before exporting a draft.')
      if (await api.exportDraft(draft)) toast('Draft exported.')
    }),
  discardRecovery: () =>
    run('Checking recovery copy…', async () => {
      if (!(await api.discardRecovery())) return
      model.recoveryDraft = null
      if (model.page === 'profile') await page('profile')
    }),
  exportProfile: () => saveFile('exportProfile', 'Signing profile'),
  importProfile: () =>
    run('Reading signing profile…', async () => {
      if (model.draft?.dirty && !(await api.discardDraft())) return
      const draft = await api.importProfile()
      if (!draft) return
      resetPlan()
      historyWorkspace.clearReview()
      model.keys = null
      model.draft = { ...draft, picked: '' }
      markDraftEdited()
      if (draft.mode === 'ssh-select') await discoverKeys({ automatic: true })
      toast('Profile loaded for review. Save to apply it.')
    }),
  pick: () => run('Choosing a repository…', () => selectRepository('pick')),
  location: showLocation,
  cancelLocation: () => folderLocation.close(),
  closeRepository: () =>
    run('Closing repository…', () => selectRepository('closeRepository')),
  repositories: showRepositories,
  pinRecent: togglePin,
  editRecentLabel,
  cancelLabel: () => labelDialog.close(),
  forgetRecent: (index) =>
    run('Updating recent repositories…', async () => {
      const result = await api.forgetRecent(model.recent[index].dir)
      if (!result) return
      adoptRecent(result)
      toast('Removed from recent repositories.')
    }),
  recent: (index) =>
    run('Opening repository…', () =>
      selectRepository('recent', model.recent[index].dir),
    ),
  profile: () => run('Opening profile…', () => page('profile')),
  keepProfileEdits: () => {
    const d = model.draft
    if (!d?.conflict) return
    d.conflict = false
    model.error = ''
    markDraftEdited()
    render()
    document.querySelector('#identityName')?.focus()
  },
  reloadDraft: () =>
    run('Reloading profile…', async () => {
      if (model.draft?.dirty && !(await api.discardDraft())) return
      resetPlan()
      historyWorkspace.clearReview()
      adopt(await api.reloadProfile())
      resetDraft()
      await discoverKeys({ automatic: true })
    }),
  backups: () => run('Reading backups…', () => page('backups')),
  copyTip: (index) => copyWorkspaceText(model.backups[index].tip, 'Commit ID'),
  compareBackup: (index) =>
    run(
      'Comparing backup with HEAD…',
      async () => {
        await historyWorkspace.compareBackup(model.backups[index].tip)
        await page('history')
      },
      { focusDiff: true },
    ),
  clearBackups: backupList.clear,
  restoreBackupFilters: backupList.restoreFilters,
  olderBackup: backupList.older,
  newerBackup: backupList.newer,
  backupFilters: backupList.toggleFilters,
  showPinnedBackup: backupList.showPin,
  showBackupSource: () =>
    backupList.locate({ ref: model.reversal.backup, tip: model.reversal.tip }),
  showPendingBackup: () => showBackup(model.pending),
  showLastBackup: () => showBackup(model.reversal),
  showSignedBackup: () => showBackup(model.result),
  pinBackup: backupList.pin,
  unpinBackup: () => backupList.pin(),
  inspectBackup: backupList.inspect,
  comparePreviousBackup: backupList.comparePrevious,
  compareSaved: backupList.compare,
  prevBackups: () => backupList.update(-1),
  nextBackups: () => backupList.update(1),
  reverse: () =>
    run('Checking the current tip and its backup…', async () => {
      try {
        const state = await api.reverse()
        if (!state) return
        adopt(state)
        historyWorkspace.reset()
        resetPlan()
        await refreshAfterWrite(
          'History restored. The previous tip is backed up.',
          () => page('backups'),
        )
      } catch (error) {
        resetPlan()
        adopt(await api.state())
        throw error
      }
    }),
  preview: previewAction,
  apply: () =>
    run(
      'Reviewing and signing history. Check for a GnuPG or SSH prompt…',
      async () => {
        try {
          if (!model.review || previewRestriction()) return
          const result = await api.apply()
          if (result) {
            adopt(await api.state())
            historyWorkspace.reset()
            model.review = null
            model.result = result
            toast('History signed and backup created.')
          }
        } catch (error) {
          resetPlan()
          adopt(await api.state())
          throw error
        }
      },
      { signing: true, focusPlan: true },
    ),
  acknowledge: () =>
    run('Checking branch and backup…', async () => {
      const state = await api.acknowledge()
      if (state) {
        adopt(state)
        resetPlan()
        historyWorkspace.invalidate(
          'The branch may have changed. Your edits are intact. Check the current tip before reviewing again.',
        )
        await refreshAfterWrite(
          'Record dismissed. History unchanged.',
          async () => {
            if (model.page === 'history' || model.page === 'backups')
              await page(model.page)
          },
        )
      }
    }),
  keys: () => run('Reading local signing keys…', () => discoverKeys()),
  publicKey: () =>
    run('Choosing an SSH public key…', () => discoverKeys({ picked: true })),
  useDiscovered: () => {
    useSigningKey(currentKey())
    render()
  },
  copyPublicKey: () =>
    run('Reading the public key…', async () => {
      await api.copyPublicKey(model.draft)
      toast(
        'Public key copied. Register it as a signing key with your Git host.',
      )
    }),
  keyIdentity: () => {
    const identity = signingKeys.uid(currentKey(), model.draft.email)
    if (identity) {
      Object.assign(model.draft, identity)
      markDraftEdited()
      render()
    }
  },
  testSign: () =>
    run('Testing your key. Check for a GnuPG or SSH prompt…', async () => {
      model.proof = ''
      await api.testSign(model.draft)
      model.proof = JSON.stringify(model.draft)
      announce('Test signature verified. No repository changes.')
    }),
  program: () =>
    run('Choosing GnuPG…', async () => {
      const program = await api.program()
      if (program) {
        markDraftEdited()
        model.draft.mode = 'pick'
        model.draft.picked = program
        model.keys = null
        await discoverKeys()
      }
    }),
  clearRecent: () =>
    run('Clearing recent repositories…', async () => {
      const result = await api.clearRecent()
      if (!result) return
      adoptRecent(result)
      toast('Recent list cleared.')
    }),
  copy: (index) =>
    copyWorkspaceText(model.backups[index].ref, 'Backup reference'),
  recover: (index) => {
    recovery = model.backups[index]
    modal.querySelector('.modal-error').textContent = ''
    const input = document.querySelector('#branchName')
    modal.querySelector('#recoveryTip').textContent = recovery.tip
    input.value = 'recovery/' + recovery.tip.slice(0, 12)
    modal.showModal()
    input.focus()
    input.select()
  },
  cancel: () => modal.close(),
}
content.addEventListener(
  'toggle',
  (event) => {
    if (event.target.classList.contains('guide-block')) guideLabel()
  },
  true,
)
repositories.addEventListener('close', () => {
  if (!repositories.open) repositories.replaceChildren()
})
document.addEventListener('click', (event) => {
  if (model.busy) return
  if (
    repositories.open &&
    event.target.closest('#repositories button') &&
    !event.target.closest(
      '[data-action=pinRecent], [data-action=editRecentLabel]',
    )
  )
    repositories.close()
  if (model.page === 'history' && historyWorkspace.click(event)) return
  const el = event.target.closest('button')
  if (!el || model.busy || el.getAttribute('aria-disabled') === 'true') return
  if (el.dataset.keytype) return selectKeyType(el.dataset.keytype)
  if (el.dataset.signing) return signingControl(el)
  const { section, channel, binding } = el.dataset
  if (binding) {
    model.recording = model.recording === binding ? null : binding
    model.error = ''
    render()
    content.querySelector('[data-binding="' + binding + '"]').focus()
    if (model.recording)
      announce(
        'Press a shortcut for ' +
          commandNames[binding] +
          ', or Escape to cancel.',
      )
    return
  }
  if (section) return settingsSection(section)
  if (channel) {
    editSettings('preferences', 'global', 'channel', channel)
    return
  }
  if (el.dataset.switch) {
    const key = el.dataset.switch
    editSettings('preferences', 'global', key, !model.preferences.global[key])
    return
  }
  if (el.dataset.page) {
    run('Opening ' + pages[el.dataset.page] + '…', () => page(el.dataset.page))
    return
  }
  if (el.dataset.action) actions[el.dataset.action]?.(Number(el.dataset.index))
})
document.addEventListener('input', (event) => {
  if (event.target.id === 'branchName') {
    modal.querySelector('.modal-error').textContent = ''
    return
  }
  if (event.target.id === 'folderQuery' || event.target.id === 'welcomeQuery')
    return filterRecent(
      event.target.closest('#repositories, .welcome-recent'),
      event.target.value,
    )
  if (event.target.matches('#backupQuery,#backupFrom,#backupThrough'))
    return backupList.filterChanged(event.target)
  if (event.target.id === 'guideQuery') return filterGuide(event.target.value)
  if (model.page === 'history') historyWorkspace.input(event.target)
  if (event.target.form?.id === 'profileForm' && event.target.name) {
    model.draft[event.target.name] = event.target.value
    markDraftEdited()
    refreshSigningFields(event.target)
  }
})
document.addEventListener('change', (event) => {
  if (event.target.id === 'windowZoom') return zoom(Number(event.target.value))
  if (event.target.matches('.pin-order')) return movePin(event.target)
  if (event.target.matches('#currentBackups,#latestBackup,#distinctBackups'))
    return backupList.filterChanged(event.target)
  if (model.page === 'history') historyWorkspace.change(event.target)
  if (event.target.id === 'identityPicker' && event.target.value !== '')
    return chooseIdentity(Number(event.target.value))
  if (event.target.id === 'matchField') {
    render()
    document.querySelector('#matchField')?.focus()
    return
  }
  const { scope, option } = event.target.dataset
  if (option) {
    editSettings('preferences', scope, option, event.target.value || null)
    return
  }
  if (event.target.id === 'localKey' && event.target.value) {
    useSigningKey(
      model.keys.keys.find((key) => key.fingerprint === event.target.value),
    )
    render()
    document.querySelector('#localKey').focus()
  }
  if (event.target.id === 'programMode') {
    model.keys = null
    render()
    document.querySelector('#programMode').focus()
  }
})
document.addEventListener('submit', (event) => {
  if (event.target.method === 'dialog') return
  event.preventDefault()
  if (event.target.id === 'locationForm') return openFolder(locationPath.value)
  if (model.page === 'history') historyWorkspace.submit(event.target)
  if (event.target.id === 'profileForm')
    run('Validating the key and saving the profile…', async () => {
      if (model.draft.conflict) return
      resetPlan()
      let saved
      try {
        saved = await api.save(model.draft)
      } catch (error) {
        historyWorkspace.clearReview()
        adopt(await api.state())
        if (model.draft.conflict) {
          model.draft.conflict = error.message
          return
        }
        throw error
      }
      if (!saved) return
      historyWorkspace.clearReview()
      adopt(saved)
      resetDraft()
      await refreshAfterWrite(
        saved.saveNotice || 'Signing profile saved.',
        () => page(historyWorkspace.hasEditor() ? 'history' : 'workspace'),
      )
    })
  if (event.target.id === 'recoveryForm') {
    const name = document.querySelector('#branchName').value
    run('Creating recovery branch…', async () => {
      const status = await api.recover(recovery.ref, recovery.tip, name)
      modal.close()
      historyWorkspace.branchCreated(name, recovery.tip)
      toast(branchOutcome(status, name))
    })
  }
})
const mac = /Mac/.test(navigator.platform)
window.addEventListener('focus', historyWorkspace.observe)
const cancelRead = document.querySelector('#cancelRead')
let readTimer,
  readStarted = null
// Answering a native dialog is not work. Restart the clock when it closes.
api.onDialog((open) => {
  workClock.stop()
  if (!open && model.busy) workClock.start()
})
api.onInstalled((version) => toast('Updated to Git Autopen v' + version + '.'))
api.onInstallProgress((percent) => {
  if (!model.busy) return
  model.busy =
    percent === 100
      ? 'Verifying both packages…'
      : 'Saving a recovery copy · ' + percent + '%'
  document.querySelector('.busy-line span').textContent = model.busy
})
api.onReading((id) => {
  clearTimeout(readTimer)
  cancelRead.hidden = true
  cancelRead.onclick = null
  if (!id) {
    document.querySelector('.busy-line').append(cancelRead)
    return
  }
  // A modal makes the normal progress bar inert. Keep Cancel reachable
  // inside the active dialog, even outside the main busy state.
  if (historyFinder.isOpen())
    document.querySelector('#finderClose').before(cancelRead)
  else if (document.querySelector('#trackedFiles').open)
    document.querySelector('#trackedClose').before(cancelRead)
  else if (document.querySelector('#tipComparison[open]'))
    document.querySelector('#closeComparison').before(cancelRead)
  cancelRead.disabled = false
  cancelRead.onclick = () => {
    cancelRead.disabled = true
    api.cancelRead(id)
  }
  // Keep the delay once per operation, including a sequence of short pages.
  if (!model.busy || readStarted === null) readStarted = performance.now()
  const remaining = 200 - (performance.now() - readStarted)
  if (remaining <= 0) cancelRead.hidden = false
  else
    readTimer = setTimeout(() => {
      if (!cancelRead.disabled) cancelRead.hidden = false
    }, remaining)
})
api.onSpelling(spellingChanged)
api.onUpdate((update) => {
  const previous = model.update
  model.update = update
  if (model.preferences)
    Object.assign(model.preferences.global, update.permissions, {
      channel: update.channel,
    })
  if (model.busy) return
  updateNotice()
  if (model.page === 'settings') refreshSettingsPolicy(previous)
  const status = document.querySelector('#updateStatus')
  if (status) {
    if (previous?.channel !== update.channel) {
      for (const control of document.querySelectorAll('[data-channel]'))
        control.ariaPressed = String(control.dataset.channel === update.channel)
      document.querySelector('.switch-pending').hidden =
        update.running === update.channel
    }
    for (const [key, value] of Object.entries(update.permissions)) {
      if (previous?.permissions[key] !== value)
        document.querySelector('[data-switch="' + key + '"]').ariaChecked =
          String(value)
    }
    refreshStatus(status, previous)
  }
})
document.addEventListener('focusout', (event) => {
  if (
    !model.recording ||
    event.target.dataset?.binding !== model.recording ||
    event.target.getAttribute('aria-pressed') !== 'true'
  )
    return
  const binding = model.recording
  model.recording = null
  event.target.setAttribute('aria-pressed', 'false')
  event.target.querySelector('kbd').textContent = shortcutLabel(
    model.preferences.global.shortcuts[binding],
  )
})
document.addEventListener(
  'keydown',
  (event) => {
    if (event.defaultPrevented || event.isComposing) return
    const change = windowTools.zoomKey(event, mac)
    if (change && model.zoomLevels) {
      const combination = shortcutCombination(event)
      if (
        (combination && (shortcutOwner(combination) || model.recording)) ||
        (event.target.id === 'findShortcut' &&
          event.target.ariaPressed === 'true')
      )
        return
      event.preventDefault()
      event.stopPropagation()
      return zoom(change)
    }
    if (
      event.key === 'F5' &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey
    ) {
      event.preventDefault()
      event.stopPropagation()
      if (model.busy || event.repeat || model.recording) return
      const dialog =
        event.target.closest?.('dialog[open]') ||
        document.querySelector('dialog[open]')
      const selector = windowTools.refreshSelector(model.page, dialog)
      const control = selector && (dialog || content).querySelector(selector)
      if (
        control?.offsetWidth &&
        control.getAttribute('aria-disabled') !== 'true'
      )
        control.click()
      return
    }
    if (
      event.key === 'Escape' &&
      !event.repeat &&
      !event.isComposing &&
      !cancelRead.hidden &&
      !cancelRead.disabled &&
      cancelRead.onclick &&
      (!document.querySelector('dialog[open]') ||
        cancelRead.closest('dialog[open]'))
    ) {
      event.preventDefault()
      event.stopPropagation()
      cancelRead.click()
    }
  },
  true,
)
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || document.querySelector('dialog[open]')) return
  if (!model.busy && model.page === 'backups' && backupList.key(event)) {
    event.preventDefault()
    return
  }
  if (!model.busy && model.page === 'history' && historyWorkspace.key(event)) {
    event.preventDefault()
    return
  }
  if (!model.busy && model.page === 'guide' && guideKey(event)) {
    event.preventDefault()
    return
  }
  if (model.busy || event.repeat || event.isComposing || !model.preferences)
    return
  const recording = model.recording
  if (
    !recording &&
    event.key === 'F1' &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  ) {
    event.preventDefault()
    return showContextHelp()
  }
  if (recording && event.key === 'Escape') {
    event.preventDefault()
    model.recording = null
    render()
    content.querySelector('[data-binding="' + recording + '"]').focus()
    return
  }
  if (recording && ['Backspace', 'Delete'].includes(event.key)) {
    event.preventDefault()
    assignShortcut(recording, '')
    return
  }
  const combination = shortcutCombination(event)
  if (!combination) return
  const bound = shortcutOwner(combination)
  if (!bound && !recording && combination === 'F') {
    const query = content.querySelector(
      '#guideQuery,#backupQuery,#welcomeQuery',
    )
    if (query) {
      event.preventDefault()
      query.focus()
      query.select()
      return
    }
  }
  const action =
    bound ||
    { K: 'findActions', P: 'goTo', 'Shift+O': 'repositories', L: 'location' }[
      combination
    ]
  if (!action && !recording) return
  event.preventDefault()
  if (recording) assignShortcut(recording, combination)
  else actions[action]()
})
run('Loading workspace…', async () => {
  const state = await api.state()
  adopt(state)
  model.version = state.version
  model.zoomLevels = state.zoomLevels
  model.dictionaries = state.dictionaries
  model.historyView = state.historyView
  Object.assign(model, state.layout)
  if (model.page === 'history') await historyWorkspace.open()
  if (model.page === 'profile' && model.repo && !model.recoveryDraft) {
    if (!model.draft) resetDraft()
    await discoverKeys({ automatic: true })
  }
  if (model.page === 'backups' && model.repo)
    model.backups = await api.backups()
}).then(() => {
  if (model.version) api.started()
})
