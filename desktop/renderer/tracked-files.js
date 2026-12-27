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

  async function show() {
    if (!model.repo || model.busy) return
    const dialog = document.querySelector('#trackedFiles')
    dialog.innerHTML = `<div class="modal-head">
      <h2 id="trackedHeading">Tracked changes</h2>
      <button type="button" class="icon-button" id="trackedClose" aria-label="Close tracked changes">${icon('x')}</button></div>
      <p>Review changes to tracked files before rewriting. Untracked files are ignored. This view leaves Git unchanged.</p>
      <div class="tracked-tools">
        <label class="list-filter">${glyph('search')}<input type="search" id="trackedQuery" placeholder="Filter paths" aria-label="Filter tracked paths" maxlength="256" autocomplete="off" spellcheck="false" autofocus></label>
        <select id="trackedScope" aria-label="Filter by change status">${scopes.map(([scope, name]) => `<option value="${scope}">${name}</option>`).join('')}</select>
        <button type="button" class="button mini" id="trackedRefresh">${icon('refresh-cw')}Refresh</button>
      </div>
      <p class="modal-error" role="alert" id="trackedError"></p>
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
    const refresh = dialog.querySelector('#trackedRefresh')
    const check = dialog.querySelector('#trackedCheck')
    const close = dialog.querySelector('#trackedClose')
    let reading = false
    let snapshot,
      page = [],
      start = 0

    function render(offset = 0) {
      const rows = snapshot?.rows || []
      const matches = filter(rows, query.value, scope.value)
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
          ({ label, paths, scope }) => `<div class="tracked-row ${scope}">
        <span>${escape(label)}</span><bdi class="mono">${escape(paths)}</bdi></div>`,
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
      const range = page.length
        ? `${start + 1}–${start + page.length} of ${matches.length}`
        : '0 matches'
      count.textContent = snapshot?.more ? range + ' · First 1,000 only' : range
      prev.disabled = start === 0
      next.disabled = start + pageSize >= matches.length
      copy.disabled = !page.length
    }
    async function read() {
      if (reading) return
      // A status read must leave the underlying check result and focus intact.
      reading = true
      for (const button of [close, check, refresh, prev, next, copy])
        button.disabled = true
      list.setAttribute('aria-busy', 'true')
      error.textContent = ''
      count.textContent = 'Reading tracked changes…'
      try {
        snapshot = await api.trackedFiles()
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
      start = 0
      if (!reading) render()
    }
    prev.onclick = () => render(start - pageSize)
    next.onclick = () => render(start + pageSize)
    refresh.onclick = read
    copy.onclick = async () => {
      const selected = page
      try {
        await api.copy(
          page.map(({ label, paths }) => label + ' · ' + paths).join('\n'),
        )
        if (selected === page) count.textContent = 'Page copied.'
      } catch (cause) {
        if (selected === page) count.textContent = cause.message
      }
    }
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
        render()
        query.focus()
      }
    }
    dialog.onclose = () => {
      if (dialog.open) return
      dialog.replaceChildren()
      dialog.onclose = dialog.onkeydown = dialog.oncancel = null
    }
    dialog.showModal()
    await read()
  }
  return { show, filter }
})()
if (typeof module !== 'undefined') module.exports = trackedFiles
