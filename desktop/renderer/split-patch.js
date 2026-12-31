'use strict'

// The split editor already read the exact, zero-context changes. Only the
// draft supplies a move action. A reviewed split can be inspected read-only.
function showSplitFile({ files, position, inFirst, summary, move, close }) {
  const dialog = document.createElement('dialog')
  dialog.id = 'splitPatch'
  dialog.setAttribute('aria-labelledby', 'splitPatchTitle')
  dialog.setAttribute('closedby', 'any')
  const several = files.length > 1
  const choice = (first) => {
    const digit = first ? '1' : '2'
    return `<button type="button" class="button mini" value="${digit}" aria-keyshortcuts="${digit}">${icon('check')}${first ? 'First' : 'Second'} commit <kbd>${digit}</kbd></button>`
  }
  dialog.innerHTML = `<div class="modal-head">
      <h2 id="splitPatchTitle">${move ? 'Split by file' : 'Review split'}</h2>
      <div class="split-find">
        <input type="search" id="splitPatchFind" maxlength="4096" placeholder="Find in file" aria-label="Find in this file’s changes" title="Enter or F3 to find the next matching line. Hold Shift to go back.">
        <button type="button" class="icon-button" id="splitFindPrevious" title="Previous matching line (Shift+Enter)" aria-label="Previous matching line">${glyph('up')}</button>
        <button type="button" class="icon-button" id="splitFindNext" title="Next matching line (Enter)" aria-label="Next matching line">${glyph('down')}</button>
        <span id="splitMatches" role="status"></span>
      </div>
      ${several ? '<button type="button" class="icon-button" id="splitPrevious" title="Previous file (K)" aria-label="Previous file" aria-keyshortcuts="K">' + glyph('previous') + '</button>' : ''}
      <span id="splitPosition"></span>
      ${several ? '<button type="button" class="icon-button" id="splitNext" title="Next file (J)" aria-label="Next file" aria-keyshortcuts="J">' + glyph('arrow') + '</button>' : ''}
      <button type="button" class="icon-button" id="splitClose" aria-label="Close file preview" title="Close file preview (Esc)">${icon('x')}</button>
    </div>
    <div class="patch-title" role="status">${glyph('file')}<bdi></bdi><span class="adds"></span><span class="dels"></span></div>
    <div class="patch" tabindex="0" role="region" aria-label="File changes" autofocus></div>
    <div class="split-paging" hidden>
      <button type="button" class="button mini quiet" id="splitEarlier">${glyph('up')}Earlier lines</button>
      <span role="status"></span>
      <button type="button" class="button mini quiet" id="splitMore">More lines${glyph('down')}</button>
    </div>
    <div class="modal-error" role="alert"></div>
    <footer>${
      move
        ? `<div class="split-count" role="status"></div><span>Place file in</span><div role="group" aria-label="Commit for this file">${choice(true)}${choice(false)}</div>`
        : `${icon('lock-keyhole')}<span>${inFirst(files[position]) ? 'First commit' : 'Second commit'} · Read-only preview</span>`
    }
    </footer>`
  const find = (selector) => dialog.querySelector(selector)
  const patch = find('.patch')
  const pager = find('.split-paging')
  const earlier = find('#splitEarlier')
  const more = find('#splitMore')
  const error = find('.modal-error')
  const search = find('#splitPatchFind')
  const status = find('#splitMatches')
  const previous = find('#splitFindPrevious')
  const next = find('#splitFindNext')
  const choices = dialog.querySelectorAll('footer button')
  const limit = diffViewer.batchSize
  const positions = new Map()
  let start, pages
  let hits, match
  function drawLines(offset, searching = false) {
    start = offset
    const page = diffViewer.patchRows(files[position].patch, {
      start,
      limit,
      pages,
    })
    patch.innerHTML =
      page.content ||
      '<p class="hint">This file has no displayed text patch.</p>'
    patch.scrollTop = 0
    patch.scrollLeft = 0
    pager.hidden = !start && !page.more
    earlier.disabled = !start
    more.disabled = !page.more
    pager.querySelector('span').textContent =
      `Patch rows ${start + 1}–${start + page.rows.length}`
    if (hits?.count) {
      diffViewer.markLines(patch, search.value.trim().toLowerCase())
      status.textContent = `${hits.count} matching line${hits.count === 1 ? '' : 's'}`
      if (!searching) match = undefined
    }
    if (dialog.open && !searching) patch.focus({ preventScroll: true })
  }
  // Only index the entire file on an explicit search. Keep the per-page
  // counts, so even a common term needs at most one page of highlighted rows.
  function seek(step) {
    const term = search.value.trim().toLowerCase()
    if (!term) return search.focus()
    if (!hits) {
      hits = diffViewer.searchFiles([files[position].patch], term).get(0) ?? {
        count: 0,
      }
      if (hits.count) {
        pages = hits.pages
        match = step > 0 ? -1 : 0
        diffViewer.markLines(patch, term)
      }
    }
    if (!hits.count) {
      status.textContent = 'No matches'
      return
    }
    const page = start / limit
    match ??=
      step > 0
        ? pages[page].before - 1
        : (pages[page + 1]?.before ?? hits.count)
    match = (match + step + hits.count) % hits.count
    const target = pages.findLastIndex((p) => p.before <= match)
    if (target !== page) drawLines(target * limit, true)
    const line = patch.querySelectorAll('.hit')[match - pages[target].before]
    status.textContent = `${match + 1} of ${hits.count}`
    diffViewer.showMatch(patch, line, term)
  }
  function resetSearch() {
    if (hits?.count) {
      diffViewer.showMatch(patch, null)
      diffViewer.markLines(patch, '')
    }
    hits = undefined
    const empty = !search.value.trim()
    status.textContent = empty ? '' : 'Enter to find'
    previous.disabled = next.disabled = empty
  }
  function destination() {
    if (!move) return
    const first = inFirst(files[position])
    for (const choice of choices)
      choice.setAttribute(
        'aria-pressed',
        String(first === (choice.value === '1')),
      )
    find('.split-count').innerHTML =
      `<span class="sr-only">In the ${first ? 'first' : 'second'} commit.</span>${counts}`
  }
  function select(step) {
    if (step) positions.set(position, { start, pages, top: patch.scrollTop })
    position = (position + step + files.length) % files.length
    const file = files[position]
    find('#splitPosition').textContent =
      `File ${position + 1} of ${files.length}`
    find('.patch-title bdi').textContent = file.from
      ? file.from + ' → ' + file.path
      : file.path
    find('.adds').textContent =
      file.added === null ? 'Binary' : '+' + file.added
    find('.dels').textContent = file.deleted === null ? '' : '−' + file.deleted
    error.textContent = ''
    search.value = ''
    resetSearch()
    const saved = positions.get(position)
    pages = saved?.pages ?? []
    drawLines(saved?.start ?? 0)
    if (saved) patch.scrollTop = saved.top
    destination()
  }
  function place(first) {
    if (inFirst(files[position]) === first) {
      error.textContent = ''
      return
    }
    error.textContent = move(files[position], first)
    if (!error.textContent) counts = summary()
    destination()
  }
  for (const choice of choices)
    choice.onclick = () => place(choice.value === '1')
  if (several) {
    find('#splitPrevious').onclick = () => select(-1)
    find('#splitNext').onclick = () => select(1)
  }
  earlier.onclick = () => drawLines(start - limit)
  more.onclick = () => drawLines(start + limit)
  search.oninput = resetSearch
  previous.onclick = () => seek(-1)
  next.onclick = () => seek(1)
  // Restore the filtered list before a rapid reopen. Native close events
  // run later, after focus has already returned to the editor.
  function dismiss(event) {
    event.preventDefault()
    dialog.close()
    dialog.remove()
    close(position)
  }
  find('#splitClose').onclick = dialog.oncancel = dismiss
  dialog.onkeydown = (event) => {
    if (event.altKey || event.isComposing) return
    if (event.ctrlKey || event.metaKey) {
      if (shortcutCombination(event) !== 'F') return
      search.focus()
      search.select()
    } else if (
      event.key === 'F3' ||
      (event.target === search && event.key === 'Enter')
    ) {
      seek(event.shiftKey ? -1 : 1)
    } else if (
      event.target === search &&
      event.key === 'Escape' &&
      search.value
    ) {
      search.value = ''
      resetSearch()
      patch.focus()
    } else if (event.shiftKey || event.target === search) return
    else if (several && (event.key === 'j' || event.key === 'k'))
      select(event.key === 'j' ? 1 : -1)
    else if (move && (event.key === '1' || event.key === '2')) {
      if (!event.repeat) place(event.key === '1')
    } else return
    event.preventDefault()
  }
  let counts = move && summary()
  select(0)
  document.querySelector('#inspector').append(dialog)
  dialog.showModal()
}
