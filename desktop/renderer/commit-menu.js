'use strict'

// The menu only dispatches existing, scoped actions for the focused row.
// A single-commit edit and a selection edit have distinct, explicit labels.
function showCommitMenu(viewport, state, point, range, choose) {
  const { focus, selected, pin, data } = state
  const row = state.byId.get(focus)
  if (
    !row ||
    state.editor ||
    viewport.parentElement.querySelector('.commit-menu')
  )
    return
  const picked = selected.has(focus)
  const group = picked && selected.size > 1
  const editable = data.head && data.branch && !data.shallow
  const pinned = pin?.id === focus
  const items = [
    [
      'toggle',
      picked ? 'Deselect commit' : 'Select commit',
      picked ? 'check' : 'plus',
      'Space',
    ],
    range && ['range', 'Select through here', 'list-checks'],
    editable && ['editOne', 'Edit this commit…', 'edit'],
    editable &&
      group && [
        'edit',
        'Edit ' + selected.size.toLocaleString() + ' selected…',
        'list-checks',
      ],
    editable &&
      !row.signature && [
        'sign',
        model.repo.profile ? 'Sign this commit…' : 'Set up signing…',
        'fingerprint',
      ],
    !!row.signature &&
      !!model.repo.profile && ['verify', 'Verify signature', 'shield-check'],
    null,
    ['files', 'Show changes', 'diff', 'D'],
    data.head &&
      data.head !== focus && [
        'compareHead',
        'Compare with HEAD',
        'diff',
        'Shift+D',
      ],
    data.head &&
      data.head !== focus && ['head', 'Go to HEAD', 'git-branch', 'H'],
    !!state.selectionView && ['showContext', 'Reveal in graph', 'git-branch'],
    !state.selectionView &&
      state.query && ['revealResult', 'Show in history', 'git-branch'],
    !state.selectionView &&
      !state.query &&
      !!state.matches &&
      state.matches.length < data.rows.length &&
      (state.neighbors
        ? ['matchOnly', 'Matches only', 'filter']
        : ['showNeighbors', 'Show context', 'git-branch']),
    !state.selectionView &&
      selected.size > 0 && [
        'selection',
        'Show selected commits',
        'list-checks',
        'S',
      ],
    row.tree && ['tree', 'Browse files', 'folder-open'],
    ['pin', pinned ? 'Unpin commit' : 'Pin for comparison', 'pin', 'P'],
    !!pin &&
      !pinned && [
        'comparePin',
        'Compare from ' + pin.id.slice(0, 8),
        'diff',
        'C',
      ],
    picked && selected.size === 2 && ['compare', 'Compare selected', 'diff'],
    null,
    ['branch', 'Create branch here…', 'git-branch'],
    ['copyId', 'Copy commit ID', 'copy'],
    ['copySummary', 'Copy ID and subject', 'copy'],
    ['copyMessage', 'Copy message', 'copy'],
  ]
  const menu = document.createElement('dialog')
  menu.className = 'commit-menu'
  menu.setAttribute('closedby', 'any')
  menu.setAttribute('aria-label', 'Commit actions')
  menu.innerHTML = `<div role="menu" aria-label="Commit ${focus.slice(0, 12)}">
    <div class="menu-title" aria-hidden="true">${glyph(row.parents.length > 1 ? 'merge' : 'commit')}${focus.slice(0, 12)}</div>
    ${items
      .map((item) => {
        if (item === null) return '<hr role="separator">'
        if (!item) return ''
        const [action, label, graphic, key] = item
        return `<button type="button" role="menuitem" tabindex="-1" data-row-action="${action}">${glyph(graphic)}${escape(label)}${key ? '<kbd>' + key + '</kbd>' : ''}</button>`
      })
      .join('')}</div>`
  openGraphMenu(viewport.parentElement, menu, point, (action) => {
    if (state.focus === focus) choose(action)
  })
}

// A merge has ordered parents. A fork can have many loaded children. Only
// draw one page of the choices, without reading each commit's full message.
function showRelativeMenu(state, relation, ids, choose) {
  const focus = state.focus
  const label = relation === 'parents' ? 'Parents' : 'Loaded children'
  const menu = document.createElement('dialog')
  menu.className = 'commit-menu relative-menu'
  menu.setAttribute('closedby', 'any')
  menu.setAttribute('aria-label', label + ' of ' + focus.slice(0, 12))
  const size = 10
  const pageLink = (start, title) =>
    `<button type="button" role="menuitem" tabindex="-1" data-start="${start}">${title}</button>`
  function draw(start) {
    const slice = ids.slice(start, start + size)
    menu.innerHTML = `<div role="menu" aria-label="${label}">
      <div class="menu-title">${label} of ${focus.slice(0, 8)} · ${start + 1}–${start + slice.length} of ${ids.length}</div>
      ${slice
        .map((id, i) => {
          const row = state.byId.get(id)
          const subject = row
            ? commitGraph.subject(row.message)
            : 'Open history from this commit'
          return `<button type="button" role="menuitem" tabindex="-1" data-row-action="${id}" title="${escape(subject)} · ${id}"><span>${start + i + 1}</span><code>${id.slice(0, 8)}</code><bdi>${escape(subject)}</bdi></button>`
        })
        .join('')}
      ${start ? pageLink(start - size, 'Previous page') : ''}
      ${start + size < ids.length ? pageLink(start + size, 'Next page') : ''}
    </div>`
    if (menu.open) menu.querySelector('button').focus()
  }
  draw(0)
  menu.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-start]')
    if (button) draw(Number(button.dataset.start))
  })
  // The graph can be hidden while the expanded inspector opens this menu.
  openGraphMenu(document.getElementById('historySplit'), menu, null, (id) => {
    if (state.focus === focus) choose(id)
  })
}

