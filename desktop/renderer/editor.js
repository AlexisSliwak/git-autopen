'use strict'

class HistoryDraftMismatch extends Error {}

const historyEditor = (() => {
  const controls =
    typeof module !== 'undefined'
      ? require('./editor-controls.js')
      : editorControls
  const datesApi =
    typeof module !== 'undefined' ? require('./graph.js') : commitGraph
  const diffApi =
    typeof module !== 'undefined' ? require('./diff.js') : diffViewer
  const { nextUnviewed, fitsClipboard } =
    typeof module !== 'undefined' ? require('./review-list.js') : reviewList
  const operations = {
    edit: 'Edit metadata & signatures',
    squash: 'Squash commits',
    fixup: 'Fix up into oldest',
    reorder: 'Reorder commits',
    split: 'Split by file',
    drop: 'Remove empty commits',
  }
  const structuralLimit = 'Choose up to 128 commits for a structural change.'
  const disabled = (condition) => (condition ? 'disabled data-block' : '')
  const subject = (row) => row.message.split('\n', 1)[0] || '(no subject)'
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
  const originalMessage = (row) => row.message.replace(/\n$/, '')
  function forRow(row, { sign = false, reword = true } = {}) {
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
    else if (reword && row && canReword(row)) {
      fields.mode = 'reword'
      fields.message = originalMessage(row)
      fields.original = fields.message
    }
    return fields
  }
  function canReword(row) {
    return !row.flags.some((flag) =>
      ['lossy', 'legacy', 'truncated', 'malformed'].includes(flag),
    )
  }
  function create(rows, sign, loadedCount = rows.length) {
    // Match the editable request and recovery limits before accepting edits.
    if (rows.length > 10000)
      throw new Error(
        'Choose up to 10,000 commits for one edit. Your selection is unchanged.',
      )
    if (loadedCount > 100000)
      throw new Error(
        'The graph has more than 100,000 loaded commits. Narrow it with a Git search before editing so this draft can be recovered.',
      )
    const single = rows.length === 1
    return {
      rows,
      order: [...rows].reverse(),
      operation: 'edit',
      scope: 'all',
      common: forRow(single ? rows[0] : null, { sign }),
      dirty: false,
      overrides: new Map(),
      inspected: null,
      details: new Map(),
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
      groupMessage: saved.groupMessage,
      paths: new Set(saved.paths),
    }
  }
  async function readRow(d, id) {
    const row = await api.detail(id)
    if (row.id !== id)
      throw new Error('Unexpected commit. Open the selection again.')
    const fields = d.rows.length === 1 ? d.common : d.overrides.get(id)
    if (fields?.mode === 'reword' && canReword(row))
      fields.original = originalMessage(row)
    if (d.rows.length === 1) d.rows[0] = row
    else {
      // Keep the graph's bounded subjects stable as full messages arrive.
      // Only actual edits, never the details cache, belong in the draft.
      if (d.details.size >= 16) d.details.delete(d.details.keys().next().value)
      d.details.set(id, row)
    }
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
    const parts = diffApi.sections(data.patch)
    // Keep splitting usable if Git's sections cannot be paired reliably.
    // The patch is view state, never part of the path set or draft.
    if (parts.length !== data.files.length) return data.files
    return data.files.map((file, index) => ({ ...file, patch: parts[index] }))
  }
  const active = (d) =>
    d.scope === 'all' ? d.common : d.overrides.get(d.scope) || d.inspected
  function beginOverride(d) {
    if (d.scope !== 'all' && !d.overrides.has(d.scope)) {
      if (d.lastReset?.id === d.scope) d.lastReset = null
      d.overrides.set(d.scope, d.inspected)
    }
  }
  const target = (d) =>
    d.rows.length === 1 ? d.rows[0] : d.details.get(d.scope)
  class EditProblem extends Error {
    constructor(scope, field, message) {
      super(message)
      this.scope = scope
      this.field = field
    }
  }
  const editsMessage = (f) =>
    f.mode !== 'keep' && !(f.mode === 'reword' && f.message === f.original)
  const hasEdits = (f) =>
    !!(
      editsMessage(f) ||
      f.sign !== 'keep' ||
      f.trailer.trim() ||
      f.changeAuthor ||
      f.changeCommitter ||
      f.dateMode !== 'keep'
    )
  function assign(fields, scope) {
    const item = {}
    const invalid = (field, message) => {
      throw new EditProblem(scope, field, message)
    }
    if (editsMessage(fields)) {
      if (fields.mode === 'replace' && !fields.find)
        invalid(
          'find',
          'Enter the text to find. Leave the replacement empty to remove it.',
        )
      if (
        fields.mode === 'prefix' &&
        (!fields.message || /[\r\n]/.test(fields.message))
      )
        invalid('message', 'Enter a single line to prefix each subject.')
      if (
        ['append', 'reword'].includes(fields.mode) &&
        !/\P{White_Space}/u.test(fields.message)
      )
        invalid(
          'message',
          fields.mode === 'append'
            ? 'Enter a paragraph to append.'
            : 'Enter a commit message.',
        )
      item.mode = fields.mode
      item.message = fields.message
      if (item.mode === 'replace') item.find = fields.find
    }
    if (fields.sign !== 'keep') item.sign = fields.sign
    if (fields.trailer.trim()) {
      item.trailer = fields.trailer.trim()
      if (!/^[a-zA-Z0-9-]+: [^\p{Cc}]+$/u.test(item.trailer))
        invalid(
          'trailer',
          'Use one trailer such as Reviewed-by: Name <you@example.com>.',
        )
    }
    const person = (name, email) => {
      for (const key of [name, email]) {
        const value = fields[key]
        const label = name + (key === name ? ' name' : ' email')
        if (!value || (key === email && !value.includes('@')))
          invalid(key, 'Enter a valid ' + label + '.')
        if (/^\p{White_Space}|\p{White_Space}$/u.test(value))
          invalid(
            key,
            'Remove leading or trailing spaces from the ' + label + '.',
          )
        if (/[<>\p{Cc}]/u.test(value))
          invalid(
            key,
            'Remove angle brackets or control characters from the ' +
              label +
              '.',
          )
        item[key] = value
      }
    }
    if (fields.changeAuthor) person('author', 'email')
    if (fields.changeCommitter) person('committer', 'committerEmail')
    const date = (key) => {
      const zone = fields[key + 'Zone']
      try {
        return datesApi.gitDate(fields[key + 'Time'], zone)
      } catch (error) {
        invalid(
          key + (datesApi.validZone(zone) ? 'Time' : 'Zone'),
          error.message,
        )
      }
    }
    if (fields.dateMode === 'shift') {
      const delta = Number(fields.shift) * 60
      if (!Number.isSafeInteger(delta) || !delta)
        invalid('shift', 'Enter a nonzero offset in minutes.')
      if (fields.shiftField !== 'committer') item.date = '~' + delta
      if (fields.shiftField !== 'author') item.committed = '~' + delta
    }
    if (['author', 'both'].includes(fields.dateMode)) item.date = date('author')
    if (['committer', 'both'].includes(fields.dateMode))
      item.committed = date('commit')
    return item
  }
  // Mirror the v1 record sizes in desktop/history.cjs before Electron
  // serializes a shared edit once per target. Main still validates every field.
  const utf8 = new TextEncoder()
  const hexSize = (value) => (value ? 2 * utf8.encode(value).length : 0)
  function messageSize(value, scope, field) {
    const size = hexSize(value)
    // A textarea's maxlength counts UTF-16 units. The engine limits UTF-8 bytes.
    if (size > 2 * 1024 * 1024)
      throw new EditProblem(
        scope,
        field,
        'Shorten this message to 1 MiB of UTF-8 text or less.',
      )
    return size
  }
  function editFields(fields, scope = 'all') {
    if (!hasEdits(fields)) return null
    const item = assign(fields, scope)
    const size =
      12 +
      (item.sign ?? 'keep').length +
      (item.mode ?? 'keep').length +
      (item.date?.length ?? 0) +
      (item.committed?.length ?? 0) +
      messageSize(item.message, scope, 'message') +
      hexSize(item.find) +
      hexSize(item.author) +
      hexSize(item.email) +
      hexSize(item.committer) +
      hexSize(item.committerEmail) +
      hexSize(item.trailer)
    return { item, size }
  }
  function request(s) {
    const d = s.editor
    const ids = d.operation === 'reorder' ? d.order : d.rows
    const edit = d.operation === 'edit'
    if (!edit && ids.length > 128) throw new Error(structuralLimit)
    if (
      d.operation === 'squash' &&
      d.groupMessage &&
      !/\P{White_Space}/u.test(d.groupMessage)
    )
      throw new EditProblem(
        'all',
        'groupMessage',
        'Enter a combined message or leave the field empty to join the original messages.',
      )
    if (d.operation === 'split') {
      const count = firstCount(d)
      if (!count || count === d.files.length)
        throw new Error('Leave at least one changed file in each commit.')
      if (!d.groupMessage.trim())
        throw new EditProblem(
          'all',
          'groupMessage',
          'Enter a message for the first commit.',
        )
    }
    const edits = []
    // v1 and six delimiters, then the branch, tip and operation.
    let size =
      8 + hexSize(s.data.branch) + s.data.head.length + d.operation.length
    if (d.operation === 'squash' || d.operation === 'split')
      size += messageSize(d.groupMessage, 'all', 'groupMessage')
    if (d.operation === 'split') {
      size += Math.max(0, d.paths.size - 1)
      for (const path of d.paths) size += hexSize(path)
    }
    const group =
      edit && d.overrides.size < ids.length ? editFields(d.common) : null
    for (const { id } of ids) {
      const fields =
        edit && d.overrides.has(id)
          ? editFields(d.overrides.get(id), id)
          : group
      if (edit && !fields) continue
      size += id.length + (fields?.size ?? 20)
      if (size > 8 * 1024 * 1024)
        throw new Error(
          'The selected changes exceed 8 MiB. Review a smaller batch.',
        )
      edits.push({ id, ...fields?.item })
    }
    if (!edits.length && d.overrides.size === d.rows.length)
      throw new Error(
        'Every commit skips direct edits. Rejoin a commit to the group or edit one individually.',
      )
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
  // A batch can fail on a field outside the current form. Load just that
  // commit before focusing the field, leaving the draft and selection intact.
  function prepare(s, refresh) {
    if (!s.editor || s.review) return
    try {
      return request(s)
    } catch (error) {
      const reveal = () => {
        const notice = document.querySelector('#editProblem')
        if (!notice) return
        clearProblem(notice.closest('form'))
        const scope =
          error.scope &&
          s.editor.operation === 'edit' &&
          s.editor.rows.length > 1
            ? (error.scope === 'all'
                ? 'Group settings'
                : 'Commit ' + error.scope.slice(0, 10)) + ' · '
            : ''
        notice.textContent = scope + error.message
        const field =
          error.field && document.querySelector('#edit-' + error.field)
        if (field) {
          field.setAttribute('aria-invalid', 'true')
          field.setAttribute('aria-errormessage', 'editProblem')
          refocus('#edit-' + error.field)
        } else refocus('#previewEdits')
      }
      if (
        error instanceof EditProblem &&
        s.editor.operation === 'edit' &&
        (s.editor.scope !== error.scope || s.editor.subjectPage)
      ) {
        showScope(s, error.scope, refresh).then((opened) => {
          if (opened) reveal()
        })
      } else reveal()
    }
  }
  function clearProblem(form, changed) {
    const problem = form?.querySelector('#editProblem:not(:empty)')
    if (!problem) return
    const field = form.querySelector('[aria-invalid="true"]')
    if (field && changed && field !== changed) return
    field?.removeAttribute('aria-invalid')
    field?.removeAttribute('aria-errormessage')
    problem.textContent = ''
  }
  function field(key, label, value, placeholder = '', extra = '') {
    const suggest = [
      'author',
      'email',
      'committer',
      'committerEmail',
      'trailer',
    ].includes(key)
      ? 'role="combobox" aria-autocomplete="list" aria-controls="editPeople" aria-expanded="false" autocomplete="off"'
      : ''
    return `<label class="edit-field"><span>${label}</span><input data-field="${key}" ${suggest} id="edit-${key}" maxlength="4096" value="${escape(value)}" placeholder="${escape(placeholder)}" ${extra}></label>`
  }
  function select(key, label, options, value) {
    return `<label class="edit-field"><span>${label}</span><select data-field="${key}" id="edit-${key}">${htmlOptions(options, value)}</select></label>`
  }
  function messageInfo(text) {
    const [first, second] = text.split('\n', 2)
    const size = first.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, 'x').length
    const hint = second?.trim() ? ' · Leave a blank line before the body' : ''
    return `Subject · ${size.toLocaleString()} character${size === 1 ? '' : 's'}${hint}`
  }
  function area(key, label, value, placeholder, rows = 4, hasSubject = true) {
    // HTML drops the first line break after <textarea>. Supply our own to
    // preserve messages that start with one when a draft is rendered again.
    return `<label class="edit-field"><span>${label}</span><textarea maxlength="1048576" id="edit-${key}" rows="${rows}" data-field="${key}" placeholder="${escape(placeholder)}" ${hasSubject ? 'aria-describedby="messageInfo"' : ''}>
${escape(value)}</textarea></label>${hasSubject ? `<p class="edit-note" id="messageInfo">${messageInfo(value)}</p>` : ''}`
  }
  function restoreButton(f) {
    if (f.mode !== 'reword' || f.original === undefined) return ''
    return histButton(
      'restoreMessage',
      'Restore original',
      'undo',
      'quiet',
      f.message === f.original ? 'hidden' : '',
    )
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
        ${model.repo.profile ? histButton(author ? 'useAuthor' : 'useCommitter', 'Use signing identity', 'key-round', 'quiet') : ''}
        ${!author && f.changeAuthor ? histButton('copyAuthor', 'Copy author', 'copy', 'quiet') : ''}`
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
        : '') +
      (f.dateMode === 'both'
        ? histButton(
            'copyAuthorTime',
            'Copy author date and offset',
            'copy',
            'quiet',
          )
        : '')
    )
  }
  function overrideNote(d) {
    const n = d.overrides.size
    const here = d.overrides.has(d.scope)
    const skip = d.scope !== 'all' && !here && hasEdits(d.common)
    return `${n ? `<p class="edit-note">${n} individual override${n === 1 ? ' takes' : 's take'} priority over group settings.</p>` : ''}
      ${n === d.rows.length && d.scope === 'all' ? '<p class="key-warning">No commits use these group settings. Rejoin a skipped commit or reset an override.</p>' : ''}
      ${d.scope !== 'all' && !here ? '<p class="edit-note">Changing a field here creates an individual override.</p>' : ''}
      ${here && !hasEdits(d.overrides.get(d.scope)) ? '<p class="edit-note">No direct edits. A change to a parent can still change this commit’s ID.</p>' : ''}
      ${n > Number(here) ? histButton('nextOverride', 'Next override', 'arrow', 'quiet') : ''}
      ${skip ? histButton('skipGroup', 'Skip group edits', '', 'quiet') : ''}
      ${here ? histButton('removeOverride', 'Reset this override', 'refresh-cw', 'quiet') : ''}
      ${d.scope === 'all' && d.lastReset ? histButton('undoReset', 'Undo reset · ' + d.lastReset.id.slice(0, 8), 'undo', 'quiet') : ''}`
  }
  const nativeLimit = 128
  const scopePageSize = 8
  function scopeKind(d, row) {
    const fields = d.overrides.get(row.id)
    if (!fields) return 'group'
    return hasEdits(fields) ? 'overrides' : 'skipped'
  }
  function canRejoin(d, row) {
    const fields = d.overrides.get(row.id)
    if (!fields) return false
    // A no-op override can still hold unused text from another mode. Only
    // a pristine Skip can be removed without inspecting the full draft.
    const skipped = forRow(row, { reword: false })
    return Object.keys(fields).every((key) => fields[key] === skipped[key])
  }
  function groupAction(d, row) {
    if (!d.overrides.has(row.id)) return 'skip'
    if ((row.id !== d.scope || target(d)) && canRejoin(d, row)) return 'rejoin'
  }
  function setGroupAction(d, row, action) {
    if (action === 'rejoin') {
      if (d.scope === row.id) d.inspected = inherited(target(d), d.common)
      d.overrides.delete(row.id)
    } else {
      if (d.lastReset?.id === row.id) d.lastReset = null
      d.overrides.set(row.id, forRow(row, { reword: false }))
    }
    d.dirty = true
  }
  const scopePeople = (row) => [
    `${row.author} <${row.email}>`,
    `${row.committer} <${row.committerEmail}>`,
  ]
  const firstLine = (text) => text.split('\n', 1)[0].replace(/\r$/, '')
  function draftSubject(d, row) {
    const fields = d.overrides.get(row.id)
    if (fields?.mode !== 'reword' || !editsMessage(fields)) return ''
    const title = firstLine(fields.message)
    return title === firstLine(fields.original ?? row.message) ? '' : title
  }
  function scopePage(d, query, offset = 0, kind = 'all') {
    const term = query.trim().toLowerCase()
    const position = /^#(\d+)$/.exec(term)
    const accepts = (row) => kind === 'all' || scopeKind(d, row) === kind
    const indices = []
    let total = 0
    if (!term && kind === 'all') {
      total = d.rows.length
      for (let i = offset; i < Math.min(total, offset + scopePageSize); i++)
        indices.push(i)
    } else if (position) {
      const i = Number(position[1]) - 1
      if (d.rows[i] && accepts(d.rows[i])) indices.push(i)
      total = indices.length
    } else {
      // Only index the selection when the user actually searches it.
      if (term)
        d.scopeTerms ??= d.rows.map((row) =>
          [subject(row), ...scopePeople(row)].join('\0').toLowerCase(),
        )
      for (let i = 0; i < d.rows.length; i++) {
        if (!accepts(d.rows[i])) continue
        if (
          term &&
          !d.rows[i].id.includes(term) &&
          !d.scopeTerms[i].includes(term) &&
          !draftSubject(d, d.rows[i]).toLowerCase().includes(term)
        )
          continue
        if (total >= offset && indices.length < scopePageSize) indices.push(i)
        total++
      }
    }
    return {
      indices,
      total,
      previous: offset ? Math.max(0, offset - scopePageSize) : null,
      next: offset + scopePageSize < total ? offset + scopePageSize : null,
    }
  }
  function scopeLabel(text) {
    return text.length > 180
      ? text.slice(0, 180).replace(/[\uD800-\uDBFF]$/, '') + '…'
      : text
  }
  const scopeSubject = (row) => scopeLabel(subject(row))
  function matchedPerson(row, term) {
    if (!term || /^#\d+$/.test(term)) return ''
    const [author, committer] = scopePeople(row)
    const a = author.toLowerCase().includes(term)
    const c = committer.toLowerCase().includes(term)
    if (!a && !c) return ''
    const label = (role, person) =>
      `<small>${role} · ${escape(scopeLabel(person))}</small>`
    if (
      a &&
      c &&
      row.author === row.committer &&
      row.email === row.committerEmail
    )
      return label('Both', author)
    return (
      (a ? label('Author', author) : '') +
      (c ? label('Committer', committer) : '')
    )
  }
  function scopeResults(d) {
    if (!d.scopeSearch) return ''
    const { query, offset, kind } = d.scopeSearch
    const { indices, total, previous, next } = scopePage(d, query, offset, kind)
    if (offset && offset >= total) {
      d.scopeSearch.offset = Math.max(
        0,
        Math.floor((total - 1) / scopePageSize) * scopePageSize,
      )
      return scopeResults(d)
    }
    if (!total)
      return '<p class="edit-note" role="status">No matches. Search by subject, ID, person or position like #42.</p>'
    const nav = (page, label, graphic) =>
      histIcon(
        'scopePage',
        label,
        graphic,
        `data-index="${page ?? ''}" ${disabled(page === null)}`,
      )
    const pages =
      previous !== null || next !== null
        ? `<div class="scope-pages">
      ${nav(previous, 'Previous selected commits (Page Up)', 'previous')}
      <span role="status">${offset + 1}–${offset + indices.length} of ${total}</span>
      ${nav(next, 'Next selected commits (Page Down)', 'arrow')}
    </div>`
        : `<span class="sr-only" role="status">${total} matching ${total === 1 ? 'commit' : 'commits'}</span>`
    const term = query.trim().toLowerCase()
    const actions = indices.map((i) => groupAction(d, d.rows[i]))
    const bulk = (verb, label) => {
      const count = actions.filter((action) => action === verb).length
      return count > 1
        ? histButton(verb + 'Shown', `${label} shown (${count})`, '', 'quiet')
        : ''
    }
    const controls =
      bulk('skip', 'Skip') +
      bulk('rejoin', 'Rejoin') +
      (canEditSubjects(d)
        ? histButton(
            'editShownSubjects',
            'Edit shown subjects',
            'edit',
            'quiet',
          )
        : '')
    return (
      pages +
      (controls ? `<div class="scope-actions">${controls}</div>` : '') +
      indices
        .map((i, n) => {
          const row = d.rows[i]
          const status = scopeKind(d, row)
          const short = row.id.slice(0, 8)
          const title = escape(scopeSubject(row))
          const draft = draftSubject(d, row)
          const skip = actions[n] === 'skip'
          const action = actions[n]
            ? histButton(
                'toggleSkip',
                skip ? 'Skip' : 'Rejoin',
                '',
                'quiet',
                `data-index="${i}" aria-label="${skip ? 'Skip group edits for' : 'Rejoin the group with'} ${short}"`,
              )
            : `<span class="scope-override">${status === 'skipped' ? 'Skipped' : 'Override'}</span>`
          return `<div class="scope-row">
          <button type="button" data-h="chooseScope" data-index="${i}" aria-pressed="${row.id === d.scope}">
          <span>#${i + 1}</span><code>${short}</code><bdi title="${title}">${title}${draft ? `<small>Draft · ${escape(scopeLabel(draft))}</small>` : ''}${matchedPerson(row, term)}</bdi>
          </button>${action}</div>`
        })
        .join('')
    )
  }
  function showScopeResults(d, form, search) {
    d.scopeSearch = search
    const field = form.querySelector('#scopeFind')
    if (!search) field.value = ''
    field.hidden = !search && d.rows.length <= nativeLimit
    const kind = form.querySelector('#scopeKind')
    kind.hidden = !search
    kind.value = search?.kind || 'all'
    form
      .querySelector('[data-h="browseScope"]')
      .setAttribute('aria-expanded', String(!!search))
    form.querySelector('#scopeResults').innerHTML = scopeResults(d)
  }
  function scopePicker(d) {
    const large = d.rows.length > nativeLimit
    const extra = `aria-expanded="${!!d.scopeSearch}" aria-controls="scopeResults"`
    return `<div class="scope-picker">
      <div class="scope-query">
        <input type="search" id="scopeFind" maxlength="4096" aria-label="Find a selected commit by ID, subject, author, committer or position" placeholder="ID, subject, person or #position" value="${escape(d.scopeSearch?.query)}" aria-controls="scopeResults" ${large || d.scopeSearch ? '' : 'hidden'}>
        ${large ? histIcon('browseScope', 'Browse selected commits', 'fold', extra) : histButton('browseScope', 'Manage group', 'fold', 'quiet', extra)}
      </div>
      <select id="scopeKind" aria-label="Filter selected commits" aria-controls="scopeResults" ${d.scopeSearch ? '' : 'hidden'}>${htmlOptions(
        [
          ['all', 'All selected commits'],
          ['group', 'Using group settings'],
          ['overrides', 'Individual edits'],
          ['skipped', 'Skipped edits'],
        ],
        d.scopeSearch?.kind || 'all',
      )}</select>
      <div id="scopeResults">${scopeResults(d)}</div>
    </div>`
  }
  function groupLabel(d) {
    return d.overrides.size
      ? `Group settings · ${d.rows.length - d.overrides.size} of ${d.rows.length}`
      : `All ${d.rows.length} selected commits`
  }
  const canEditSubjects = (d) =>
    d.operation === 'edit' &&
    d.rows.length > 1 &&
    d.scope === 'all' &&
    d.common.mode === 'keep'

  function subjectEntry(d, index, row) {
    const before = d.overrides.get(row.id)
    const blocked = (reason) => ({ index, row, reason })
    if (!canReword(row))
      return blocked(
        row.flags.includes('truncated') || row.flags.includes('malformed')
          ? 'Incomplete commit'
          : 'Check text encoding',
      )
    if (before && !hasEdits(before)) return blocked('Skipped')
    if (before && before.mode !== 'reword')
      return blocked('Another message mode')
    const edited = before && editsMessage(before)
    const text = edited ? before.message : row.message
    // Reword adds a final LF. Leave a nonstandard ending to the full editor
    // and keep CRLF, body, trailers and extra line breaks out of the input.
    if (!edited && text && !text.endsWith('\n'))
      return blocked('No final newline')
    const initial = firstLine(text)
    if (initial.includes('\r') || (!edited && text && !initial.trim()))
      return blocked('Unusual first line')
    return { index, row, before, initial, tail: text.slice(initial.length) }
  }

  async function showSubjects(s, action, offset = 0) {
    const d = s.editor
    if (!canEditSubjects(d)) return
    const shown = action === 'editShownSubjects'
    const page = d.subjectPage
    if (action === 'pageSubjects') {
      if (!page || (offset !== page.next && offset !== page.previous)) return
    } else if (page || (shown && !d.scopeSearch)) return
    const search = shown ? d.scopeSearch : { query: '', offset }
    const { indices, previous, next } = scopePage(
      d,
      search.query,
      search.offset,
      search.kind,
    )
    if (!indices.length) return
    const entries = []
    await run('Reading commit messages…', async () => {
      // The detail reader is serial. Publish a page only after every read
      // succeeds so an interrupted page change keeps the current inputs.
      for (const index of indices) {
        const { id } = d.rows[index]
        const row = d.details.get(id) ?? (await readRow(d, id))
        entries.push(subjectEntry(d, index, row))
      }
      d.subjectPage = {
        entries,
        shown,
        previous: shown ? null : previous,
        next: shown ? null : next,
      }
    })
    if (s.editor !== d || d.subjectPage?.entries !== entries) return
    const inputs = document
      .querySelector('.subject-list')
      ?.querySelectorAll('[data-subject-index]')
    const input =
      offset === page?.previous ? inputs?.[inputs.length - 1] : inputs?.[0]
    if (input) {
      input.focus()
      input.select()
    } else refocus('[data-h="doneSubjects"]')
  }

  function setSubject(d, index, value, control) {
    const entry = d.subjectPage?.entries.find((item) => item.index === index)
    if (!entry || entry.reason) return false
    const { row, before, initial, tail } = entry
    value ??= initial
    if (/[\r\n]/.test(value) || value.length + tail.length > 1048576)
      return false
    const changed = value !== initial
    if (!changed && d.overrides.get(row.id) === before) return false
    if (changed) {
      entry.fields ??= before ?? inherited(row, d.common)
      d.overrides.set(row.id, { ...entry.fields, message: value + tail })
      if (d.lastReset?.id === row.id) d.lastReset = null
    } else if (before) d.overrides.set(row.id, before)
    else d.overrides.delete(row.id)
    const undo = control
      ?.closest?.('.subject-entry')
      ?.querySelector('[data-h="resetSubject"]')
    if (undo) {
      undo.disabled = !changed
      undo.toggleAttribute('data-block', !changed)
    }
    d.dirty = true
    return true
  }

  function subjectList(d) {
    const { entries, previous, next, shown } = d.subjectPage
    const nav = (index, label, graphic) =>
      histIcon(
        'pageSubjects',
        label,
        graphic,
        `data-index="${index ?? ''}" ${disabled(index === null)}`,
      )
    const line = ({ index, row, before, initial, tail, reason }) => {
      const short = row.id.slice(0, 8)
      const fields = d.overrides.get(row.id)
      const changed = fields !== before
      const value =
        !reason && changed
          ? fields.message.slice(0, fields.message.length - tail.length)
          : initial
      return `<div class="subject-entry">
        <div><code title="${row.id}">#${index + 1} · ${short}</code>
          ${reason ? `<span>${reason}</span>` : histIcon('resetSubject', 'Undo this page’s subject change for ' + short, 'undo', `data-index="${index}" ${disabled(!changed)}`)}
          ${histButton('chooseScope', 'Open', '', 'quiet', `data-index="${index}" aria-label="Open full editor for ${short}"`)}
        </div>
        ${
          reason
            ? `<bdi>${escape(scopeSubject(row))}</bdi>`
            : `<label class="edit-field"><input data-subject-index="${index}" id="subject-${index}" aria-label="Subject of commit ${index + 1}, ${short}" maxlength="${1048576 - tail.length}" value="${escape(value)}"></label>`
        }
        </div>`
    }
    return `<div class="subject-tools">
      ${histButton('doneSubjects', 'Back to group', 'previous', 'quiet')}
      ${
        shown
          ? '<span>Shown commits</span>'
          : `<div class="edit-stepper">${nav(previous, 'Previous subjects', 'previous')}
        <span role="status">${entries[0].index + 1}–${entries.at(-1).index + 1} of ${d.rows.length}</span>
        ${nav(next, 'Next subjects', 'arrow')}</div>`
      }
      </div>
      <p class="edit-note">Edit the first line only. Each change creates an individual override with the current settings. Enter moves forward, Shift+Enter moves back.</p>
      <div class="subject-list">${entries.map(line).join('')}</div>`
  }

  const scopeControl = (d) =>
    d.rows.length > nativeLimit ? '#scopeFind' : '#edit-scope'
  function editScope(d) {
    if (d.rows.length === 1) return ''
    const index = d.rows.findIndex((row) => row.id === d.scope)
    const all = groupLabel(d)
    const large = d.rows.length > nativeLimit
    const row = d.rows[index]
    const picker = large
      ? `<div class="scope-target edit-field"><span>Apply to</span>
      ${row ? `<code>${row.id.slice(0, 8)}</code> <bdi>${escape(scopeSubject(row))}</bdi>` : all}</div>`
      : select(
          'scope',
          'Apply to',
          [
            ['all', all],
            ...d.rows.map((row) => [
              row.id,
              (d.overrides.has(row.id) ? '• ' : '') +
                row.id.slice(0, 8) +
                ' · ' +
                scopeSubject(row),
            ]),
          ],
          d.scope,
        )
    return `<div class="edit-scope">${picker}
      <div class="edit-stepper">
        ${index >= 0 ? histButton('scopeAll', 'Group', '', 'quiet') : ''}
        ${histIcon('scopePrevious', 'Previous selected commit', 'previous', disabled(index <= 0))}
        <span>${index < 0 ? (d.overrides.size ? 'Group' : 'All') : `${index + 1} / ${d.rows.length}`}</span>
        ${histIcon('scopeNext', 'Next selected commit', 'arrow', disabled(index === d.rows.length - 1))}
      </div></div>
      ${scopePicker(d)}
      <div id="overrideNote" role="status">${overrideNote(d)}</div>`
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
                f.mode === 'reword'
                  ? 'Subject, then an optional body'
                  : 'Text to add before any trailers',
                4,
                f.mode === 'reword',
              )
    const profile = model.repo.profile
    return `${editScope(d)}
      ${single && !canReword(single) ? '<p class="key-warning">This message cannot be safely edited as plain UTF-8.</p>' : ''}
      <div class="edit-group">${select('mode', 'Message', options, f.mode)}${body}${restoreButton(f)}
        ${canEditSubjects(d) ? histButton('editSubjects', 'Edit subjects', 'edit', 'quiet') : ''}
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
      ${f.sign === 'remove' ? '<p class="key-warning">Only existing signatures that verify with the saved key can be removed.</p>' : ''}</div>
      <div id="editPeople" popover="manual" role="listbox" aria-label="Known people"></div>`
  }
  function moveControl(d, i, short) {
    const index = `data-index="${i}"`
    const label = 'Move ' + short + ' to position'
    if (d.moveFrom !== i)
      return histButton(
        'moveTo',
        String(i + 1),
        'grip',
        'quiet order-position',
        `${index} title="Drag, choose a position or use Alt+↑ / Alt+↓" aria-label="${label}… Currently ${i + 1}" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"`,
      )
    // Build one position menu on demand, even for a 128-commit series.
    return `<select id="edit-position" aria-label="${label}" ${index}>${htmlOptions(
      d.order.map((_, n) => [String(n), String(n + 1)]),
      String(i),
    )}</select>`
  }
  function orderList(d, review = false) {
    const reorder = d.operation === 'reorder'
    const editing = reorder && !review
    const original = [...d.rows].reverse()
    const position = new Map(original.map((row, i) => [row.id, i]))
    const items = reorder ? d.order : original
    return `<ol class="edit-order" aria-label="Commits from oldest to newest">${items
      .map((row, i) => {
        const short = row.id.slice(0, 8)
        const from = position.get(row.id)
        const index = `data-index="${i}"`
        const moved = i !== from
        return `<li${moved ? ' class="order-moved"' : ''}>
        ${editing ? moveControl(d, i, short) : ''}
        ${review && reorder ? `<span class="order-before">${moved ? from + 1 + ' → ' : ''}${i + 1}</span>` : ''}
        <code>${short}</code><bdi title="${escape(subject(row))}">${escape(subject(row))}</bdi>
        ${
          editing
            ? histIcon(
                'moveUp',
                'Move earlier',
                'up',
                index + ' ' + disabled(i === 0),
              ) +
              histIcon(
                'moveDown',
                'Move later',
                'down',
                index + ' ' + disabled(i === items.length - 1),
              )
            : ''
        }
      </li>`
      })
      .join('')}</ol>`
  }
  const fileLabel = (file) =>
    escape(file.from ? file.from + ' → ' + file.path : file.path)
  // A single selection can split or a group can reorder, never both.
  // Keep only their immutable path sets or row arrays, not message drafts.
  function setStructure(d, key, value) {
    d.undoStructure ??= []
    if (d.undoStructure.length === 20) d.undoStructure.shift()
    d.undoStructure.push(d[key])
    d.redoStructure = []
    d[key] = value
    d.dirty = true
  }
  function structureSteps(d) {
    const what = d.operation === 'split' ? 'file selection' : 'order change'
    return (
      histIcon(
        'undoStructure',
        'Undo ' + what,
        'undo',
        disabled(!d.undoStructure?.length),
      ) +
      histIcon(
        'redoStructure',
        'Redo ' + what,
        'redo',
        disabled(!d.redoStructure?.length),
      )
    )
  }
  function stepStructure(d, action, refresh) {
    if (d.operation !== 'reorder' && d.operation !== 'split') return
    const redo = action === 'redoStructure'
    const reverse = redo ? 'undoStructure' : 'redoStructure'
    if (!d[action]?.length) return
    const split = d.operation === 'split'
    const key = split ? 'paths' : 'order'
    d[reverse].push(d[key])
    d[key] = d[action].pop()
    d.moveFrom = null
    d.dirty = true
    redraw(refresh, `[data-h="${d[action].length ? action : reverse}"]`)
    announce(
      (redo ? 'Redid ' : 'Undid ') +
        (split ? 'file selection.' : 'order change.'),
    )
  }
  function assignPaths(d, files, action) {
    const paths = new Set(d.paths)
    let issue = ''
    for (const file of files) {
      const checked =
        action === 'invertPaths'
          ? !d.paths.has(file.path)
          : action === 'includePaths'
      // A rename is a single choice containing both literal paths.
      for (const path of [file.from, file.path].filter(Boolean)) {
        if (!checked) paths.delete(path)
        else if (path.length > 4096)
          issue =
            'The path is too long for a split draft. Choose paths up to 4,096 characters.'
        else if (path.includes('\uFFFD'))
          issue =
            'This path contains a replacement character. Leave the file in the second commit.'
        else paths.add(path)
      }
    }
    // Reject the whole action before it can exceed the draft format's limit.
    if (paths.size > 4096)
      issue = 'Choose at most 4,096 paths. Renames count as two paths.'
    if (issue) return issue
    if (
      paths.size !== d.paths.size ||
      [...paths].some((path) => !d.paths.has(path))
    )
      setStructure(d, 'paths', paths)
    return ''
  }
  function selectPaths(d, boxes, action) {
    const files = Array.from(
      boxes,
      (box) => d.files[Number(box.dataset.pathIndex)],
    )
    const issue = assignPaths(
      d,
      files,
      action || (boxes[0].checked ? 'includePaths' : 'excludePaths'),
    )
    if (issue) toast(issue)
    for (const box of boxes) {
      box.checked = d.paths.has(d.files[Number(box.dataset.pathIndex)].path)
    }
    return !issue
  }
  function firstCount(d) {
    let count = 0
    for (const file of d.files || []) if (d.paths.has(file.path)) count++
    return count
  }
  function splitSummary(d) {
    const total = d.files.length
    const first = firstCount(d)
    const warn = first === 0 || first === total
    return `<strong>${first} in first · ${total - first} in second</strong>
      ${warn ? '<span class="split-warning">Leave at least one file in each commit.</span>' : ''}`
  }
  function splitMatches(d) {
    const first = d.splitPart === 'first'
    const second = d.splitPart === 'second'
    const matches = diffApi.matchingFiles(d.files, d.splitQuery || '')
    return first || second
      ? matches.filter((index) => d.paths.has(d.files[index].path) === first)
      : matches
  }
  function patchButton(file, index) {
    return file.patch
      ? histIcon(
          'splitPatch',
          'Preview changes in ' + file.path,
          'diff',
          `data-index="${index}" aria-haspopup="dialog"`,
        )
      : ''
  }
  function showSplitPatch(s, button) {
    const { editor: d, review } = s
    if (d?.operation !== 'split' || !d.files?.length) return
    const group =
      review &&
      reviewFilters.get(review)?.fileGroups?.[
        button.closest('.review-file-page')?.dataset.part
      ]
    if (review && !group) return
    const index = Number(button.dataset.index)
    // Freeze the matches as the dialog opens so moving the current file
    // never replaces the patch under the reader in a filtered list.
    const matches = group ? null : splitMatches(d)
    const position = group ? index : matches.indexOf(index)
    const files = group ? group.files : matches.map((i) => d.files[i])
    if (!files[position]?.patch) return
    const list = button.closest('.review-file-page, #splitResults')
    const original = d.paths
    function move(file, first) {
      if (s.editor !== d || s.review || d.operation !== 'split')
        return 'Reopen the split editor to move this file.'
      const issue = assignPaths(
        d,
        [file],
        first ? 'includePaths' : 'excludePaths',
      )
      if (!issue) {
        clearProblem(button.form, button)
        scheduleDraft()
      }
      return issue
    }
    showSplitFile({
      files,
      position,
      inFirst: (file) => d.paths.has(file.path),
      summary: () => splitSummary(d),
      move: review ? null : move,
      close(at) {
        if (!list.isConnected || s.editor !== d || s.review !== review) return
        const target = group ? at : matches[at]
        if (group) {
          const offset = at - (at % pageSize)
          if (group.offset !== offset) {
            group.offset = offset
            list.innerHTML = reviewFilePage(group)
          }
        } else if (d.paths !== original || at !== position) {
          d.splitFirst = target
          list.innerHTML = splitResults(d)
        }
        const selector = '[data-h="splitPatch"]'
        const active = list.querySelector(`${selector}[data-index="${target}"]`)
        if (active) active.focus()
        else if (!focusNeighbor(list, selector, 'index', target))
          refocus('#splitPart')
      },
    })
  }
  function splitResults(d) {
    const first = d.splitPart === 'first'
    const second = d.splitPart === 'second'
    const matches = splitMatches(d)
    // Moving a file can remove the page's anchor. Prefer its next neighbor,
    // or the previous page if the last match disappeared.
    const anchor =
      d.splitFirst === undefined
        ? undefined
        : (matches.find((index) => index >= d.splitFirst) ?? matches.at(-1))
    const page = diffApi.filePage(matches, anchor)
    const offset = matches.indexOf(page.indices[0])
    const shown = page.indices.length
    const nav = (index, label, graphic) =>
      histIcon(
        'splitPage',
        label,
        graphic,
        `data-index="${index ?? ''}" ${disabled(index === undefined)}`,
      )
    return `<div class="split-actions">
        ${first ? '' : histButton('includePaths', second ? 'Move shown to first' : 'Select shown', 'check', 'quiet', disabled(!shown))}
        ${second ? '' : histButton('excludePaths', first ? 'Move shown to second' : 'Clear shown', 'x', 'quiet', disabled(!shown))}
        ${first || second ? '' : histButton('invertPaths', 'Invert shown', '', 'quiet', disabled(!shown))}
        <div class="structure-steps">${structureSteps(d)}</div>
      </div>
      <div class="split-count" role="status">${splitSummary(d)}</div>
      ${
        !shown
          ? '<p class="edit-note" role="status" id="noSplitPaths">No matching files. Try another path or commit filter.</p>'
          : shown < matches.length
            ? `<div class="split-paging">
          ${nav(page.previous, 'Previous files', 'previous')}
          <span>${offset + 1}–${offset + shown} of ${matches.length}${d.splitQuery ? ' matches' : ' files'}</span>
          ${nav(page.next, 'Next files', 'arrow')}</div>`
            : shown !== d.files.length
              ? `<p class="edit-note">${shown} of ${d.files.length} shown</p>`
              : ''
      }
      ${page.indices
        .map((i) => {
          const file = d.files[i]
          return `<div class="split-file"><label><input type="checkbox" data-path-index="${i}" ${d.paths.has(file.path) ? 'checked' : ''}>
          <bdi>${fileLabel(file)}</bdi>
          <span class="split-lines">${file.added === null ? 'Binary' : `<span>+${file.added}</span> −${file.deleted}`}</span></label>${patchButton(file, i)}</div>`
        })
        .join('')}`
  }
  function splitList(d) {
    if (!d.files?.length)
      return '<p class="edit-note">This commit has no file changes.</p>'
    return `<fieldset class="split-paths"><legend>Files in first commit</legend>
      ${d.files[0].patch ? '' : '<p class="edit-note">Patch previews unavailable. Git returned a different number of patches and files.</p>'}
      <div class="split-filters">
        <input type="search" aria-label="Filter changed files" placeholder="Filter paths, including old names" id="splitFind" value="${escape(d.splitQuery)}" maxlength="4096">
        <select id="splitPart" aria-label="Filter by proposed commit">${htmlOptions(
          [
            ['all', 'All files'],
            ['first', 'First commit only'],
            ['second', 'Second commit only'],
          ],
          d.splitPart || 'all',
        )}</select>
      </div>
      <div id="splitResults">${splitResults(d)}</div>
    </fieldset>`
  }
  function updateSplit(d, control) {
    const form = control.form
    if (!form) return
    if (!d.splitPart || d.splitPart === 'all') {
      form.querySelector('.split-count').innerHTML = splitSummary(d)
      form.querySelector('.structure-steps').innerHTML = structureSteps(d)
      return
    }
    const list = form.querySelector('#splitResults')
    list.innerHTML = splitResults(d)
    const index = Number(control.dataset.pathIndex)
    if (
      !Number.isInteger(index) ||
      !focusNeighbor(list, '[data-path-index]', 'pathIndex', index)
    )
      refocus('#splitPart')
  }
  // Point out obstacles visible in the graph before the user writes a
  // message or reorders a series. Only the engine can check the full DAG.
  function structureIssue(d, byId) {
    const issue = (row, message) =>
      `<p class="key-warning structure-issue" role="status"><code title="${row.id}">${row.id.slice(0, 8)}</code> ${message}</p>`
    const selected = new Set(d.rows.map((row) => row.id))
    const parents = new Set()
    let first
    for (const row of d.rows) {
      if (row.signature)
        return issue(row, 'carries a signature. Choose unsigned commits.')
      if (row.flags.includes('mergetag'))
        return issue(
          row,
          'has an embedded merge tag. Leave it out of this operation.',
        )
      if (row.parents.length > 1)
        return issue(
          row,
          'is a merge. Choose a series on one side of the merge.',
        )
      if (row.flags.includes('truncated') || row.flags.includes('malformed'))
        continue
      const parent = row.parents[0]
      if (d.operation === 'drop') {
        if (!parent)
          return issue(row, 'is the root commit and cannot be removed.')
        const previous = byId.get(parent)?.tree
        if (row.tree && previous && row.tree !== previous)
          return issue(
            row,
            'changes files. Select it with a neighboring commit to squash or fix up.',
          )
      }
      if (!selected.has(parent)) {
        if (first)
          return issue(
            first,
            'and the rest of this group span a gap or fork. Choose consecutive commits.',
          )
        first = row
      } else if (parents.has(parent)) {
        return issue(
          row,
          'shares a parent with another selected commit. Choose consecutive commits on one line.',
        )
      }
      parents.add(parent)
    }
    return ''
  }
  function structure(d, byId) {
    if (d.rows.length > 128)
      return `<p class="key-warning">${structuralLimit}</p>`
    const split = d.operation === 'split'
    const reorder = d.operation === 'reorder'
    const explanation = {
      squash:
        'Combine consecutive commits. Keep the oldest identity, the final tree and a combined message.',
      fixup:
        'Keep the oldest commit message and identity. Fold later file changes into it.',
      drop: 'Remove commits that have the same tree as their single parent. The root is protected.',
      reorder:
        'Drag a numbered handle, choose a position or use Alt+↑ / Alt+↓. Overlapping changes are refused during review.',
      split:
        'Checked files go in the first commit. Unchecked files keep the original message.',
    }
    return `<p class="edit-note">${explanation[d.operation]} Only unsigned commits on one uninterrupted line can be changed this way.</p>
      ${structureIssue(d, byId)}
      ${split || d.operation === 'squash' ? area('groupMessage', split ? 'First commit message' : 'Combined message (optional)', d.groupMessage, split ? 'Describe these files' : 'Leave blank to join the existing messages', 3) : ''}
      ${
        split
          ? splitList(d)
          : `<div class="order-tools"><h3>Oldest to newest</h3>
        ${
          reorder
            ? `<div class="structure-steps">${structureSteps(d)}
          ${histButton('resetOrder', 'Reset order', 'refresh-cw', 'quiet', disabled(d.order.every((row, i) => row.id === d.rows.at(-i - 1).id)))}</div>`
            : ''
        }
      </div>${orderList(d)}`
      }`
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
    const span = diffApi.changedSpan(oldValue, newValue)
    const emphasize = (value, end) => {
      if (!value) return '(empty)'
      if (!span || span.start === end) return escape(value)
      return (
        escape(value.slice(0, span.start)) +
        '<mark>' +
        escape(value.slice(span.start, end)) +
        '</mark>' +
        escape(value.slice(end))
      )
    }
    return `<div class="change-set">
      <div><span>${label} · Before</span><pre>
${emphasize(oldValue, span?.leftEnd)}</pre></div>
      <div><span>${label} · After</span><pre>
${emphasize(newValue, span?.rightEnd)}</pre></div></div>`
  }
  function editableImpact(s, item) {
    return (
      s.review.operation === 'edit' &&
      s.editor.rows.length > 1 &&
      (item.role === 'edit' || item.role === 'selected')
    )
  }
  function skippedImpact(item, s) {
    return (
      s.review.operation === 'edit' &&
      item.role === 'descendant' &&
      s.editor.overrides.has(item.id)
    )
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
    const adjust = editableImpact(s, item)
    const override = adjust && s.editor.overrides.has(item.id)
    const viewed =
      s.review.impacts.length > 1
        ? `<label class="edit-checkbox" title="Toggle viewed (V)">
          <input type="checkbox" data-view-impact="${item.id}" aria-label="Viewed commit ${item.id.slice(0, 10)}" aria-keyshortcuts="V" ${reviewFilters.get(s.review).viewed.has(item.id) ? 'checked' : ''}>Viewed</label>`
        : ''
    const label = override
      ? 'Override'
      : skippedImpact(item, s)
        ? 'Skipped · parent changed'
        : escape(role || item.role)
    const copy = histButton(
      'copyImpact',
      item.id.slice(0, 10),
      'copy',
      'quiet',
      `data-id="${item.id}" title="Copy original commit ID · ${item.id}" aria-label="Copy original commit ID ${item.id}"`,
    )
    return `<article tabindex="-1" ${viewed ? 'aria-keyshortcuts="J K V N Shift+N"' : ''}><header>${copy}
      <span>${label}</span>${item.signature ? `<span>${icon('fingerprint')}${escape(signature || item.signature)}</span>` : ''}
      ${viewed}
      ${adjust ? histButton('editImpact', 'Edit', 'edit', 'quiet', `data-id="${item.id}" aria-label="Edit commit ${item.id.slice(0, 10)} in this group"`) : ''}</header>
      ${item.newMessage && op === 'edit' ? beforeAfter(item.oldMessage, item.newMessage, 'Message') : `<p><bdi>${escape(row?.message || item.subject)}</bdi></p>`}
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
  function reviewFilePage({ files, offset, title }) {
    const shown = files.slice(offset, offset + pageSize)
    const end = offset + shown.length
    const control = (index, direction, graphic) =>
      histIcon(
        'pageReviewFiles',
        direction + ' ' + title.toLowerCase(),
        graphic,
        `data-index="${index}" ${disabled(index < 0 || index >= files.length)}`,
      )
    const pages =
      files.length > pageSize
        ? `<div class="split-paging">
        ${control(offset - pageSize, 'Previous', 'previous')}
        <span>${offset + 1}–${end} of ${files.length}</span>
        ${control(end, 'Next', 'arrow')}</div>`
        : ''
    return `${pages}${shown.map((file, index) => `<div class="split-file"><code tabindex="-1"><bdi>${fileLabel(file)}</bdi></code>${patchButton(file, offset + index)}</div>`).join('')}${pages}`
  }
  function splitReview(s) {
    const filters = reviewFilters.get(s.review)
    if (!filters.fileGroups) {
      filters.fileGroups = [
        { title: 'Files in first commit', files: [], offset: 0 },
        { title: 'Files keeping the original message', files: [], offset: 0 },
      ]
      for (const file of s.editor.files)
        filters.fileGroups[s.editor.paths.has(file.path) ? 0 : 1].files.push(
          file,
        )
    }
    return filters.fileGroups
      .map(
        (
          group,
          part,
        ) => `<details class="review-files"${!part || group.offset ? ' open' : ''}>
        <summary>${group.title} · ${group.files.length}</summary>
        <div class="review-file-page" data-part="${part}">${reviewFilePage(group)}</div></details>`,
      )
      .join('')
  }
  function combinedMessage({ editor, review }) {
    if (editor.operation !== 'squash' || review.operation !== 'squash') return
    if (editor.groupMessage)
      return { text: editor.groupMessage, complete: true }
    const text = review.impacts.find(
      (item) => item.role === 'squash' && item.newMessage,
    )?.newMessage
    // preview_text in src/history/edit.rs appends its truncation notice
    // beyond 128 KiB. Never turn a shortened preview into an editable value.
    if (text) return { text, complete: utf8.encode(text).length <= 128 * 1024 }
  }
  function operationReview(s) {
    const d = s.editor
    if (d.operation === 'edit') return ''
    const combined = combinedMessage(s)
    const hints = {
      squash: 'Join the original messages from oldest to newest.',
      fixup: 'Keep the oldest message and identity.',
      drop: 'Remove the selected empty commits.',
      reorder:
        'New order from oldest to newest. Numbers show original and proposed positions.',
      split: d.groupMessage,
    }
    return `<div class="review-operation"><h3>${escape(operations[d.operation])}</h3>
      ${
        combined
          ? `<pre class="squashed-text">
${escape(combined.text)}</pre>${combined.complete ? histButton('editSquash', 'Edit combined message', 'edit', 'quiet') : ''}`
          : `<p class="hint">${escape(hints[d.operation])}</p>`
      }
      ${d.operation === 'reorder' ? orderList(d, true) : ''}
      ${d.operation === 'split' ? splitReview(s) : ''}</div>`
  }
  // A filter belongs to one preview. Never attach it to a saved draft or
  // narrow the reviewed request that the main process will apply.
  const reviewFilters = new WeakMap()
  const pageSize = 150
  const categories = {
    selected: ['Selected commits', (item) => item.role !== 'descendant'],
    overrides: [
      'Individual overrides',
      (item, s) => editableImpact(s, item) && s.editor.overrides.has(item.id),
    ],
    descendants: ['Descendants', (item) => item.role === 'descendant'],
    skipped: ['Skipped · parent changed', skippedImpact],
    messages: ['Messages', (item) => !!item.newMessage],
    people: ['Identity or date', (item) => !!(item.author || item.committer)],
    signatures: ['Signatures', (item) => !!item.signature],
    replacements: [
      'Signature replacements',
      (item) => item.signature === 'replace',
    ],
    removals: ['Signature removals', (item) => item.signature === 'remove'],
  }
  function reviewProgress(review) {
    const count = reviewFilters.get(review).viewed.size
    return `Viewed ${count.toLocaleString()} of ${review.impacts.length.toLocaleString()} listed`
  }
  const searchHint = (side) =>
    side === 'all'
      ? 'Find ID, message or identity'
      : 'Search changed values only'
  function reviewTools(s) {
    const r = s.review
    const filters = reviewFilters.get(r)
    const { query, kind, side } = filters
    // A read-only preview has a fixed set of changes, even when its tab is reopened.
    filters.choices ??= Object.entries(categories)
      .filter(
        ([id, [, match]]) =>
          (!['overrides', 'skipped'].includes(id) || s.editor.overrides.size) &&
          (!['replacements', 'removals'].includes(id) || r[id]) &&
          r.impacts.some((item) => match(item, s)),
      )
      .map(([id, [name]]) => [id, name])
    const sides =
      r.operation === 'edit' &&
      filters.choices.some(([key]) => key === 'messages' || key === 'people')
    return `<div class="impact-tools">
      <input type="search" id="impactFind" aria-label="Search affected commits" placeholder="${searchHint(side)}" maxlength="4096" value="${escape(query)}">
      ${
        sides
          ? `<select id="impactSide" aria-label="Search before or after changes" title="Before and After search changed messages, identities and dates only">${htmlOptions(
              [
                ['all', 'Search all text'],
                ['before', 'Before only'],
                ['after', 'After only'],
              ],
              side,
            )}</select>`
          : ''
      }
      <select id="impactKind" aria-label="Filter affected commits">${htmlOptions([['all', 'All changes'], ...filters.choices], kind)}</select>
    </div>
    <div class="impact-progress edit-note">
      <span id="impactProgress" role="status">${reviewProgress(r)}</span>
      <label class="edit-checkbox"><input type="checkbox" id="impactHideViewed" aria-controls="impactResults" ${filters.hideViewed ? 'checked' : ''}>Hide viewed</label>
      <span>J/K to move · V to mark · N to skip viewed</span>
    </div>`
  }
  const impactTerms = new WeakMap()
  function identityTerms(value) {
    if (!value) return ''
    const displayed = identityLabel(value)
    return value === displayed ? value : value + '\0' + displayed
  }
  function indexImpacts(s, side, partial = false) {
    const r = s.review
    if (impactTerms.get(r)?.side !== side)
      impactTerms.set(r, {
        side,
        labels: new Array(r.impacts.length),
        withText: [],
        next: 0,
      })
    const index = impactTerms.get(r)
    const deadline = partial ? performance.now() + 6 : Infinity
    const end = partial
      ? Math.min(index.next + 8192, r.impacts.length)
      : r.impacts.length
    while (index.next < end) {
      if (partial && index.next % 128 === 0 && performance.now() >= deadline)
        break
      const i = index.next++
      const item = r.impacts[i]
      if (side !== 'all') {
        // Only the changed fields have a Before/After pair. In particular,
        // the graph subject is never evidence of a proposed message.
        const before = side === 'before'
        const message = before ? item.oldMessage : item.newMessage
        const author = before ? item.oldAuthor : item.author
        const committer = before ? item.oldCommitter : item.committer
        if (!message && !author && !committer) continue
        index.labels[i] = [
          message,
          identityTerms(author),
          identityTerms(committer),
        ]
          .join('\0')
          .toLowerCase()
        index.withText.push(i)
        continue
      }
      const subject = s.byId.get(item.id)?.message || ''
      if (
        !item.subject &&
        !item.oldMessage &&
        !item.newMessage &&
        !item.oldAuthor &&
        !item.author &&
        !item.oldCommitter &&
        !item.committer
      ) {
        if (!subject) continue
        index.labels[i] = subject.toLowerCase()
      } else {
        index.labels[i] = [
          item.subject,
          subject,
          item.oldMessage,
          item.newMessage,
          identityTerms(item.oldAuthor),
          identityTerms(item.author),
          identityTerms(item.oldCommitter),
          identityTerms(item.committer),
        ]
          .join('\0')
          .toLowerCase()
      }
      index.withText.push(i)
    }
    return index
  }
  function impactPage(
    s,
    {
      query = '',
      kind = 'all',
      side = 'all',
      offset = 0,
      hideViewed,
      viewed,
    } = {},
    limit = pageSize,
  ) {
    const { impacts } = s.review
    const needle = query.trim().toLowerCase()
    const terms = needle ? indexImpacts(s, side) : null
    const match = kind === 'all' ? null : categories[kind][1]
    const filtered = !!(terms || match || hideViewed)
    let total = 0
    let items
    if (!terms && !match && !(hideViewed && viewed?.size)) {
      total = impacts.length
      items = impacts.slice(offset, offset + limit)
    } else {
      items = []
      // A text query can skip descendants for which only a hex ID is available.
      const textOnly = terms && (side !== 'all' || /[^a-f0-9]/.test(needle))
      const size = textOnly ? terms.withText.length : impacts.length
      for (let n = 0; n < size; n++) {
        const i = textOnly ? terms.withText[n] : n
        if (hideViewed && viewed?.has(impacts[i].id)) continue
        if (match && !match(impacts[i], s)) continue
        if (
          terms &&
          !(
            terms.labels[i]?.includes(needle) ||
            (!textOnly && impacts[i].id.includes(needle))
          )
        )
          continue
        if (total >= offset && items.length < limit) items.push(impacts[i])
        total++
        // Only listed IDs can be marked. With no other filter we already
        // know the total, so marking a row need not scan the remaining pages.
        if (!terms && !match && items.length === limit) {
          total = impacts.length - viewed.size
          break
        }
      }
    }
    return {
      items,
      total,
      previous: offset > 0 ? Math.max(0, offset - limit) : null,
      next: offset + limit < total ? offset + limit : null,
      filtered,
    }
  }
  function allMatches(s, filters) {
    if (filters.total === s.review.impacts.length) return s.review.impacts
    if (filters.total === filters.page.length) return filters.page
    return impactPage(s, { ...filters, offset: 0 }, Infinity).items
  }
  function jumpUnviewed(s, index, step) {
    const filters = reviewFilters.get(s.review)
    if (!filters?.total) return
    const { viewed, page, offset, total } = filters
    const find = (rows, start) =>
      start === -1
        ? rows.findIndex((item) => !viewed.has(item.id))
        : nextUnviewed(rows, viewed, start, step)
    // Stay on the rendered page whenever possible. Only crossing its edge
    // can require another pass through a large filtered review.
    let next = find(page, index)
    if (
      total > page.length &&
      (index === -1
        ? offset || next < 0
        : next < 0 || (next - index) * step < 0)
    )
      next = find(allMatches(s, filters), index === -1 ? -1 : offset + index)
    else if (next >= 0) next += offset
    if (next < 0)
      return toast(
        index === -1
          ? 'All matching commits viewed.'
          : 'No other unviewed commits in this list.',
      )
    const target = next - (next % pageSize)
    if (offset !== target) {
      filters.offset = target
      updateImpacts(s)
    }
    refocus(`.impact-list article:nth-child(${next - target + 1})`)
  }
  function copyImpacts(s, filters) {
    if (!filters.total) return
    const pageOnly = !fitsClipboard(filters.page, filters.total)
    const rows = pageOnly ? filters.page : allMatches(s, filters)
    const count = rows.length.toLocaleString()
    return copyWorkspaceText(
      rows.map((row) => row.id).join('\n'),
      'Original commit IDs',
      `Copied ${count} original commit ID${rows.length === 1 ? '' : 's'}${pageOnly ? ' from this page' : ''}.`,
    )
  }
  function impactResults(s) {
    const r = s.review
    const filters = reviewFilters.get(r)
    const { offset } = filters
    const { items, total, previous, next, filtered } = impactPage(s, filters)
    if (offset && offset >= total) {
      filters.offset = Math.max(
        0,
        Math.floor((total - 1) / pageSize) * pageSize,
      )
      return impactResults(s)
    }
    filters.page = items
    filters.total = total
    const nav = (index, label, graphic) =>
      histButton(
        'pageImpacts',
        label,
        graphic,
        'quiet',
        `data-index="${index ?? ''}" ${disabled(index === null)}`,
      )
    const pages =
      previous !== null || next !== null
        ? `<div class="impact-pages">
      ${nav(previous, 'Previous', 'previous')}
      ${nav(next, 'Next', 'arrow')}</div>`
        : ''
    const count = !total
      ? filters.hideViewed && filters.viewed.size === r.impacts.length
        ? 'All listed commits viewed.'
        : 'No matching commits.'
      : !pages
        ? `${total.toLocaleString()} ${filtered ? (total === 1 ? 'match' : 'matches') : 'commits'}.`
        : `Showing ${(offset + 1).toLocaleString()}–${(offset + items.length).toLocaleString()} of ${total.toLocaleString()}${filtered ? ' matches' : ''}.`
    const first =
      total > 1
        ? histButton(
            'firstUnviewed',
            'First unviewed',
            '',
            'quiet',
            'title="Jump to the first unviewed match. On a card use N or Shift+N to skip viewed commits."',
          )
        : ''
    const copy = fitsClipboard(items, total)
      ? histButton(
          'copyImpacts',
          'Copy matching IDs',
          'copy',
          'quiet',
          'title="Copy original commit IDs across all matching pages"',
        )
      : histButton(
          'copyImpacts',
          'Copy page IDs',
          'copy',
          'quiet',
          'title="Too many matching IDs for the clipboard. Copy this page or narrow the results."',
        )
    return `${
      r.impacts.length > 1
        ? `<div class="impact-count">
        <p class="edit-note" role="status">${count}
        ${filtered ? `Apply still covers all ${r.affected.toLocaleString()} affected commits.` : ''}</p>
        ${first}${total ? copy : ''}
        ${filtered ? histButton('clearImpacts', 'Clear filters', 'x', 'quiet') : ''}
        ${pages}
      </div>`
        : ''
    }
      <div class="impact-list">${items.map((item) => impactView(s, item)).join('')}</div>
      ${pages}`
  }
  function applyButton(review) {
    const { query, kind, hideViewed } = reviewFilters.get(review)
    return histButton(
      'applyEdit',
      query.trim() || kind !== 'all' || hideViewed
        ? 'Apply all edits…'
        : 'Apply edits…',
      'check',
      'primary',
    )
  }
  const pendingSearch = new WeakSet()
  function updateImpacts(s) {
    const results = document.querySelector('#impactResults')
    const scope = document.querySelector('#applyScope')
    const r = s.review
    const filters = reviewFilters.get(r)
    if (scope) scope.innerHTML = applyButton(r)
    const count = r.impacts.length
    const index = impactTerms.get(r)
    if (
      !filters.query.trim() ||
      count <= 4096 ||
      (index?.side === filters.side && index.next === count)
    ) {
      results.innerHTML = impactResults(s)
      return
    }
    // Yield between batches on the first large search. New keystrokes reuse
    // the same work, and leaving this preview stops it on the next frame.
    if (pendingSearch.has(results)) return
    pendingSearch.add(results)
    results.innerHTML =
      '<p class="edit-note" role="status">Searching available commits…</p>'
    function advance() {
      if (results.isConnected && s.review === r && filters.query.trim()) {
        if (indexImpacts(s, filters.side, true).next < count) {
          requestAnimationFrame(advance)
          return
        }
        results.innerHTML = impactResults(s)
      }
      pendingSearch.delete(results)
    }
    requestAnimationFrame(advance)
  }
  function review(s) {
    const r = s.review
    if (!reviewFilters.has(r))
      reviewFilters.set(r, {
        query: '',
        kind: 'all',
        side: 'all',
        offset: 0,
        viewed: new Set(),
        hideViewed: false,
      })
    const canApply = r.affected && !model.pending
    const tools = r.impacts.length > 1 ? reviewTools(s) : ''
    const show = (kind) =>
      reviewFilters.get(r).choices?.some(([key]) => key === kind)
        ? histButton(
            'filterImpacts',
            'Show ' + kind,
            'filter',
            'quiet',
            `data-kind="${kind}"`,
          )
        : ''
    return `<section class="edit-review">
      <div class="scroll-pane">
        <div class="eyebrow">${icon('scan-line')}Read-only preview</div>
        <h2 tabindex="-1">Review changes</h2>
        ${!r.affected ? '<p class="notice good">No changes are needed for this selection.</p>' : ''}
        ${r.replacements ? `<p class="notice"><span>This replaces ${r.replacements.toLocaleString()} ${r.replacements === 1 ? 'signature' : 'signatures'} that may belong to a different key.</span>${show('replacements')}</p>` : ''}
        ${r.removals ? `<p class="notice"><span>This removes ${r.removals.toLocaleString()} verified ${r.removals === 1 ? 'signature' : 'signatures'}.</span>${show('removals')}</p>` : ''}
        <div class="review-body">
        ${reviewSummary(r)}
        <section class="review-changes">
        ${operationReview(s)}
        ${r.operation === 'edit' && r.selected < s.editor.rows.length ? `<p class="edit-note review-skipped">Direct edits cover ${r.selected.toLocaleString()} of ${s.editor.rows.length.toLocaleString()} commits in this group. Changes to parents can still affect the others.</p>` : ''}
        ${r.impacts.length < r.affected ? '<p class="hint">The list is truncated. Totals include all affected commits.</p>' : ''}
        ${
          r.impacts.length
            ? `<h3>Affected commits</h3>
          ${tools}
          <div id="impactResults">${impactResults(s)}</div>`
            : ''
        }
        </section></div>
      </div>
      <div class="edit-footer">${histButton('backEdit', 'Back to edit', 'previous', 'quiet')}<span class="grow"></span>${canApply ? `<span class="confirm-note">Confirmation required</span><span id="applyScope">${applyButton(r)}</span>` : histButton('discardEdit', 'Close', 'x')}</div></section>`
  }
  function view(s) {
    const d = s.editor
    if (!d) return ''
    if (s.review) return review(s)
    const list = Object.entries(operations).filter(([op]) => {
      if (op === 'edit' || op === 'drop') return true
      return op === 'split' ? d.rows.length === 1 : d.rows.length > 1
    })
    const title = d.subjectPage
      ? 'Edit subjects'
      : d.rows.length === 1
        ? 'Edit commit'
        : 'Edit ' + d.rows.length + ' commits'
    return `<form id="editForm"><div class="scroll-pane">
      <div class="editor-heading"><h2>${title}</h2>
        ${d.rows.length === 1 ? `<code>${d.rows[0].id.slice(0, 8)}</code>` : ''}</div>
      ${
        d.subjectPage
          ? subjectList(d)
          : select('operation', 'Operation', list, d.operation) +
            (d.operation === 'edit' ? metadata(d) : structure(d, s.byId))
      }
    </div><p id="editProblem" aria-live="assertive" aria-atomic="true"></p>
    <div class="edit-footer">${histButton('discardEdit', 'Cancel', '', 'quiet')}<span class="grow"></span>
      <button type="submit" class="button primary mini" id="previewEdits" title="Review changes (${mac ? '⌘' : 'Ctrl+'}Enter)" aria-keyshortcuts="${mac ? 'Meta' : 'Control'}+Enter" ${disabled(d.operation !== 'edit' && d.rows.length > 128)}>${icon('scan-line')}Review changes</button></div></form>`
  }
  function mount(s, refresh) {
    const form = document.querySelector('#editForm')
    const d = s.editor
    const people = form?.querySelector('#editPeople')
    if (people) controls.suggestPeople(form, people)
    const list = form?.querySelector('.edit-order')
    if (list && d.operation === 'reorder')
      controls.reorder(list, (from, next) => {
        if (
          !form.isConnected ||
          s.review ||
          d !== s.editor ||
          d.operation !== 'reorder'
        )
          return
        move(d, from, next, refresh)
        scheduleDraft()
      })
  }
  function viewImpact(s, id, checked) {
    const filters = reviewFilters.get(s.review)
    const index = filters.page.findIndex((item) => item.id === id)
    if (index < 0) return
    if (checked) filters.viewed.add(id)
    else filters.viewed.delete(id)
    document.querySelector('#impactProgress').textContent = reviewProgress(
      s.review,
    )
    // Keep the original card and scroll position unless it just left the list.
    if (!filters.hideViewed) return
    const offset = filters.offset
    updateImpacts(s)
    const last = filters.page.length - 1
    const next = filters.offset === offset ? Math.min(index, last) : last
    refocus(
      next < 0
        ? '#impactHideViewed'
        : `.impact-list article:nth-child(${next + 1}) [data-view-impact]`,
    )
  }
  function input(s, el) {
    const d = s.editor,
      key = el.dataset.field
    if (!d) return false
    if (s.review) {
      if (el.dataset.viewImpact)
        viewImpact(s, el.dataset.viewImpact, el.checked)
      else if (
        ['impactFind', 'impactKind', 'impactSide', 'impactHideViewed'].includes(
          el.id,
        )
      ) {
        const filters = reviewFilters.get(s.review)
        if (el.id === 'impactFind') filters.query = el.value
        else if (el.id === 'impactHideViewed') filters.hideViewed = el.checked
        else if (el.id === 'impactSide') {
          filters.side = el.value
          document.querySelector('#impactFind').placeholder = searchHint(
            filters.side,
          )
        } else filters.kind = el.value
        filters.offset = 0
        updateImpacts(s)
      }
      return false
    }
    if (d.subjectPage) {
      clearProblem(el.form, el)
      return setSubject(d, Number(el.dataset.subjectIndex), el.value, el)
    }
    if (el.id === 'scopeFind' || el.id === 'scopeKind') {
      showScopeResults(d, el.form, {
        query: el.form.querySelector('#scopeFind').value,
        kind: el.form.querySelector('#scopeKind').value,
        offset: 0,
      })
      return false
    }
    if (el.id === 'splitFind' || el.id === 'splitPart') {
      if (el.id === 'splitFind') d.splitQuery = el.value
      else d.splitPart = el.value
      d.splitFirst = undefined
      el.form.querySelector('#splitResults').innerHTML = splitResults(d)
      return false
    }
    clearProblem(el.form, el)
    if (el.dataset.pathIndex !== undefined) {
      if (!selectPaths(d, [el])) return false
      updateSplit(d, el)
    } else if (key === 'groupMessage') d.groupMessage = el.value
    else if (
      key &&
      key !== 'operation' &&
      key !== 'scope' &&
      key !== 'mode' &&
      Object.hasOwn(active(d), key)
    ) {
      const before = d.overrides.size
      const edited = d.overrides.has(d.scope) && hasEdits(active(d))
      beginOverride(d)
      const fields = active(d)
      fields[key] = el.type === 'checkbox' ? el.checked : el.value
      if (key === 'message' && fields.mode === 'reword') {
        // Textareas normalize CRLF to LF. Restoring must keep the commit bytes.
        if (el.value === fields.original?.replace(/\r\n?/g, '\n'))
          fields.message = fields.original
        const restore = el.form?.querySelector('[data-h=restoreMessage]')
        if (restore) restore.hidden = fields.message === fields.original
      }
      if (
        el.form &&
        d.scope !== 'all' &&
        (before !== d.overrides.size ||
          edited !== hasEdits(active(d)) ||
          (d.scopeSearch &&
            (!edited || (key === 'message' && active(d).mode === 'reword'))))
      ) {
        el.form.querySelector('#overrideNote').innerHTML = overrideNote(d)
        if (d.scopeSearch)
          el.form.querySelector('#scopeResults').innerHTML = scopeResults(d)
      }
      if (before !== d.overrides.size && el.form) {
        const select = el.form.querySelector('#edit-scope')
        if (select) {
          select.options[0].textContent = groupLabel(d)
          const option = select.selectedOptions[0]
          option.textContent = '• ' + option.textContent
        }
      }
    } else return false
    if (key === 'message' || key === 'groupMessage') {
      const info = el.form?.querySelector('#messageInfo')
      if (info) info.textContent = messageInfo(el.value)
    }
    d.dirty = true
    return true
  }
  function inherited(row, common) {
    const f = forRow(row)
    if (common.mode !== 'keep')
      Object.assign(f, {
        mode: common.mode,
        message: common.message,
        find: common.find,
      })
    for (const key of ['sign', 'trailer', 'dateMode', 'shift', 'shiftField'])
      f[key] = common[key]
    if (common.changeAuthor)
      Object.assign(f, {
        changeAuthor: true,
        author: common.author,
        email: common.email,
      })
    if (common.changeCommitter)
      Object.assign(f, {
        changeCommitter: true,
        committer: common.committer,
        committerEmail: common.committerEmail,
      })
    for (const [field, time, zone] of [
      ['author', 'authorTime', 'authorZone'],
      ['committer', 'commitTime', 'commitZone'],
    ]) {
      if ([field, 'both'].includes(common.dateMode)) {
        f[time] = common[time]
        f[zone] = common[zone]
      }
    }
    return f
  }
  function refocus(selector) {
    const target = document.querySelector(selector)
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest' })
  }
  // A toggle removes its own row in a filtered list. Keep keyboard users
  // near their place when more choices remain on the page.
  function focusNeighbor(list, selector, key, index) {
    const choices = [...(list?.querySelectorAll(selector) || [])]
    const next =
      choices.find((control) => Number(control.dataset[key]) > index) ??
      choices.at(-1)
    next?.focus()
    return !!next
  }
  function redraw(refresh, selector) {
    const top = document.querySelector('#editForm .scroll-pane')?.scrollTop || 0
    refresh()
    const page = document.querySelector('#editForm .scroll-pane')
    if (page) page.scrollTop = top
    refocus(selector)
  }
  function endReview(s) {
    if (!s.review) return
    s.review = null
    api.endEditReview()
  }
  async function showScope(s, id, refresh, action) {
    const d = s.editor
    const set = (row) => {
      d.inspected =
        row && !d.overrides.has(id) ? inherited(row, d.common) : null
      d.scope = id
      d.scopeSearch = null
      d.subjectPage = null
      // Leave a review only after the requested commit is ready to inspect.
      endReview(s)
    }
    if (id === 'all' || d.details.has(id)) {
      set(d.details.get(id))
      refresh()
    } else {
      // A recovered override also needs the full message before switching
      // to reword. Graph rows contain only subjects.
      await run('Reading commit details…', async () =>
        set(await readRow(d, id)),
      )
      if (d.scope !== id || s.review) return false
    }
    const selector = `#editForm [data-h="${action}"]:enabled`
    refocus(
      action && document.querySelector(selector) ? selector : scopeControl(d),
    )
    return true
  }
  function move(d, i, next, refresh, action = 'moveTo') {
    if (!d.order[i] || !d.order[next]) return
    d.moveFrom = null
    if (i !== next) {
      const order = [...d.order]
      order.splice(next, 0, ...order.splice(i, 1))
      setStructure(d, 'order', order)
      announce(
        `Moved ${d.order[next].id.slice(0, 8)} to position ${next + 1} of ${d.order.length}.`,
      )
    }
    if (!next && action === 'moveUp') action = 'moveDown'
    if (next === d.order.length - 1 && action === 'moveDown') action = 'moveUp'
    redraw(refresh, `[data-h="${action}"][data-index="${next}"]`)
  }
  function change(s, el, refresh) {
    const d = s.editor,
      key = el.dataset.field
    if (!d || s.review) return
    if (el.id === 'edit-position')
      return move(d, Number(el.dataset.index), Number(el.value), refresh)
    if (!key) return
    const value = el.value
    if (key === 'operation') {
      d.moveFrom = null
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
      return showScope(s, value, refresh)
    } else if (key === 'mode') {
      beginOverride(d)
      const f = active(d)
      if (value === 'reword') f.original = originalMessage(target(d))
      f.textByMode = { ...f.textByMode, [f.mode]: f.message }
      f.mode = value
      f.message = f.textByMode[value] ?? (value === 'reword' ? f.original : '')
      d.dirty = true
    } else if (
      !['changeAuthor', 'changeCommitter', 'dateMode', 'sign'].includes(key)
    )
      return
    redraw(refresh, '#edit-' + key)
  }
  function reviewCommand(s, action, button, refresh) {
    if (action === 'editSquash') {
      const combined = combinedMessage(s)
      if (!combined?.complete) return
      s.editor.groupMessage = combined.text
      s.editor.dirty = true
      endReview(s)
      refresh()
      return refocus('#edit-groupMessage')
    }
    if (action === 'editImpact') {
      const { id } = button.dataset
      const { editor: d, review } = s
      if (
        !d.rows.some((row) => row.id === id) ||
        !review.impacts.some(
          (item) => item.id === id && editableImpact(s, item),
        )
      )
        return
      return showScope(s, id, refresh)
    }
    const filters = reviewFilters.get(s.review)
    if (action === 'firstUnviewed') return jumpUnviewed(s, -1, 1)
    if (action === 'copyImpact') {
      const item = filters.page.find((row) => row.id === button.dataset.id)
      if (item) return copyWorkspaceText(item.id, 'Original commit ID')
      return
    }
    if (action === 'copyImpacts') return copyImpacts(s, filters)
    if (action === 'pageReviewFiles') {
      const list = button.closest('.review-file-page')
      const group = filters.fileGroups[list.dataset.part]
      group.offset = Number(button.dataset.index)
      list.innerHTML = reviewFilePage(group)
      refocus(`.review-file-page[data-part="${list.dataset.part}"] code`)
    } else if (action === 'pageImpacts') {
      const previous = filters.offset
      filters.offset = Number(button.dataset.index)
      updateImpacts(s)
      refocus(
        filters.offset < previous
          ? '.impact-list article:last-child'
          : '.impact-list article',
      )
    } else if (action === 'clearImpacts' || action === 'filterImpacts') {
      const kind = action === 'clearImpacts' ? 'all' : button.dataset.kind
      if (kind !== 'all' && !filters.choices?.some(([key]) => key === kind))
        return
      filters.query = ''
      filters.kind = kind
      filters.side = 'all'
      filters.offset = 0
      filters.hideViewed = false
      const hide = document.querySelector('#impactHideViewed')
      if (hide) hide.checked = false
      const side = document.querySelector('#impactSide')
      if (side) side.value = filters.side
      const find = document.querySelector('#impactFind')
      find.value = ''
      find.placeholder = searchHint(filters.side)
      document.querySelector('#impactKind').value = kind
      updateImpacts(s)
      refocus(kind === 'all' ? '#impactFind' : '#impactKind')
    }
  }
  function command(s, action, button, refresh) {
    const d = s.editor
    if (!d) return
    if (s.review) return reviewCommand(s, action, button, refresh)
    if (action === 'restoreMessage') {
      const fields = active(d)
      if (fields.mode !== 'reword' || fields.original === undefined) return
      const input = button.form.querySelector('#edit-message')
      input.focus()
      input.select()
      // Chromium puts this replacement on the field's native undo stack.
      document.execCommand(
        fields.original ? 'insertText' : 'delete',
        false,
        fields.original,
      )
      return
    }
    if (action === 'editSubjects' || action === 'editShownSubjects')
      return showSubjects(s, action)
    if (action === 'pageSubjects')
      return showSubjects(s, action, Number(button.dataset.index))
    if (action === 'resetSubject') {
      const index = Number(button.dataset.index)
      if (setSubject(d, index)) redraw(refresh, '#subject-' + index)
      return
    }
    if (action === 'doneSubjects') {
      if (!d.subjectPage) return
      d.subjectPage = null
      refresh()
      return refocus(d.scopeSearch ? '#scopeFind' : '[data-h="editSubjects"]')
    }
    if (action === 'browseScope') {
      const current = Math.max(
        0,
        d.rows.findIndex((row) => row.id === d.scope),
      )
      showScopeResults(
        d,
        button.form,
        d.scopeSearch
          ? null
          : { query: '', offset: current - (current % scopePageSize) },
      )
      return refocus(
        d.scopeSearch || d.rows.length > nativeLimit
          ? '#scopeFind'
          : '[data-h="browseScope"]',
      )
    }
    if (action === 'scopePage') {
      showScopeResults(d, button.form, {
        ...d.scopeSearch,
        offset: Number(button.dataset.index),
      })
      return refocus('[data-h="chooseScope"]')
    }
    if (action === 'chooseScope') {
      const row = d.rows[Number(button.dataset.index)]
      if (row) return showScope(s, row.id, refresh)
      return
    }
    if (action === 'skipShown' || action === 'rejoinShown') {
      if (d.operation !== 'edit' || !d.scopeSearch || d.rows.length < 2) return
      const { query, offset, kind } = d.scopeSearch
      // Take one page before changing it. A filter may otherwise pull the
      // next page into the list as soon as the first commit leaves it.
      const verb = action === 'skipShown' ? 'skip' : 'rejoin'
      const rows = scopePage(d, query, offset, kind)
        .indices.map((i) => d.rows[i])
        .filter((row) => groupAction(d, row) === verb)
      if (rows.length < 2) return
      for (const row of rows) setGroupAction(d, row, verb)
      redraw(refresh, '#scopeKind')
      announce(
        `${rows.length} commits ${verb === 'skip' ? 'skip' : 'use'} group edits.`,
      )
      return
    }
    if (action === 'toggleSkip') {
      const index = Number(button.dataset.index)
      const row = d.rows[index]
      if (!row || d.operation !== 'edit' || d.rows.length < 2) return
      const verb = groupAction(d, row)
      if (!verb) return
      setGroupAction(d, row, verb)
      const selector = `[data-h="toggleSkip"][data-index="${index}"]`
      redraw(refresh, selector)
      if (
        !document.querySelector(selector) &&
        !focusNeighbor(
          document.querySelector('#scopeResults'),
          '[data-h="toggleSkip"]',
          'index',
          index,
        )
      )
        refocus('#scopeKind')
      announce(
        `${row.id.slice(0, 8)} ${verb === 'rejoin' ? 'uses' : 'skips'} group edits.`,
      )
      return
    }
    if (
      ['scopeAll', 'scopePrevious', 'scopeNext', 'nextOverride'].includes(
        action,
      )
    ) {
      const current = d.rows.findIndex((row) => row.id === d.scope)
      if (action === 'scopeAll') return showScope(s, 'all', refresh)
      if (action === 'nextOverride') {
        const next =
          d.rows.find((row, i) => i > current && d.overrides.has(row.id)) ||
          d.rows.find((row) => d.overrides.has(row.id))
        if (next) return showScope(s, next.id, refresh, action)
        return
      }
      const row = d.rows[current + (action === 'scopeNext' ? 1 : -1)]
      if (row) return showScope(s, row.id, refresh, action)
      return
    }
    if (action === 'splitPage') {
      d.splitFirst = Number(button.dataset.index)
      button.form.querySelector('#splitResults').innerHTML = splitResults(d)
      return refocus('#splitResults [data-path-index]')
    }
    if (action === 'undoStructure' || action === 'redoStructure')
      return stepStructure(d, action, refresh)
    if (['includePaths', 'excludePaths', 'invertPaths'].includes(action)) {
      const boxes = button.form.querySelectorAll('[data-path-index]')
      if (!selectPaths(d, boxes, action)) return
      clearProblem(button.form)
      updateSplit(d, button)
      d.dirty = true
      return
    }
    if (action === 'moveTo') {
      d.moveFrom = Number(button.dataset.index)
      return redraw(refresh, '#edit-position')
    }
    if (action === 'moveUp' || action === 'moveDown') {
      const i = Number(button.dataset.index)
      return move(d, i, i + (action === 'moveUp' ? -1 : 1), refresh, action)
    }
    let selector = `#editForm [data-h="${action}"]`
    if (action === 'skipGroup') {
      if (
        d.operation !== 'edit' ||
        d.scope === 'all' ||
        d.overrides.has(d.scope) ||
        !hasEdits(d.common) ||
        !target(d)
      )
        return
      setGroupAction(d, target(d), 'skip')
      selector = '[data-h="removeOverride"]'
    } else if (action === 'removeOverride') {
      if (d.operation !== 'edit' || !d.overrides.has(d.scope)) return
      d.lastReset = { id: d.scope, fields: d.overrides.get(d.scope) }
      d.overrides.delete(d.scope)
      d.scope = 'all'
      d.scopeSearch = null
      selector = scopeControl(d)
    } else if (action === 'undoReset') {
      if (
        d.operation !== 'edit' ||
        d.scope !== 'all' ||
        !d.lastReset ||
        d.overrides.has(d.lastReset.id)
      )
        return
      d.overrides.set(d.lastReset.id, d.lastReset.fields)
      d.lastReset = null
      selector = '[data-h="nextOverride"]'
    } else if (action === 'resetOrder') {
      if (
        d.operation !== 'reorder' ||
        d.order.every((row, i) => row.id === d.rows.at(-i - 1).id)
      )
        return
      setStructure(d, 'order', [...d.rows].reverse())
      d.moveFrom = null
      selector = '.edit-order [data-h="moveTo"]'
      announce('Restored the original order.')
    } else if (
      ['useAuthor', 'useCommitter', 'copyAuthor', 'copyAuthorTime'].includes(
        action,
      )
    ) {
      beginOverride(d)
      const f = active(d)
      if (action === 'useAuthor') {
        f.author = model.repo.profile.name
        f.email = model.repo.profile.email
      } else if (action === 'useCommitter') {
        f.committer = model.repo.profile.name
        f.committerEmail = model.repo.profile.email
      } else if (action === 'copyAuthor') {
        f.committer = f.author
        f.committerEmail = f.email
      } else {
        f.commitTime = f.authorTime
        f.commitZone = f.authorZone
      }
    } else return
    d.dirty = true
    redraw(refresh, selector)
  }
  function scopeKey(event) {
    const { target, key } = event
    const picker = target.closest('.scope-picker')
    const browse = picker.querySelector('[data-h="browseScope"]')
    const open = browse.getAttribute('aria-expanded') === 'true'
    if (key === 'Escape' && open) {
      browse.click()
      return true
    }
    const search = target.id === 'scopeFind'
    if (search && key === 'Enter') {
      if (!event.repeat) {
        if (!open) browse.click()
        else picker.querySelector('[data-h="chooseScope"]')?.click()
      }
      return true
    }
    if (!search && target.dataset.h !== 'chooseScope') return false
    if (key === 'PageDown' || key === 'PageUp') {
      const pages = picker.querySelectorAll('[data-h="scopePage"]')
      pages[key === 'PageUp' ? 0 : 1]?.click()
      return true
    }
    if (key !== 'ArrowDown' && key !== 'ArrowUp') return false
    if (!open) browse.click()
    const choices = [...picker.querySelectorAll('[data-h="chooseScope"]')]
    const i = choices.indexOf(target)
    if (key === 'ArrowUp' && i === 0) refocus('#scopeFind')
    else choices[search ? 0 : i + (key === 'ArrowDown' ? 1 : -1)]?.focus()
    return true
  }
  function impactKey(event, s) {
    const { target, key } = event
    if (!event.shiftKey && target.id === 'impactFind' && key === 'Enter') {
      refocus('.impact-list article')
      return true
    }
    if (!/^[jkvn]$/i.test(key)) return false
    const card = target.closest?.('.impact-list article')
    if (
      !card ||
      target.closest(
        'input:not([type="checkbox"]),select,textarea,[contenteditable]',
      )
    )
      return false
    if (key.toLowerCase() === 'n') {
      if (!card.querySelector('[data-view-impact]')) return false
      const index = [...card.parentElement.children].indexOf(card)
      jumpUnviewed(s, index, event.shiftKey ? -1 : 1)
      return true
    }
    if (event.shiftKey) return false
    if (key.toLowerCase() === 'v') {
      const checkbox = card.querySelector('[data-view-impact]')
      if (!checkbox) return false
      if (!event.repeat) checkbox.click()
      return true
    }
    const next = key.toLowerCase() === 'j'
    const neighbor = next
      ? card.nextElementSibling
      : card.previousElementSibling
    if (neighbor) neighbor.focus()
    else {
      const edge = next ? 'last-child' : 'first-child'
      card
        .closest('#impactResults')
        .querySelector(`[data-h="pageImpacts"]:${edge}`)
        ?.click()
    }
    return true
  }
  function key(event, s) {
    if (event.isComposing) return false
    if (event.altKey)
      return (
        !s?.review &&
        s?.editor?.operation === 'reorder' &&
        controls.orderKey(event)
      )
    if (
      !event.ctrlKey &&
      !event.metaKey &&
      event.target.dataset?.subjectIndex !== undefined &&
      event.key === 'Enter'
    ) {
      if (event.repeat) return true
      const form = event.target.form
      const inputs = [...form.querySelectorAll('[data-subject-index]')]
      const next =
        inputs[inputs.indexOf(event.target) + (event.shiftKey ? -1 : 1)]
      if (next) {
        next.focus()
        next.select()
      } else {
        const page = form.querySelectorAll('[data-h="pageSubjects"]')[
          event.shiftKey ? 0 : 1
        ]
        if (page && !page.disabled) page.click()
        else refocus('[data-h="doneSubjects"]')
      }
      return true
    }
    if (
      (event.ctrlKey || event.metaKey) &&
      event.target.matches?.('.impact-list article') &&
      shortcutCombination(event) === 'C' &&
      !shortcutOwner('C') &&
      document.getSelection().isCollapsed
    ) {
      if (!event.repeat)
        event.target.querySelector('[data-h=copyImpact]').click()
      return true
    }
    if ((event.ctrlKey || event.metaKey) && /^[zy]$/i.test(event.key)) {
      const binding = shortcutCombination(event)
      if (
        !['Z', 'Shift+Z', 'Y'].includes(binding) ||
        shortcutOwner(binding) ||
        !event.target.closest?.('.split-paths,.edit-order,.order-tools') ||
        event.target.closest(
          'input:not([type="checkbox"]),select,textarea,[contenteditable]',
        )
      )
        return false
      const action = binding === 'Z' ? 'undoStructure' : 'redoStructure'
      const control = event.target
        .closest('#editForm')
        ?.querySelector(`[data-h="${action}"]`)
      if (!control) return false
      if (!event.repeat && !control.disabled) control.click()
      return true
    }
    if (!event.ctrlKey && !event.metaKey && impactKey(event, s)) return true
    if (event.shiftKey) return false
    if (
      event.key.toLowerCase() === 'f' &&
      (mac
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey) &&
      !shortcutOwner('F')
    ) {
      let input = event.target
        .closest?.('#editForm, .edit-review')
        ?.querySelector(
          '#scopeFind, #splitFind, #impactFind, [data-h="doneSubjects"]',
        )
      if (input?.dataset?.h === 'doneSubjects') {
        input.click()
        input = document.querySelector('#scopeFind')
      }
      if (input) {
        if (input.id === 'scopeFind' && input.hidden)
          input
            .closest('.scope-picker')
            .querySelector('[data-h="browseScope"]')
            .click()
        input.focus()
        input.select()
        return true
      }
    }
    if (
      !event.ctrlKey &&
      !event.metaKey &&
      event.target.closest?.('.scope-picker')
    )
      return scopeKey(event)
    if (event.key !== 'Enter') return false
    const form = event.target.closest?.('#editForm')
    if (!form) return false
    if (mac ? event.metaKey : event.ctrlKey) {
      const submit = form.querySelector('#previewEdits')
      if (!event.repeat && !submit.disabled) form.requestSubmit(submit)
      return true
    }
    // Enter in a path search must never submit the draft.
    return event.target.id === 'splitFind'
  }
  return {
    operations,
    mount,
    view,
    create,
    input,
    key,
    change,
    prepare,
    endReview,
    request,
    command,
    snapshot,
    restore,
    readRow,
    splitFiles,
    showSplitPatch,
    impactPage,
    jumpUnviewed,
    scopePage,
  }
})()
if (typeof module !== 'undefined') module.exports = historyEditor
