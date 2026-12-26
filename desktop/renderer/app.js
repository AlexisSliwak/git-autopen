'use strict'

const api = window.autopen
const content = document.querySelector('#content')
const modal = document.querySelector('#modal')
const repositories = document.querySelector('#repositories')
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
  recoveryDraft: null,
  keys: null,
  busy: '',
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
let recovery, toastTimer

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
    document.querySelector('#draftProblem').hidden = true
  }
  const { preferences, update, sessionWarning, logWarning, diagnostics } = state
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
    readSettings(await api[method]())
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
function toast(message) {
  const el = document.querySelector('#toast')
  el.textContent = message
  el.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    el.hidden = true
  }, 3500)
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
    model.draft.dirty = true
    const discard = document.querySelector('#discardProfile')
    if (discard) discard.hidden = false
    historyWorkspace.changedDraft()
  } else scheduleDraft()
}
let draftTimer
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
  // Continuous typing must still reach disk. Clear finished work promptly.
  if (immediate) clearTimeout(draftTimer)
  else if (draftTimer) return
  draftTimer = setTimeout(saveDraft, immediate ? 0 : 250)
}
async function saveDraft() {
  clearTimeout(draftTimer)
  draftTimer = null
  const key = model.draftKey
  if (!key || model.recoveryDraft) return
  const warning = document.querySelector('#draftProblem')
  try {
    await api.saveDraft(key, draftSnapshot())
    if (key === model.draftKey) warning.hidden = true
  } catch (error) {
    if (key !== model.draftKey) return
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
function recentFolders(manage = false) {
  return recentEntries()
    .map(({ name, dir, index, pinned }) => {
      const current = dir === model.repo?.dir
      const duplicate = model.recent.some(
        (other) => other.dir !== dir && other.name === name,
      )
      const label = escape(duplicate ? dir : name)
      const entry = `<button type="button" class="recent-btn${duplicate ? ' same-name' : ''}" title="${escape(dir)}" data-action="recent" data-index="${index}" ${current ? 'aria-current="true" disabled data-block' : ''}>
      ${pinned ? glyph('pin') : icon('folder-git-2')}<span><bdi>${escape(name)}</bdi><bdi class="folder-path">${escape(dir)}</bdi></span>${current ? icon('check') : glyph('arrow')}</button>`
      if (!manage) return entry
      const pin = pinned ? 'Unpin repository' : 'Pin repository'
      return `<div class="recent-entry">${entry}
      <button class="icon-button recent-pin" data-action="pinRecent" data-index="${index}" aria-label="${pin} ${label}" aria-pressed="${!!pinned}" title="${pin}">${glyph('pin')}</button>
      <button class="icon-button" data-action="forgetRecent" data-index="${index}" aria-label="Remove ${label} from recent repositories" title="Remove from recent repositories">${icon('x')}</button>
    </div>`
    })
    .join('')
}
function showRepositories() {
  const query = repositories.querySelector('#folderQuery')?.value || ''
  repositories.innerHTML = `<div class="modal-head"><h2>Repositories</h2>
    <button class="icon-button" aria-label="Close">${icon('x')}</button></div>
    ${
      model.recent.length
        ? `${model.recent.length > 1 ? `<label class="list-filter">${glyph('search')}<input id="folderQuery" type="search" autocomplete="off" spellcheck="false" autofocus aria-label="Filter recent repositories" placeholder="Filter by name or path" value="${escape(query)}"></label>` : ''}
      <p>Pin up to seven folders to keep them on this list.</p><div id="folderRows">${recentFolders(true)}</div>
      <p id="noFolders" role="status" hidden>No matching repositories. Open a folder or clear the filter.</p>`
        : '<p>Open a local folder to get started.</p>'
    }
    <p class="modal-error" role="alert"></p>
    <div class="actions">${model.repo ? button('closeRepository', 'Close repository', null, 'quiet') : ''}${openControl(model.recent.length < 2)}</div>`
  if (query) filterRecent(query)
  if (!repositories.open) repositories.showModal()
}
function filterRecent(query) {
  const tokens = query.trim().toLowerCase().split(/\s+/)
  let count = 0
  for (const row of repositories.querySelectorAll('.recent-entry')) {
    const { dir } = model.recent[row.querySelector('.recent-btn').dataset.index]
    row.hidden = !tokens.every((term) => dir.toLowerCase().includes(term))
    if (!row.hidden) count++
  }
  repositories.querySelector('#noFolders').hidden = count > 0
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
repositories.addEventListener('keydown', (event) => {
  if (
    model.busy ||
    event.isComposing ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey
  )
    return
  const input = repositories.querySelector('#folderQuery')
  const rows = [
    ...repositories.querySelectorAll(
      '.recent-entry:not([hidden]) .recent-btn:enabled',
    ),
  ]
  const i = rows.indexOf(event.target)
  if (input && event.target === input && event.key === 'Enter') {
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
})
function goToButton() {
  const hint = shortcutOwner('P') ? 'Go to' : 'Go to · ' + shortcutLabel('P')
  return `<button type="button" class="button mini quiet" data-action="goTo" aria-haspopup="dialog" title="${hint}">${glyph('search')}Go to</button>`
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
  document.title = 'Git Autopen · ' + channel + ' ' + version.textContent
  updateNotice()
}
function openControl(inDialog = false) {
  const key = model.preferences?.global.shortcuts.pick
  return `<button type="button" class="button primary open-folder" data-action="pick" ${inDialog ? 'autofocus' : ''}>
    ${icon('folder-open')}Open repository${inDialog ? '' : `<kbd id="shortcut" ${key ? '' : 'hidden'}>${escape(shortcutLabel(key))}</kbd>`}</button>`
}
function workspaceHeader() {
  const inHistory = model.page === 'history' && model.repo
  const label = model.repo?.name || 'Repositories'
  return `<header class="topbar">
    <button class="icon-button" id="toggleRail" data-action="toggleRail" title="Toggle sidebar" aria-label="Toggle sidebar" aria-controls="rail" aria-expanded="${!model.collapsed}">${icon('panel-left')}</button>
    <button class="repo-switch" data-action="repositories" aria-haspopup="dialog" aria-label="Switch repository, ${escape(model.repo?.dir || label)}" title="${escape(model.repo?.dir || 'Switch repository')}">
      ${icon('folder-git-2')}<bdi>${escape(label)}</bdi>${glyph('fold')}</button>
    ${inHistory ? historyWorkspace.header() : `<span class="grow"></span>${goToButton()}${openControl()}`}
  </header>`
}
function welcomeView() {
  return `<div class="welcome">
    <section class="cover">
      <div class="brand"><img src="icon.png" width="34" height="34" alt=""><strong>Git Autopen</strong></div>
      <img class="cover-art" src="assets/ink.svg" alt="">
      <div class="edition">${escape(labelChannel(model.update?.running))}${model.version ? ' · v' + escape(model.version) : ''}</div>
    </section>
    <section class="welcome-body">
      <div class="welcome-tools">${goToButton()}${button('guide', 'History guide', 'book-open', 'mini quiet')}${button('settings', 'Settings', 'sliders', 'mini quiet')}</div>
      <div class="hero">
        <h1 tabindex="-1">Open a Git repository</h1>
        <p>Explore the graph, compare changes and edit or sign commits in a trusted local folder.</p>
        ${openControl()}
        ${
          model.recent.length
            ? `<div class="welcome-recent"><h2>Recent repositories</h2>${recentFolders(true)}</div>`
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
    : '<p class="pad hint">Choose the historical name, email and key to use for signing. You can explore and edit unsigned commits without a key.</p>'
  return `<section class="hero overview">
    <div class="eyebrow">${icon('git-branch')}<bdi>${escape(repo.branch || 'Detached HEAD')}</bdi></div>
    <h1 tabindex="-1"><bdi>${escape(repo.name)}</bdi></h1><p class="mono">${escape(repo.dir)}</p>
    <div class="hero-actions">${button('history', 'Explore history', 'git-branch', plan ? '' : 'primary')}${p ? button('preview', plan ? 'Refresh preview' : 'Preview history', 'scan-line') : button('profile', 'Set up signing profile', 'key-round')}</div></section>
    ${plan ? planView(plan) : ''}
    <div class="lower">
    <section class="panel">${panelHead('Signing workspace', 'key-round', button('profile', p ? 'Edit profile' : 'Signing profile', null, 'mini quiet'))}${profile}</section>
    <section class="panel">${panelHead('Backups', 'archive')}<div class="pad"><p class="hint">${model.reversal ? 'Review the last rewrite and its saved tip.' : 'Each rewrite saves the original branch tip. Browse it or create a recovery branch.'}</p>
    ${button('backups', 'View backup history', 'history', 'mini')}</div></section></div>`
}
function planView(s) {
  const done = !!s.newTip
  const signing = model.signing && !done
  const warning = s.replacements
    ? `<div class="notice">${icon('alert-circle')}<span>${done ? 'Replaced' : 'This will replace'} signatures on ${s.replacements} matching commit(s) that did not verify with this key. They may be valid signatures from another key.</span></div>`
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
    ? button('backups', 'View backup history', 'archive')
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
  <div class="result-actions">${action}</div></div></section>`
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
function backupView() {
  const heading = title(
    'Backups',
    'Inspect original branch tips saved before a rewrite.',
  )
  if (!model.repo)
    return (
      heading +
      empty(
        'archive',
        'Choose a repository first',
        'Each repository has its own backup history.',
        openButton(),
      )
    )
  const last = model.reversal
  const canReverse =
    last &&
    !model.pending &&
    !historyWorkspace.hasEditor() &&
    model.backups?.some((b) => b.ref === last.backup && b.tip === last.tip)
  const action = last?.redo ? 'Redo rewrite' : 'Undo rewrite'
  const reversible = canReverse
    ? `<section class="notice good">${icon('history')}<span><strong>${escape(shortBranch(last.branch))}</strong> · Restore <code>${escape(last.tip.slice(0, 12))}</code> from <code>${escape(last.newTip.slice(0, 12))}</code>\nOnly the last rewrite in this session can be reversed. The current tip will be backed up.</span>${button('reverse', action + '…', 'history', 'mini')}</section>`
    : ''
  const rows =
    model.backups === null
      ? '<div class="list-empty"><h2>Backup history unavailable</h2><p>Refresh to try reading the backup refs again.</p></div>'
      : model.backups
          .map((b, i) => {
            const [stamp, ...segments] = b.ref
              .replace(/^refs\/git-autopen\/backups\//, '')
              .split('/')
            const nanos = stamp.split('-')[0]
            const date = /^\d{16,20}$/.test(nanos)
              ? formatBackupDate(new Date(Number(BigInt(nanos) / 1000000n)))
              : ''
            return `<article class="backup-item"><div class="backup-meta"><h3>${icon('git-branch')} ${escape(segments.join('/') || b.ref)}</h3><p>${escape(date)}</p></div><code>${escape(b.ref)}</code><code>${escape(b.tip)}</code><div class="actions"><button class="button mini" data-action="historyAt" data-index="${i}">${icon('history')}Browse</button><button class="button mini" data-action="recover" data-index="${i}">${icon('git-branch')}Create recovery branch</button><button class="button quiet mini" data-action="copy" data-index="${i}">${icon('copy')}Copy ref</button></div></article>`
          })
          .join('')
  return (
    heading +
    reversible +
    `<section class="panel">${panelHead(model.repo.name, 'archive', button('backups', 'Refresh', 'refresh-cw', 'mini quiet'))}${rows || '<div class="list-empty"><span class="tile">' + icon('archive') + '</span><h2>No backups yet</h2><p>Applying an edit or a signing plan saves the original tip here.</p></div>'}</section>`
  )
}
function guideView() {
  const block = (label, copy, open = false) =>
    `<details class="guide-block" ${open ? 'open' : ''}><summary>${label}${glyph('fold')}</summary><p>${copy}</p></details>`
  return (
    title(
      'History guide',
      'Browse a repository, change selected commits and recover an original tip.',
    ) +
    '<div class="panel guide-list">' +
    block(
      'Before you begin',
      'Open a trusted local repository with Git 2.45 or newer. Selecting a subfolder opens its containing worktree. Git may use local configuration and hooks. If a folder moves, select it again. Set GIT_AUTOPEN_GIT to the absolute path to Git or leave it unset for automatic discovery. Browsing and unsigned edits need no signing key.',
      true,
    ) +
    block(
      'Follow a branch or file',
      'Use Browse refs in the sidebar or the source menu above the graph to browse branches, tags and backups without switching checkouts. The menu stays available in narrow windows. Diamonds are merges. Dashed edges leave the visible graph. Search the loaded rows or select a field and press Enter to search Git. Code changes finds additions or removals of exact, case-sensitive text. With renames follows one path across detected renames. Back and Forward revisit graph views. Selections return only when the history snapshot still matches.',
      true,
    ) +
    block(
      'Inspect a commit',
      'Drag the divider between the graph and inspector, or focus it and press ← or →. Double-click or press Enter to reset the width. Expand inspector hides the graph and its filters. Show graph brings them back. Changes compares parent trees, including individual merge parents. Select Files in Details to follow a path or use Blame to trace a line. In Find in file, press Enter or Shift+Enter to move through matching patch lines. The same context line counts once in Split view. Go to opens refs, stashes, the local HEAD reflog and committed files.',
    ) +
    block(
      'Choose commits',
      'Click a row to inspect it. Toggle the checkboxes or Shift-click for a visible range. Right-click or press Shift+F10 for actions on a single commit or the selected group. Pin for comparison keeps the starting commit while you change branches or search. Select… can match the author, committer or your unsigned commits. With two endpoints, follow a first-parent range or all connecting paths, or choose Compare. Check the count of hidden selections before editing. Use the keyboard icon in History for shortcuts.',
    ) +
    block(
      'Edit messages, people and dates',
      'Choose Edit commit or Edit selection. Add a trailer, reword a message, replace text or change names, emails and timestamps. Use an explicit UTC offset for a new date. In a batch, changing a field for one commit under Apply to creates an individual override. Review changes checks your selection and affected descendants on the current branch without writing Git objects or refs. Inspect the proposed values under Affected commits. Branch impact shows the reviewed tip, additional descendants, new commit count and signature actions. Back to edit returns to your draft.',
    ) +
    block(
      'Reorganize a series',
      'Select consecutive unsigned commits without merges or dependent side children. Squash joins the messages. Fix up keeps the oldest message. Reorder independent path changes, split one commit by file, or remove empty commits after the root. Run these operations separately from signing. The final file tree stays identical.',
    ) +
    block(
      'Choose a signing identity',
      'Signing profile looks for GnuPG and SSH keys automatically. Fill identity from… offers Git settings, history and OpenPGP user IDs. The name and email must both match the chosen author or committer. Check the full fingerprint, then choose Test signing. This signs and verifies a fixed message locally. Save signing profile updates this repository only. Its worktrees and app channels share the profile. If it changes, compare the saved values with your draft. Choose Keep my edits to continue or Reload profile to replace the draft. Check your local signer again.',
    ) +
    block(
      'Find a missing key',
      'For OpenPGP, choose the primary fingerprint. A usable signing subkey can sign with an offline primary. Browse for another GnuPG installation and check graphical pinentry if the prompt is missing. For SSH, choose a .pub file that matches an agent key or a local pair. OpenSSH and agent status shows the selected client. If a timed-out key listing leaves keys missing, check the desktop agent connection and unlock the agent. Choose Find local keys to refresh. Private key operations stay with the signing tool.',
    ) +
    block(
      'Verify and register a public key',
      'An icon means a signature is present. Verify checks it against the saved key. For SSH commits it also honors the Git revocation file, even if Test signing succeeds. Copy public key copies the public block or SSH line to register with your Git host. GitHub requires SSH signing registration even for an authentication key. For GPG, check the committer email against the key and your verified GitHub addresses. Local verification does not guarantee a host badge.',
    ) +
    block(
      'Move a signing profile',
      'Export saved profile writes the identity, fingerprint and matching rule to JSON. Treat the file as private. A GPG export includes a program hint. An SSH export omits paths and key bytes. Import profile opens a draft. Choose a trusted local signer, test it and review the settings before saving. Existing v1 and v2 OpenPGP profiles are supported. Older app builds may not read v3 SSH profiles.',
    ) +
    block(
      'Review signatures',
      'Verify checks a signature against the saved key. Use Select… to verify visible or selected signatures. Verified shows matches and Needs review shows checked signatures that did not verify with this key. Use Sign on a commit or choose a signature action in the editor. Preview history signing covers the entire current branch. Inspect the fingerprint, replacements and renewals. A signature from a different key may still be valid. Leave the plan unapplied to preserve it. Removing a signature requires a matching identity and verification with the saved key.',
    ) +
    block(
      'Apply the reviewed plan',
      'Editing a commit changes its ID and affected descendant IDs. Coordinate before rewriting a shared branch. Keep the app open and check for a signing prompt. Git Autopen uses the reviewed signing profile and verifies new signatures. It stops if a rewrite would accidentally collapse distinct commits across a merge. If the saved profile changes, review a fresh preview. The backup and branch update happen in one transaction. Pushing is a separate action.',
    ) +
    block(
      'When a preview is blocked',
      'Finish pending Git operations, commit or stash tracked changes, and use a complete branch checkout. Signed nonmatching descendants, affected signed merge tags, replacement objects, and grafts can prevent safe rewriting.',
    ) +
    block(
      'Recover an original tip',
      'Backups offers Undo rewrite and Redo rewrite for the most recent confirmed rewrite in the open repository. Both require an unchanged branch tip and file tree, verify the source backup, and save another backup. Reopening the repository clears that option. Create a recovery branch to inspect older history. If the reply is interrupted, the app checks the branch tip before reporting the result. If backup history is unavailable, use Refresh to retry. If Git confirmed a rewrite but the local record remains, choose Inspect outcome and avoid repeating the rewrite. After an interruption, reopen the same folder in the same app channel and choose Inspect outcome. Compare the current branch and backup with both expected tips. Keep the local record until you have checked the result. Dismissing it leaves Git history untouched.',
    ) +
    block(
      'Resume a workspace',
      'Use Go to from any page to find a recent folder, workspace page or setting. Select the repository name in the top bar to switch folders, remove a recent entry or close the repository. Settings → General can reopen the last trusted worktree after checking the folder and Git directories. A matching history snapshot restores up to ten pages with your search, selection and comparison pin. Removing the current folder from the list prevents automatic reopening. Each channel remembers its window, sidebar, inspector width, diff layout and up to eight recent folders.',
    ) +
    block(
      'Recover unfinished edits',
      'Cancel a slow read or preview to keep editing. Let writes finish. Canceling the refresh after a write leaves the completed change in place. Choose Keep draft when closing or switching repositories to save your latest unsaved work. If saving fails, retry or export a copy below. To resume after leaving or after a crash, reopen this worktree in the same channel and choose Recover draft. Inspect any interrupted rewrite first. Recovery checks the branch, tip and commits. If the branch moved, export your draft to keep the text. For a combined draft, save a complete copy to recover just the profile. If a discarded copy cannot be removed during close, it may appear again. Always review a fresh preview. Discarding a draft leaves your saved profile and Git history intact.',
    ) +
    block(
      'Customize the app',
      'The workspace follows your system’s light or dark appearance. Set spacing, the time zone for commits and backups, and defaults for new profiles globally or for this worktree. Choose Use global to remove an override. Custom bindings take priority. Use Settings → Shortcuts to edit or restore just the shortcuts. Both channels share the new preferences format. Settings are copied once from older builds. Version 0.4.0 keeps its own settings and update permissions. If another window changed them, reopen Settings before retrying. Export or import them in General. Restore defaults keeps recent folders, signing profiles, Git history and recovery records.',
    ) +
    block(
      'Get updates',
      'Choose manual checks or allow GitHub checks at startup and every six hours. Stable is the default. Select View update or open Settings → Updates for What’s New, channel selection and manual checks. Notifications and background downloads have separate switches. Importing preferences asks separately before enabling new automatic checks or downloads. Turn off automatic checks or downloads to stop an automatic transfer. Keep your build if compatibility is uncertain.',
    ) +
    block(
      'Install or remove a build',
      'Choose Download and verify or use a verified background download. Later keeps the file in Downloads. Check again after reopening to reuse it. Older installers stay in Downloads until you remove them. Finish your edits and inspect pending rewrites before choosing Open installer. Follow the system prompts and open the installed app to finish switching. Show in folder locates the verified file without interrupting edits. Removing the app keeps local data by default. On Windows you can separately confirm deletion of this channel’s records and drafts. Repositories, keys and shared preferences stay in place.',
    ) +
    block(
      'Get help',
      'Use Settings → Support to report a bug or suggest an improvement on GitHub. The local diagnostic log contains only times, actions and outcomes for the last 80 events. Review the log before sharing. Nothing is attached automatically.',
    ) +
    '</div>' +
    (model.repo
      ? `<section class="panel pad section"><h3>Unfinished work</h3>
      <p class="hint">Transfer a draft of history edits or an unsaved profile. Keep the JSON private. Importing requires a fresh review and a local signing key selection.</p>
      <div class="actions">${
        model.draft?.dirty || historyWorkspace.hasEditor()
          ? button('exportDraft', 'Export draft', 'download', 'mini')
          : model.recoveryDraft
            ? ''
            : button('importDraft', 'Import draft…', 'folder-open', 'mini')
      }</div></section>`
      : '') +
    (model.recent.length
      ? '<div class="panel pad section"><h3>Recent repositories</h3><p class="hint">Clear the list of folder paths saved by this app.</p>' +
        button('clearRecent', 'Clear recent list', 'history') +
        '</div>'
      : '')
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
      button('exportDraft', 'Export', null, 'mini')
  return `<section class="notice draft-notice" tabindex="-1"${offer.problem ? ' role="alert"' : ''}>${icon('history')}
    <span>${escape(message)}</span>
    <div class="actions">${controls}
    ${button('discardRecovery', 'Discard…', null, 'mini quiet')}</div></section>`
}
function recoveryNotice() {
  const r = model.pending
  if (!r) return ''
  const message = r.incomplete
    ? 'The previous rewrite record is incomplete. Check the branch and Backups before retrying.'
    : (r.confirmed
        ? 'Git confirmed the rewrite and backup. The local recovery record could not be removed. Inspect the outcome to dismiss it. Do not repeat the rewrite.'
        : 'A history update was interrupted. Check both refs before retrying.') +
      `\n${r.branch}\nOriginal tip  ${r.tip}\nPlanned tip  ${r.newTip}\n${r.backup}`
  return `<section class="notice recovery-notice">${icon('alert-circle')}<span>${escape(message)}</span>${button('acknowledge', 'Inspect outcome', 'scan-line', 'mini')}</section>`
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
  content.innerHTML = `${welcome ? '' : workspaceHeader()}<div class="page">${issue ? '<div class="notice" role="alert" tabindex="-1">' + icon('alert-circle') + '<span>' + escape(issue) + '</span></div>' : ''}${recoveryNotice()}${draftNotice()}${views[model.page]()}</div>`
  if (model.page === 'history') historyWorkspace.mount()
  document.querySelectorAll('button, input, select,textarea').forEach((el) => {
    el.disabled = !!model.busy || el.hasAttribute('data-block')
  })
  content.setAttribute('aria-busy', String(!!model.busy))
}
async function run(label, work, { signing = false, focusPlan = false } = {}) {
  if (model.busy) return
  clearTimeout(toastTimer)
  document.querySelector('#toast').hidden = true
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
    if (modal.open || repositories.open)
      (modal.open ? modal : repositories).querySelector(
        '.modal-error',
      ).textContent = error.message
    else {
      model.error = error.message
      content.scrollTop = 0
    }
  } finally {
    model.busy = ''
    model.signing = false
    render()
    let target
    if (model.error) target = content.querySelector('[role="alert"]')
    else if (model.page === 'profile' && model.draft?.conflict)
      target = content.querySelector('.profile-conflict')
    else if (focusPlan) target = content.querySelector('#plan, .edit-review h2')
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
    if (target && !modal.open) {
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
  model.draft = null
  historyWorkspace.reset()
  adopt(state)
  resetPlan()
  if (state.repo) resetDraft()
  model.backups = null
  if (!state.repo) {
    model.keys = null
    model.proof = ''
    await page('workspace')
    return
  }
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
// Search results may navigate but can never run a write or approve a plan.
function destinations() {
  const pages = [
    ['pick', 'Open repository', 'folder-open'],
    ...(model.repo
      ? [
          ['workspace', 'Overview', 'panels-top-left'],
          ['history', 'History', 'git-branch'],
          ['profile', 'Signing profile', 'key-round'],
          ['backups', 'Backups', 'archive'],
        ]
      : []),
    ['guide', 'History guide', 'book-open'],
  ]
  return [
    ...model.recent.flatMap(({ dir, name }, i) =>
      dir === model.repo?.dir
        ? []
        : [
            {
              label: name,
              hint: dir,
              kind: 'Recent repository',
              graphic: 'folder-git-2',
              open: () => actions.recent(i),
            },
          ],
    ),
    ...pages.map(([action, label, graphic]) => ({
      label,
      graphic,
      kind: 'Workspace',
      hint: commandNames[action],
      open: actions[action],
    })),
    ...Object.entries(sections).map(([section, name]) => ({
      label: section === 'shortcuts' ? 'Keyboard shortcuts' : name,
      hint: {
        general: 'Preferences and project overrides',
        updates: 'Versions and release channels',
        shortcuts: 'Key bindings',
        support: 'Diagnostics, report a bug or suggest an improvement',
      }[section],
      kind: 'Settings',
      graphic: 'sliders',
      open: () => settingsSection(section),
    })),
  ]
}
const actions = {
  goTo: () => historyWorkspace.finder('jump'),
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
    run('Verifying the installer…', async () => {
      if (await api.install(false))
        toast(
          'Installer opened. Follow the system prompts, then open the installed app.',
        )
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
  closeRepository: () =>
    run('Closing repository…', () => selectRepository('closeRepository')),
  repositories: showRepositories,
  pinRecent: togglePin,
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
      adopt(await api.reloadProfile())
      resetPlan()
      historyWorkspace.clearReview()
      resetDraft()
      await discoverKeys({ automatic: true })
    }),
  backups: () => run('Reading backups…', () => page('backups')),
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
  preview: () =>
    run(
      'Inspecting commit history…',
      async () => {
        if (!model.repo) {
          await selectRepository('pick')
          if (!model.repo) return
        }
        if (!model.repo.profile) {
          await page('profile')
          return
        }
        resetPlan()
        historyWorkspace.clearReview()
        const result = await api.preview()
        adopt(result)
        model.review = result.summary
        model.page = 'workspace'
        announce(
          'Preview complete. ' + result.summary.toSign + ' commits to sign.',
        )
      },
      { focusPlan: true },
    ),
  apply: () =>
    run(
      'Reviewing and signing history. Check for a GnuPG or SSH prompt…',
      async () => {
        try {
          if (!(await historyWorkspace.discard())) return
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
        toast('Record dismissed. History unchanged.')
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
    run('Copying backup ref…', async () => {
      await api.copy(model.backups[index].ref)
      toast('Backup reference copied.')
    }),
  recover: (index) => {
    recovery = model.backups[index]
    modal.querySelector('.modal-error').textContent = ''
    const input = document.querySelector('#branchName')
    input.value = 'recovery/' + recovery.tip.slice(0, 12)
    modal.showModal()
    input.focus()
    input.select()
  },
  cancel: () => modal.close(),
}
repositories.addEventListener('close', () => {
  if (!repositories.open) repositories.replaceChildren()
})
document.addEventListener('click', (event) => {
  if (model.busy) return
  if (
    repositories.open &&
    event.target.closest('button') &&
    !event.target.closest('[data-action=pinRecent]')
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
  if (event.target.id === 'folderQuery') return filterRecent(event.target.value)
  if (model.page === 'history') historyWorkspace.input(event.target)
  if (event.target.form?.id === 'profileForm' && event.target.name) {
    model.draft[event.target.name] = event.target.value
    markDraftEdited()
    refreshSigningFields(event.target)
  }
})
document.addEventListener('change', (event) => {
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
  event.preventDefault()
  if (model.page === 'history') historyWorkspace.submit(event.target)
  if (event.target.id === 'profileForm')
    run('Validating the key and saving the profile…', async () => {
      if (model.draft.conflict) return
      resetPlan()
      let saved
      try {
        saved = await api.save(model.draft)
      } catch (error) {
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
      toast(branchOutcome(status, name))
    })
  }
})
const mac = /Mac/.test(navigator.platform)
const cancelRead = document.querySelector('#cancelRead')
let readTimer,
  readStarted = null
api.onReading((id) => {
  clearTimeout(readTimer)
  cancelRead.hidden = true
  cancelRead.onclick = null
  if (!id) {
    document.querySelector('.busy-line').append(cancelRead)
    return
  }
  // A modal finder makes the normal progress bar inert. The same control
  // must be reachable there, even for reads outside the main busy state.
  if (historyFinder.isOpen())
    document.querySelector('#finderClose').before(cancelRead)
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
api.onUpdate((update) => {
  const previous = model.update
  model.update = update
  if (model.preferences)
    Object.assign(model.preferences.global, update.permissions, {
      channel: update.channel,
    })
  if (model.busy) return
  updateNotice()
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
document.addEventListener('keydown', (event) => {
  if (
    historyFinder.isOpen() ||
    repositories.open ||
    document.querySelector('#releaseNotes').open
  )
    return
  if (
    !model.busy &&
    model.page === 'history' &&
    !modal.open &&
    historyWorkspace.key(event)
  ) {
    event.preventDefault()
    return
  }
  if (
    modal.open ||
    model.busy ||
    event.repeat ||
    event.isComposing ||
    !model.preferences
  )
    return
  const recording = model.recording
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
  if (
    event.altKey ||
    !(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  )
    return
  const key =
    event.code === 'Comma'
      ? ','
      : event.code.startsWith('Digit')
        ? event.code.slice(5)
        : event.key.toUpperCase()
  if (!/^[A-Z0-9,]$/.test(key)) return
  const combination = (event.shiftKey ? 'Shift+' : '') + key
  const action =
    shortcutOwner(combination) || (combination === 'P' ? 'goTo' : null)
  if (!action && !recording) return
  event.preventDefault()
  if (recording) assignShortcut(recording, combination)
  else actions[action]()
})
run('Loading workspace…', async () => {
  const state = await api.state()
  adopt(state)
  model.version = state.version
  model.historyView = state.historyView
  Object.assign(model, state.layout)
  if (model.page === 'history') await historyWorkspace.open()
  if (model.page === 'profile' && model.repo && !model.recoveryDraft) {
    if (!model.draft) resetDraft()
    await discoverKeys({ automatic: true })
  }
  if (model.page === 'backups' && model.repo)
    model.backups = await api.backups()
})
