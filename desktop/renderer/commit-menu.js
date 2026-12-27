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
  const buttons = Array.from(menu.querySelectorAll('button'))
  menu.addEventListener('pointermove', (event) => {
    const button = event.target.closest('button')
    if (button && button !== document.activeElement)
      button.focus({ preventScroll: true })
  })
  menu.addEventListener('keydown', (event) => {
    event.stopPropagation()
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
    if (!model.busy && state.focus === focus) choose(button.dataset.rowAction)
  })
  viewport.parentElement.append(menu)
  menu.showModal()
  const rect = menu.getBoundingClientRect()
  menu.style.left =
    Math.max(6, Math.min(point.x, innerWidth - rect.width - 6)) + 'px'
  menu.style.top =
    Math.max(6, Math.min(point.y, innerHeight - rect.height - 6)) + 'px'
  buttons[0].focus()
}
