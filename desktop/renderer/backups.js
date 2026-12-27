'use strict'

// Only the original ref and ID authorize a recovery request. Presentation and
// sorting are independent of the index supplied by the main process.
const backupList = (() => {
  const pageSize = 25
  const { midnight } =
    typeof module === 'undefined' ? commitGraph : require('./graph.js')
  let source,
    records,
    pinned,
    inspected,
    query = '',
    current = false,
    from = '',
    through = '',
    latest = false,
    distinct = false,
    prior,
    expanded = false,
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
  function filter(rows, value, branch, offset, options = {}) {
    const terms = value.trim().toLowerCase().split(/\s+/)
    const { from, through, latest, distinct, utc } = options
    const begin = from ? midnight(from, utc) : -Infinity
    const end = through ? midnight(through, utc, true) : Infinity
    const seen = (latest || distinct) && new Set()
    let undated = 0
    const matched = rows.filter((row) => {
      if (
        (branch && row.branch !== branch) ||
        !terms.every((term) => row.search.includes(term))
      )
        return false
      if (from || through || latest) {
        if (!row.nanos) {
          undated++
          return false
        }
        const seconds = Number(row.nanos / 1_000_000_000n)
        if (!(seconds >= begin && seconds < end)) return false
      }
      if (seen) {
        const key = latest ? row.branch : row.branch + '\0' + row.tip
        if (seen.has(key)) return false
        seen.add(key)
      }
      return true
    })
    const count = matched.length
    const start = Math.min(
      offset,
      Math.floor(Math.max(0, count - 1) / pageSize) * pageSize,
    )
    return {
      count,
      start,
      items: matched.slice(start, start + pageSize),
      undated,
    }
  }
  function reset() {
    source = records = undefined
    pinned = inspected = undefined
    query = from = through = ''
    current = latest = distinct = expanded = false
    prior = undefined
    start = 0
  }
  function matches(entry, saved) {
    return !!saved && entry.ref === saved.ref && entry.tip === saved.tip
  }
  function previousTip(rows, saved) {
    return adjacentTip(rows, saved, 1)
  }
  function nextTip(rows, saved) {
    return adjacentTip(rows, saved, -1)
  }
  function adjacentTip(rows, saved, step) {
    const index = rows.findIndex((entry) => matches(entry, saved))
    const selected = rows[index]
    if (!selected?.nanos || !selected.branch) return
    // Undo and redo can save the same tip several times. A date tie alone
    // cannot establish which save came first.
    let adjacent
    for (let i = index + step; i >= 0 && i < rows.length; i += step) {
      const entry = rows[i]
      if (adjacent && entry.nanos !== adjacent.nanos) break
      if (
        entry.branch !== selected.branch ||
        !entry.nanos ||
        entry.nanos === selected.nanos ||
        entry.tip === selected.tip
      )
        continue
      if (adjacent && entry.tip !== adjacent.tip) return
      adjacent ??= entry
    }
    return adjacent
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
  function comparePair(left, right) {
    return run(
      'Comparing saved tips…',
      async () => {
        if (
          ![left, right].every((saved) =>
            model.backups?.some((entry) => matches(entry, saved)),
          )
        )
          throw new Error('A backup changed. Refresh and choose it again.')
        await historyWorkspace.compareBackup(left.tip, right.tip)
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
    const previous = previousTip(records, inspected)
    const next = nextTip(records, inspected)
    return `<p><bdi>${escape(author)} &lt;${escape(email)}&gt;</bdi>${date ? ' · ' + escape(formatBackupDate(date)) : ''}</p>
      <pre dir="auto">${escape(message || '(no message)')}</pre>
      ${clipped ? '<p>This preview may be incomplete. Browse the backup for commit details.</p>' : ''}
      ${previous ? `<div class="backup-previous"><span>Previous distinct tip on this branch · <code title="${escape(previous.ref)}">${escape(previous.tip.slice(0, 12))}</code> · ${escape(formatBackupDate(new Date(Number(previous.nanos / 1000000n))))}</span>${button('comparePreviousBackup', 'Compare previous tip', 'history', 'mini')}</div>` : ''}
      ${previous || next ? `<div class="backup-step">${previous ? button('olderBackup', 'Older tip', null, 'mini quiet') : ''}${next ? button('newerBackup', 'Newer tip', null, 'mini quiet') : ''}</div>` : ''}`
  }
  function row({ ref, tip, index, branch, nanos }) {
    const date = nanos
      ? formatBackupDate(new Date(Number(nanos / 1000000n)))
      : 'Date unavailable'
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
    const utc = model.preferences?.effective.dates === 'utc'
    const {
      items,
      count,
      undated,
      start: offset,
    } = filter(records, query, current && model.repo.branch, start, {
      from,
      through,
      latest,
      distinct,
      utc,
    })
    start = offset
    const end = start + items.length
    const showClear = query || current || from || through || latest || distinct
    const suggestion =
      from && through && midnight(from, utc) > midnight(through, utc)
        ? 'Choose an end date on or after the start date.'
        : 'Try a different date range, branch name, backup ref or part of the commit ID.'
    const countText = count
      ? (count > pageSize ? `${start + 1}–${end} of ` : '') +
        count +
        (count === 1 ? ' backup' : ' backups')
      : 'No matching backups'
    return `${pinned ? `<div class="backup-pin">${glyph('pin')}<span>Compare from <bdi>${escape(pinned.branch || pinned.ref)}</bdi> · <code>${escape(pinned.tip.slice(0, 12))}</code></span>${button('showPinnedBackup', 'Show pin', null, 'mini quiet')}${button('unpinBackup', 'Clear pin', 'x', 'mini quiet')}</div>` : ''}
    <div class="backup-count"><span role="status">${countText}${undated ? ' · ' + undated + ' undated hidden' : ''}</span>
      ${showClear ? button('clearBackups', 'Clear filters', null, 'mini quiet') : ''}
      ${prior ? button('restoreBackupFilters', 'Back to results', 'history', 'mini quiet') : ''}
      ${
        count > pageSize
          ? `<span class="grow"></span><button class="button mini" data-action="prevBackups" ${start ? '' : 'disabled data-block'}>Previous</button>
       <button class="button mini" data-action="nextBackups" ${end < count ? '' : 'disabled data-block'}>Next</button>`
          : ''
      }</div>
      ${
        items.length
          ? items.map(row).join('')
          : `<p class="list-message">${suggestion}</p>`
      }`
  }
  function filterLabel() {
    const active = [from, through, latest, distinct].filter(Boolean).length
    return active ? 'Filters · ' + active : 'Filters'
  }
  function toggleFilters() {
    expanded = !expanded
    document.querySelector('#backupFilters').hidden = !expanded
    document
      .querySelector('[data-action=backupFilters]')
      .setAttribute('aria-expanded', String(expanded))
    if (expanded) document.querySelector('#backupFrom').focus()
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
      <button class="button mini" data-action="backupFilters" aria-controls="backupFilters" aria-expanded="${expanded}">${glyph('filter')}<span>${filterLabel()}</span></button>
    </div>
    <div id="backupFilters" ${expanded ? '' : 'hidden'}>
      <label>From <input type="date" id="backupFrom" value="${escape(from)}"></label>
      <label>Through <input type="date" id="backupThrough" value="${escape(through)}"></label>
      <span>${model.preferences?.effective.dates === 'utc' ? 'UTC' : 'Local'} dates</span>
      <label class="current-backups"><input type="checkbox" id="latestBackup" ${latest ? 'checked' : ''}> Latest per branch</label>
      <label class="current-backups" title="Show one matching save of each commit on each branch"><input type="checkbox" id="distinctBackups" ${distinct ? 'checked' : ''}> Distinct tips</label>
    </div><div id="backupResults">${contentRows()}</div>`
  }
  function update(step = 0, offset = 0) {
    const input = document.querySelector('#backupQuery')
    if (!input) return
    query = input.value
    current = !!document.querySelector('#currentBackups')?.checked
    from = document.querySelector('#backupFrom').value
    through = document.querySelector('#backupThrough').value
    latest = document.querySelector('#latestBackup').checked
    distinct = document.querySelector('#distinctBackups').checked
    document.querySelector('[data-action=backupFilters] span').textContent =
      filterLabel()
    start = step ? Math.max(0, start + step * pageSize) : offset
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
  function filterChanged(target) {
    prior = undefined
    if (target.id === 'latestBackup' && target.checked)
      document.querySelector('#distinctBackups').checked = false
    if (target.id === 'distinctBackups' && target.checked)
      document.querySelector('#latestBackup').checked = false
    update()
  }
  function setFilters(saved = {}) {
    document.querySelector('#backupQuery').value = saved.query || ''
    const check = document.querySelector('#currentBackups')
    if (check) check.checked = !!saved.current
    document.querySelector('#backupFrom').value = saved.from || ''
    document.querySelector('#backupThrough').value = saved.through || ''
    document.querySelector('#latestBackup').checked = !!saved.latest
    document.querySelector('#distinctBackups').checked = !!saved.distinct
    update(0, saved.start || 0)
  }
  function restoreFilters() {
    if (!prior) return
    const saved = prior
    prior = undefined
    inspected = records.some((row) => matches(row, saved.inspected))
      ? saved.inspected
      : undefined
    setFilters(saved)
    const control = document.querySelector(
      '[data-action=inspectBackup][aria-expanded=true]',
    )
    ;(control || document.querySelector('#backupQuery')).focus()
  }
  function locate(saved, showDetails = false) {
    const position = records?.findIndex((row) => matches(row, saved)) ?? -1
    if (position < 0) {
      toast('The backup is missing or its tip changed. Check the saved refs.')
      return
    }
    const offset = position - (position % pageSize)
    if (
      !prior &&
      (showDetails ||
        start !== offset ||
        query ||
        current ||
        from ||
        through ||
        latest ||
        distinct)
    )
      prior = {
        query,
        current,
        from,
        through,
        latest,
        distinct,
        start,
        inspected: inspected?.loading ? undefined : inspected,
      }
    setFilters({ start: offset })
    const row = records[position]
    if (showDetails && !matches(row, inspected)) inspect(row.index)
    const control = document.querySelector(
      `[data-action=inspectBackup][data-index="${row.index}"]`,
    )
    control.focus({ preventScroll: true })
    control.closest('.backup-item').scrollIntoView({ block: 'nearest' })
    announce('Located backup ' + row.ref)
  }
  function key(event) {
    if (
      event.altKey ||
      event.shiftKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.isComposing
    )
      return false
    const search = event.target.id === 'backupQuery'
    const row = event.target.closest('.backup-item')
    if (row && event.key === 'Escape') {
      document.querySelector('#backupQuery').focus()
      return true
    }
    if (!search && !row) return false
    const direction =
      event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!direction && !(search && event.key === 'Enter')) return false
    const controls = () => [
      ...document.querySelectorAll(
        '#backupResults [data-action=inspectBackup]',
      ),
    ]
    let items = controls()
    if (!items.length) return false
    if (!direction) {
      items[0].click()
      return true
    }
    let next = search
      ? direction > 0
        ? 0
        : items.length - 1
      : items.indexOf(row.querySelector('[data-action=inspectBackup]')) +
        direction
    if (!items[next]) {
      const action = direction > 0 ? 'nextBackups' : 'prevBackups'
      if (!document.querySelector(`[data-action=${action}]:enabled`))
        return true
      update(direction)
      items = controls()
      next = direction > 0 ? 0 : items.length - 1
    }
    items[next].focus({ preventScroll: true })
    items[next].closest('.backup-item').scrollIntoView({ block: 'nearest' })
    return true
  }
  return {
    reset,
    toggleFilters,
    key,
    locate,
    showPin: () => locate(pinned),
    view,
    update,
    filterChanged,
    restoreFilters,
    older: () => locate(previousTip(records, inspected), true),
    newer: () => locate(nextTip(records, inspected), true),
    clear() {
      prior = undefined
      setFilters()
      document.querySelector('#backupQuery').focus()
    },
    sorted,
    filter,
    pin,
    compare: (index) => comparePair(pinned, model.backups[index]),
    comparePrevious: () =>
      comparePair(previousTip(records, inspected), inspected),
    inspect,
    matches,
    previousTip,
    nextTip,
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
  return `<section class="notice good reversal-notice">${icon('history')}<span><strong>${escape(shortBranch(last.branch))}</strong> · Restore <code>${escape(last.tip.slice(0, 12))}</code> from <code>${escape(last.newTip.slice(0, 12))}</code>\nOnly the latest rewrite in this session can be reversed. The current tip will be backed up.</span><div class="actions">${button('showBackupSource', 'Show source', null, 'mini quiet')}${button('reverse', action + '…', 'history', 'mini')}</div></section>`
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
