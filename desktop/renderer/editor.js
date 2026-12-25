'use strict'

class HistoryDraftMismatch extends Error {}

const historyEditor = (() => {
  const datesApi =
    typeof module !== 'undefined' ? require('./graph.js') : commitGraph
  const operations = {
    edit: 'Edit metadata & signatures',
    squash: 'Squash commits',
    fixup: 'Fix up into oldest',
    reorder: 'Reorder commits',
    split: 'Split by file',
    drop: 'Remove empty commits',
  }
  const newFields = () => ({
    mode: 'keep',
    message: '',
    find: '',
    sign: 'keep',
    trailer: '',
    author: '',
    email: '',
    committer: '',
    committerEmail: '',
    changeAuthor: false,
    changeCommitter: false,
    dateMode: 'keep',
    authorTime: '',
    authorZone: '+0000',
    commitTime: '',
    commitZone: '+0000',
    shift: '',
    shiftField: 'both',
  })
  function forRow(row, sign = false) {
    const fields = newFields()
    if (row)
      Object.assign(fields, {
        author: row.author,
        email: row.email,
        committer: row.committer,
        committerEmail: row.committerEmail,
        authorTime: datesApi.localDate(row.date),
        authorZone: row.date.split(' ')[1] || '+0000',
        commitTime: datesApi.localDate(row.committed),
        commitZone: row.committed.split(' ')[1] || '+0000',
      })
    if (sign) fields.sign = 'sign'
    else if (row && canReword(row)) {
      fields.mode = 'reword'
      fields.message = row.message.replace(/\n$/, '')
      fields.original = fields.message
    }
    return fields
  }
  function canReword(row) {
    return !row.flags.some((flag) =>
      ['lossy', 'legacy', 'truncated', 'malformed'].includes(flag),
    )
  }
  function create(rows, sign) {
    const single = rows.length === 1
    return {
      rows,
      order: [...rows].reverse(),
      operation: 'edit',
      scope: 'all',
      common: forRow(single ? rows[0] : null, sign),
      dirty: false,
      overrides: new Map(),
      inspected: null,
      groupMessage: '',
      paths: new Set(),
      files: null,
    }
  }
  function snapshot(s) {
    const d = s.editor
    if (!d?.dirty) return null
    const { scope, order, filter, query } = s
    return {
      branch: s.data.branch,
      tip: s.data.head,
      request: { scope, order, filter, query },
      count: s.data.rows.length,
      ids: d.rows.map((row) => row.id),
      order: d.order.map((row) => row.id),
      operation: d.operation,
      common: d.common,
      overrides: [...d.overrides],
      scope: d.overrides.has(d.scope) ? d.scope : 'all',
      groupMessage: d.groupMessage,
      paths: [...d.paths],
    }
  }
  function restore(saved, rows) {
    const byId = new Map(rows.map((row) => [row.id, row]))
    const selected = saved.ids.map((id) => byId.get(id))
    if (selected.some((row) => !row))
      throw new HistoryDraftMismatch(
        'Some selected commits are missing. Open the original branch or export the draft.',
      )
    const overrides = new Map(saved.overrides)
    return {
      ...create(selected),
      dirty: true,
      operation: saved.operation,
      order: saved.order.map((id) => byId.get(id)),
      scope: saved.scope,
      common: saved.common,
      overrides,
      // Graph rows contain only subjects. Load full messages as their
      // overrides are opened, without reading the whole batch on recovery.
      pendingDetails: new Set(overrides.keys()),
      groupMessage: saved.groupMessage,
      paths: new Set(saved.paths),
    }
  }
  async function readRow(d, id) {
    const row = await api.detail(id)
    const index = d.rows.findIndex((item) => item.id === id)
    d.rows[index] = row
    d.pendingDetails?.delete(id)
    return row
  }
  async function splitFiles(row) {
    if (row.parents.length > 1)
      throw new Error('Merge commits cannot be split. Choose a regular commit.')
    const data = await api.diff({
      base: row.parents[0] || '',
      target: row.id,
      ignore: false,
      context: 0,
    })
    if (data.clipped)
      throw new Error(
        'The diff is truncated. Choose a smaller commit to split.',
      )
    return data.files
  }
  const active = (d) =>
    d.scope === 'all' ? d.common : d.overrides.get(d.scope) || d.inspected
  function beginOverride(d) {
    if (d.scope !== 'all' && !d.overrides.has(d.scope))
      d.overrides.set(d.scope, d.inspected)
  }
  const target = (d) =>
    d.rows.length === 1 ? d.rows[0] : d.rows.find((row) => row.id === d.scope)
  function assign(item, fields) {
    if (
      fields.mode !== 'keep' &&
      !(fields.mode === 'reword' && fields.message === fields.original)
    ) {
      item.mode = fields.mode
      item.message = fields.message
      if (item.mode === 'replace') item.find = fields.find
    }
    if (fields.sign !== 'keep') item.sign = fields.sign
    if (fields.trailer.trim()) item.trailer = fields.trailer.trim()
    if (fields.changeAuthor) {
      if (!fields.author || !fields.email)
        throw new Error('Enter both the author name and email.')
      item.author = fields.author
      item.email = fields.email
    }
    if (fields.changeCommitter) {
      if (!fields.committer || !fields.committerEmail)
        throw new Error('Enter both the committer name and email.')
      item.committer = fields.committer
      item.committerEmail = fields.committerEmail
    }
    if (fields.dateMode === 'shift') {
      const delta = Number(fields.shift) * 60
      if (!Number.isSafeInteger(delta) || !delta)
        throw new Error('Enter a nonzero offset in minutes.')
      if (fields.shiftField !== 'committer') item.date = '~' + delta
      if (fields.shiftField !== 'author') item.committed = '~' + delta
    }
    if (['author', 'both'].includes(fields.dateMode))
      item.date = datesApi.gitDate(fields.authorTime, fields.authorZone)
    if (['committer', 'both'].includes(fields.dateMode))
      item.committed = datesApi.gitDate(fields.commitTime, fields.commitZone)
    return item
  }
  function request(s) {
    const d = s.editor
    const ids = d.operation === 'reorder' ? d.order : d.rows
    const edit = d.operation === 'edit'
    const edits = ids
      .map((row) => {
        const item = { id: row.id }
        if (edit) assign(item, d.overrides.get(row.id) || d.common)
        return item
      })
      .filter((item) => !edit || Object.keys(item).length > 1)
    if (!edits.length)
      throw new Error(
        'Choose what to change, or edit the message before previewing.',
      )
    const result = {
      branch: s.data.branch,
      tip: s.data.head,
      operation: d.operation,
      edits,
    }
    if (d.operation === 'squash' || d.operation === 'split')
      result.message = d.groupMessage
    if (d.operation === 'split') result.paths = [...d.paths]
    return result
  }
  function field(key, label, value, placeholder = '', extra = '') {
    return `<label class="edit-field"><span>${label}</span><input data-field="${key}" id="edit-${key}" maxlength="4096" value="${escape(value)}" placeholder="${escape(placeholder)}" ${extra}></label>`
  }
  function select(key, label, options, value) {
    return `<label class="edit-field"><span>${label}</span><select data-field="${key}" id="edit-${key}">${htmlOptions(options, value)}</select></label>`
  }
  function area(key, label, value, placeholder, rows = 4) {
    return `<label class="edit-field"><span>${label}</span><textarea maxlength="1048576" id="edit-${key}" rows="${rows}" data-field="${key}" placeholder="${escape(placeholder)}">${escape(value)}</textarea></label>`
  }
  function person(f, author) {
    const key = author ? 'changeAuthor' : 'changeCommitter',
      label = author ? 'Author' : 'Committer'
    return `<div class="identity-edit"><label class="edit-checkbox"><input type="checkbox" data-field="${key}" id="edit-${key}" ${f[key] ? 'checked' : ''}>Change ${label.toLowerCase()}</label>
      ${
        f[key]
          ? `<div class="edit-pair">${
              author
                ? field('author', 'Name', f.author, 'Author name') +
                  field('email', 'Email', f.email, 'you@example.com')
                : field('committer', 'Name', f.committer, 'Committer name') +
                  field(
                    'committerEmail',
                    'Email',
                    f.committerEmail,
                    'you@example.com',
                  )
            }</div>
        ${model.repo.profile ? histButton(author ? 'useAuthor' : 'useCommitter', 'Use signing identity', 'key-round', 'quiet') : ''}`
          : ''
      }</div>`
  }
  function dates(f) {
    const change = (key, label, value, zone) =>
      `<div class="date-fields">${field(key + 'Time', label, value, '', 'type="datetime-local" step="1"')}${field(key + 'Zone', 'UTC offset', zone, '+0000')}</div>`
    return (
      select(
        'dateMode',
        'Dates',
        [
          ['keep', 'Keep timestamps and time zones'],
          ['shift', 'Shift by an interval'],
          ['author', 'Set author date'],
          ['committer', 'Set committer date'],
          ['both', 'Set both dates'],
        ],
        f.dateMode,
      ) +
      (f.dateMode === 'shift'
        ? `<div class="edit-pair">${field('shift', 'Minutes', f.shift, 'e.g. -60', 'type="number" step="1"')}${select(
            'shiftField',
            'Shift',
            [
              ['both', 'Both dates'],
              ['author', 'Author date'],
              ['committer', 'Committer date'],
            ],
            f.shiftField,
          )}</div>`
        : '') +
      (['author', 'both'].includes(f.dateMode)
        ? change('author', 'Author date', f.authorTime, f.authorZone)
        : '') +
      (['committer', 'both'].includes(f.dateMode)
        ? change('commit', 'Committer date', f.commitTime, f.commitZone)
        : '')
    )
  }
  function metadata(d) {
    const f = active(d),
      single = target(d)
    const options = [
      ['keep', 'Keep message'],
      ...(single && canReword(single) ? [['reword', 'Reword message']] : []),
      ['prefix', 'Prefix subjects'],
      ['replace', 'Find and replace'],
      ['append', 'Append paragraph'],
    ]
    const body =
      f.mode === 'keep'
        ? ''
        : f.mode === 'prefix'
          ? field('message', 'Prefix', f.message, 'fix: ')
          : f.mode === 'replace'
            ? field('find', 'Find literal text', f.find, 'Text to replace') +
              field(
                'message',
                'Replace with',
                f.message,
                'Leave empty to remove',
              )
            : area(
                'message',
                f.mode === 'reword' ? 'Commit message' : 'Paragraph',
                f.message,
                'Subject, then an optional body',
              )
    const profile = model.repo.profile
    return `${d.rows.length > 1 ? select('scope', 'Apply to', [['all', `All ${d.rows.length} selected commits`], ...d.rows.map((row) => [row.id, (d.overrides.has(row.id) ? '• ' : '') + row.id.slice(0, 8) + ' · ' + row.message.split('\n')[0]])], d.scope) : ''}
      ${d.overrides.size ? `<p class="edit-note">${d.overrides.size} individual override${d.overrides.size === 1 ? ' takes' : 's take'} priority over group settings. ${d.overrides.has(d.scope) ? histButton('removeOverride', 'Reset this override', 'refresh-cw', 'quiet') : ''}</p>` : ''}
      ${d.scope !== 'all' && !d.overrides.has(d.scope) ? '<p class="edit-note">Changing a field here creates an individual override.</p>' : ''}
      ${single && !canReword(single) ? '<p class="key-warning">This message cannot be safely edited as plain UTF-8.</p>' : ''}
      <div class="edit-group">${select('mode', 'Message', options, f.mode)}${body}
        ${field('trailer', 'Trailer (optional)', f.trailer, 'Co-authored-by: Name <you@example.com>')}</div>
      <div class="edit-group"><h3>Identity and time</h3>${person(f, true)}${person(f, false)}${dates(f)}</div>
      <div class="edit-group">${select(
        'sign',
        'Signature',
        [
          ['keep', 'Preserve · re-sign if needed'],
          ['sign', 'Sign with my key'],
          ['renew', 'Always re-sign with my key'],
          ['remove', 'Remove my verified signature'],
        ],
        f.sign,
      )}
      ${profile ? `<p class="edit-note">${icon('key-round')} ${escape(profile.name)} · ${escape(profile.fingerprint.slice(-12))} · ${escape(profile.match)}</p>` : `<p class="edit-note">Unsigned metadata edits work without a key.</p>${button('profile', 'Set up signing profile', 'key-round', 'mini quiet')}`}
      ${f.sign === 'remove' ? '<p class="key-warning">Only existing signatures that verify with the saved key can be removed.</p>' : ''}</div>`
  }
  function structure(d) {
    const split = d.operation === 'split'
    const explanation = {
      squash:
        'Combine consecutive commits. Keep the oldest identity, the final tree and a combined message.',
      fixup:
        'Keep the oldest commit message and identity. Fold later file changes into it.',
      drop: 'Remove commits that have the same tree as their single parent. The root is protected.',
      reorder:
        'Move independent changes up or down. Overlapping changes are refused during review.',
      split:
        'Choose changes for the first commit. Remaining files keep the original message.',
    }
    const list = split
      ? `<fieldset class="split-paths"><legend>Files in first commit</legend>${d.files?.map((file, i) => `<label><input type="checkbox" data-path-index="${i}" ${d.paths.has(file.path) ? 'checked' : ''}><bdi>${escape(file.from ? file.from + ' → ' + file.path : file.path)}</bdi></label>`).join('') || '<p>This commit has no file changes.</p>'}</fieldset>`
      : `<ol class="edit-order" aria-label="Commits from oldest to newest">${d.order.map((row, i) => `<li><code>${row.id.slice(0, 7)}</code><bdi>${escape(row.message.split('\n')[0] || '(no subject)')}</bdi>${d.operation === 'reorder' ? histIcon('moveUp', 'Move earlier', 'up', `data-index="${i}" ${i === 0 ? 'disabled data-block' : ''}`) + histIcon('moveDown', 'Move later', 'down', `data-index="${i}" ${i === d.order.length - 1 ? 'disabled data-block' : ''}`) : ''}</li>`).join('')}</ol>`
    return `<p class="edit-note">${explanation[d.operation]} Only unsigned commits on one uninterrupted line can be changed this way.</p>
      ${split || d.operation === 'squash' ? area('groupMessage', split ? 'First commit message' : 'Combined message (optional)', d.groupMessage, split ? 'Describe these files' : 'Leave blank to join the existing messages', 3) : ''}
      ${split ? '' : '<h3>Oldest to newest</h3>'}${list}`
  }
  function identityLabel(value) {
    const stamp = value.match(/ · (\d+) ([+-]\d{4})$/)
    if (!stamp) return value
    const time = datesApi.localDate(stamp[1] + ' ' + stamp[2])
    return time
      ? value.slice(0, stamp.index) +
          ' · ' +
          time.replace('T', ' ') +
          ' UTC' +
          stamp[2].slice(0, 3) +
          ':' +
          stamp[2].slice(3)
      : value
  }
  function beforeAfter(oldValue, newValue, label) {
    if (!newValue) return ''
    return `<div class="change-set">
      <div><span>${label} · Before</span><pre>${escape(oldValue || '(empty)')}</pre></div>
      <div><span>${label} · After</span><pre>${escape(newValue)}</pre></div></div>`
  }
  function impactView(s, item) {
    const op = s.review.operation
    const role = {
      edit: 'Edited',
      selected: 'Selected',
      descendant: 'Descendant',
      squash: 'Squash',
      fixup: 'Fix up',
      drop: 'Remove',
      reorder: 'Reorder',
      split: 'Split',
    }[item.role]
    const signature = {
      sign: 'Sign',
      renew: 'Re-sign',
      remove: 'Remove signature',
      replace: 'Replace signature',
    }[item.signature]
    const row = s.byId.get(item.id)
    return `<article><header>${glyph('commit')}<code title="${item.id}">${item.id.slice(0, 10)}</code>
      <span>${escape(role || item.role)}</span>${item.signature ? `<span>${icon('fingerprint')}${escape(signature || item.signature)}</span>` : ''}</header>
      ${item.newMessage && op === 'edit' ? beforeAfter(item.oldMessage, item.newMessage, 'Message') : `<p><bdi>${escape(row?.message || item.subject)}</bdi></p>`}
      ${op === 'squash' && item.newMessage ? `<pre class="squashed-text">${escape(item.newMessage)}</pre>` : ''}
      ${beforeAfter(identityLabel(item.oldAuthor), identityLabel(item.author), 'Author')}
      ${beforeAfter(identityLabel(item.oldCommitter), identityLabel(item.committer), 'Committer')}</article>`
  }
  function reviewSummary(r) {
    const stat = (name, value) =>
      `<div><strong>${value.toLocaleString()}</strong><span>${name}</span></div>`
    const signatures = [
      [r.signatures - r.renewals - r.replacements, 'sign'],
      [r.renewals, 're-sign'],
      [r.replacements, 'replace'],
      [r.removals, 'remove'],
    ].filter(([count]) => count)
    return `<section class="review-summary">
      <h3>Branch impact</h3>
      <div class="review-card">
        <div class="review-branch">${icon('git-branch')}<bdi>${escape(shortBranch(r.branch))}</bdi><code title="${r.tip}">${r.tip.slice(0, 12)}</code></div>
        <div class="edit-stats">${stat('Selected', r.selected)}${stat('Affected', r.affected)}${stat('Descendants', r.descendants)}${stat('New commits', r.written)}</div>
        ${signatures.length ? `<div class="sign-impact"><h4>${icon('fingerprint')}Signatures</h4><p>${signatures.map(([count, action]) => count.toLocaleString() + ' to ' + action).join(' · ')}</p><code>${escape(r.fingerprint)}</code></div>` : ''}
      </div>
      ${r.affected ? `<div class="review-safety">${icon('shield-check')}<div><h4>Backup on apply</h4><p>The old tip is saved. The final tree and other refs stay intact.</p></div></div>` : ''}
    </section>`
  }
  function review(s) {
    const r = s.review
    const impact = r.impacts.slice(0, s.editor.reviewLimit || 150)
    const canApply = r.affected && !model.pending
    return `<section class="edit-review">
      <div class="scroll-pane">
        <div class="eyebrow">${icon('scan-line')}Read-only preview</div>
        <h2 tabindex="-1">Review changes</h2>
        ${!r.affected ? '<p class="notice good">No changes are needed for this selection.</p>' : ''}
        ${r.replacements ? `<p class="notice">This replaces ${r.replacements.toLocaleString()} ${r.replacements === 1 ? 'signature' : 'signatures'} that may belong to a different key.</p>` : ''}
        ${r.removals ? `<p class="notice">This removes ${r.removals.toLocaleString()} verified ${r.removals === 1 ? 'signature' : 'signatures'}.</p>` : ''}
        <div class="review-body">
        ${reviewSummary(r)}
        <section class="review-changes">
        ${
          r.operation !== 'edit'
            ? `<div class="review-operation"><h3>${escape(operations[r.operation])}</h3><p class="hint">${escape(s.editor.groupMessage || (r.operation === 'reorder' ? 'New order from oldest to newest' : r.operation === 'split' ? 'Split file changes' : 'Keep the final file tree'))}</p>
          ${r.operation === 'reorder' ? `<ol class="edit-order">${s.editor.order.map((row) => `<li><code>${row.id.slice(0, 8)}</code><bdi>${escape(row.message.split('\n')[0])}</bdi></li>`).join('')}</ol>` : ''}
          ${r.operation === 'split' ? `<div class="review-files">${[...s.editor.paths].map((path) => `<code>${escape(path)}</code>`).join('')}</div>` : ''}</div>`
            : ''
        }
        ${impact.length ? `<h3>Affected commits</h3><div class="impact-list">${impact.map((item) => impactView(s, item)).join('')}</div>` : ''}
        ${r.impacts.length > impact.length ? histButton('moreImpacts', 'Show more affected commits', 'down', 'quiet') : ''}
        ${r.impacts.length < r.affected ? '<p class="hint">The list is truncated. Totals include all affected commits.</p>' : ''}
        </section></div>
      </div>
      <div class="edit-footer">${histButton('backEdit', 'Back to edit', 'previous', 'quiet')}<span class="grow"></span>${canApply ? '<span class="confirm-note">Confirmation required</span>' + histButton('applyEdit', 'Apply edits…', 'check', 'primary') : histButton('discardEdit', 'Close', 'x')}</div></section>`
  }
  function view(s) {
    const d = s.editor
    if (!d) return ''
    if (s.review) return review(s)
    const list = Object.entries(operations).filter(([op]) => {
      if (op === 'edit' || op === 'drop') return true
      return op === 'split' ? d.rows.length === 1 : d.rows.length > 1
    })
    return `<form id="editForm"><div class="scroll-pane">
      <div class="editor-heading"><h2>${d.rows.length === 1 ? 'Edit commit' : 'Edit ' + d.rows.length + ' commits'}</h2>
        ${d.rows.length === 1 ? `<code>${d.rows[0].id.slice(0, 8)}</code>` : ''}</div>
      ${select('operation', 'Operation', list, d.operation)}
      ${d.operation === 'edit' ? metadata(d) : structure(d)}
    </div><div class="edit-footer">${histButton('discardEdit', 'Cancel', '', 'quiet')}<span class="grow"></span>
      <button type="submit" class="button primary mini" id="previewEdits">${icon('scan-line')}Review changes</button></div></form>`
  }
  function input(s, el) {
    const d = s.editor,
      key = el.dataset.field
    if (!d) return
    if (el.dataset.pathIndex !== undefined) {
      const file = d.files[Number(el.dataset.pathIndex)]
      for (const path of [file.from, file.path].filter(Boolean)) {
        if (el.checked) d.paths.add(path)
        else d.paths.delete(path)
      }
    } else if (key === 'groupMessage') d.groupMessage = el.value
    else if (
      key &&
      key !== 'operation' &&
      key !== 'scope' &&
      key !== 'mode' &&
      Object.hasOwn(active(d), key)
    ) {
      beginOverride(d)
      active(d)[key] = el.type === 'checkbox' ? el.checked : el.value
    } else return
    d.dirty = true
  }
  function change(s, el, refresh) {
    const d = s.editor,
      key = el.dataset.field
    if (!d || !key) return
    const value = el.value
    if (key === 'operation') {
      if (value === 'split' && !d.files)
        return run('Reading changed files…', async () => {
          d.files = await splitFiles(d.rows[0])
          d.operation = value
          d.dirty = true
          scheduleDraft()
        })
      d.operation = value
      d.dirty = true
    } else if (key === 'scope') {
      if (
        value === 'all' ||
        (d.overrides.has(value) && !d.pendingDetails?.has(value))
      )
        d.scope = value
      else
        return run('Reading commit details…', async () => {
          const row = await readRow(d, value)
          if (d.overrides.has(value)) {
            d.scope = value
            return
          }
          const f = forRow(row)
          if (d.common.mode !== 'keep')
            Object.assign(f, {
              mode: d.common.mode,
              message: d.common.message,
              find: d.common.find,
            })
          for (const key of [
            'sign',
            'trailer',
            'dateMode',
            'shift',
            'shiftField',
          ])
            f[key] = d.common[key]
          if (d.common.changeAuthor)
            Object.assign(f, {
              changeAuthor: true,
              author: d.common.author,
              email: d.common.email,
            })
          if (d.common.changeCommitter)
            Object.assign(f, {
              changeCommitter: true,
              committer: d.common.committer,
              committerEmail: d.common.committerEmail,
            })
          for (const [field, time, zone] of [
            ['author', 'authorTime', 'authorZone'],
            ['committer', 'commitTime', 'commitZone'],
          ]) {
            if ([field, 'both'].includes(d.common.dateMode)) {
              f[time] = d.common[time]
              f[zone] = d.common[zone]
            }
          }
          d.inspected = f
          d.scope = value
        })
    } else if (key === 'mode') {
      beginOverride(d)
      const f = active(d)
      f.textByMode = { ...f.textByMode, [f.mode]: f.message }
      f.mode = value
      f.message =
        f.textByMode[value] ??
        (value === 'reword' ? target(d)?.message.replace(/\n$/, '') || '' : '')
      d.dirty = true
    } else if (
      !['changeAuthor', 'changeCommitter', 'dateMode', 'sign'].includes(key)
    )
      return
    const top = el.closest('.scroll-pane')?.scrollTop || 0
    refresh()
    const page = document.querySelector('#editForm .scroll-pane')
    if (page) page.scrollTop = top
    document.getElementById('edit-' + key)?.focus({ preventScroll: true })
  }
  function command(s, action, button, refresh) {
    const d = s.editor
    if (!d) return
    if (action === 'useAuthor' || action === 'useCommitter') beginOverride(d)
    const f = active(d)
    if (action === 'useAuthor')
      Object.assign(f, {
        author: model.repo.profile.name,
        email: model.repo.profile.email,
      })
    if (action === 'useCommitter')
      Object.assign(f, {
        committer: model.repo.profile.name,
        committerEmail: model.repo.profile.email,
      })
    if (action === 'moveUp' || action === 'moveDown') {
      const i = Number(button.dataset.index)
      const next = i + (action === 'moveUp' ? -1 : 1)
      if (!d.order[next]) return
      d.order.splice(next, 0, ...d.order.splice(i, 1))
    }
    if (action === 'removeOverride') {
      d.overrides.delete(d.scope)
      d.scope = 'all'
    }
    if (action === 'moreImpacts') d.reviewLimit = (d.reviewLimit || 150) + 150
    else d.dirty = true
    const top =
      document.querySelector('.inspector .scroll-pane')?.scrollTop || 0
    refresh()
    document.querySelector('.inspector .scroll-pane').scrollTop = top
  }
  return {
    view,
    create,
    input,
    change,
    request,
    command,
    snapshot,
    restore,
    readRow,
    splitFiles,
  }
})()
if (typeof module !== 'undefined') module.exports = historyEditor
