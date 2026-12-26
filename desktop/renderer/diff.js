'use strict'

const diffViewer = (() => {
  function sections(patch) {
    if (!patch) return []
    return patch.split(/^(?=diff --git )/m).filter(Boolean)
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
  async function load(state, row, selected, options) {
    const current = Object.keys(options).length ? state.comparison : null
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
    const previous = current?.files[current.index]
    const swapped = current?.base === target && current.target === base
    const selectedPath = (swapped && previous?.from) || previous?.path
    const index = result.files.findIndex((file) => file.path === selectedPath)
    const split = current?.split ?? model.diffSplit
    const comparing = !!options.comparing || !!selected || !!current?.comparing
    let relation = null
    if (comparing) {
      if (current?.base === base && current?.target === target)
        relation = current.relation
      else if (
        current?.base === target &&
        current?.target === base &&
        current.relation
      ) {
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
      ignore,
      context,
      split,
      search: current?.search || '',
      match: 0,
      index: Math.max(0, index),
      limit: 800,
      parts: sections(result.patch),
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
  function body(diff) {
    const { files, index, parts, split, limit } = diff
    const file = files[index]
    if (!file)
      return `<div class="no-commits">${glyph('diff')}<h3>No file changes</h3><p>${diff.ignore ? 'Try showing whitespace changes.' : 'The compared trees have identical content.'}</p></div>`
    const part = parts[index]
    const data = lines(part || '', limit + 1)
    const rows = data.slice(0, limit)
    const line = (row, side) => {
      if (!row) return '<div class="code-line blank"></div>'
      const text =
        row.text.length > 8000
          ? row.text.slice(0, 8000) + ' … [long line clipped]'
          : row.text
      const marker = row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ''
      return `<div class="code-line ${row.kind}">${side === 'right' ? '' : `<span>${row.left ?? ''}</span>`}${side === 'left' ? '' : `<span>${row.right ?? ''}</span>`}<em>${marker}</em><code>${escape(text)}</code></div>`
    }
    const content = split
      ? pairs(rows)
          .map((pair) =>
            pair.length === 1
              ? line(pair[0])
              : `<div class="code-pair">${line(pair[0], 'left')}${line(pair[1], 'right')}</div>`,
          )
          .join('')
      : rows.map((row) => line(row)).join('')
    return `<div class="patch-title"><span title="${escape(fileName(file))}">${glyph('file')}<bdi>${escape(fileName(file))}</bdi></span>${file.added === null ? 'Binary' : totals([file])}${histIcon('trace', 'File history', 'history') + histIcon('diff-copy', 'Copy file patch', 'copy', !part ? 'data-block' : '')}</div>
      <div class="patch ${split ? 'side-by-side' : ''}" tabindex="0" aria-label="File changes">${content || '<p class="hint">This file has no displayed text patch.</p>'}${data.length > rows.length ? histButton('diff-more', 'Show more lines', 'down', 'quiet') : ''}</div>`
  }
  function divergence(d) {
    if (!d.relation) return ''
    const { behind, ahead, bases } = d.relation
    const label = (id, count) =>
      `<button data-h="jump" data-id="${id}" class="id-button" title="Go to ${id}">${id.slice(0, 8)}</button><span>${count.toLocaleString()} unique</span>`
    const common =
      bases.length === 0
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
    const base =
      !d.comparing && parents.length > 1
        ? `<select id="diffBase" aria-label="Compare against parent">${htmlOptions(
            parents.map((id, i) => [id, `Parent ${i + 1} · ${id.slice(0, 8)}`]),
            d.base,
          )}</select>`
        : `<code>${d.base ? d.base.slice(0, 8) : 'Empty tree'}</code>`
    return `<section class="diff-view">
      <div class="compare-bar">${base}${glyph('arrow')}<code>${d.target.slice(0, 8)}</code>
        ${d.comparing ? histIcon('swap', 'Reverse comparison', 'refresh-cw') + (s.focus ? histIcon('ownPatch', 'Show only the focused commit’s changes', 'commit') : '') : ''}<span class="grow"></span>
        <span>${d.files.length} file${d.files.length === 1 ? '' : 's'}</span>${totals(d.files)}
      </div>
      ${divergence(d)}
      <div class="diff-tools">
        <select id="diffFile" aria-label="Changed file" ${d.files.length ? '' : 'data-block'}>${htmlOptions(
          d.files.map((file, i) => [String(i), fileName(file)]),
          String(d.index),
        )}</select>
        <input type="search" id="diffFind" maxlength="4096" placeholder="Find in file" aria-label="Find in displayed patch" title="Enter for next match, Shift+Enter for previous" value="${escape(d.search)}">
        <div class="diff-matches" hidden><span role="status" id="diffMatches" hidden></span>${histIcon('diff-previous', 'Previous matching line (Shift+Enter)', 'up')}${histIcon('diff-next', 'Next matching line (Enter)', 'down')}</div>
        <select id="diffContext" aria-label="Lines of context">${htmlOptions(
          [0, 3, 10, 30].map((n) => [String(n), n + ' lines']),
          String(d.context),
        )}</select>
        <label><input type="checkbox" id="diffWhitespace" ${d.ignore ? 'checked' : ''}> Ignore spaces</label>
        ${histButton('diff-layout', d.split ? 'Unified' : 'Split view', 'diff', 'quiet')}
      </div>
      ${d.clipped ? '<p class="clip-note">Showing the first 2 MiB. Some files or lines may be incomplete.</p>' : ''}
      <div class="diff-body"><nav class="patch-files" aria-label="Changed files">${d.files.map((file, i) => `<button data-h="diff-file" data-index="${i}" aria-pressed="${i === d.index}" title="${escape(fileName(file))}">${glyph('file')}<bdi>${escape(fileName(file))}</bdi>${file.added === null ? 'Bin' : totals([file])}</button>`).join('')}</nav>
      <section id="patchView">${body(d)}</section></div>
    </section>`
  }
  function find(d) {
    const term = d.search.trim().toLowerCase()
    document.querySelectorAll('.patch .code-line').forEach((line) => {
      const hit =
        !!term &&
        line.querySelector('code')?.textContent.toLowerCase().includes(term)
      line.classList.toggle('hit', !!hit)
    })
    moveMatch(d, 0)
  }
  function moveMatch(d, step) {
    // A context line appears on both sides of a split patch. Count it once.
    const lines = document.querySelectorAll(
      '.patch .hit:not(.code-pair > .context + .context)',
    )
    const status = document.querySelector('#diffMatches')
    status.hidden = status.parentElement.hidden = !d.search.trim()
    for (const button of status.parentElement.querySelectorAll('button'))
      button.hidden = lines.length < 2
    document
      .querySelector('.patch .current-hit')
      ?.classList.remove('current-hit')
    if (!lines.length) {
      status.textContent = 'No matches'
      return
    }
    d.match = (d.match + step + lines.length) % lines.length
    const current = lines[d.match]
    current.classList.add('current-hit')
    status.textContent = `${d.match + 1} of ${lines.length}`
    current.scrollIntoView({ block: 'nearest' })
  }
  function choose(d, index) {
    if (!d?.files[index]) return
    d.index = index
    d.limit = 800
    d.match = 0
    document.querySelector('#diffFile').value = String(index)
    document
      .querySelectorAll('.patch-files button')
      .forEach((el, i) => el.setAttribute('aria-pressed', String(i === index)))
    document.querySelector('#patchView').innerHTML = body(d)
    find(d)
  }
  function command(s, action, button, refresh) {
    const d = s.comparison
    if (action === 'diff-layout') {
      model.diffSplit = d.split = !d.split
      api.inspectorLayout(model.inspectorWidth, model.diffSplit)
      refresh()
      document
        .querySelector('[data-h=diff-layout]')
        ?.focus({ preventScroll: true })
    } else if (action === 'diff-previous' || action === 'diff-next') {
      moveMatch(d, action === 'diff-next' ? 1 : -1)
    } else if (action === 'diff-file') choose(d, Number(button.dataset.index))
    else if (action === 'diff-more') {
      d.limit += 800
      const top = document.querySelector('.patch').scrollTop
      document.querySelector('#patchView').innerHTML = body(d)
      document.querySelector('.patch').scrollTop = top
      find(d)
    } else if (action === 'diff-copy')
      return run('Copying file patch…', async () => {
        await api.copy(d.parts[d.index])
        toast('File patch copied.')
      })
  }
  return {
    view,
    load,
    lines,
    pairs,
    sections,
    find,
    moveMatch,
    command,
    choose,
  }
})()
if (typeof module !== 'undefined') module.exports = diffViewer