function openGraphMenu(host, menu, point, choose) {
  menu.addEventListener('pointermove', (event) => {
    const button = event.target.closest('button')
    if (button && button !== document.activeElement)
      button.focus({ preventScroll: true })
  })
  menu.addEventListener('keydown', (event) => {
    event.stopPropagation()
    const buttons = Array.from(menu.querySelectorAll('button'))
    const index = buttons.indexOf(document.activeElement)
    const next = {
      ArrowDown: (index + 1) % buttons.length,
      ArrowUp: (index + buttons.length - 1) % buttons.length,
      Home: 0,
      End: buttons.length - 1,
    }
    if (Object.hasOwn(next, event.key)) {
      event.preventDefault()
      buttons[next[event.key]].focus()
    } else if (event.key === 'Tab' || event.key === 'Escape') {
      event.preventDefault()
      menu.close()
    }
  })
  menu.addEventListener('close', () => menu.remove(), { once: true })
  menu.addEventListener('click', (event) => {
    event.stopPropagation()
    const button = event.target.closest('button[data-row-action]')
    if (!button || !menu.open) return
    menu.close()
    if (!model.busy) choose(button.dataset.rowAction)
  })
  host.append(menu)
  menu.showModal()
  if (point) {
    const rect = menu.getBoundingClientRect()
    menu.style.left =
      Math.max(6, Math.min(point.x, innerWidth - rect.width - 6)) + 'px'
    menu.style.top =
      Math.max(6, Math.min(point.y, innerHeight - rect.height - 6)) + 'px'
  }
  menu.querySelector('button').focus()
}

// Resolve text locally and preview the graph's own subjects. Pasted labels
// have no authority to choose commits or change an existing selection.
function showSelectionPaste(state, accept) {
  const dialog = document.createElement('dialog')
  dialog.id = 'pasteSelection'
  dialog.setAttribute('aria-labelledby', 'pasteTitle')
  dialog.innerHTML = `<h2 id="pasteTitle">Paste commit IDs</h2>
    <p id="pasteHint">Use one ID per line, with at least 7 hex digits. Copied summaries work too. IDs must be unique among the ${state.byId.size.toLocaleString()} loaded commits, including hidden rows.</p>
    <textarea id="pasteIds" aria-label="Commit IDs" aria-describedby="pasteHint pasteStatus" rows="5" placeholder="One ID or summary per line" spellcheck="false" autocomplete="off" autofocus></textarea>
    <p id="pasteStatus" role="status"></p>
    <ul aria-label="New selections"></ul>
    <div class="actions"><button type="button" class="button">Cancel</button>
      <button type="button" class="button primary" disabled>Add to selection</button></div>`
  const input = dialog.querySelector('textarea')
  const status = dialog.querySelector('#pasteStatus')
  const preview = dialog.querySelector('ul')
  const add = dialog.querySelector('.primary')
  const parse = commitGraph.selectionParser(state.byId)
  let additions
  input.addEventListener('input', () => {
    additions = null
    add.disabled = true
    preview.replaceChildren()
    let ids
    try {
      ids = parse(input.value)
    } catch (error) {
      input.setAttribute('aria-invalid', 'true')
      status.textContent = error.message
      return
    }
    input.removeAttribute('aria-invalid')
    additions = ids.difference(state.selected)
    const listed = [...additions]
    const hidden = listed.filter((id) => !state.entries.has(id)).length
    const existing = ids.size - additions.size
    status.textContent = !ids.size
      ? ''
      : [
          additions.size.toLocaleString() + ' new',
          hidden && hidden.toLocaleString() + ' hidden by filters',
          existing && existing.toLocaleString() + ' already selected',
        ]
          .filter(Boolean)
          .join(' · ')
    add.disabled = !additions.size
    const first = listed.slice(0, 4)
    preview.innerHTML =
      first
        .map((id) => {
          const subject = state.byId.get(id).message || '(no subject)'
          return `<li><code>${id.slice(0, 12)}</code><bdi>${escape(subject.slice(0, 200))}</bdi></li>`
        })
        .join('') +
      (additions.size > first.length
        ? '<li>And ' +
          (additions.size - first.length).toLocaleString() +
          ' more</li>'
        : '')
  })
  dialog.querySelector('button').addEventListener('click', () => dialog.close())
  add.addEventListener('click', () => {
    if (!dialog.open || model.busy || !additions?.size) return
    dialog.close()
    accept(additions)
  })
  dialog.addEventListener('close', () => dialog.remove(), { once: true })
  document.getElementById('historySplit').append(dialog)
  dialog.showModal()
}
