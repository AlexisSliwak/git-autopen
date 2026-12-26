'use strict'

// Only the original ref and ID authorize a recovery request. Presentation and
// sorting are independent of the index supplied by the main process.
const backupList = (() => {
  const pageSize = 25
  let source,
    records,
    pinned,
    inspected,
    query = '',
    current = false,
    start = 0
  function parse({ ref, tip }, index) {
    const [stamp, ...segments] = ref
      .replace(/^refs\/git-autopen\/backups\//, '')
      .split('/')
    const branch = segments.join('/')
    const digits = stamp.split('-')[0]
    const nanos = /^\d{16,20}$/.test(digits) ? BigInt(digits) : 0n
    return {
      ref,
      tip,
      index,
      branch,
      nanos,
      search: (ref + ' ' + tip).toLowerCase(),
    }
  }
  function sorted(backups) {
    return backups
      .map(parse)
      .sort((a, b) =>
        a.nanos === b.nanos ? a.index - b.index : a.nanos > b.nanos ? -1 : 1,
      )
  }
  function filter(rows, value, branch, offset) {
    const terms = value.trim().toLowerCase().split(/\s+/)
    const matched = rows.filter(
      (row) =>
        (!branch || row.branch === branch) &&
        terms.every((term) => row.search.includes(term)),
    )
    const count = matched.length
    const start = Math.min(
      offset,
      Math.floor(Math.max(0, count - 1) / pageSize) * pageSize,
    )
    return { count, start, items: matched.slice(start, start + pageSize) }
  }
  function reset() {
    source = records = undefined
    pinned = inspected = undefined
    query = ''
    current = false
    start = 0
  }
  function matches(entry, saved) {
    return !!saved && entry.ref === saved.ref && entry.tip === saved.tip
  }
  function pin(index) {
    const entry = model.backups[index]
    pinned = entry && !matches(entry, pinned) ? parse(entry, index) : undefined
    const results = document.querySelector('#backupResults')
    results.innerHTML = contentRows()
    const control =
      entry &&
      results.querySelector(`[data-action=pinBackup][data-index="${index}"]`)
    ;(control || document.querySelector('#backupQuery')).focus()
    announce(
      pinned
        ? 'Backup pinned. Choose another backup to compare.'
        : 'Backup unpinned.',
    )
  }
  function compare(index) {
    return run(
      'Comparing saved tips…',
      async () => {
        if (!model.backups.some((entry) => matches(entry, pinned)))
          throw new Error(
            'The pinned backup changed. Refresh and choose it again.',
          )
        await historyWorkspace.compareBackup(
          pinned.tip,
          model.backups[index].tip,
        )
        await page('history')
      },
      { focusDiff: true },
    )
  }
  async function inspect(index) {
    const entry = model.backups[index]
    const pending = matches(entry, inspected)
      ? undefined
      : { ...entry, loading: true }
    inspected = pending
    const results = document.querySelector('#backupResults')
    results.innerHTML = contentRows()
    results
      .querySelector(`[data-action=inspectBackup][data-index="${index}"]`)
      .focus({ preventScroll: true })
    if (!pending) return
    // A background detail read must leave the list usable and must never
    // replace a newer preview, even when two backups point to the same tip.
    try {
      const commit = await api.detail(entry.tip)
      if (inspected !== pending) return
      if (commit.id !== entry.tip)
        throw new Error('The saved commit changed. Refresh backups.')
      // Only keep a short preview of one commit, even in long backup lists.
      const message = commit.message.trimEnd()
      inspected = {
        ...entry,
        author: previewText(commit.author),
        email: previewText(commit.email),
        date: commitGraph.timestamp(commit.date),
        message: previewText(message),
        clipped:
          [message, commit.author, commit.email].some(
            (value) => value.length > 4096,
          ) ||
          commit.flags.some((flag) =>
            ['legacy', 'lossy', 'truncated', 'malformed'].includes(flag),
          ),
      }
    } catch (error) {
      if (inspected !== pending) return
      inspected = { ...entry, error: error.message }
    }
    const box = document.querySelector('#backupPreview')
    if (box) box.innerHTML = preview()
  }
  function preview() {
    if (inspected.loading) return '<p>Reading the saved commit…</p>'
    if (inspected.error) return `<p role="alert">${escape(inspected.error)}</p>`
    const { author, email, date, message, clipped } = inspected
    return `<p><bdi>${escape(author)} &lt;${escape(email)}&gt;</bdi>${date ? ' · ' + escape(formatBackupDate(date)) : ''}</p>
      <pre dir="auto">${escape(message || '(no message)')}</pre>
      ${clipped ? '<p>This preview may be incomplete. Browse the backup for commit details.</p>' : ''}`
  }
  function row({ ref, tip, index, branch, nanos }) {
    const date = nanos
      ? formatBackupDate(new Date(Number(nanos / 1000000n)))
      : ''
    const last = model.reversal
    const badge =
      last?.backup === ref && last.tip === tip
        ? `<span class="backup-badge">${last.redo ? 'Redo source' : 'Undo source'}</span>`
        : ''
    const selected = matches({ ref, tip }, pinned)
    const open = matches({ ref, tip }, inspected)
    const action = (name, label, image, quiet = false, extra = '') =>
      `<button class="button mini${quiet ? ' quiet' : ''}" data-action="${name}" data-index="${index}" ${extra}>${glyph(image)}${label}</button>`
    const comparison =
      model.backups.length < 2
        ? ''
        : pinned && !selected
          ? action('compareSaved', 'Compare with pin', 'diff')
          : action(
              'pinBackup',
              selected ? 'Unpin' : 'Pin for comparison',
              'pin',
              true,
              `aria-pressed="${selected}"`,
            )
    return `<article class="backup-item${selected ? ' pinned' : ''}" data-ref="${escape(ref)}"><div class="backup-meta">
      <h3>${icon('git-branch')}<bdi>${escape(branch || ref)}</bdi>${badge}</h3><p>${escape(date)}</p></div>
      <div class="backup-id"><code>${escape(tip)}</code>${action('inspectBackup', open ? 'Hide details' : 'Details', 'fold', true, `aria-expanded="${open}"`)}${action('copyTip', 'Copy ID', 'copy', true)}</div>
      ${open ? `<div class="backup-preview" id="backupPreview" aria-live="polite">${preview()}</div>` : ''}
      <div class="backup-id"><code>${escape(ref)}</code>${action('copy', 'Copy ref', 'copy', true)}</div>
      <div class="actions">${action('historyAt', 'Browse', 'history')}${action('compareBackup', 'Compare with HEAD', 'diff')}${comparison}${action('recover', 'Create recovery branch', 'git-branch')}</div></article>`
  }
  function contentRows() {
    const {
      items,
      count,
      start: offset,
    } = filter(records, query, current && model.repo.branch, start)
    start = offset
    const end = start + items.length
    const countText = count
      ? (count > pageSize ? `${start + 1}–${end} of ` : '') +
        count +
        (count === 1 ? ' backup' : ' backups')
      : 'No matching backups'
    return `${pinned ? `<div class="backup-pin">${glyph('pin')}<span>Compare from <bdi>${escape(pinned.branch || pinned.ref)}</bdi> · <code>${escape(pinned.tip.slice(0, 12))}</code></span>${button('unpinBackup', 'Clear pin', 'x', 'mini quiet')}</div>` : ''}
    <div class="backup-count"><span role="status">${countText}</span>
      ${
        count > pageSize
          ? `<span class="grow"></span><button class="button mini" data-action="prevBackups" ${start ? '' : 'disabled data-block'}>Previous</button>
       <button class="button mini" data-action="nextBackups" ${end < count ? '' : 'disabled data-block'}>Next</button>`
          : ''
      }</div>
      ${
        items.length
          ? items.map(row).join('')
          : `<p class="list-message">Try a branch name, backup ref or part of the commit ID. ${button('clearBackups', 'Clear filters', null, 'mini quiet')}</p>`
      }`
  }
  function view() {
    if (!model.backups)
      return '<div class="list-empty"><h2>Backup history unavailable</h2><p>Refresh to try reading the backup refs again.</p></div>'
    if (source !== model.backups) {
      source = model.backups
      records = sorted(source)
      if (pinned && !records.some((r) => matches(r, pinned))) {
        pinned = undefined
        toast(
          'The pinned backup changed or disappeared. Choose another backup.',
        )
      }
      if (inspected && !records.some((r) => matches(r, inspected)))
        inspected = undefined
    }
    if (!model.backups.length)
      return `<div class="list-empty"><span class="tile">${icon('archive')}</span><h2>No backups yet</h2><p>Applying an edit or a signing plan saves the original tip here.</p></div>`
    if (!model.repo.branch) current = false
    return `<div class="list-tools">
      <label class="list-filter">${glyph('search')}<input type="search" id="backupQuery" aria-label="Search backups" placeholder="Filter by branch, ref or commit ID" maxlength="4096" autocomplete="off" spellcheck="false" value="${escape(query)}"></label>
      ${model.repo.branch ? `<label class="current-backups" title="${escape(model.repo.branch)}"><input type="checkbox" id="currentBackups" ${current ? 'checked' : ''}> Current branch</label>` : ''}
    </div><div id="backupResults">${contentRows()}</div>`
  }
  function update(step = 0) {
    const input = document.querySelector('#backupQuery')
    if (!input) return
    query = input.value
    current = !!document.querySelector('#currentBackups')?.checked
    start = step ? Math.max(0, start + step * pageSize) : 0
    const box = document.querySelector('#backupResults')
    box.innerHTML = contentRows()
    if (step) {
      const preferred = step > 0 ? 'nextBackups' : 'prevBackups'
      const next =
        box.querySelector('[data-action="' + preferred + '"]:enabled') ||
        box.querySelector('.backup-count button:enabled')
      next?.focus()
      box.scrollIntoView({ block: 'start' })
    }
  }
  function clear() {
    const input = document.querySelector('#backupQuery')
    input.value = ''
    const check = document.querySelector('#currentBackups')
    if (check) check.checked = false
    update()
    input.focus()
  }
  return {
    reset,
    view,
    update,
    clear,
    sorted,
    filter,
    pin,
    compare,
    inspect,
    matches,
  }
})()

function reversalNotice() {
  const last = model.reversal
  if (!last || model.pending) return ''
  const available = model.backups?.some(
    (b) => b.ref === last.backup && b.tip === last.tip,
  )
  const action = last.redo ? 'Redo rewrite' : 'Undo rewrite'
  const blocked = historyWorkspace.hasEditor()
  if (!available || blocked)
    return `<section class="notice">${icon('alert-circle')}<span>${action} is unavailable. ${blocked ? 'Finish or close the open history editor first.' : model.backups ? 'The backup no longer matches the last rewrite. Check the saved tips below.' : 'Refresh backup history to verify the saved tip.'}</span>
    ${blocked ? button('resumeEditor', 'Return to edit', null, 'mini') : ''}</section>`
  return `<section class="notice good">${icon('history')}<span><strong>${escape(shortBranch(last.branch))}</strong> · Restore <code>${escape(last.tip.slice(0, 12))}</code> from <code>${escape(last.newTip.slice(0, 12))}</code>\nOnly the latest rewrite in this session can be reversed. The current tip will be backed up.</span>${button('reverse', action + '…', 'history', 'mini')}</section>`
}

function backupView() {
  const heading = title(
    'Backups',
    'Inspect a saved commit, compare two backups or compare with HEAD. Your checkout stays in place.',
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
  return (
    heading +
    reversalNotice() +
    `<section class="panel backup-list">${panelHead(model.repo.name, 'archive', button('backups', 'Refresh', 'refresh-cw', 'mini quiet'))}${backupList.view()}</section>`
  )
}
if (typeof module !== 'undefined') module.exports = backupList
