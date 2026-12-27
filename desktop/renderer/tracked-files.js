'use strict'

const trackedFiles = (() => {
  const pageSize = 25
  const scopes = [
    ['', 'All changes'],
    ['staged', 'Staged'],
    ['unstaged', 'Unstaged'],
    ['both', 'Staged and unstaged'],
    ['conflict', 'Conflicts'],
  ]
  function filter(rows, query, scope) {
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
    return rows.filter((row) => {
      if (
        scope &&
        scope !== row.scope &&
        !(row.scope === 'both' && (scope === 'staged' || scope === 'unstaged'))
      )
        return false
      if (!terms.length) return true
      const text = row.paths.toLowerCase()
      return terms.every((term) => text.includes(term))
    })
  }

  // Different paths can share the same clipped display text. Keep row
  // identities only until the next successful status read.
  function selection() {
    const selected = new Set()
    let anchor
    function set(row, checked) {
      if (checked) selected.add(row)
      else selected.delete(row)
    }
    return {
      has: (row) => selected.has(row),
      items: (rows) => rows.filter((row) => selected.has(row)),
      get size() {
        return selected.size
      },
      toggle(rows, index, checked, extend = false) {
        const start = extend && anchor ? rows.indexOf(anchor) : -1
        if (start < 0) {
          anchor = rows[index]
          set(anchor, checked)
        } else {
          for (let i = Math.min(start, index); i <= Math.max(start, index); i++)
            set(rows[i], checked)
        }
      },
      all(rows, checked) {
        for (const row of rows) set(row, checked)
        anchor = undefined
      },
      resetAnchor() {
        anchor = undefined
      },
      clear() {
        selected.clear()
        anchor = undefined
      },
    }
  }
  function copyText(rows) {
    const text = rows
      .map(({ label, paths }) => label + ' · ' + paths)
      .join('\n')
    if (text.length > 2 * 1024 * 1024)
      throw new Error(
        'Too much text to copy. Select fewer paths and try again.',
      )
    return text
  }

  async function show() {
    if (!model.repo || model.busy) return
    const dialog = document.querySelector('#trackedFiles')
    dialog.innerHTML = `<div class="modal-head">
      <h2 id="trackedHeading">Tracked changes</h2>
      <button type="button" class="icon-button" id="trackedClose" aria-label="Close tracked changes">${icon('x')}</button></div>
      <p>All tracked changes block a rewrite. Select paths to copy their status. Untracked files are ignored.</p>
      <div class="tracked-tools">
        <label class="list-filter">${glyph('search')}<input type="search" id="trackedQuery" placeholder="Filter paths" aria-label="Filter tracked paths" maxlength="256" autocomplete="off" spellcheck="false" autofocus></label>
        <select id="trackedScope" aria-label="Filter by change status">${scopes.map(([scope, name]) => `<option value="${scope}">${name}</option>`).join('')}</select>
        <button type="button" class="button mini" id="trackedRefresh">${icon('refresh-cw')}Refresh</button>
      </div>
      <p class="modal-error" role="alert" id="trackedError"></p>
      <div id="trackedSelection" class="tracked-tools" hidden>
        <label class="current-backups"><input type="checkbox" id="trackedAll">Select matches</label>
        <span class="grow" role="status" id="trackedPicked"></span>
        <button type="button" class="button mini quiet" id="trackedClear">Clear selection</button>
        <button type="button" class="button mini" id="trackedCopySelected" title="Copy selected changes across all filters and pages">${icon('copy')}Copy selected</button>
      </div>
      <div id="trackedRows" tabindex="0" role="region" aria-label="Tracked paths"></div>
      <div class="tracked-tools">
        <span role="status" class="grow" id="trackedCount"></span>
        <button type="button" class="icon-button" id="trackedPrevious" aria-label="Previous page">${glyph('previous')}</button>
        <button type="button" class="icon-button" id="trackedNext" aria-label="Next page">${glyph('arrow')}</button>
        <button type="button" class="button mini" id="trackedCopy" title="Includes status and displayed paths on this page">${icon('copy')}Copy page</button>
        <button type="button" class="button mini" id="trackedCheck">Check repository</button>
      </div>`
    const query = dialog.querySelector('#trackedQuery')
    const scope = dialog.querySelector('#trackedScope')
    const list = dialog.querySelector('#trackedRows')
    const count = dialog.querySelector('#trackedCount')
    const error = dialog.querySelector('#trackedError')
    const prev = dialog.querySelector('#trackedPrevious')
    const next = dialog.querySelector('#trackedNext')
    const copy = dialog.querySelector('#trackedCopy')
    const tools = dialog.querySelector('#trackedSelection')
    const all = dialog.querySelector('#trackedAll')
    const summary = dialog.querySelector('#trackedPicked')
    const clear = dialog.querySelector('#trackedClear')
    const copySelected = dialog.querySelector('#trackedCopySelected')
    const picked = selection()
    const refresh = dialog.querySelector('#trackedRefresh')
    const check = dialog.querySelector('#trackedCheck')
    const close = dialog.querySelector('#trackedClose')
    let reading = false
    let snapshot,
      matches = [],
      page = [],
      copyRequest = 0,
      start = 0

    function showCount(text) {
      count.textContent = snapshot?.more ? text + ' · First 1,000 only' : text
    }
    function selectionChanged() {
      // A delayed clipboard reply belongs to the selection that started it.
      copyRequest++
      showCount(
        page.length
          ? `${start + 1}–${start + page.length} of ${matches.length}`
          : '0 matches',
      )
      const visible = picked.items(matches).length
      const outside = picked.size - visible
      tools.hidden = !snapshot?.rows.length
      all.disabled = !matches.length
      all.checked = !!matches.length && visible === matches.length
      all.indeterminate = visible > 0 && !all.checked
      clear.disabled = copySelected.disabled = !picked.size
      summary.textContent = picked.size
        ? picked.size +
          ' selected' +
          (outside ? ' · ' + outside + ' outside filter' : '')
        : 'Shift-click to select a range'
      for (const box of list.querySelectorAll('input'))
        box.checked = picked.has(page[Number(box.dataset.row)])
    }

    function render(offset = 0) {
      const rows = snapshot?.rows || []
      matches = filter(rows, query.value, scope.value)
      start = Math.max(
        0,
        Math.min(
          offset,
          Math.floor((matches.length - 1) / pageSize) * pageSize,
        ),
      )
      page = matches.slice(start, start + pageSize)
      list.innerHTML = page
        .map(
          ({ label, paths, scope }, i) => `<label class="tracked-row ${scope}">
        <input type="checkbox" data-row="${i}"><span>${escape(label)}</span><bdi class="mono">${escape(paths)}</bdi></label>`,
        )
        .join('')
      if (!page.length)
        list.textContent = !snapshot
          ? 'No result available.'
          : snapshot.bare
            ? 'This bare repository has no worktree to inspect.'
            : !rows.length
              ? 'No tracked changes found.'
              : 'No matches. Clear the path or change the status filter.'
      list.scrollTop = 0
      prev.disabled = start === 0
      next.disabled = start + pageSize >= matches.length
      copy.disabled = !page.length
      selectionChanged()
    }
    async function read() {
      if (reading) return
      // A status read must leave the underlying check result and focus intact.
      reading = true
      for (const button of [
        close,
        check,
        refresh,
        prev,
        next,
        copy,
        clear,
        copySelected,
        all,
        ...list.querySelectorAll('input'),
      ])
        button.disabled = true
      list.setAttribute('aria-busy', 'true')
      error.textContent = ''
      count.textContent = 'Reading tracked changes…'
      try {
        snapshot = await api.trackedFiles()
        picked.clear()
      } catch (cause) {
        error.textContent =
          cause.message + (snapshot ? ' Showing the previous result.' : '')
      }
      reading = false
      if (!dialog.open) return
      list.setAttribute('aria-busy', 'false')
      close.disabled = check.disabled = refresh.disabled = false
      for (const [index, [value, name]] of scopes.entries()) {
        const total = filter(snapshot?.rows || [], '', value).length
        scope.options[index].textContent = name + ' (' + total + ')'
      }
      render(start)
      if (
        !dialog.contains(document.activeElement) ||
        document.activeElement === cancelRead
      )
        query.focus()
    }
    query.oninput = scope.onchange = () => {
      picked.resetAnchor()
      start = 0
      if (!reading) render()
    }
    prev.onclick = () => render(start - pageSize)
    next.onclick = () => render(start + pageSize)
    refresh.onclick = read
    list.onclick = (event) => {
      const box = event.target
      if (reading || !box.matches('input[data-row]')) return
      picked.toggle(
        matches,
        start + Number(box.dataset.row),
        box.checked,
        event.shiftKey,
      )
      selectionChanged()
    }
    all.onchange = () => {
      picked.all(matches, all.checked)
      selectionChanged()
    }
    clear.onclick = () => {
      picked.clear()
      selectionChanged()
      query.focus()
    }
    async function copyRows(rows, message) {
      const request = ++copyRequest
      try {
        await api.copy(copyText(rows))
      } catch (cause) {
        message = cause.message
      }
      if (request === copyRequest && !reading) showCount(message)
    }
    copy.onclick = () => copyRows(page, 'Page copied.')
    copySelected.onclick = () =>
      copyRows(picked.items(snapshot.rows), 'Selection copied.')
    check.onclick = () => {
      dialog.close()
      actions.checkRepository()
    }
    close.onclick = () => dialog.close()
    dialog.oncancel = (event) => {
      if (reading) event.preventDefault()
    }
    dialog.onkeydown = (event) => {
      if (event.isComposing || reading) return
      if (shortcutCombination(event) === 'F') {
        event.preventDefault()
        query.focus()
        query.select()
      } else if (event.key === 'Escape' && query.value) {
        event.preventDefault()
        query.value = ''
        picked.resetAnchor()
        render()
        query.focus()
      } else if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        const target = event.target
        const dir =
          event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
        if (!dir || !(target === query || target.matches('input[data-row]')))
          return
        event.preventDefault()
        const index =
          target === query ? start : start + Number(target.dataset.row) + dir
        if (index < 0 || (target === query && dir < 0)) return query.focus()
        if (index >= matches.length) return
        if (index < start || index >= start + pageSize)
          render(Math.floor(index / pageSize) * pageSize)
        list.querySelector(`[data-row="${index - start}"]`).focus()
      }
    }
    dialog.onclose = () => {
      if (dialog.open) return
      dialog.replaceChildren()
      dialog.onclose = dialog.onkeydown = dialog.oncancel = null
    }
    showWorkspaceDialog(dialog)
    await read()
  }
  return { show, filter, selection, copyText }
})()
if (typeof module !== 'undefined') module.exports = trackedFiles
