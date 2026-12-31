'use strict'

const diffViewer = (() => {
  const { nextUnviewed } =
    typeof module !== 'undefined' ? require('./review-list.js') : reviewList
  const batchSize = 800
  const maxLine = 8000
  const pageSize = 200
  const mounted = new WeakMap()
  const searchKinds = {
    changes: ['add', 'del'],
    add: ['add'],
    del: ['del'],
  }

  function sections(patch) {
    if (!patch) return []
    // Only LF separates Git records. A CR or Unicode line separator inside a
    // changed line must not shift the file-to-patch mapping.
    const parts = []
    let deletion = ''
    let start = 0
    while (start < patch.length) {
      const next = patch.indexOf('\ndiff --git ', start)
      const end = next < 0 ? patch.length : next + 1
      const part = patch.slice(start, end)
      // Git uses one numstat entry but two patch sections for a type
      // change. Compare the raw quoted headers, including spaces in paths.
      if (
        deletion &&
        (part.startsWith(deletion) || deletion.startsWith(part))
      ) {
        parts[parts.length - 1] += part
        deletion = ''
      } else {
        parts.push(part)
        const headerEnd = part.indexOf('\n') + 1
        deletion =
          headerEnd && part.startsWith('deleted file mode ', headerEnd)
            ? part.slice(0, headerEnd) + 'new file mode '
            : ''
      }
      start = end
    }
    return parts
  }
  // Even a 2 MiB patch can have a million rows. Record just the string
  // position and line counters at each batch, so a jump or layout switch
  // can resume without parsing the preceding rows again.
  function visitRows(section, start, pages, visit) {
    const page = Math.min(
      Math.floor(start / batchSize),
      Math.max(0, pages.length - 1),
    )
    let { pos = 0, left = null, right = null } = pages[page] ?? {}
    let index = page * batchSize
    while (pos < section.length) {
      if (index % batchSize === 0)
        pages[index / batchSize] ??= { pos, left, right }
      const next = section.indexOf('\n', pos)
      const end = next < 0 ? section.length : next
      // diff.suppressBlankEmpty omits the prefix of empty context lines.
      const marker = pos === end ? ' ' : section[pos]
      if (
        left !== null &&
        (marker === '+' || marker === '-' || marker === ' ')
      ) {
        const before = marker === '+' ? '' : left++
        const after = marker === '-' ? '' : right++
        const kind = marker === '+' ? 'add' : marker === '-' ? 'del' : 'context'
        if (
          index >= start &&
          !visit(index, section.slice(pos + 1, end), kind, before, after)
        )
          return
      } else {
        const line = section.slice(pos, end)
        if (line.startsWith('diff --git ')) left = right = null
        const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
        if (match) {
          left = Number(match[1])
          right = Number(match[2])
        } else if (
          line.startsWith('diff --git ') ||
          line.startsWith('index ') ||
          line.startsWith('--- ') ||
          line.startsWith('+++ ')
        ) {
          pos = end + 1
          continue
        }
        if (index >= start && !visit(index, line, match ? 'hunk' : 'info'))
          return
      }
      pos = end + 1
      index++
    }
  }
  function lines(section, limit = Infinity, start = 0, pages = []) {
    const result = []
    if (limit <= 0) return result
    visitRows(section, start, pages, (_, text, kind, left, right) => {
      result.push(
        left === undefined ? { kind, text } : { kind, left, right, text },
      )
      return result.length < limit
    })
    return result
  }
  // Retain just the row numbers of the headers. In particular, a large
  // addition with one hunk needs no scan of its individual content lines.
  function hunkRows(section, pages) {
    const rows = []
    const last = section.lastIndexOf('\n@@ -') + 1
    const end = section.indexOf('\n', last)
    visitRows(
      end < 0 ? section : section.slice(0, end),
      0,
      pages,
      (index, _, kind) => {
        if (kind === 'hunk') rows.push(index)
        return true
      },
    )
    return rows
  }
  function displayedText(text) {
    if (text.length <= maxLine) return text
    const end = /[\uD800-\uDBFF]/.test(text[maxLine - 1])
      ? maxLine - 1
      : maxLine
    return text.slice(0, end)
  }
  // Only scan beyond the visible window on an explicit request, never while
  // the user types. Keep just the closest match outside that window.
  function findBeyond(
    section,
    query,
    boundary,
    earlier = false,
    pages = [],
    scope = '',
  ) {
    const term = query.trim().toLowerCase()
    if (!term) return -1
    let found = -1
    visitRows(section, earlier ? 0 : boundary, pages, (index, text, kind) => {
      if (earlier && index >= boundary) return false
      if (
        (!scope || searchKinds[scope].includes(kind)) &&
        displayedText(text).toLowerCase().includes(term)
      ) {
        found = index
        return earlier
      }
      return true
    })
    return found
  }
  // An explicit search indexes the available patch once. A million hits
  // need only one count and two jump targets per batch, never a DOM per file.
  function searchFiles(parts, query, scope = '') {
    const term = query.trim().toLowerCase()
    const hits = new Map()
    if (!term) return hits
    parts.forEach((section, index) => {
      const pages = []
      let count = 0
      visitRows(section, 0, pages, (row, text, kind) => {
        const page = pages[Math.floor(row / batchSize)]
        if (row % batchSize === 0) page.before = count
        if (
          (!scope || searchKinds[scope].includes(kind)) &&
          displayedText(text).toLowerCase().includes(term)
        ) {
          page.first ??= row
          page.last = row
          count++
        }
        return true
      })
      if (count) hits.set(index, { count, pages })
    })
    return hits
  }
  function pageMatch(pages, step, start = step > 0 ? 0 : pages.length - 1) {
    for (let i = start; pages[i]; i += step) {
      const row = step > 0 ? pages[i].first : pages[i].last
      if (row !== undefined) return row
    }
  }
  // The mounted matches are exhausted. Skip directly to the next batch
  // with a hit, or wrap through the filtered file list in patch order.
  function otherMatch({ hits, index, visibleFiles, start, limit }, step) {
    const page = step > 0 ? (start + limit) / batchSize : start / batchSize - 1
    const row = pageMatch(hits.get(index).pages, step, page)
    if (row !== undefined) return { index, row }
    const n = visibleFiles.length
    const next = visibleFiles[(visibleFiles.indexOf(index) + step + n) % n]
    return { index: next, row: pageMatch(hits.get(next).pages, step) }
  }
  function pairs(rows, previous) {
    const output = []
    let partial = previous?.kind === 'del'
    let deleted = [],
      added = []
    function flush() {
      for (let i = 0; i < Math.max(deleted.length, added.length); i++)
        output.push([deleted[i], added[i]])
      deleted = []
      added = []
    }
    for (const row of rows) {
      // Starting inside a deletion run loses the alignment of the matching
      // additions. Show both sides separately until the next complete run.
      if (partial && row.kind === 'del') {
        output.push([row, undefined])
        continue
      }
      partial = false
      if (row.kind === 'del') {
        if (added.length) flush()
        deleted.push(row)
      } else if (row.kind === 'add') added.push(row)
      else {
        flush()
        output.push(row.kind === 'context' ? [row, row] : [row])
      }
    }
    flush()
    return output
  }
  // Compare the displayed replacements in linear time. Keep surrogate pairs
  // intact even when two different characters share one UTF-16 code unit.
  function changedSpan(left, right) {
    if (left === right || left.length > maxLine || right.length > maxLine)
      return null
    let start = 0,
      leftEnd = left.length,
      rightEnd = right.length
    while (start < leftEnd && left[start] === right[start]) start++
    if (/[\uD800-\uDBFF]/.test(left[start - 1])) start--
    while (
      leftEnd > start &&
      rightEnd > start &&
      left[leftEnd - 1] === right[rightEnd - 1]
    ) {
      leftEnd--
      rightEnd--
    }
    if (/[\uDC00-\uDFFF]/.test(left[leftEnd])) {
      leftEnd++
      rightEnd++
    }
    if (!left.slice(0, start).trim() && !left.slice(leftEnd).trim()) return null
    return { start, leftEnd, rightEnd }
  }
  // Line counts cannot distinguish an empty file from a mode-only change.
  // A clipped deletion may also be the first half of a type change.
  function fileKind(file, part, hasBase, clipped) {
    if (!hasBase) return 'added'
    if (file.from) return 'renamed'
    const start = part ? part.indexOf('\n') + 1 : 0
    if (!start || part.indexOf('\n', start) < 0) return ''
    if (part.startsWith('new file mode ', start)) return 'added'
    // A partial next header can match the start of the deleted path. Only
    // sections with a confirmed creation header represent a type change.
    if (
      part.startsWith('deleted file mode ', start) &&
      !part.includes('\nnew file mode ')
    )
      return clipped ? '' : 'deleted'
    return 'modified'
  }
  // Sort the file indices once per order change. The patch, viewed marks
  // and search results always refer to the original Git order.
  function fileOrder(files, sort) {
    if (!sort) return
    const direction = sort === 'most' ? -1 : 1
    return [...files.keys()].sort((a, b) => {
      const left = files[a],
        right = files[b]
      if (left.added === null || right.added === null)
        return Number(left.added === null) - Number(right.added === null)
      return (
        direction * (left.added + left.deleted - right.added - right.deleted)
      )
    })
  }
  function matchesFile({ path, from, added }, i, term, { fileKind, kinds }) {
    const type = added === null ? 'binary' : 'text'
    if (fileKind && fileKind !== type && fileKind !== kinds[i]) return false
    return (
      !term ||
      path.toLowerCase().includes(term) ||
      from?.toLowerCase().includes(term)
    )
  }
  function matchingFiles(files, filter, excluded, options = {}) {
    const term = filter.toLowerCase()
    const indices = []
    for (const index of options.ordered ?? files.keys())
      if (
        !excluded?.has(index) &&
        matchesFile(files[index], index, term, options)
      )
        indices.push(index)
    return indices
  }
  // A clipped diff can contain thousands of numstat entries. Keep both file
  // pickers bounded, always using the original index into the patch sections.
  function filePage(indices, index) {
    const position = indices.indexOf(index)
    const start = Math.floor(Math.max(0, position) / pageSize) * pageSize
    return {
      position,
      indices: indices.slice(start, start + pageSize),
      previous: indices[start - 1],
      next: indices[start + pageSize],
    }
  }
  async function load(state, row, selected, options) {
    const current =
      !options.backup && Object.keys(options).length ? state.comparison : null
    const target =
      options.target ?? current?.target ?? selected?.[0].id ?? row.id
    const commit = state.byId.get(target) || row
    const base =
      options.base ??
      current?.base ??
      selected?.[1].id ??
      commit.parents[0] ??
      ''
    const ignore = options.ignore ?? current?.ignore ?? false
    const context = options.context ?? current?.context ?? 3
    const result = await api.diff({ base, target, ignore, context })
    const parts = sections(result.patch)
    if (
      parts.length > result.files.length ||
      (!result.clipped && parts.length !== result.files.length)
    )
      throw new Error(
        'The patch sections did not match the changed files. Refresh history and try again.',
      )
    const previous = current?.files[current.index]
    const same = current?.base === base && current.target === target
    const swapped = current?.base === target && current.target === base
    const backup = options.backup ?? (same || swapped ? current?.backup : null)
    const selectedPath = (swapped && previous?.from) || previous?.path
    // Native paths can share a lossy UTF-8 spelling. Keep marks by index
    // only while the same ordered file list describes the same comparison.
    const sameFiles =
      same &&
      current.ignore === ignore &&
      result.files.length === current.files.length &&
      result.files.every(({ path, from, added, deleted }, i) => {
        const old = current.files[i]
        return (
          old.path === path &&
          old.from === from &&
          old.added === added &&
          old.deleted === deleted
        )
      })
    const viewed = sameFiles ? current.viewed : new Set()
    const hideViewed = sameFiles && current.hideViewed
    const index = sameFiles
      ? current.index
      : result.files.findIndex((file) => file.path === selectedPath)
    const fileFilter = current?.fileFilter ?? ''
    const fileSort = current?.fileSort ?? ''
    const review = {
      kinds: result.files.map((file, i) =>
        fileKind(
          file,
          parts[i],
          !!base,
          result.clipped && i >= parts.length - 1,
        ),
      ),
      fileKind: current?.fileKind ?? '',
      fileSort,
      ordered: fileOrder(result.files, fileSort),
      optionsOpen: current?.optionsOpen ?? false,
    }
    const visibleFiles = matchingFiles(
      result.files,
      fileFilter,
      hideViewed ? viewed : null,
      review,
    )
    const split = current?.split ?? model.diffSplit
    const comparing = !!options.comparing || !!selected || !!current?.comparing
    const fromBackup =
      comparing && !!backup && (backup === base || backup === target)
    let relation = null
    if (comparing) {
      if (base === target) relation = { bases: [base], ahead: 0, behind: 0 }
      else if (same && current.relation) relation = current.relation
      else if (swapped && current.relation) {
        relation = {
          bases: current.relation.bases,
          ahead: current.relation.behind,
          behind: current.relation.ahead,
        }
      } else relation = await api.relation(base, target)
    }
    return {
      ...result,
      base,
      target,
      backup: fromBackup ? backup : null,
      bothBackups:
        fromBackup &&
        (options.backup
          ? options.bothBackups === true
          : current?.bothBackups === true),
      ignore,
      context,
      split,
      search: current?.search || '',
      scope: current?.scope || '',
      match: 0,
      fileFilter,
      ...review,
      viewed,
      hideViewed,
      visibleFiles,
      index: visibleFiles.includes(index)
        ? index
        : (visibleFiles[0] ?? Math.max(0, index)),
      positions: new Map(),
      pages: [],
      start: 0,
      limit: batchSize,
      parts,
      comparing,
      relation,
    }
  }
  function totals(files) {
    const added = files.reduce((n, f) => n + (f.added || 0), 0)
    const deleted = files.reduce((n, f) => n + (f.deleted || 0), 0)
    return `<span class="adds">+${added}</span><span class="dels">−${deleted}</span>`
  }
  function fileName(file) {
    return file.from ? file.from + ' → ' + file.path : file.path
  }
  function linePath(file, side) {
    const path = (side === 'old' && file.from) || file.path
    return /[\r\n�]/.test(path) ? '' : path
  }
  function pathList({ files, visibleFiles }) {
    const paths = []
    for (const i of visibleFiles) {
      const path = linePath(files[i], 'new')
      if (!path || /[\u0085\u2028\u2029]/.test(path)) return ''
      paths.push(path)
    }
    return paths.join('\n')
  }
  function snapshotLocation(d, side, line) {
    const file = d.files[d.index]
    const old = side === 'old'
    const id = old ? d.base : d.target
    const kind = d.kinds?.[d.index]
    if (kind === (old ? 'added' : 'deleted')) return
    // An incomplete patch can still prove a revision exists via numstat.
    if (!line && kind === '' && !(old ? file.deleted : file.added)) return
    const path = linePath(file, side)
    if (id && path) return { id, path, line }
  }
  function openSnapshot(d, number) {
    const target = snapshotLocation(d, number.dataset.side, number.textContent)
    if (target) return historyWorkspace.finder('tree', undefined, target)
  }
  function snapshotPicker(d) {
    const before = snapshotLocation(d, 'old')
    const after = snapshotLocation(d, 'new')
    if (!before && !after) return ''
    const choices = [['', 'Open…']]
    if (before) choices.push(['old', 'Before · ' + before.id.slice(0, 8)])
    if (after) choices.push(['new', 'After · ' + after.id.slice(0, 8)])
    return `<select id="diffSnapshot" aria-label="Open a revision in Files" title="Open a revision in Files">${htmlOptions(choices, '')}</select>`
  }
  function lineText({ text, span }) {
    if (!span || span[0] === span[1]) return escape(displayedText(text))
    const [start, end] = span
    return (
      escape(text.slice(0, start)) +
      '<mark>' +
      escape(text.slice(start, end)) +
      '</mark>' +
      escape(text.slice(end))
    )
  }
  function body(diff) {
    const { files, index, parts, split, start } = diff
    const file = files[index]
    if (!file)
      return `<div class="no-commits">${glyph('diff')}<h3>${diff.clipped ? 'File list incomplete' : 'No file changes'}</h3><p>${diff.clipped ? 'No complete file entry fits in this preview.' : diff.ignore ? 'Try showing whitespace changes.' : 'The compared trees have identical content.'}</p></div>`
    if (!diff.visibleFiles.length) {
      const term = diff.fileFilter.toLowerCase()
      const matches = (file, i) =>
        matchesFile(file, i, term, diff) && (!diff.hits || diff.hits.has(i))
      if (diff.hideViewed && files.some(matches)) {
        const message =
          term || diff.fileKind || diff.hits
            ? 'All matching files viewed'
            : diff.clipped
              ? 'All listed files viewed'
              : 'All files viewed'
        return `<div class="no-commits">${glyph('circle-check')}<h3>${message}</h3>${histButton('diff-show-viewed', 'Show viewed files', '', 'quiet')}</div>`
      }
      if (diff.hits && !diff.hits.size)
        return `<div class="no-commits">${glyph('search')}<h3>No matches in the available patches</h3>${histButton('diff-end-search', 'Return to file', '', 'quiet')}</div>`
      return `<div class="no-commits">${glyph('filter')}<h3>No matching files</h3>${histButton('diff-clear', diff.fileKind ? 'Clear file filters' : 'Clear file filter', 'x', 'quiet')}</div>`
    }
    const part = parts[index]
    const { rows, more, content } = patchRows(part, diff, file)
    const clipped = diff.clipped && index >= parts.length - 1
    const partial =
      start > 0 ||
      more ||
      clipped ||
      rows.some((row) => row.text.length > maxLine)
    diff.hunks ??=
      start || more
        ? hunkRows(part || '', diff.pages)
        : rows.filter((row) => row.kind === 'hunk').map((row) => row.index)
    const hunkCount = diff.hunks.length
    const hunks =
      hunkCount > 1
        ? `<div class="diff-hunks" role="group" aria-label="Hunks in the available patch">
        <span role="status">Hunk <span id="diffHunk">1</span> / ${hunkCount}${clipped ? '+' : ''}</span>
        ${histIcon('diff-hunk-prev', 'Previous hunk ([)', 'up')}
        ${histIcon('diff-hunk-next', 'Next hunk (])', 'down')}
      </div>`
        : ''
    const missing = clipped
      ? 'This file’s patch is outside the 2 MiB preview.'
      : 'This file has no displayed text patch.'
    const allLabel = diff.clipped
      ? 'Copy all changes (may be incomplete)'
      : 'Copy all changes'
    const copyAll = histButton(
      'diff-copy-all',
      'Copy all',
      '',
      'quiet',
      `aria-label="${allLabel}" title="${allLabel}" ${!diff.patch ? 'disabled data-block' : ''}`,
    )
    const copyLabel = clipped
      ? 'Copy available patch (may be incomplete)'
      : 'Copy file patch'
    const viewed =
      files.length > 1
        ? `<label class="diff-check" title="Mark this file as viewed in this comparison (V)"><input type="checkbox" id="diffViewed" aria-keyshortcuts="V" ${diff.viewed.has(index) ? 'checked' : ''}> Viewed</label>`
        : ''
    const keys = [files.length > 1 ? 'J K V N Shift+N' : '', hunks ? '[ ]' : '']
      .join(' ')
      .trim()
    return `<div class="patch-title"><span title="${escape(fileName(file))}">${glyph('file')}<bdi>${escape(fileName(file))}</bdi></span>${file.added === null ? 'Binary' : totals([file])}${hunks}${viewed}${snapshotPicker(diff)}${histIcon('trace', 'File history', 'history') + histIcon('diff-copy', copyLabel, 'copy', !part ? 'disabled data-block' : '')}${copyAll}</div>
      <div class="patch ${split ? 'side-by-side' : ''}" tabindex="0" role="region" aria-label="File changes" ${keys ? `aria-keyshortcuts="${keys}"` : ''} ${partial ? 'data-partial' : ''}>${start ? histButton('diff-earlier', 'Show earlier lines', 'up', 'quiet') : ''}${content || `<p class="hint">${missing}</p>`}${more ? histButton('diff-more', 'Show more lines', 'down', 'quiet') : ''}</div>`
  }
  // Only Changes has interactive line numbers. Split previews render the
  // same text, line numbers and clipping notices with a static gutter.
  function patchRows(part, { start, limit, pages, split }, file) {
    const data = lines(
      part || '',
      start ? limit + 2 : limit + 1,
      Math.max(0, start - 1),
      pages,
    )
    const previous = start ? data.shift() : undefined
    const rows = data.slice(0, limit)
    const grouped = pairs(rows, previous)
    rows.forEach((row, i) => {
      row.index = start + i
    })
    for (const [before, after] of grouped) {
      if (before?.kind !== 'del' || after?.kind !== 'add') continue
      const span = changedSpan(before.text, after.text)
      if (span) {
        before.span = [span.start, span.leftEnd]
        after.span = [span.start, span.rightEnd]
      }
    }
    const paths = file && {
      old: linePath(file, 'old'),
      new: linePath(file, 'new'),
    }
    let firstNumber = true
    const gutter = (number, side) => {
      if (!number || !paths?.[side]) return `<span>${number ?? ''}</span>`
      const tab = firstNumber ? 0 : -1
      firstNumber = false
      return `<button data-h="diff-location" data-side="${side}" tabindex="${tab}" title="Copy ${side} path:line · Shift+click to open in Files" aria-label="Copy ${side} path and line ${number}. Shift+Enter to open in Files" aria-keyshortcuts="Shift+Enter">${number}</button>`
    }
    const line = (row, side) => {
      if (!row) return '<div class="code-line blank"></div>'
      const marker = row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ''
      const clipped = row.text.length > maxLine ? ' data-clipped' : ''
      return `<div class="code-line ${row.kind}" data-row="${row.index}">${side === 'right' ? '' : gutter(row.left, 'old')}${side === 'left' ? '' : gutter(row.right, 'new')}<em>${marker}</em><code${clipped}>${lineText(row)}</code></div>`
    }
    const content = split
      ? grouped
          .map((pair) =>
            pair.length === 1
              ? line(pair[0])
              : `<div class="code-pair">${line(pair[0], 'left')}${line(pair[1], 'right')}</div>`,
          )
          .join('')
      : rows.map((row) => line(row)).join('')
    return { content, rows, more: data.length > rows.length }
  }
  function divergence(d) {
    if (!d.relation) return ''
    const { behind, ahead, bases } = d.relation
    const label = (id, count) =>
      `<button data-h="jump" data-id="${id}" class="id-button" title="Go to ${id}">${id.slice(0, 8)}</button><span>${count.toLocaleString()} unique</span>`
    const common =
      d.base === d.target
        ? 'Identical commits'
        : bases.length === 0
          ? 'No common ancestor in local history'
          : bases.includes(d.base)
            ? 'Left is an ancestor'
            : bases.includes(d.target)
              ? 'Right is an ancestor'
              : `<select id="diffAncestor" aria-label="Compare from a common ancestor">${htmlOptions([['', 'Compare from merge base…'], ...bases.map((id) => [id, id.slice(0, 12)])], '')}</select>`
    const details =
      d.base !== d.target
        ? histButton(
            'compareDetails',
            'Compare commit details',
            'commit',
            'quiet',
          )
        : ''
    return `<div class="divergence">${label(d.base, behind)}${glyph('merge')}${label(d.target, ahead)}<div class="grow"></div>${common}${details}</div>`
  }
  function view(s) {
    const d = s.comparison
    if (!d)
      return '<div class="no-commits">Select a commit to view its changes.</div>'
    const row = s.byId.get(d.target)
    const parents = row?.parents || []
    const endpoint = (id, backup) =>
      `<code>${d.backup ? (d.bothBackups || backup ? 'Backup ' : 'HEAD ') : ''}${id ? escape(id.slice(0, 8)) : 'Empty tree'}</code>`
    const base =
      !d.comparing && parents.length > 1
        ? `<select id="diffBase" aria-label="Compare against parent">${htmlOptions(
            parents.map((id, i) => [id, `Parent ${i + 1} · ${id.slice(0, 8)}`]),
            d.base,
          )}</select>`
        : endpoint(d.base, d.backup === d.base)
    return `<section class="diff-view">
      <div class="compare-bar">${base}${glyph('arrow')}${endpoint(d.target, d.backup !== d.base)}
        ${d.comparing ? histIcon('swap', 'Reverse comparison', 'refresh-cw') + (s.focus ? histIcon('ownPatch', 'Show only the focused commit’s changes', 'commit') : '') : ''}<span class="grow"></span>
        ${d.files.length > 1 ? `<label class="diff-check" title="Only show files you haven’t marked as viewed in this comparison"><input type="checkbox" id="diffHideViewed" ${d.hideViewed ? 'checked' : ''}> Hide viewed <span id="diffViewedCount">(${d.viewed.size})</span></label>` : ''}
        <span>${d.files.length} file${d.files.length === 1 ? '' : 's'}</span>${totals(d.files)}
      </div>
      ${divergence(d)}
      <div class="diff-tools">
        <div class="diff-search">
          <input type="search" id="diffFind" maxlength="4096" placeholder="Find in file" aria-label="Find in displayed patch" aria-keyshortcuts="F3 Shift+F3" title="Enter or F3 for next match, hold Shift for previous" value="${escape(d.search)}">
          <div class="diff-matches" hidden>
            <select id="diffScope" aria-label="Search patch lines" title="Limit matches in this patch or across files">${htmlOptions(
              [
                ['', 'All lines'],
                ['changes', 'Changed lines'],
                ['add', 'Additions'],
                ['del', 'Deletions'],
              ],
              d.scope,
            )}</select>
            <span role="status" id="diffMatches" hidden></span>
            ${histIcon('diff-previous', 'Previous matching line (Shift+Enter or Shift+F3)', 'up')}${histIcon('diff-next', 'Next matching line (Enter or F3)', 'down')}
            ${histButton('diff-search-files', 'Search files', '', 'quiet', 'aria-keyshortcuts="Alt+Enter"')}
            ${histButton('diff-earlier-search', 'Find earlier', '', 'quiet', 'title="Find the last match before the shown lines" hidden')}${histButton('diff-more-search', 'Find later', '', 'quiet', 'title="Find the first match after the shown lines" hidden')}
          </div>
        </div>
        <select id="diffContext" aria-label="Lines of context">${htmlOptions(
          [0, 3, 10, 30].map((n) => [String(n), n + ' lines']),
          String(d.context),
        )}</select>
        <label ${d.files.length > 1 ? 'title="Changing whitespace mode clears Viewed marks"' : ''}><input type="checkbox" id="diffWhitespace" ${d.ignore ? 'checked' : ''}> Ignore spaces</label>
        ${histButton('diff-layout', d.split ? 'Unified' : 'Split view', 'diff', 'quiet')}
      </div>
      ${d.clipped ? '<p class="clip-note">Showing the first 2 MiB. Some files or lines may be incomplete. Added, Modified and Deleted omit files with unknown changes.</p>' : ''}
      <div class="diff-body">
        <div class="diff-file-bar" ${d.files.length ? '' : 'hidden'}>
          <label>${glyph('filter')}<input id="diffFilter" type="search" maxlength="4096" placeholder="Filter files" aria-label="Filter changed files by path" title="Filter by either path of a rename. Use ↑ and ↓ to change files, then Enter to read the patch." value="${escape(d.fileFilter)}"></label>
          ${histIcon('diff-options', 'Filter and sort files', 'sliders', `aria-controls="diffFileOptions" aria-expanded="${d.optionsOpen}"`)}
          ${histIcon('diff-paths', 'Copy matching paths', 'copy')}
          <div id="diffFileOptions" role="group" aria-label="Filter and sort files" ${d.optionsOpen ? '' : 'hidden'}>
            <select id="diffKind" aria-label="File changes" title="Filter by change or content type">${htmlOptions(
              [
                ['', 'All files'],
                ['added', 'Added'],
                ['modified', 'Modified'],
                ['deleted', 'Deleted'],
                ['renamed', 'Renamed'],
                ['text', 'Text'],
                ['binary', 'Binary'],
              ],
              d.fileKind,
            )}</select>
            <select id="diffSort" aria-label="Sort files" title="Order by lines added and deleted. Binary files come last when sorting by lines.">${htmlOptions(
              [
                ['', 'Git order'],
                ['most', 'Most lines'],
                ['least', 'Fewest lines'],
              ],
              d.fileSort,
            )}</select>
          </div>
          <select id="diffFile" aria-label="Changed file"></select>
          <div class="diff-file-nav">
            ${histIcon('diff-file-prev', 'Previous matching file (K)', 'previous')}
            <span id="diffFilePosition" role="status"></span>
            ${histIcon('diff-file-next', 'Next matching file (J)', 'arrow')}
            ${histIcon('diff-unviewed', 'Next unviewed file (N) · Previous with Shift+N', 'skip')}
          </div>
        </div>
        <nav class="patch-files" aria-label="Changed files"></nav>
      <section id="patchView">${body(d)}</section></div>
    </section>`
  }
  function find(d) {
    // Editing the query returns to the quick search over mounted lines.
    if (!d.search.trim())
      d.scope = document.querySelector('#diffScope').value = ''
    if (d.hits) {
      d.hits = null
      filterFiles(d, d.fileFilter)
    }
    markMatches(d)
  }
  function markMatches(d, reveal = true, row) {
    markLines(
      document.querySelector('.patch'),
      d.search.trim().toLowerCase(),
      d.scope,
    )
    moveMatch(d, 0, reveal, row)
  }
  function markLines(patch, term, scope) {
    patch?.querySelectorAll('.code-line').forEach((line) => {
      const hit =
        !!term &&
        (!scope ||
          searchKinds[scope].some((kind) => line.classList.contains(kind))) &&
        line.querySelector('code')?.textContent.toLowerCase().includes(term)
      line.classList.toggle('hit', !!hit)
    })
  }
  // A single wrapped line can be taller than the entire patch. Mark just its
  // first match, including a match that straddles an inline change accent.
  function highlight(line, term) {
    const scope = line.matches('.code-pair > .context')
      ? line.parentElement
      : line
    for (const code of scope.querySelectorAll('code')) {
      if (!term) {
        for (const hit of code.querySelectorAll('strong'))
          hit.replaceWith(hit.textContent)
        code.normalize()
        continue
      }
      const text = code.textContent
      let start = text.toLowerCase().indexOf(term)
      // Case conversion can expand a Unicode character. Fall back to the row
      // highlight if the lower-case offsets no longer describe the same text.
      if (
        start < 0 ||
        text.slice(start, start + term.length).toLowerCase() !== term
      )
        continue
      for (const child of [...code.childNodes]) {
        const node = child.firstChild ?? child
        const value = node.textContent
        const from = Math.max(start, 0)
        const to = Math.min(start + term.length, value.length)
        if (to > from) {
          const hit = document.createElement('strong')
          hit.textContent = value.slice(from, to)
          node.replaceWith(value.slice(0, from), hit, value.slice(to))
        }
        start -= value.length
      }
    }
  }
  function searchControls(d, shown) {
    const status = document.querySelector('#diffMatches')
    status.hidden = status.parentElement.hidden = !d.search.trim()
    const total = d.hits ? d.hitCount : shown
    for (const button of status.parentElement.querySelectorAll('.icon-button'))
      button.hidden = !total || (total === 1 && !!shown)
    const later = !!document.querySelector('.patch [data-h=diff-more]')
    const earlier = !!document.querySelector('.patch [data-h=diff-earlier]')
    status.parentElement.querySelector('[data-h=diff-more-search]').hidden =
      !!d.hits || !later
    status.parentElement.querySelector('[data-h=diff-earlier-search]').hidden =
      !!d.hits || !earlier
    const scopeButton = status.parentElement.querySelector(
      '[data-h=diff-search-files]',
    )
    const partial = !!document.querySelector('.patch[data-partial]')
    scopeButton.hidden = !d.hits && d.files.length < 2 && !later && !earlier
    scopeButton.textContent = d.hits
      ? 'Exit results'
      : d.files.length > 1
        ? 'Search files'
        : 'Search all lines'
    scopeButton.title = d.hits
      ? 'Return to the current file (Alt+Enter)'
      : 'Find matching lines in all listed patches, excluding clipped text (Alt+Enter)'
    document
      .querySelector('#diffFind')
      .setAttribute(
        'aria-label',
        d.hits ? 'Search listed patches' : 'Find in displayed patch',
      )
    const files = d.visibleFiles.length
    const scope = d.hits
      ? (files ? ` in ${files} file${files === 1 ? '' : 's'}` : '') +
        (d.clipped ? ' (preview)' : '')
      : partial
        ? ' in shown lines'
        : ''
    return { status, total, scope }
  }
  function moveMatch(d, step, reveal = true, row) {
    // A context line appears on both sides of a split patch. Count it once.
    let lines = document.querySelectorAll(
      '.patch .hit:not(.code-pair > .context + .context)',
    )
    // Split view interleaves replacements. Keep the patch-wide ordinal
    // stable even if a newly displayed batch completes a replacement.
    if (d.hits && d.split)
      lines = [...lines].sort((a, b) => a.dataset.row - b.dataset.row)
    if (
      step &&
      d.hits &&
      d.visibleFiles.length &&
      (d.match + step < 0 || d.match + step >= lines.length)
    ) {
      const next = otherMatch(d, step)
      return choose(d, next.index, { row: next.row })
    }
    const { status, total, scope } = searchControls(d, lines.length)
    const patch = document.querySelector('.patch')
    if (!lines.length) {
      showMatch(patch, null)
      status.textContent =
        (total
          ? `${total} matching line${total === 1 ? '' : 's'}`
          : 'No matches') + scope
      return
    }
    if (row !== undefined) {
      const index = Array.prototype.findIndex.call(
        lines,
        (line) => line.dataset.row === row,
      )
      if (index >= 0) d.match = index
    }
    d.match = (d.match + step + lines.length) % lines.length
    const current = lines[d.match]
    const file = d.hits?.get(d.index)
    const before = file
      ? file.offset + file.pages[d.start / batchSize].before
      : 0
    status.textContent = `${before + d.match + 1} of ${total}${scope}`
    showMatch(patch, current, d.search.trim().toLowerCase(), reveal)
  }
  function showMatch(patch, current, term, reveal = true) {
    const previous = patch?.querySelector('.current-hit')
    if (previous) {
      previous.classList.remove('current-hit')
      highlight(previous, '')
    }
    if (!current) return
    current.classList.add('current-hit')
    highlight(current, term)
    if (reveal) {
      selectNumber(
        current.querySelector('[data-side="new"]') ||
          current.querySelector('[data-side="old"]'),
      )
      const tall = current.offsetHeight > patch.clientHeight
      const target = tall ? current.querySelector('strong') || current : current
      target.scrollIntoView({ block: 'nearest' })
    }
  }
  function renderFiles(d, rebuild) {
    const nav = document.querySelector('.patch-files')
    const picker = document.querySelector('#diffFile')
    const count = d.visibleFiles.length
    const page = filePage(d.visibleFiles, d.index)
    const focus = nav.contains(document.activeElement)
    if (
      rebuild ||
      !nav.querySelector(`[aria-pressed][data-index="${d.index}"]`)
    ) {
      const options = []
      const buttons = []
      function boundary(index, label) {
        if (index === undefined) return
        options.push([String(index), label])
        buttons.push(
          `<button type="button" data-h="diff-file" data-index="${index}" class="diff-page">${label}</button>`,
        )
      }
      boundary(page.previous, 'Previous files…')
      for (const index of page.indices) {
        const file = d.files[index]
        const name = fileName(file)
        const viewed = d.viewed.has(index)
        const matches = d.hits?.get(index).count
        const hits = matches
          ? `${matches} matching line${matches === 1 ? '' : 's'}`
          : ''
        const detail = hits
          ? `<span class="diff-hit-count" title="${hits}"><span aria-hidden="true">${matches}</span><span class="sr-only">${hits}</span></span>`
          : file.added === null
            ? 'Bin'
            : totals([file])
        options.push([
          String(index),
          (viewed ? '✓ ' : '') + name + (hits ? ` · ${hits}` : ''),
        ])
        buttons.push(
          `<button type="button" data-h="diff-file" data-index="${index}" tabindex="-1" aria-pressed="false" title="${escape(name)}">${viewed ? glyph('circle-check') + '<span class="sr-only">Viewed </span>' : glyph('file')}<bdi>${escape(name)}</bdi>${detail}</button>`,
        )
      }
      boundary(page.next, 'Next files…')
      nav.innerHTML = buttons.join('')
      picker.innerHTML = htmlOptions(options, String(d.index))
    }
    picker.value = String(d.index)
    picker.disabled = count === 0
    picker.toggleAttribute('data-block', picker.disabled)
    const copy = document.querySelector('[data-h=diff-paths]')
    copy.disabled = !count
    copy.toggleAttribute('data-block', !count)
    copy.title = count
      ? `Copy ${count} matching path${count === 1 ? '' : 's'} · Use the new name for renames`
      : 'No matching paths to copy'
    const toggle = document.querySelector('[data-h=diff-options]')
    const filters = [...document.querySelectorAll('#diffFileOptions select')]
      .filter((field) => field.value)
      .map((field) => field.selectedOptions[0].text)
    toggle.classList.toggle('active', !!filters.length)
    toggle.title = ['Filter and sort files', ...filters].join(' · ')
    toggle.setAttribute('aria-label', toggle.title)
    const position = document.querySelector('#diffFilePosition')
    position.textContent = count ? `${page.position + 1} / ${count}` : '0 files'
    position.setAttribute(
      'aria-label',
      count > 1
        ? `File ${page.position + 1} of ${count} matching files`
        : count
          ? '1 matching file'
          : 'No matching files',
    )
    for (const button of position.parentElement.querySelectorAll('button'))
      button.hidden = count < 2
    const skip = position.parentElement.querySelector('[data-h=diff-unviewed]')
    skip.disabled =
      count < 2 ||
      !d.visibleFiles.some((index) => index !== d.index && !d.viewed.has(index))
    skip.toggleAttribute('data-block', skip.disabled)
    const old = nav.querySelector('[aria-pressed=true]')
    if (old) {
      old.tabIndex = -1
      old.setAttribute('aria-pressed', 'false')
    }
    const active = nav.querySelector(`[aria-pressed][data-index="${d.index}"]`)
    if (active) {
      active.tabIndex = 0
      active.setAttribute('aria-pressed', 'true')
      if (focus) active.focus({ preventScroll: true })
      if (active.offsetTop < nav.scrollTop) nav.scrollTop = active.offsetTop
      else if (
        active.offsetTop + active.offsetHeight >
        nav.scrollTop + nav.clientHeight
      )
        nav.scrollTop =
          active.offsetTop + active.offsetHeight - nav.clientHeight
    }
  }

  // All row offsets are relative to the scrollable patch, including wrapped
  // lines. Find the last row whose top is at or above the viewport.
  function atTop(nodes, top) {
    let lo = 0,
      hi = nodes.length
    while (lo + 1 < hi) {
      const middle = (lo + hi) >> 1
      if (nodes[middle].offsetTop <= top) lo = middle
      else hi = middle
    }
    return lo
  }
  function remember() {
    const patch = document.querySelector('.patch')
    const d = mounted.get(patch)
    if (!d) return
    let top = patch.children[atTop(patch.children, patch.scrollTop)]
    if (top.matches('[data-h=diff-earlier]')) top = top.nextElementSibling
    const row = top.dataset.row ?? top.querySelector('[data-row]')?.dataset.row
    // Do not retain a detached patch or any of its event listeners.
    d.positions.set(d.index, {
      pages: d.pages,
      start: d.start,
      limit: d.limit,
      row,
      offset: patch.scrollTop - top.offsetTop,
      search: d.search,
      scope: d.scope,
      hit: patch.querySelector('.current-hit')?.dataset.row,
      hunks: d.hunks,
      hunk: d.hunk,
    })
  }
  function showHunk(d, patch, index) {
    patch.querySelector('.active-hunk')?.classList.remove('active-hunk')
    d.hunk = index
    const header = patch.querySelector(`.hunk[data-row="${d.hunks[index]}"]`)
    header?.classList.add('active-hunk')
    document.querySelector('#diffHunk').textContent = String(index + 1)
    return header
  }
  function moveHunk(d, step) {
    let patch = document.querySelector('.patch')
    if (!patch || !document.querySelector('#diffHunk')) return
    const index = (d.hunk + step + d.hunks.length) % d.hunks.length
    const row = d.hunks[index]
    if (row < d.start || row >= d.start + d.limit) {
      const active = document.activeElement
      showBatch(d, row, false)
      replacePatch(d)
      patch = document.querySelector('.patch')
      if (!active.isConnected) {
        const focus = active.closest('.diff-hunks')
          ? document.querySelector(`[data-h="${active.dataset.h}"]`)
          : patch
        focus.focus({ preventScroll: true })
      }
    }
    patch.scrollTop = showHunk(d, patch, index).offsetTop
    // The final few hunks may share the same bottom-clamped scroll position.
    d.scrollTop = patch.scrollTop
  }
  function mountPatch(d, revealRow) {
    const patch = document.querySelector('.patch')
    const saved = d.positions.get(d.index)
    const resume =
      !!patch && saved?.search === d.search && saved.scope === d.scope
    if (d.search || !document.querySelector('#diffMatches').hidden)
      markMatches(d, !resume, resume ? saved.hit : revealRow)
    if (!patch) return
    mounted.set(patch, d)
    d.positions.delete(d.index)
    if (resume && saved.row !== undefined) {
      const line = patch.querySelector(`[data-row="${saved.row}"]`)
      if (line)
        patch.scrollTop =
          line.offsetTop + Math.min(saved.offset, line.offsetHeight - 1)
    } else if (!d.search && d.scrollTop) {
      // A copy or inspector expansion can remount the same comparison.
      patch.scrollTop = d.scrollTop
    }
    const headers = document.querySelector('#diffHunk')
      ? patch.querySelectorAll('.hunk')
      : null
    // The first mounted lines may belong to an earlier, unmounted hunk.
    const skipped = headers
      ? d.hunks.findLastIndex((row) => row < d.start) + 1
      : 0
    const currentHunk = () =>
      headers.length && headers[0].offsetTop <= patch.scrollTop
        ? skipped + atTop(headers, patch.scrollTop)
        : Math.max(0, skipped - 1)
    if (headers) {
      const selected =
        resume && saved.start === d.start
          ? saved.hunk
          : d.scrollTop === patch.scrollTop
            ? d.hunk
            : undefined
      showHunk(d, patch, selected ?? currentHunk())
    }
    d.scrollTop = patch.scrollTop
    patch.addEventListener('scroll', () => {
      if (!patch.isConnected || d.scrollTop === patch.scrollTop) return
      d.scrollTop = patch.scrollTop
      if (!headers) return
      const index = currentHunk()
      if (index !== d.hunk) showHunk(d, patch, index)
    })
  }
  function replacePatch(d, revealRow) {
    document.querySelector('#patchView').innerHTML = body(d)
    mountPatch(d, revealRow)
  }
  function showBatch(d, row, includePrevious = true) {
    d.start =
      Math.max(0, Math.floor(row / batchSize) - (includePrevious ? 1 : 0)) *
      batchSize
    d.limit = 2 * batchSize
    d.scrollTop = undefined
  }
  function choose(d, index, { filtering = false, row } = {}) {
    if (!d?.files[index] || (!filtering && !d.visibleFiles.includes(index)))
      return
    if (
      row !== undefined &&
      d.index === index &&
      row >= d.start &&
      row < d.start + d.limit &&
      document.querySelector('.patch')
    ) {
      if (filtering) renderFiles(d, true)
      return markMatches(d, true, String(row))
    }
    const changed =
      row !== undefined ||
      d.index !== index ||
      !d.visibleFiles.length ||
      !document.querySelector('.patch')
    const active = document.activeElement
    if (changed) {
      remember()
      d.index = index
      const saved = d.positions.get(index)
      const hits = d.hits?.get(index)
      d.pages = hits?.pages ?? saved?.pages ?? []
      d.start = saved?.start ?? 0
      d.limit = saved?.limit ?? batchSize
      d.scrollTop = undefined
      d.match = 0
      d.hunks = saved?.hunks
      d.hunk = 0
      if (hits && d.visibleFiles.length) {
        row ??= pageMatch(hits.pages, 1)
        d.positions.delete(index)
        showBatch(d, row)
      }
    }
    renderFiles(d, filtering)
    if (changed) {
      replacePatch(d, row?.toString())
      if (d.visibleFiles.length) {
        announce(fileName(d.files[index]))
        if (active.matches('.patch, #diffViewed, [data-h=diff-location]'))
          document
            .querySelector(
              active.id === 'diffViewed' ? '#diffViewed' : '.patch',
            )
            ?.focus({ preventScroll: true })
      } else if (!active.isConnected) {
        document
          .querySelector('#patchView button')
          ?.focus({ preventScroll: true })
      }
    } else if (filtering && d.hits) moveMatch(d, 0, false)
  }
  function filterFiles(d, value, { preferred = d.index, jump = false } = {}) {
    d.fileFilter = value
    d.visibleFiles = matchingFiles(
      d.files,
      value,
      d.hideViewed ? d.viewed : null,
      d,
    )
    if (d.hits) {
      d.hitCount = 0
      d.visibleFiles = d.visibleFiles.filter((index) => {
        const hit = d.hits.get(index)
        if (!hit) return false
        hit.offset = d.hitCount
        d.hitCount += hit.count
        return true
      })
    }
    const index = d.visibleFiles.includes(preferred)
      ? preferred
      : (d.visibleFiles[0] ?? d.index)
    const row =
      jump && d.visibleFiles.length
        ? pageMatch(d.hits.get(index).pages, 1)
        : undefined
    choose(d, index, { filtering: true, row })
  }
  function toggleFileSearch(d) {
    if (!d.search.trim()) return
    const current = document.querySelector('.patch .current-hit')?.dataset.row
    d.hits = d.hits ? null : searchFiles(d.parts, d.search, d.scope)
    filterFiles(d, d.fileFilter, { jump: !!d.hits })
    if (!d.hits) moveMatch(d, 0, false, current)
    document.querySelector('#diffFind').focus({ preventScroll: true })
  }
  function markViewed(d, viewed) {
    if (viewed) d.viewed.add(d.index)
    else d.viewed.delete(d.index)
    document.querySelector('#diffViewedCount').textContent =
      '(' + d.viewed.size + ')'
    if (d.hideViewed) {
      const position = d.visibleFiles.indexOf(d.index)
      filterFiles(d, d.fileFilter, {
        preferred: d.visibleFiles[position + 1] ?? d.visibleFiles[0],
      })
    } else {
      renderFiles(d, true)
      announce(
        `${viewed ? 'Marked viewed' : 'Marked unviewed'}. ${d.viewed.size} of ${d.files.length} files viewed.`,
      )
    }
  }
  function clearFilter(d, all = false) {
    const field = document.querySelector('#diffFilter')
    field.value = ''
    if (all) d.fileKind = document.querySelector('#diffKind').value = ''
    filterFiles(d, '')
    field.focus({ preventScroll: true })
  }
  function toggleFileOptions(d) {
    d.optionsOpen = !d.optionsOpen
    const toggle = document.querySelector('[data-h=diff-options]')
    toggle.setAttribute('aria-expanded', String(d.optionsOpen))
    document.querySelector('#diffFileOptions').hidden = !d.optionsOpen
    const focus = d.optionsOpen ? document.querySelector('#diffKind') : toggle
    focus.focus({ preventScroll: !d.optionsOpen })
  }
  function moveFile(d, step, skipViewed = false) {
    const files = d.visibleFiles
    const position = files.indexOf(d.index)
    if (position < 0) return
    const next = skipViewed
      ? nextUnviewed(files, d.viewed, position, step, (index) => index)
      : (position + step + files.length) % files.length
    if (next < 0) return toast('No other unviewed files in this list.')
    if (next !== position) choose(d, files[next])
  }
  // Use one Tab stop for both gutters. Follow the active search result
  // without moving keyboard focus out of the search input.
  function selectNumber(target) {
    if (!target || target.tabIndex === 0) return
    document.querySelector(
      '.patch [data-h=diff-location][tabindex="0"]',
    ).tabIndex = -1
    target.tabIndex = 0
  }
  function moveNumber(target, key) {
    const patch = target.closest('.patch')
    if (key === 'Escape') {
      patch.focus({ preventScroll: true })
      return true
    }
    const horizontal = key === 'ArrowLeft' || key === 'ArrowRight'
    const backwards = key === 'ArrowUp' || key === 'End'
    const side = horizontal
      ? key === 'ArrowLeft'
        ? 'old'
        : 'new'
      : target.dataset.side
    let row = target.closest('.code-pair, .patch > .code-line')
    if (key === 'Home') row = patch.firstElementChild
    else if (key === 'End') row = patch.lastElementChild
    else if (key === 'ArrowUp' || key === 'ArrowDown')
      row = backwards ? row.previousElementSibling : row.nextElementSibling
    else if (!horizontal) return false
    while (row) {
      const number =
        row.querySelector(`[data-side="${side}"]`) ||
        row.querySelector('[data-h=diff-location]')
      if (number) {
        number.focus({ preventScroll: true })
        number.scrollIntoView({ block: 'nearest' })
        break
      }
      if (horizontal) break
      row = backwards ? row.previousElementSibling : row.nextElementSibling
    }
    return true
  }
  function key(d, event) {
    if (event.isComposing || event.metaKey || event.ctrlKey || model.busy)
      return
    const { target, key } = event
    if (
      !event.shiftKey &&
      target.id === 'diffFind' &&
      d.search.trim() &&
      ((event.altKey &&
        key === 'Enter' &&
        !document.querySelector('[data-h=diff-search-files]').hidden) ||
        (!event.altKey && key === 'Escape' && d.hits))
    ) {
      if (!event.repeat) toggleFileSearch(d)
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (event.altKey) return
    const filter = target.id === 'diffFilter'
    const file = target.closest('.patch-files button')
    const location = target.matches('[data-h=diff-location]')
    const source = file || location || target.matches('.patch')
    const reading = !event.shiftKey && source
    if (
      key === 'F3' &&
      (source || target.id === 'diffFind') &&
      d.search.trim()
    ) {
      event.preventDefault()
      event.stopPropagation()
      moveMatch(d, event.shiftKey ? -1 : 1)
      if (location)
        (
          document.querySelector(
            '.current-hit [data-h=diff-location][tabindex="0"]',
          ) || document.querySelector('.patch')
        )?.focus({ preventScroll: true })
      return
    }
    if (location && event.shiftKey && key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) openSnapshot(d, target)
      return
    }
    if (!event.shiftKey && location && moveNumber(target, key)) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (
      !event.shiftKey &&
      (filter || file) &&
      (key === 'ArrowDown' || key === 'ArrowUp')
    )
      moveFile(d, key === 'ArrowDown' ? 1 : -1)
    else if (file && (key === 'Home' || key === 'End'))
      choose(d, key === 'Home' ? d.visibleFiles[0] : d.visibleFiles.at(-1))
    else if (filter && key === 'Escape' && (d.fileFilter || d.fileKind))
      clearFilter(d, !d.fileFilter)
    else if (key === 'Escape' && target.closest('#diffFileOptions'))
      toggleFileOptions(d)
    else if (filter && key === 'Enter')
      document.querySelector('.patch')?.focus()
    else if (
      (source || target.id === 'diffViewed') &&
      key.toLowerCase() === 'n' &&
      d.files.length > 1
    ) {
      moveFile(d, event.shiftKey ? -1 : 1, true)
    } else if (reading && (key === 'j' || key === 'k'))
      moveFile(d, key === 'j' ? 1 : -1)
    else if (reading && key === 'v' && d.files.length > 1) {
      if (!event.repeat) document.querySelector('#diffViewed')?.click()
    } else if (!target.closest('input,select') && (key === '[' || key === ']'))
      moveHunk(d, key === ']' ? 1 : -1)
    else {
      // Let the focused patch scroll natively without navigating the graph.
      if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'j', 'k'].includes(key))
        event.stopPropagation()
      return
    }
    event.preventDefault()
    event.stopPropagation()
  }
  function mount(d) {
    renderFiles(d, true)
    mountPatch(d)
    document.querySelector('#diffFilter').addEventListener('input', (event) => {
      filterFiles(d, event.target.value)
    })
    const view = document.querySelector('.diff-view')
    view.addEventListener('keydown', (event) => key(d, event))
    view.addEventListener('click', (event) => {
      if (!event.shiftKey || !event.target.matches('[data-h=diff-location]'))
        return
      event.stopPropagation()
      if (!model.busy) openSnapshot(d, event.target)
    })
    view.addEventListener('focusin', ({ target }) => {
      if (target.matches('[data-h=diff-location]')) selectNumber(target)
    })
    view.addEventListener('change', ({ target }) => {
      if (target.id === 'diffSnapshot' && target.value) {
        const location = snapshotLocation(d, target.value)
        target.value = ''
        if (location && !model.busy)
          return historyWorkspace.finder('tree', undefined, location)
      }
      if (target.id === 'diffKind' || target.id === 'diffSort') {
        if (target.id === 'diffKind') d.fileKind = target.value
        else {
          d.fileSort = target.value
          d.ordered = fileOrder(d.files, d.fileSort)
        }
        filterFiles(d, d.fileFilter)
      }
      if (target.id === 'diffScope') {
        d.scope = target.value
        d.match = 0
        if (d.hits) {
          d.hits = searchFiles(d.parts, d.search, d.scope)
          filterFiles(d, d.fileFilter, { jump: true })
        } else markMatches(d)
      }
      if (target.id === 'diffViewed') markViewed(d, target.checked)
      if (target.id === 'diffHideViewed') {
        d.hideViewed = target.checked
        filterFiles(d, d.fileFilter)
      }
    })
  }
  function seek(d, earlier) {
    const row = findBeyond(
      d.parts[d.index],
      d.search,
      earlier ? d.start : d.start + d.limit,
      earlier,
      d.pages,
      d.scope,
    )
    if (row < 0) {
      toast(
        `No ${earlier ? 'earlier' : 'later'} matches in the available lines.`,
      )
    } else {
      showBatch(d, row)
      replacePatch(d, String(row))
    }
    document.querySelector('#diffFind').focus({ preventScroll: true })
  }
  function command(s, action, button, refresh) {
    const d = s.comparison
    if (action === 'diff-layout') {
      remember()
      model.diffSplit = d.split = !d.split
      api.inspectorLayout(model.inspectorWidth, model.diffSplit)
      refresh()
      document
        .querySelector('[data-h=diff-layout]')
        ?.focus({ preventScroll: true })
    } else if (action === 'diff-previous' || action === 'diff-next') {
      moveMatch(d, action === 'diff-next' ? 1 : -1)
    } else if (action === 'diff-search-files' || action === 'diff-end-search') {
      toggleFileSearch(d)
    } else if (action === 'diff-location') {
      const path = linePath(d.files[d.index], button.dataset.side)
      if (path)
        return copyWorkspaceText(
          path + ':' + button.textContent,
          'Path and line',
        )
    } else if (action === 'diff-file-prev' || action === 'diff-file-next') {
      moveFile(d, action === 'diff-file-next' ? 1 : -1)
    } else if (action === 'diff-unviewed') {
      moveFile(d, 1, true)
      document.querySelector('.patch')?.focus({ preventScroll: true })
    } else if (action === 'diff-hunk-prev' || action === 'diff-hunk-next') {
      moveHunk(d, action === 'diff-hunk-next' ? 1 : -1)
    } else if (action === 'diff-clear') {
      clearFilter(d, true)
    } else if (action === 'diff-options') {
      toggleFileOptions(d)
    } else if (action === 'diff-paths' && d.visibleFiles.length) {
      const paths = pathList(d)
      if (!paths)
        return toast(
          'Filter out paths with line breaks or unreadable characters before copying.',
        )
      const count = d.visibleFiles.length
      return copyWorkspaceText(
        paths,
        'Paths',
        `Copied ${count} matching path${count === 1 ? '' : 's'}${d.clipped ? ' from the available file list' : ''}.`,
      )
    } else if (action === 'diff-show-viewed') {
      const filter = document.querySelector('#diffHideViewed')
      filter.click()
      filter.focus({ preventScroll: true })
    } else if (action === 'diff-file') choose(d, Number(button.dataset.index))
    else if (
      action === 'diff-more-search' ||
      action === 'diff-earlier-search'
    ) {
      seek(d, action === 'diff-earlier-search')
    } else if (action === 'diff-more' || action === 'diff-earlier') {
      // Keep one batch of overlap as a reading anchor. The patch never
      // mounts more than two batches, even after repeated navigation.
      remember()
      if (action === 'diff-earlier') d.start = Math.max(0, d.start - batchSize)
      else if (d.limit === 2 * batchSize) d.start += batchSize
      d.limit = 2 * batchSize
      replacePatch(d)
      document.querySelector('.patch').focus({ preventScroll: true })
    } else if (action === 'diff-copy-all' && d.patch)
      return copyWorkspaceText(
        d.patch,
        'All changes',
        d.clipped
          ? 'Available changes copied. They may be incomplete.'
          : undefined,
      )
    else if (action === 'diff-copy' && d.parts[d.index])
      return copyWorkspaceText(
        d.parts[d.index],
        'File patch',
        d.clipped && d.index === d.parts.length - 1
          ? 'Available patch copied. It may be incomplete.'
          : undefined,
      )
  }
  return {
    view,
    load,
    batchSize,
    patchRows,
    lines,
    hunkRows,
    findBeyond,
    searchFiles,
    markLines,
    showMatch,
    snapshotLocation,
    otherMatch,
    linePath,
    pairs,
    sections,
    fileKind,
    fileOrder,
    pathList,
    matchingFiles,
    filePage,
    changedSpan,
    mount,
    find,
    moveMatch,
    remember,
    command,
    choose,
  }
})()
if (typeof module !== 'undefined') module.exports = diffViewer
