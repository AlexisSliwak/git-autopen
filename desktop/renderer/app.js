'use strict'

const api = window.autopen
const content = document.querySelector('#content')
const modal = document.querySelector('#modal')
const pages = {
  workspace: 'Overview',
  profile: 'Signing profile',
  backups: 'Backups',
  guide: 'Signing guide',
}
const model = {
  page: 'workspace',
  recent: [],
  repo: null,
  review: null,
  result: null,
  backups: null,
  pending: null,
  draft: null,
  keys: null,
  busy: '',
  error: '',
  version: '',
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
const row = (heading, description, graphic, action) =>
  `<button type="button" class="row" data-action="${action}"><span class="tile">${icon(graphic)}</span><span><h3>${escape(heading)}</h3><p>${escape(description)}</p></span>${icon('chevron-right').replace('class="icon', 'class="tail icon')}</button>`
const guard = (heading, description) =>
  `<div class="guard">${icon('circle-check')}<div><h3>${heading}</h3><p>${description}</p></div></div>`
const detail = (label, value, mono = false) =>
  `<div><dt>${label}</dt><dd class="${mono ? 'ref' : ''}">${escape(value)}</dd></div>`
const empty = (graphic, heading, copy, action = '') =>
  `<section class="panel list-empty"><span class="tile">${icon(graphic)}</span><h2>${heading}</h2><p>${copy}</p>${action}</section>`
const openButton = () =>
  button('pick', 'Open repository', 'folder-open', 'primary')
const shortBranch = (ref) => ref?.replace(/^refs\/heads\//, '')
function announce(message) {
  document.querySelector('#live').textContent = message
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
function adopt(state) {
  const changed =
    JSON.stringify(model.repo?.profile) !== JSON.stringify(state.repo?.profile)
  model.repo = state.repo
  model.recent = state.recent
  model.pending = state.pending
  if (changed && model.draft?.dirty) model.draft.conflict = true
  else if (changed) resetDraft()
}
function resetPlan() {
  model.review = null
  model.result = null
}
function resetDraft() {
  const p = model.repo?.profile
  model.draft = {
    name: p?.name || '',
    email: p?.email || '',
    fingerprint: p?.fingerprint || '',
    match: p?.match || 'author',
    mode: p ? 'keep' : 'auto',
    picked: '',
  }
  model.keys = null
}
function sidebar() {
  const recent = document.querySelector('#recent')
  recent.innerHTML = model.recent.length
    ? model.recent
        .map(
          (r, i) =>
            `<button class="recent-btn ${r.dir === model.repo?.dir ? 'active' : ''}" title="${escape(r.dir)}" data-action="recent" data-index="${i}">${icon('folder-git-2')}<span>${escape(r.name)}</span></button>`,
        )
        .join('')
    : '<p class="recent-empty">No repositories opened yet</p>'
  document.querySelectorAll('[data-page]').forEach((el) => {
    if (el.dataset.page === model.page) el.setAttribute('aria-current', 'page')
    else el.removeAttribute('aria-current')
  })
  document.querySelector('#crumb').textContent = pages[model.page]
  const version = document.querySelector('#version')
  const nightly = model.version.includes('-nightly.')
  version.title = model.version
  version.textContent = nightly
    ? 'Nightly'
    : model.version
      ? 'v' + model.version
      : ''
  document.title = nightly ? 'Git Autopen Nightly' : 'Git Autopen'
}
function workspaceView() {
  const repo = model.repo
  const hero = `<section class="hero"><div class="hero-text"><div class="eyebrow">${icon('folder-git-2')}${repo ? 'Current repository' : 'Repository'}</div><h2>${escape(repo?.name || 'Open a Git repository')}</h2><p class="${repo ? 'mono' : ''}">${escape(repo ? repo.dir : 'Choose a local repository to review its commit history and prepare it for signing.')}</p>${!repo ? openButton() : repo.profile ? button('preview', model.review || model.result ? 'Refresh preview' : 'Preview history', 'scan-line', 'primary') : button('profile', 'Set up signing profile', 'key-round', 'primary')}</div><div class="hero-art" aria-hidden="true"><img src="assets/commit-stack.png" alt=""></div></section>`
  const workflow = `<section class="panel">${panelHead('Signing workflow', 'list-checks')}${row('Signing profile', repo?.profile ? repo.profile.name + ' · ' + repo.profile.email : 'Choose your identity and OpenPGP key.', 'key-round', 'profile')}${row('History preview', 'Review matching commits and affected descendants.', 'git-branch', 'preview')}${row('Backup history', 'Inspect original tips and create recovery branches.', 'archive', 'backups')}</section>`
  const context = repo
    ? `<section class="panel">${panelHead('Repository details', 'folder-git-2')}<dl class="details pad">${detail('Branch', repo.branch || 'Detached HEAD', true)}${detail('Match identity', repo.profile?.match || 'Unconfigured')}${detail('Signing key', repo.profile?.fingerprint.slice(-16) || 'Unconfigured', true)}</dl></section>`
    : `<section class="panel">${panelHead('Built-in safeguards', 'shield-check')}${guard('Read-only preview', 'Inspect the plan before writing any changes.')}${guard('Signature verification', 'Every new signature is checked locally.')}${guard('Automatic backup', 'The original branch tip is saved on apply.')}</section>`
  return (
    title(
      'Signing workspace',
      'Manage OpenPGP signatures for your existing Git history.',
    ) +
    hero +
    (model.result || model.review
      ? planView(model.result || model.review)
      : '') +
    `<div class="lower">${workflow}${context}</div><p class="page-foot">${icon('lock-keyhole')}Your repositories and signing keys stay on this device.</p>`
  )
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
        ? '<p class="hint">Inspect the previous signing outcome first.</p>'
        : button('apply', 'Review and sign', 'fingerprint', 'primary')
  return `<section id="plan" class="panel section" tabindex="-1" aria-label="${heading}">${panelHead(heading, done ? 'shield-check' : 'scan-line', '<span class="status-chip">' + status + '</span>')}
  <div class="stats">${stat('Reachable commits', s.reachable)}${stat('Identity matches', s.matching)}${stat(done ? 'Commits signed' : 'Commits to sign', s.toSign, true)}${stat(done ? 'Descendants recreated' : 'Descendants to recreate', s.descendants)}</div>
  <div class="pad">${warning}<dl class="details">
  ${detail('Branch', shortBranch(s.branch), true)}
  ${detail(done ? 'Original tip' : 'Reviewed tip', s.tip, true)}
  ${detail('Signing identity', s.name + ' <' + s.email + '> · ' + s.match)}
  ${detail('Primary fingerprint', s.fingerprint, true)}
  ${detail('Verified and unchanged', String(s.verified - s.resignatures))}
  ${detail('First signatures', String(s.toSign - s.replacements - s.resignatures))}
  ${s.resignatures ? detail('Re-signed after parent changes', String(s.resignatures)) : ''}
  ${done ? detail('New tip', s.newTip, true) + detail('Backup', s.backup, true) : ''}</dl>
  <div class="result-actions">${action}</div></div></section>`
}
function profileView() {
  const heading = title(
    'Signing profile',
    'Match historical commits to an identity and a local OpenPGP key.',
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
  const options = (values, selected) =>
    values
      .map(
        ([value, label]) =>
          `<option value="${escape(value)}" ${selected === value ? 'selected' : ''}>${escape(label)}</option>`,
      )
      .join('')
  const keys =
    model.keys === null
      ? ''
      : model.keys.length
        ? `<label for="localKey">Available signing keys</label><select id="localKey"><option value="">Select a primary fingerprint…</option>${options(
            model.keys.map((k) => [k, k]),
            '',
          )}</select>`
        : '<p class="hint">No usable secret signing keys were found in this keyring. Generate or import a signing key in GnuPG, then try again.</p>'
  const programOptions = [
    ...(model.repo.profile ? [['keep', 'Keep configured executable']] : []),
    ['auto', 'Discover automatically'],
    ...(d.picked ? [['pick', 'Use chosen executable']] : []),
  ]
  return (
    heading +
    (d.conflict
      ? `<div class="notice"><span>The saved profile changed. Reload it before saving. This discards your unsaved edits.</span>${button('reloadDraft', 'Reload profile', 'refresh-cw', 'mini')}</div>`
      : '') +
    (model.repo.profileError
      ? `<div class="notice">${icon('alert-circle')}<span>The saved profile needs attention. ${escape(model.repo.profileError)}</span></div>`
      : '') +
    `<form class="panel" id="profileForm">${panelHead(model.repo.name, 'folder-git-2')}<div class="pad form-grid">
    <div><label for="identityName">Identity name</label><input id="identityName" name="name" maxlength="4096" required placeholder="Name on historical commits" value="${escape(d.name)}"></div>
    <div><label for="identityEmail">Email address</label><input id="identityEmail" name="email" maxlength="4096" required placeholder="you@example.com" value="${escape(d.email)}"></div>
    <div class="wide"><label for="matchField">Match commits by</label><select id="matchField" name="match">${options(
      [
        ['author', 'Author'],
        ['committer', 'Committer'],
        ['either', 'Author or committer'],
      ],
      d.match,
    )}</select><p class="hint">Both the name and email must match the selected field exactly.</p></div>
    <div class="wide"><div class="field-head"><label for="fingerprint">Primary key fingerprint</label><button type="button" class="link" data-action="keys">Find local keys</button></div><input class="mono" id="fingerprint" name="fingerprint" required maxlength="256" placeholder="40 or 64 hexadecimal characters" value="${escape(d.fingerprint)}"></div>
    ${keys ? '<div class="wide">' + keys + '</div>' : ''}
    <div class="wide"><label for="programMode">GnuPG executable</label><div class="keyline"><select id="programMode" name="mode">${options(programOptions, d.mode)}</select>${button('program', 'Browse…', null)}</div><p class="hint">${escape(d.mode === 'keep' ? model.repo.profile?.program : d.mode === 'pick' ? d.picked : 'Use your global Git settings or a GnuPG installation on PATH.')}</p></div></div>
    <div class="form-foot"><button class="button primary" type="submit">${icon('check')}Save signing profile</button></div></form>`
  )
}
function backupView() {
  const heading = title(
    'Backups',
    'Inspect original branch tips saved before signing.',
  )
  if (!model.repo)
    return (
      heading +
      empty(
        'archive',
        'Choose a repository first',
        'Backup history is stored in the repository that was signed.',
        openButton(),
      )
    )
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
              ? new Date(Number(BigInt(nanos) / 1000000n)).toLocaleString()
              : ''
            return `<article class="backup-item"><div class="backup-meta"><h3>${icon('git-branch')} ${escape(segments.join('/') || b.ref)}</h3><p>${escape(date)}</p></div><code>${escape(b.ref)}</code><code>${escape(b.tip)}</code><div class="actions"><button class="button mini" data-action="recover" data-index="${i}">${icon('git-branch')}Create recovery branch</button><button class="button quiet mini" data-action="copy" data-index="${i}">${icon('copy')}Copy ref</button></div></article>`
          })
          .join('')
  return (
    heading +
    `<section class="panel">${panelHead(model.repo.name, 'archive', button('backups', 'Refresh', 'refresh-cw', 'mini quiet'))}${rows || '<div class="list-empty"><span class="tile">' + icon('archive') + '</span><h2>No backups yet</h2><p>Applying a signing plan saves the original branch tip here.</p></div>'}</section>`
  )
}
function guideView() {
  const block = (label, copy) =>
    `<section class="guide-block"><h3>${label}</h3><p>${copy}</p></section>`
  return (
    title(
      'Signing guide',
      'How Git Autopen changes history and keeps the original tip recoverable.',
    ) +
    '<div class="panel">' +
    block(
      'Before you begin',
      'Open a trusted local repository. Selecting a subfolder opens its containing worktree. If a folder moves, select it again. Install Git 2.45 or newer and GnuPG with a usable signing key. If set, GIT_AUTOPEN_GIT must be the absolute path to Git. Unset it for automatic discovery.',
    ) +
    block(
      'Choose an identity',
      'Use the exact historical name and email. Select author, committer, or either. Find local keys lists primary fingerprints with available signing material. The private key stays with GnuPG. The repository profile is shared across worktrees and app channels. If another edit conflicts with your draft, reload the saved profile and reapply your edits.',
    ) +
    block(
      'Review the preview',
      'Preview scans the current branch. Check the repository path, branch, tip and fingerprint. Matching commits may get a first signature, a replacement for a signature that did not verify with this key, or a new signature because a parent changed. A different key’s signature may still be valid. Decline the plan to preserve it. Commit contents and parent order are preserved.',
    ) +
    block(
      'Apply the reviewed plan',
      'Adding a signature changes commit IDs. Coordinate before rewriting a shared branch. Keep the app open while it works and check for a graphical GnuPG prompt. Git Autopen verifies new signatures and creates the backup in the same transaction that moves the branch. Publishing is a separate action.',
    ) +
    block(
      'When a preview is blocked',
      'Finish pending Git operations, commit or stash tracked changes, and use a complete branch checkout. Signed nonmatching descendants, affected signed merge tags, replacement objects, and grafts can prevent safe rewriting.',
    ) +
    block(
      'Recover an original tip',
      'Open Backups and create a recovery branch to inspect the original history. If backup history is unavailable, use Refresh to retry. After an interruption, reopen the same folder in the same app channel and choose Inspect outcome. Compare the current branch and backup with both expected tips. Keep the local record until you have checked the result. Dismissing it leaves Git history untouched.',
    ) +
    '</div>' +
    (model.recent.length
      ? '<div class="panel pad section"><h3>Recent repositories</h3><p class="hint">Clear the list of folder paths saved by this app.</p>' +
        button('clearRecent', 'Clear recent list', 'history') +
        '</div>'
      : '')
  )
}
function recoveryNotice() {
  const r = model.pending
  if (!r) return ''
  const message = r.incomplete
    ? 'The previous signing record is incomplete. Check the branch and Backups before retrying.'
    : `Signing was interrupted. Check both refs before retrying.\n${r.branch}\nOriginal tip  ${r.tip}\nPlanned tip  ${r.newTip}\n${r.backup}`
  return `<section class="notice recovery-notice">${icon('alert-circle')}<span>${escape(message)}</span>${button('acknowledge', 'Inspect outcome', 'scan-line', 'mini')}</section>`
}
function render() {
  sidebar()
  const views = {
    workspace: workspaceView,
    profile: profileView,
    backups: backupView,
    guide: guideView,
  }
  const progress = document.querySelector('.busy-line')
  progress.hidden = !model.busy
  progress.querySelector('span').textContent = model.busy
  content.innerHTML = `<div class="page">${model.error ? '<div class="notice" role="alert" tabindex="-1">' + icon('alert-circle') + '<span>' + escape(model.error) + '</span></div>' : ''}${recoveryNotice()}${views[model.page]()}</div>`
  document.querySelectorAll('button, input, select').forEach((el) => {
    el.disabled = !!model.busy
  })
  content.setAttribute('aria-busy', String(!!model.busy))
}
async function run(label, work, { signing = false, focusPlan = false } = {}) {
  if (model.busy) return
  const previousPage = model.page
  const previousFolder = model.repo?.dir
  const action = document.activeElement?.dataset.action
  model.signing = signing
  model.busy = label
  model.error = ''
  render()
  try {
    await work()
  } catch (error) {
    if (modal.open)
      modal.querySelector('.modal-error').textContent = error.message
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
    else if (focusPlan) target = content.querySelector('#plan')
    if (
      !target &&
      (model.page !== previousPage || previousFolder !== model.repo?.dir)
    )
      target = content.querySelector('h1')
    if (!target && action)
      target = content.querySelector('[data-action="' + action + '"]')
    if (target && !modal.open) {
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'nearest' })
    }
  }
}
async function page(name) {
  model.page = name
  content.scrollTop = 0
  if (name === 'backups' && model.repo) {
    model.backups = null
    model.backups = await api.backups()
  }
  announce(pages[name])
}
async function selectRepository(method, arg) {
  const state = await api[method](...(arg === undefined ? [] : [arg]))
  if (!state) return
  adopt(state)
  resetPlan()
  resetDraft()
  model.backups = null
  await page(model.page === 'guide' ? 'workspace' : model.page)
  toast('Opened ' + state.repo.name)
}
const actions = {
  pick: () => run('Choosing a repository…', () => selectRepository('pick')),
  recent: (index) =>
    run('Opening repository…', () =>
      selectRepository('recent', model.recent[index].dir),
    ),
  profile: () => run('Opening profile…', () => page('profile')),
  reloadDraft: () => {
    resetDraft()
    render()
  },
  backups: () => run('Reading backups…', () => page('backups')),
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
      'Reviewing and signing history. Check for a GnuPG prompt…',
      async () => {
        try {
          const result = await api.apply()
          if (result) {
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
  keys: () =>
    run('Reading local signing keys…', async () => {
      model.keys = await api.keys(model.draft.mode)
    }),
  program: () =>
    run('Choosing GnuPG…', async () => {
      const program = await api.program()
      if (program) {
        model.draft.dirty = true
        model.draft.mode = 'pick'
        model.draft.picked = program
        model.keys = null
      }
    }),
  clearRecent: () =>
    run('Clearing recent repositories…', async () => {
      adopt(await api.clearRecent())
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
document.addEventListener('click', (event) => {
  const el = event.target.closest('button')
  if (!el || model.busy) return
  if (el.dataset.page) {
    run('Opening ' + pages[el.dataset.page] + '…', () => page(el.dataset.page))
    return
  }
  if (el.dataset.action) actions[el.dataset.action]?.(Number(el.dataset.index))
})
document.addEventListener('input', (event) => {
  if (event.target.form?.id === 'profileForm' && event.target.name) {
    model.draft[event.target.name] = event.target.value
    model.draft.dirty = true
  }
})
document.addEventListener('change', (event) => {
  if (event.target.id === 'localKey' && event.target.value) {
    model.draft.dirty = true
    model.draft.fingerprint = event.target.value
    document.querySelector('#fingerprint').value = event.target.value
  }
  if (event.target.id === 'programMode') {
    model.keys = null
    render()
    document.querySelector('#programMode').focus()
  }
})
document.addEventListener('submit', (event) => {
  event.preventDefault()
  if (event.target.id === 'profileForm')
    run('Validating the key and saving the profile…', async () => {
      if (model.draft.conflict)
        throw new Error('Reload the changed profile before saving.')
      resetPlan()
      adopt(await api.save(model.draft))
      resetDraft()
      await page('workspace')
      toast('Signing profile saved.')
    })
  if (event.target.id === 'recoveryForm') {
    const name = document.querySelector('#branchName').value
    run('Creating recovery branch…', async () => {
      await api.recover(recovery.ref, recovery.tip, name)
      modal.close()
      toast('Created branch ' + name)
    })
  }
})
const mac = /Mac/.test(navigator.platform)
document.querySelector('#shortcut').textContent = mac ? '⌘ O' : 'Ctrl O'
document.addEventListener('keydown', (event) => {
  if (
    event.key.toLowerCase() === 'o' &&
    (mac ? event.metaKey : event.ctrlKey) &&
    !modal.open
  ) {
    event.preventDefault()
    actions.pick()
  }
})
run('Loading workspace…', async () => {
  const state = await api.state()
  adopt(state)
  model.version = state.version
})
