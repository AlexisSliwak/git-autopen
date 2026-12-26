'use strict'

// The finder keeps its own state so exploring old snapshots and reflog entries
// never changes the graph, the checked-out branch, or a draft in the editor.
const historyFinder = (() => {
  const dialog = document.getElementById('finder')
  let context = null,
    mode,
    stack = [],
    events,
    items = [],
    hits = [],
    file,
    term = '',
    index = 0,
    limit = 120,
    busy = false
  const short = (id) => id.slice(0, 8)
  const tabs = [
    ['jump', 'Go to', 'search'],
    ['refs', 'Refs', 'git-branch'],
    ['events', 'Reflog', 'history'],
    ['stashes', 'Stashes', 'archive'],
    ['tree', 'Files', 'folder-open'],
  ]
  const active = () => dialog.open && context
  const current = () => stack.at(-1)
  const targetPath = (item) =>
    [...stack.slice(1), item].map((entry) => entry.name).join('/')
  const canTrace = (item) =>
    !stack.some((e) => e.lossy) &&
    !item.lossy &&
    !/[\r\n�]/.test(targetPath(item)) &&
    item.kind !== 'commit'
  function go(action, item) {
    const call = context[action]
    dialog.close()
    call(item)
  }
  function open(tab, state) {
    if (dialog.open) return
    context = state
    busy = false
    events = {}
    stack = []
    dialog.showModal()
    switchMode(tab)
  }
  function shell() {
    dialog.classList.toggle('file-preview', !!file)
    const labels = {
      jump: context.data
        ? 'Search commits, refs, recent folders and settings…'
        : 'Search recent folders, pages and settings…',
      refs: 'Filter branches, tags, remotes and backups…',
      events: 'Search recent HEAD movements…',
      stashes: 'Search saved stashes…',
      tree: 'Find an item in this directory…',
    }
    const crumbs = stack
      .map(
        (entry, i) =>
          `<button data-level="${i}" title="${escape(entry.name)}"><bdi>${escape(entry.name)}</bdi></button>`,
      )
      .join('<span>/</span>')
    const modes = context.data ? tabs : tabs.slice(0, 1)
    dialog.innerHTML = `<div class="finder-head">${modes.map(([id, label, graphic]) => `<button data-mode="${id}" aria-pressed="${mode === id}" ${id === 'tree' && !context.row?.tree ? 'disabled' : ''}>${glyph(graphic)}${label}</button>`).join('')}
      <div class="grow"></div><button class="icon-button" id="finderClose" title="Close" aria-label="Close">${icon('x')}</button></div>
      ${mode === 'tree' ? `<div class="path-crumbs">${glyph('commit')}${crumbs}${file ? `<span>/</span><bdi>${escape(file.name)}</bdi>` : ''}</div>` : ''}
      ${file ? '' : `<label class="finder-search">${glyph('search')}<input type="search" spellcheck="false" id="jumpQuery" aria-label="${labels[mode]}" placeholder="${labels[mode]}" value="${escape(term)}" autocomplete="off" maxlength="4096" aria-controls="jumpResults"></label>`}
      <div id="finderError" role="alert"></div>
      <div id="jumpResults"></div>
      <div class="finder-footer"></div>`
    if (!file) dialog.querySelector('input').focus()
  }
  async function task(work) {
    if (!active() || busy) return
    const original = context
    busy = true
    dialog.setAttribute('aria-busy', 'true')
    const error = dialog.querySelector('#finderError')
    error.textContent = ''
    try {
      await work(() => active() && original === context)
    } catch (e) {
      if (active() && context === original) {
        dialog.querySelector('#finderError').textContent = e.message
        dialog.querySelector('input')?.focus()
      }
    } finally {
      if (context === original) {
        busy = false
        dialog.setAttribute('aria-busy', 'false')
      }
    }
  }
  function refs() {
    return context.data.refs.map((ref) => ({
      id: ref.id,
      label: context.refName(ref),
      hint: ref.name,
      kind: ref.kind,
      graphic:
        ref.kind === 'backup'
          ? 'archive'
          : ['tag', 'annotated'].includes(ref.kind)
            ? 'tag'
            : 'git-branch',
    }))
  }
  function reset() {
    term = ''
    index = 0
    limit = 120
    file = null
  }
  function switchMode(next) {
    if (busy) return
    mode = next
    reset()
    items = []
    shell()
    const { row, data } = context
    if (mode === 'jump') {
      const local = [
        ...(data ? refs() : []),
        ...(data?.rows || []).map((commit) => ({
          id: commit.id,
          label: commit.message.split('\n')[0] || '(no subject)',
          kind: 'commit',
          hint: commit.author,
          graphic: commit.parents.length > 1 ? 'merge' : 'commit',
        })),
      ]
      items =
        model.page === 'history'
          ? [...local, ...destinations()]
          : [...destinations(), ...local]
    } else if (mode === 'refs') items = refs()
    else if (mode === 'tree') {
      if (!stack.length) return directory({ id: row.tree, name: short(row.id) })
      return showFolder()
    } else if (mode === 'events' || mode === 'stashes') {
      return task(async (live) => {
        if (!events[mode]) {
          dialog.querySelector('#jumpResults').innerHTML =
            '<div class="finder-empty">Reading local history…</div>'
          const stash = mode === 'stashes'
          const result = await (stash ? api.stashes() : api.reflog())
          if (!live()) return
          events[mode] = result.map((entry, i) => ({
            id: entry.id,
            label: entry.label || (stash ? 'Saved work' : 'Moved HEAD'),
            hint: context.date(entry.date),
            kind: (stash ? 'stash' : 'HEAD') + '@' + '{' + i + '}',
            graphic: stash ? 'archive' : 'history',
          }))
        }
        items = events[mode]
        draw()
      })
    }
    draw()
  }
  function directory(entry) {
    return task(async (live) => {
      const result = await api.tree(entry.id)
      if (!live()) return
      stack.push({ ...entry, ...result })
      showFolder()
    })
  }
  function showFolder() {
    reset()
    items = current()
      .entries.map((item) => ({
        ...item,
        label: item.name,
        graphic:
          item.kind === 'tree'
            ? 'folder-open'
            : item.kind === 'commit'
              ? 'git-branch'
              : 'file',
        hint:
          item.kind === 'tree'
            ? 'Directory'
            : item.kind === 'commit'
              ? 'Submodule'
              : item.mode === '120000'
                ? 'Symbolic link'
                : item.mode === '100755'
                  ? 'Executable'
                  : 'File',
      }))
      .sort((a, b) => Number(b.kind === 'tree') - Number(a.kind === 'tree'))
    shell()
    draw()
  }
  function preview(entry) {
    return task(async (live) => {
      const content = entry.kind === 'commit' ? null : await api.blob(entry.id)
      if (!live()) return
      file = { ...entry }
      shell()
      const display =
        content === null
          ? 'This submodule points to commit ' + entry.id + '.'
          : content.binary
            ? 'Binary or non-UTF-8 file. Text preview is unavailable.'
            : content.size === 0
              ? 'Empty file'
              : ''
      const text = content?.text || ''
      const lines = text.split('\n')
      if (lines.at(-1) === '') lines.pop()
      file.lines = lines
      file.text = text
      // Paint the source as one text node. No markup, embedded links or
      // per-line DOM nodes from the repository are evaluated in the app.
      const numbers = lines.map((_, i) => i + 1).join('\n')
      dialog.querySelector('#jumpResults').innerHTML = `<div class="blob-head">
        <span>${escape(entry.hint)}${content ? ' · ' + content.size.toLocaleString() + ' bytes' : ''}</span>
        <code title="${entry.id}">${short(entry.id)}</code>
        <div class="grow"></div>
        ${canTrace(file) && lines.length ? `<button id="blameFile" aria-pressed="false" class="button mini quiet">${glyph('commit')}Blame</button>` : ''}
        ${canTrace(file) ? `<button id="traceFile" class="button mini quiet">${icon('history')}File history</button>` : ''}
        <button id="copyPath" class="icon-button" title="Copy path" aria-label="Copy path">${icon('copy')}</button>
        </div>
        ${display ? `<div class="finder-empty">${escape(display)}</div>` : `<div class="blob-view" tabindex="0" aria-label="Committed file contents"><pre aria-hidden="true">${numbers}</pre><pre dir="ltr">${escape(text)}</pre></div>`}`
      dialog.querySelector('.finder-footer').innerHTML =
        `<span>${content?.clipped ? 'Preview limited to 256 KiB' : entry.mode === '120000' ? 'Link target shown as text' : 'Committed snapshot'} </span><div class="grow"></div><kbd>Esc</kbd> Back to folder`
      ;(
        dialog.querySelector('.blob-view') || dialog.querySelector('#copyPath')
      ).focus({ preventScroll: true })
    })
  }
  function showAttribution(start) {
    return task(async (live) => {
      const data = start
        ? await api.blame({
            commit: context.row.id,
            file: file.id,
            path: targetPath(file),
            start,
          })
        : null
      if (!live()) return
      const view = dialog.querySelector('.blob-view')
      const footer = dialog.querySelector('.finder-footer span')
      const toggle = dialog.querySelector('#blameFile')
      const lines = file.lines
      if (!file.status) file.status = footer.textContent
      toggle.setAttribute('aria-pressed', String(!!start))
      view.classList.toggle('annotated', !!start)
      if (!start) {
        view.innerHTML = '<pre aria-hidden="true"></pre><pre dir="ltr"></pre>'
        view.firstElementChild.textContent = lines
          .map((_, i) => i + 1)
          .join('\n')
        view.lastElementChild.textContent = file.text
        footer.textContent = file.status
      } else {
        const count = Math.min(data.length, lines.length - start + 1)
        if (count <= 0)
          throw new Error('No line history was returned for this file.')
        const labels = data
          .slice(0, count)
          .map((item, i) => {
            const repeat = item.id === data[i - 1]?.id
            return `<button data-origin="${item.id}" class="${repeat ? 'repeated' : ''}" title="${escape(item.author + ' · ' + item.subject + ' · original line ' + item.line)}" aria-label="Go to ${short(item.id)}, ${escape(item.author)}, line ${i + start}"><code>${short(item.id)}</code><bdi>${escape(item.author)}</bdi><span>${start + i}</span></button>`
          })
          .join('')
        view.innerHTML = `<div class="line-authors">${labels}</div><pre dir="ltr"></pre>`
        view.lastElementChild.textContent = lines
          .slice(start - 1, start - 1 + count)
          .join('\n')
        footer.innerHTML = `Lines ${start}–${start + count - 1} · Select an author to view the commit
          ${start > 1 ? `<button class="link" data-start="${Math.max(1, start - 400)}">Previous</button>` : ''}
          ${lines.length >= start + count ? `<button class="link" data-start="${start + count}">Next</button>` : ''}`
      }
      view.scrollTop = 0
      view.scrollLeft = 0
    })
  }
  function draw() {
    const q = term.trim().toLocaleLowerCase()
    hits = q
      ? items.filter((item) =>
          [item.id || '', item.label, item.hint, item.kind].some((value) =>
            value.toLocaleLowerCase().includes(q),
          ),
        )
      : [...items]
    if (mode === 'jump' && context.data && /^[a-f0-9]{7,64}$/.test(q))
      hits.unshift({
        label: 'Open local commit ' + q,
        hint: 'Search all objects',
        prefix: q,
        kind: 'ID',
        graphic: 'search',
      })
    const blurb = {
      jump: context.data
        ? 'No results. Try a different name or paste a commit ID.'
        : 'No results. Try a folder name or a setting.',
      refs: 'No matching references.',
      events: 'No matching HEAD movements.',
      stashes: 'No matching stashes.',
      tree: 'No matching files.',
    }
    const results = dialog.querySelector('#jumpResults')
    const count = hits.length
    index = Math.min(index, Math.max(0, count - 1))
    results.innerHTML =
      hits
        .slice(0, limit)
        .map((item, i) => {
          const compare =
            mode !== 'tree' &&
            item.id &&
            context.data.head &&
            item.id !== context.data.head
          const kind = mode === 'tree' ? item.hint : item.kind
          return `<div class="jump-item ${i === index ? 'chosen' : ''}" id="jump-${i}">
        <button data-pick="${i}" title="${escape(item.hint)}" tabindex="${i === index ? 0 : -1}">
          ${glyph(item.graphic)}<bdi>${escape(item.label)}</bdi>
          ${mode === 'events' || mode === 'stashes' || item.kind === 'Recent repository' ? `<em>${escape(item.hint)}</em>` : ''}
          <small>${escape(kind)}</small>
          ${item.id ? `<code>${short(item.id)}</code>` : ''}</button>
        ${compare ? `<button data-compare="${i}" title="Compare with HEAD" aria-label="Compare ${short(item.id)} with HEAD" tabindex="${i === index ? 0 : -1}">${glyph('diff')}</button>` : '<span></span>'}
      </div>`
        })
        .join('') +
        (count > limit
          ? '<button id="jumpMore" class="button mini quiet">Show more</button>'
          : '') || `<div class="finder-empty">${blurb[mode]}</div>`
    dialog.querySelector('.finder-footer').innerHTML =
      `<span>${count.toLocaleString()} ${count === 1 ? 'result' : 'results'}${mode === 'events' ? ' · Last 300 local HEAD movements' : mode === 'stashes' ? ' · Up to 300 stashes' : mode === 'tree' && current()?.clipped ? ' · Directory truncated' : ''}</span>
      <div class="grow"></div><kbd>↑ ↓</kbd> Navigate <kbd>Enter</kbd> Open ${mode === 'tree' || !context.data?.head ? '' : '<kbd>Shift ↵</kbd> Compare'}`
    if (index === 0) results.scrollTop = 0
  }
  function move(to) {
    if (!hits.length) return
    index = Math.max(0, Math.min(hits.length - 1, to))
    if (index >= limit) {
      limit += 120
      draw()
    }
    const old = dialog.querySelector('.jump-item.chosen')
    old?.classList.remove('chosen')
    old?.querySelectorAll('button').forEach((button) => {
      button.tabIndex = -1
    })
    const next = document.getElementById('jump-' + index)
    next.classList.add('chosen')
    next.querySelectorAll('button').forEach((button) => {
      button.tabIndex = 0
    })
    next.scrollIntoView({ block: 'nearest' })
    if (document.activeElement.closest('.jump-item'))
      next.querySelector('button').focus({ preventScroll: true })
  }
  function pick(i, compare = false) {
    const item = hits[i]
    if (!item || busy) return
    if (typeof item.open === 'function') {
      dialog.close()
      return item.open()
    }
    if (mode === 'tree')
      return item.kind === 'tree' ? directory(item) : preview(item)
    return task(async (live) => {
      const id = item.prefix ? await api.resolve(item.prefix) : item.id
      if (!live()) return
      go(
        compare && id !== context.data.head && context.data.head
          ? 'compare'
          : 'jump',
        id,
      )
    })
  }
  dialog.addEventListener('click', (event) => {
    event.stopPropagation()
    const button = event.target.closest('button')
    if (!button) return
    if (button.id === 'finderClose') {
      dialog.close()
      return
    }
    if (busy) return
    const d = button.dataset
    if (d.mode) return switchMode(d.mode)
    if (d.origin) return go('jump', d.origin)
    if (d.start) return showAttribution(Number(d.start))
    if (button.id === 'blameFile')
      return showAttribution(
        button.getAttribute('aria-pressed') === 'true' ? 0 : 1,
      )
    if (d.level !== undefined) {
      stack.length = Number(d.level) + 1
      return showFolder()
    }
    if (d.compare !== undefined) return pick(Number(d.compare), true)
    if (d.pick !== undefined) return pick(Number(d.pick), event.shiftKey)
    if (button.id === 'jumpMore') {
      limit += 120
      draw()
    }
    if (button.id === 'traceFile' && canTrace(file))
      return go('trace', targetPath(file))
    if (button.id === 'copyPath')
      return task(async (live) => {
        await api.copy(targetPath(file))
        if (live()) {
          button.innerHTML = icon('check')
          button.title = 'Path copied'
        }
      })
  })
  dialog.addEventListener('input', (event) => {
    if (event.target.id !== 'jumpQuery') return
    term = event.target.value
    index = 0
    limit = 120
    draw()
  })
  dialog.addEventListener('keydown', (event) => {
    if (
      busy ||
      event.isComposing ||
      file ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return
    if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault()
      move(index + (event.key === 'ArrowDown' ? 1 : -1))
    } else if (event.key === 'Enter' && event.target.id === 'jumpQuery') {
      event.preventDefault()
      pick(index, event.shiftKey)
    }
  })
  dialog.addEventListener('cancel', (event) => {
    if (mode === 'tree' && !busy && (file || stack.length > 1)) {
      event.preventDefault()
      if (!file) stack.pop()
      showFolder()
    }
  })
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    if (busy) dialog.querySelector('#cancelRead')?.click()
    context = null
    stack = []
    items = []
    hits = []
    file = events = null
    dialog.replaceChildren()
  })
  return { open, isOpen: () => dialog.open }
})()
