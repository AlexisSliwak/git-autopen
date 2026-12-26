'use strict'

const diffViewer = (() => {
  const batchSize = 800
  const maxLine = 8000
  const pageSize = 200
  const mounted = new WeakMap()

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
  function lines(section, limit = Infinity) {
    let left = null,
      right = null
    const result = []
    // A short patch of mostly empty lines can still contain a million
    // records. Parse only the visible prefix and one lookahead row.
    let pos = 0
    while (pos < section.length && result.length < limit) {
      const next = section.indexOf('\n', pos)
      const line = section.slice(pos, next < 0 ? section.length : next)
      pos = next < 0 ? section.length : next + 1
      if (line.startsWith('diff --git ')) left = right = null
      const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
      if (match) {
        left = Number(match[1])
        right = Number(match[2])
        result.push({ kind: 'hunk', text: line })
      } else if (
        left === null ||
        line.startsWith('\\') ||
        !/^[ +\-]/.test(line)
      ) {
        if (
          !line.startsWith('diff --git ') &&
          !line.startsWith('index ') &&
          !line.startsWith('--- ') &&
          !line.startsWith('+++ ')
        )
          result.push({ kind: 'info', text: line })
      } else {
        const added = line.startsWith('+'),
          removed = line.startsWith('-')
        result.push({
          kind: added ? 'add' : removed ? 'del' : 'context',
          left: added ? '' : left++,
          right: removed ? '' : right++,
          text: line.slice(1),
        })
      }
    }
    return result
  }
  function pairs(rows) {
    const output = []
    let deleted = [],
      added = []
    function flush() {
      for (let i = 0; i < Math.max(deleted.length, added.length); i++)
        output.push([deleted[i], added[i]])
      deleted = []
      added = []
    }
    for (const row of rows) {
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
  function matchingFiles(files, filter) {
    const term = filter.toLowerCase()
    const indices = []
    files.forEach(({ path, from }, index) => {
      if (
        !term ||
        path.toLowerCase().includes(term) ||
        from?.toLowerCase().includes(term)
      )
        indices.push(index)
    })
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
    const index = result.files.findIndex((file) => file.path === selectedPath)
    const fileFilter = current?.fileFilter ?? ''
    const visibleFiles = matchingFiles(result.files, fileFilter)
    const split = current?.split ?? model.diffSplit
    const comparing = !!options.comparing || !!selected || !!current?.comparing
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
      backup:
        comparing && backup && (backup === base || backup === target)
          ? backup
          : null,
      ignore,
      context,
      split,
      search: current?.search || '',
      match: 0,
      fileFilter,
      visibleFiles,
      index: visibleFiles.includes(index)
        ? index
        : (visibleFiles[0] ?? Math.max(0, index)),
      positions: new Map(),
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
  function lineText({ text, span }) {
    if (text.length > maxLine) {
      const end = /[\uD800-\uDBFF]/.test(text[maxLine - 1])
        ? maxLine - 1
        : maxLine
      return escape(text.slice(0, end)) + ' … [long line clipped]'
    }
    if (!span || span[0] === span[1]) return escape(text)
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
    const { files, index, parts, split, limit } = diff
    const file = files[index]
    if (!file)
      return `<div class="no-commits">${glyph('diff')}<h3>${diff.clipped ? 'File list incomplete' : 'No file changes'}</h3><p>${diff.clipped ? 'No complete file entry fits in this preview.' : diff.ignore ? 'Try showing whitespace changes.' : 'The compared trees have identical content.'}</p></div>`
    if (!diff.visibleFiles.length)
      return `<div class="no-commits">${glyph('filter')}<h3>No matching files</h3>${histButton('diff-clear', 'Clear file filter', 'x', 'quiet')}</div>`
    const part = parts[index]
    const data = lines(part || '', limit + 1)
    const rows = data.slice(0, limit)
    const grouped = pairs(rows)
    rows.forEach((row, i) => {
      row.index = i
    })
    for (const [before, after] of grouped) {
      if (before?.kind !== 'del' || after?.kind !== 'add') continue
      const span = changedSpan(before.text, after.text)
      if (span) {
        before.span = [span.start, span.leftEnd]
        after.span = [span.start, span.rightEnd]
      }
    }
    const line = (row, side) => {
      if (!row) return '<div class="code-line blank"></div>'
      const marker = row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ''
      return `<div class="code-line ${row.kind}" data-row="${row.index}">${side === 'right' ? '' : `<span>${row.left ?? ''}</span>`}${side === 'left' ? '' : `<span>${row.right ?? ''}</span>`}<em>${marker}</em><code>${lineText(row)}</code></div>`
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
    const more = data.length > rows.length
    const clipped = diff.clipped && index >= parts.length - 1
    const partial =
      more || clipped || rows.some((row) => row.text.length > maxLine)
    const hunkCount = rows.filter((row) => row.kind === 'hunk').length
    const hunks =
      hunkCount > 1
        ? `<div class="diff-hunks" role="group" aria-label="Displayed hunks">
        <span role="status">Hunk <span id="diffHunk">1</span> / ${hunkCount}${more || clipped ? '+' : ''}</span>
        ${histIcon('diff-hunk-prev', 'Previous displayed hunk ([)', 'up')}
        ${histIcon('diff-hunk-next', 'Next displayed hunk (])', 'down')}
      </div>`
        : ''
    const missing = clipped
      ? 'This file’s patch is outside the 2 MiB preview.'
      : 'This file has no displayed text patch.'
    const copyLabel = clipped
      ? 'Copy available patch (may be incomplete)'
      : 'Copy file patch'
    return `<div class="patch-title"><span title="${escape(fileName(file))}">${glyph('file')}<bdi>${escape(fileName(file))}</bdi></span>${file.added === null ? 'Binary' : totals([file])}${hunks}${histIcon('trace', 'File history', 'history') + histIcon('diff-copy', copyLabel, 'copy', !part ? 'disabled data-block' : '')}</div>
      <div class="patch ${split ? 'side-by-side' : ''}" tabindex="0" role="region" aria-label="File changes" ${hunks ? 'aria-keyshortcuts="[ ]"' : ''} ${partial ? 'data-partial' : ''}>${content || `<p class="hint">${missing}</p>`}${more ? histButton('diff-more', 'Show more lines', 'down', 'quiet') : ''}</div>`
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
    return `<div class="divergence">${label(d.base, behind)}${glyph('merge')}${label(d.target, ahead)}<div class="grow"></div>${common}</div>`
  }
  function view(s) {
    const d = s.comparison
    if (!d)
      return '<div class="no-commits">Select a commit to view its changes.</div>'
    const row = s.byId.get(d.target)
    const parents = row?.parents || []
    const endpoint = (id, backup) =>
      `<code>${d.backup ? (backup ? 'Backup ' : 'HEAD ') : ''}${id ? escape(id.slice(0, 8)) : 'Empty tree'}</code>`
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
        <span>${d.files.length} file${d.files.length === 1 ? '' : 's'}</span>${totals(d.files)}
      </div>
      ${divergence(d)}
      <div class="diff-tools">
        <div class="diff-search">
          <input type="search" id="diffFind" maxlength="4096" placeholder="Find in file" aria-label="Find in displayed patch" title="Enter for next match, Shift+Enter for previous" value="${escape(d.search)}">
          <div class="diff-matches" hidden><span role="status" id="diffMatches" hidden></span>${histIcon('diff-previous', 'Previous matching line (Shift+Enter)', 'up')}${histIcon('diff-next', 'Next matching line (Enter)', 'down')}${histButton('diff-more-search', 'Show more', '', 'quiet', 'title="Search the next batch of lines" hidden')}</div>
        </div>
        <select id="diffContext" aria-label="Lines of context">${htmlOptions(
          [0, 3, 10, 30].map((n) => [String(n), n + ' lines']),
          String(d.context),
        )}</select>
        <label><input type="checkbox" id="diffWhitespace" ${d.ignore ? 'checked' : ''}> Ignore spaces</label>
        ${histButton('diff-layout', d.split ? 'Unified' : 'Split view', 'diff', 'quiet')}
      </div>
      ${d.clipped ? '<p class="clip-note">Showing the first 2 MiB. Some files or lines may be incomplete.</p>' : ''}
      <div class="diff-body">
        <div class="diff-file-bar" ${d.files.length ? '' : 'hidden'}>
          <label>${glyph('filter')}<input id="diffFilter" type="search" maxlength="4096" placeholder="Filter files" aria-label="Filter changed files by path" title="Filter by either path of a rename. Use ↑ and ↓ to change files, then Enter to read the patch." value="${escape(d.fileFilter)}"></label>
          <select id="diffFile" aria-label="Changed file"></select>
          <div class="diff-file-nav">
            ${histIcon('diff-file-prev', 'Previous matching file', 'previous')}
            <span id="diffFilePosition" role="status"></span>
            ${histIcon('diff-file-next', 'Next matching file', 'arrow')}
          </div>
        </div>
        <nav class="patch-files" aria-label="Changed files"></nav>
      <section id="patchView">${body(d)}</section></div>
    </section>`
  }
  function find(d, reveal = true, row) {
    const term = d.search.trim().toLowerCase()
    document.querySelectorAll('.patch .code-line').forEach((line) => {
      const hit =
        !!term &&
        line.querySelector('code')?.textContent.toLowerCase().includes(term)
      line.classList.toggle('hit', !!hit)
    })
    moveMatch(d, 0, reveal, row)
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
  function moveMatch(d, step, reveal = true, row) {
    // A context line appears on both sides of a split patch. Count it once.
    const lines = document.querySelectorAll(
      '.patch .hit:not(.code-pair > .context + .context)',
    )
    const status = document.querySelector('#diffMatches')
    status.hidden = status.parentElement.hidden = !d.search.trim()
    for (const button of status.parentElement.querySelectorAll('.icon-button'))
      button.hidden = lines.length < 2
    status.parentElement.querySelector('[data-h=diff-more-search]').hidden =
      !document.querySelector('.patch [data-h=diff-more]')
    const scope = document.querySelector('.patch[data-partial]')
      ? ' in shown lines'
      : ''
    const previous = document.querySelector('.patch .current-hit')
    if (previous) {
      previous.classList.remove('current-hit')
      highlight(previous, '')
    }
    if (!lines.length) {
      status.textContent = 'No matches' + scope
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
    current.classList.add('current-hit')
    highlight(current, d.search.trim().toLowerCase())
    status.textContent = `${d.match + 1} of ${lines.length}${scope}`
    if (reveal) {
      const tall = current.offsetHeight > current.closest('.patch').clientHeight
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
        options.push([String(index), name])
        buttons.push(
          `<button type="button" data-h="diff-file" data-index="${index}" tabindex="-1" aria-pressed="false" title="${escape(name)}">${glyph('file')}<bdi>${escape(name)}</bdi>${file.added === null ? 'Bin' : totals([file])}</button>`,
        )
      }
      boundary(page.next, 'Next files…')
      nav.innerHTML = buttons.join('')
      picker.innerHTML = htmlOptions(options, String(d.index))
    }
    picker.value = String(d.index)
    picker.disabled = count === 0
    picker.toggleAttribute('data-block', picker.disabled)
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
    const top = patch.children[atTop(patch.children, patch.scrollTop)]
    const row = top.dataset.row ?? top.querySelector('[data-row]')?.dataset.row
    // Do not retain a detached patch or any of its event listeners.
    d.positions.set(d.index, {
      limit: d.limit,
      row,
      offset: patch.scrollTop - top.offsetTop,
      search: d.search,
      hit: patch.querySelector('.current-hit')?.dataset.row,
      hunk: d.hunk,
    })
  }
  function showHunk(d, headers, index) {
    headers[d.hunk]?.classList.remove('active-hunk')
    d.hunk = index
    headers[index].classList.add('active-hunk')
    document.querySelector('#diffHunk').textContent = String(index + 1)
  }
  function moveHunk(d, step) {
    const patch = document.querySelector('.patch')
    if (!patch || !document.querySelector('#diffHunk')) return
    const headers = patch.querySelectorAll('.hunk')
    const index = (d.hunk + step + headers.length) % headers.length
    showHunk(d, headers, index)
    patch.scrollTop = headers[index].offsetTop
    // The final few hunks may share the same bottom-clamped scroll position.
    d.scrollTop = patch.scrollTop
  }
  function mountPatch(d) {
    const patch = document.querySelector('.patch')
    const saved = d.positions.get(d.index)
    const resume = !!patch && saved?.search === d.search
    if (d.search || !document.querySelector('#diffMatches').hidden)
      find(d, !resume, resume ? saved.hit : undefined)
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
    if (headers) {
      const selected = resume
        ? saved.hunk
        : d.scrollTop === patch.scrollTop
          ? d.hunk
          : undefined
      showHunk(
        d,
        headers,
        headers[selected] ? selected : atTop(headers, patch.scrollTop),
      )
    }
    d.scrollTop = patch.scrollTop
    patch.addEventListener('scroll', () => {
      if (!patch.isConnected || d.scrollTop === patch.scrollTop) return
      d.scrollTop = patch.scrollTop
      if (!headers) return
      const index = atTop(headers, patch.scrollTop)
      if (index !== d.hunk) showHunk(d, headers, index)
    })
  }
  function replacePatch(d) {
    document.querySelector('#patchView').innerHTML = body(d)
    mountPatch(d)
  }
  function choose(d, index, filtering = false) {
    if (!d?.files[index] || (!filtering && !d.visibleFiles.includes(index)))
      return
    const changed =
      d.index !== index ||
      !!document.querySelector('.patch') !== !!d.visibleFiles.length
    if (changed) {
      remember()
      d.index = index
      d.limit = d.positions.get(index)?.limit ?? batchSize
      d.scrollTop = undefined
      d.match = 0
      d.hunk = 0
    }
    renderFiles(d, filtering)
    if (changed) {
      replacePatch(d)
      if (d.visibleFiles.length) announce(fileName(d.files[index]))
    }
  }
  function filterFiles(d, value) {
    d.fileFilter = value
    d.visibleFiles = matchingFiles(d.files, value)
    const index = d.visibleFiles.includes(d.index)
      ? d.index
      : (d.visibleFiles[0] ?? d.index)
    choose(d, index, true)
  }
  function clearFilter(d) {
    const field = document.querySelector('#diffFilter')
    field.value = ''
    filterFiles(d, '')
    field.focus({ preventScroll: true })
  }
  function moveFile(d, step) {
    const files = d.visibleFiles
    if (files.length < 2) return
    const position = files.indexOf(d.index)
    choose(d, files[(position + step + files.length) % files.length])
  }
  function key(d, event) {
    if (
      event.isComposing ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      model.busy
    )
      return
    const { target, key } = event
    const filter = target.id === 'diffFilter'
    const file = target.closest('.patch-files button')
    if (
      !event.shiftKey &&
      (filter || file) &&
      (key === 'ArrowDown' || key === 'ArrowUp')
    )
      moveFile(d, key === 'ArrowDown' ? 1 : -1)
    else if (file && (key === 'Home' || key === 'End'))
      choose(d, key === 'Home' ? d.visibleFiles[0] : d.visibleFiles.at(-1))
    else if (filter && key === 'Escape' && d.fileFilter) clearFilter(d)
    else if (filter && key === 'Enter')
      document.querySelector('.patch')?.focus()
    else if (!target.closest('input,select') && (key === '[' || key === ']'))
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
    document
      .querySelector('.diff-view')
      .addEventListener('keydown', (event) => key(d, event))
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
    } else if (action === 'diff-file-prev' || action === 'diff-file-next') {
      moveFile(d, action === 'diff-file-next' ? 1 : -1)
    } else if (action === 'diff-hunk-prev' || action === 'diff-hunk-next') {
      moveHunk(d, action === 'diff-hunk-next' ? 1 : -1)
    } else if (action === 'diff-clear') {
      clearFilter(d)
    } else if (action === 'diff-file') choose(d, Number(button.dataset.index))
    else if (action === 'diff-more' || action === 'diff-more-search') {
      const hadHit = !!document.querySelector('.patch .current-hit')
      remember()
      d.limit += batchSize
      replacePatch(d)
      if (action === 'diff-more-search' && !hadHit) moveMatch(d, 0)
      document
        .querySelector(action === 'diff-more-search' ? '#diffFind' : '.patch')
        .focus({ preventScroll: true })
    } else if (action === 'diff-copy' && d.parts[d.index])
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
    lines,
    pairs,
    sections,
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
