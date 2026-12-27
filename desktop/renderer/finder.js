'use strict'

// The finder keeps its own state so exploring old snapshots and reflog entries
// never changes the graph, the checked-out branch, or a draft in the editor.
const historyFinder = (() => {
  const pageSize = 120
  const blameSize = 400
  const groups = {
    jump: [
      ['commit', 'Commits'],
      ['ref', 'Refs'],
      ['file', 'Files'],
      ['recent', 'Folders'],
      ['action', 'Actions'],
      ['Settings', 'Settings'],
      ['History guide', 'Guide'],
    ],
    actions: [
      ['History', 'History'],
      ['Workspace', 'Workspace'],
      ['Drafts', 'Drafts'],
      ['Recovery', 'Recovery'],
      ['Signing', 'Signing'],
      ['Settings', 'Settings'],
      ['History guide', 'Guide'],
    ],
    refs: [
      ['branch', 'Branches'],
      ['remote', 'Remotes'],
      ['tag', 'Tags'],
      ['stash', 'Stash'],
      ['backup', 'Backups'],
    ],
  }
  function groupOf(item, mode = 'refs') {
    if (mode === 'refs' && item.kind === 'annotated') return 'tag'
    if (mode !== 'jump') return item.kind
    if (item.ref) return 'ref'
    if (item.path) return 'file'
    if (item.kind === 'commit' || item.kind === 'ID') return 'commit'
    if (item.kind === 'Recent repository') return 'recent'
    if (item.kind === 'Settings' || item.kind === 'History guide')
      return item.kind
    return 'action'
  }
  function filterResults(rows, mode, group) {
    const counts = new Map([['', rows.length]])
    const hits = group ? [] : rows
    for (const item of rows) {
      const kind = groupOf(item, mode)
      counts.set(kind, (counts.get(kind) || 0) + 1)
      if (group && group === kind) hits.push(item)
    }
    return { hits, counts }
  }
  const pageStart = (i) => Math.floor(i / pageSize) * pageSize
  const blameStart = (line) =>
    Math.floor((line - 1) / blameSize) * blameSize + 1
  function originBlocks(rows, start) {
    const blocks = []
    rows.forEach((row, i) => {
      if (row.id !== rows[i - 1]?.id) blocks.push(start + i)
    })
    return blocks
  }
  function findOrigins(rows, start, blocks, query) {
    const matches = []
    let lines = 0
    const term = query.trim().toLowerCase()
    if (!term) return { matches, lines }
    // “This commit” must not include reverts that quote its ID in the subject.
    const fullId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(term)
    const words = [...new Set(term.split(/\s+/))]
    blocks.forEach((line, index) => {
      const { id, author, subject } = rows[line - start]
      if (fullId) {
        if (id !== term) return
      } else {
        const fields = [id, author, subject].join('\n').toLowerCase()
        if (!words.every((word) => fields.includes(word))) return
      }
      matches.push(line)
      lines += (blocks[index + 1] ?? start + rows.length) - line
    })
    return { matches, lines }
  }

  function nearbyFiles(rows, index) {
    const find = (step) => {
      for (let i = index + step; i >= 0 && i < rows.length; i += step)
        if (rows[i].kind === 'blob') return i
      return -1
    }
    return { previous: find(-1), next: find(1) }
  }

  // Keep Git's order for ties. Cache normalized fields only while their
  // result rows are live, and never sort the full list on each keystroke.
  const searchable = new WeakMap()
  function search(items, query, group = '') {
    const q = query.trim().toLowerCase()
    if (!q)
      return group ? items.filter((item) => groupOf(item) === group) : items
    const tokens = [...new Set(q.split(/\s+/))]
    const exact = [],
      prefix = [],
      rest = []
    for (const item of items) {
      if (group && groupOf(item) !== group) continue
      let fields = searchable.get(item)
      if (!fields) {
        const { label, hint, id, kind, keywords } = item
        fields = [label, hint, id, kind, keywords].join('\n').toLowerCase()
        searchable.set(item, fields)
      }
      if (fields.startsWith(q + '\n')) exact.push(item)
      else if (fields.startsWith(q)) prefix.push(item)
      else if (tokens.every((word) => fields.includes(word))) rest.push(item)
    }
    return exact.concat(prefix, rest)
  }

  const rangePattern = /^(\d+)(?:-(\d+))?$/
  function locationSuffix(path) {
    const split = path.lastIndexOf(':')
    if (split <= path.lastIndexOf('/') + 1) return
    const range = path.slice(split + 1)
    if (rangePattern.test(range)) return { name: path.slice(0, split), range }
  }

  // No tree lookup while typing. Keep normal results such as origin/main
  // ahead of a possible path, except for explicit line or folder jumps.
  function withSnapshotPath(rows, term, mode, group, id) {
    if (!id || !term) return rows
    const location = locationSuffix(term)
    const jump = mode === 'jump'
    // Search folds case and trims whitespace. Git path lookup does neither.
    const exact = rows.findIndex((item) =>
      jump ? item.path === term : !item.lossy && item.name === term,
    )
    if (exact !== -1) {
      if (!exact || (jump && group !== 'file')) return rows
      return [rows[exact], ...rows.slice(0, exact), ...rows.slice(exact + 1)]
    }
    let preferPath = !!location || term.endsWith('/')
    if (jump) {
      const offer =
        location ||
        group === 'file' ||
        term.includes('/') ||
        (!rows.length && term.includes('.'))
      if (!offer) return rows
      if (group === 'file') {
        const normalized = term.trim().toLowerCase()
        preferPath ||= rows.some(
          (item) => item.path?.trim().toLowerCase() === normalized,
        )
      }
    } else if (!term.includes('/') && !location) return rows
    const path = {
      path: term,
      label: term,
      hint: jump
        ? 'Open in Files at ' + id.slice(0, 8)
        : 'Open from snapshot root',
      kind: jump ? 'Files' : 'path',
      graphic: 'file',
    }
    return !jump || preferPath ? [path, ...rows] : [...rows, path]
  }

  // Resolve literal components only after an explicit Open. Pass only
  // returned tree IDs to the engine. Keep the old view intact on failure.
  async function followPath(
    path,
    stack,
    readTree,
    live,
    { literal = false } = {},
  ) {
    const folder = path.endsWith('/')
    const parts = (folder ? path.slice(0, -1) : path).split('/')
    if (
      parts.some(
        (name) =>
          !name || name === '.' || name === '..' || /[\0\r\n]/.test(name),
      )
    )
      throw new Error(
        'Enter a path from the snapshot root using / between names.',
      )
    if (parts.length > 32)
      throw new Error(
        'Open paths up to 32 levels deep here, or browse the folders one at a time.',
      )
    const trail = [stack[0]]
    if (!trail[0].entries) {
      const root = await readTree(trail[0].id)
      if (!live()) return
      trail[0] = { ...trail[0], ...root }
    }
    for (const [i, name] of parts.entries()) {
      const parent = trail.at(-1)
      const find = (part) =>
        parent.entries.find((row) => !row.lossy && row.name === part)
      const entry = find(name)
      // A colon is legal in Git names. Interpret a trailing location only
      // when a complete listing rules out the literal name.
      if (
        !literal &&
        !entry &&
        !parent.clipped &&
        !folder &&
        i === parts.length - 1
      ) {
        const location = locationSuffix(name)
        if (location && !['.', '..'].includes(location.name)) {
          const target = find(location.name)
          if (target && target.kind !== 'blob')
            throw new Error('Choose a text file to open a line.')
          if (target) return { trail, entry: target, range: location.range }
        }
      }
      if (!entry)
        throw new Error(
          parent.clipped
            ? 'That path is outside the displayed directory listing.'
            : 'Path not found. Check the spelling and capitalization from the snapshot root.',
        )
      if (entry.kind !== 'tree') {
        if (folder || i + 1 !== parts.length)
          throw new Error(
            'A path component is not a directory in this snapshot.',
          )
        return { trail, entry }
      }
      const cached = stack[i + 1]
      if (cached?.id === entry.id && cached.name === name) trail.push(cached)
      else {
        const result = await readTree(entry.id)
        if (!live()) return
        trail.push({ ...entry, ...result })
      }
    }
    return { trail }
  }

  function lineRange(value, count, clipped) {
    if (!count)
      throw new Error(
        'This file has no text preview. Remove the line number to inspect it.',
      )
    const match = rangePattern.exec(value)
    const anchor = Number(match?.[1])
    const line = Number(match?.[2] ?? anchor)
    if (!match || anchor < 1 || line < anchor || line > count)
      throw new Error(
        (clipped ? 'Preview limited to 256 KiB. ' : '') +
          'Enter a line or range from 1 to ' +
          count.toLocaleString() +
          '.',
      )
    return { anchor, line }
  }
  function selectedLines({ anchor, line, clipped, lines, text }) {
    const first = Math.min(anchor, line)
    const last = Math.max(anchor, line)
    return {
      first,
      last,
      range: first === last ? String(first) : first + '-' + last,
      partial: !!clipped && last === lines.length && !text.endsWith('\n'),
    }
  }
  function previewText(file) {
    const { first, last } = selectedLines(file)
    return file.text.slice(file.offsets[first - 1], file.offsets[last])
  }

  function sourceLines(text) {
    const lines = text.split('\n')
    if (lines.at(-1) === '') lines.pop()
    let offset = 0
    const offsets = lines.map((line) => {
      const start = offset
      offset += line.length + 1
      return start
    })
    return { lines, offsets }
  }
  function findLines(
    lines,
    query,
    start = 1,
    end = lines.length,
    { matchCase = false, wholeWord = false } = {},
  ) {
    const matches = []
    if (!query) return { matches }
    // A literal pattern gives original UTF-16 offsets even for characters
    // whose lowercase form expands to multiple code points.
    const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const word = /[\p{ID_Continue}$\u200c\u200d]/u.source
    const pattern = new RegExp(
      wholeWord ? '(?<!' + word + ')' + literal + '(?!' + word + ')' : literal,
      matchCase ? 'u' : 'iu',
    )
    for (let n = start; n <= end; n++)
      if (pattern.test(lines[n - 1])) matches.push(n)
    return { matches, pattern }
  }

  // A preview can have 262,144 matching lines. Locate the insertion point
  // once, even when a manual line jump landed between two matches.
  function matchCursor(matches, line) {
    let lo = 0,
      hi = matches.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (matches[mid] < line) lo = mid + 1
      else hi = mid
    }
    const current = matches[lo] === line
    return {
      index: current ? lo : -1,
      next: matches[current ? lo + 1 : lo] ?? matches[0],
      previous: matches.at(lo - 1),
    }
  }

  const snapshotPath = (stack, item) =>
    [...stack.slice(1), ...(item ? [item] : [])]
      .map((entry) => entry.name)
      .join('/')
  function traceable(stack, item) {
    if (
      item.kind === 'commit' ||
      item.lossy ||
      !item.name ||
      item.name.includes('/') ||
      stack
        .slice(1)
        .some((entry) => entry.lossy || !entry.name || entry.name.includes('/'))
    )
      return false
    const path = snapshotPath(stack, item)
    // Both history and blame bound the native path in bytes, not UTF-16 units.
    return (
      !!path &&
      path.length <= 4096 &&
      !/[\0\r\n�]|^[/\\]/.test(path) &&
      !path.split(/[/\\]/).some((part) => part === '.' || part === '..') &&
      new TextEncoder().encode(path).length <= 4096
    )
  }
  // Keep only locations that the bounded path resolver can reopen. Never
  // retain another blob, tree listing or Blame page with the recent paths.
  function rememberFile(recent, stack, item) {
    if (stack.length > 32 || !traceable(stack, item)) return recent
    const path = snapshotPath(stack, item)
    const selected = item.text && selectedLines(item)
    return [
      {
        path,
        line: selected?.range,
        label: path,
        hint:
          'Recent file' + (selected ? ' · ' + selectionLabel(selected) : ''),
        kind: 'Files',
        graphic: 'file',
        recent: true,
      },
      ...recent.filter((entry) => entry.path !== path).slice(0, 7),
    ]
  }
  if (typeof document === 'undefined')
    return {
      search,
      filterResults,
      matchCursor,
      nearbyFiles,
      rememberFile,
      withSnapshotPath,
      followPath,
      lineRange,
      selectedLines,
      previewText,
      sourceLines,
      findLines,
      originBlocks,
      findOrigins,
      blameStart,
      pageStart,
      traceable,
    }

  const dialog = document.getElementById('finder')
  const get = (selector) => dialog.querySelector(selector)
  const short = (id) => id.slice(0, 8)
  const rootFolder = () => ({
    id: context.row.tree,
    name: short(context.row.id),
  })
  const tabs = [
    ['jump', 'Go to', 'search'],
    ['actions', 'Actions', 'keyboard'],
    ['refs', 'Refs', 'git-branch'],
    ['events', 'Reflog', 'history'],
    ['stashes', 'Stashes', 'archive'],
    ['tree', 'Files', 'folder-open'],
  ]
  let context, mode, stack, events, positions, position, items, hits, file, busy
  const current = () => stack.at(-1)
  const initial = () => ({
    term: '',
    index: 0,
    scroll: 0,
    group: '',
    revision: 0,
  })
  const targetPath = (item) => snapshotPath(stack, item)
  function go(action, item) {
    const call = context[action]
    dialog.close()
    call(item)
  }
  function open(tab, state, savedPositions) {
    if (dialog.open) return
    context = state
    busy = false
    events = {}
    positions = savedPositions ?? {}
    stack = []
    file = mode = null
    const modes = context.data ? tabs : tabs.slice(0, 2)
    dialog.innerHTML = `<div class="finder-head">${modes.map(([id, label, graphic]) => `<button data-mode="${id}" title="${label} · Ctrl+Tab to switch" ${id === 'tree' && !context.row?.tree && !context.location ? 'disabled' : ''}>${glyph(graphic)}${label}</button>`).join('')}
      <div class="grow"></div><button class="icon-button" id="finderClose" title="Close" aria-label="Close">${icon('x')}</button></div>
      <div id="finderBody"></div><div class="sr-only" id="finderStatus" role="status"></div>`
    dialog.setAttribute('aria-busy', 'false')
    showWorkspaceDialog(dialog)
    switchMode(tab)
  }
  function breadcrumbs() {
    const up = file ? 'Back to folder' : 'Parent folder'
    const levels = stack.map(
      (entry, i) =>
        `<button data-level="${i}" title="${escape(entry.name)}"><bdi>${escape(entry.name)}</bdi></button>`,
    )
    if (file)
      levels.push(
        `<bdi title="${escape(file.name)}">${escape(file.name)}</bdi>`,
      )
    const neighbors = file?.neighbors
    const browse = neighbors && (neighbors.previous >= 0 || neighbors.next >= 0)
    return `<div class="finder-path">
      ${file || stack.length > 1 ? `<button class="icon-button" id="folderUp" title="${up} (Esc)" aria-label="${up}">${glyph('previous')}</button>` : glyph('commit')}
      <nav class="path-crumbs" aria-label="Snapshot path">${levels.join('<span>/</span>')}</nav>
      ${
        browse
          ? `<button class="icon-button" data-file-step="previous" title="Previous file (Alt+↑)" aria-label="Previous file" ${neighbors.previous < 0 ? 'disabled' : ''}>${glyph('up')}</button>
        <button class="icon-button" data-file-step="next" title="Next file (Alt+↓)" aria-label="Next file" ${neighbors.next < 0 ? 'disabled' : ''}>${glyph('down')}</button>`
          : ''
      }
      ${file || stack.length > 1 ? `<button id="copyPath" class="icon-button" title="Copy path" aria-label="Copy path">${icon('copy')}</button>` : ''}
      </div>`
  }
  function header() {
    CSS.highlights.delete('finder-match')
    dialog.classList.toggle('file-preview', !!file)
    dialog.setAttribute('aria-label', tabs.find(([id]) => id === mode)[1])
    dialog.querySelectorAll('[data-mode]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.mode === mode))
    })
  }
  function shell() {
    header()
    const labels = {
      jump: context.row?.tree
        ? 'Search commits, refs, folders and settings, or paste a path or path:line…'
        : context.data
          ? 'Search commits, refs, recent folders and settings…'
          : 'Search recent folders, pages and settings…',
      actions: 'Find an action…',
      refs: 'Filter branches, tags, remotes and backups…',
      events: 'Search recent HEAD movements…',
      stashes: 'Search saved stashes…',
      tree: 'Filter this folder or enter a path or path:line from the snapshot root…',
    }
    get('#finderBody').innerHTML = `
      ${mode === 'tree' ? breadcrumbs() : ''}
      ${file ? '' : `<div class="finder-search">${glyph('search')}<input type="search" spellcheck="false" id="jumpQuery" aria-label="${labels[mode]}" placeholder="${labels[mode]}" value="${escape(position.term)}" autocomplete="off" maxlength="4096" aria-controls="jumpResults"><button class="icon-button" id="jumpClear" title="Clear search (Esc)" aria-label="Clear search" ${position.term ? '' : 'hidden'}>${icon('x')}</button></div>`}
      ${groups[mode] ? '<div class="finder-kinds" role="group" aria-label="Filter results by type. Use left and right arrows to switch."></div>' : ''}
      <div id="finderError" role="alert"></div>
      <div id="jumpResults"></div>
      <div class="finder-footer"></div>`
    const crumbs = get('.path-crumbs')
    if (crumbs) crumbs.scrollLeft = crumbs.scrollWidth
    if (!file) {
      const input = get('#jumpQuery')
      // Allow a copied location to include a full-length path and range.
      if (mode === 'jump' || mode === 'tree')
        input.maxLength = 4096 + ':262144-262144'.length
      input.focus()
      if (position.selection) input.setSelectionRange(...position.selection)
    }
  }
  async function task(work, current = () => true) {
    if (!dialog.open || busy) return
    const original = context
    const live = () => dialog.open && original === context && current()
    busy = true
    dialog.setAttribute('aria-busy', 'true')
    get('#finderError').textContent = ''
    try {
      await work(live)
    } catch (e) {
      if (live()) {
        get('#finderError').textContent = e.message
        if (!items)
          get('#jumpResults').innerHTML =
            '<div class="finder-empty"><button class="button mini" id="finderRetry">Retry</button></div>'
        if (!dialog.contains(document.activeElement))
          get('#jumpQuery, #blameFile, #copyPath')?.focus()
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
      ref: ref.name,
      graphic: ['backup', 'stash'].includes(ref.kind)
        ? 'archive'
        : ['tag', 'annotated'].includes(ref.kind)
          ? 'tag'
          : 'git-branch',
    }))
  }
  function filters() {
    const available = new Set()
    for (const item of items) available.add(groupOf(item, mode))
    if (mode === 'jump' && context.data) available.add('commit')
    if (mode === 'jump' && context.row?.tree) available.add('file')
    if (!available.has(position.group)) position.group = ''
    get('.finder-kinds').innerHTML = [['', 'All'], ...groups[mode]]
      .filter(([kind]) => !kind || available.has(kind))
      .map(
        ([kind, label]) =>
          `<button data-finder-kind="${kind}" ${mode === 'refs' ? `data-ref-kind="${kind}"` : ''}>${label}<span></span></button>`,
      )
      .join('')
  }
  function selectGroup(kind, focus = get('#jumpQuery')) {
    position.group = kind
    changeQuery(position.term)
    focus.focus({ preventScroll: true })
  }
  const selection = (input) => [
    input.selectionStart,
    input.selectionEnd,
    input.selectionDirection,
  ]
  function remember() {
    if (!mode) return
    if (file) {
      positions.recentFiles = rememberFile(
        positions.recentFiles ?? [],
        stack,
        file,
      )
      return
    }
    position.scroll = get('#jumpResults').scrollTop
    position.selection = selection(get('#jumpQuery'))
  }
  // Keep one detached preview while browsing other tabs. Returning reuses
  // its controls, text and attribution without another Git read.
  function parkPreview() {
    const body = get('#finderBody')
    const view = get('.blob-view')
    positions.preview = {
      file,
      body,
      position,
      hits,
      top: view?.scrollTop,
      left: view?.scrollLeft,
      path: get('.path-crumbs').scrollLeft,
      selection: file.focus?.selectionStart != null && selection(file.focus),
    }
    body.replaceWith(body.cloneNode(false))
  }
  function resumePreview() {
    const saved = positions.preview
    delete positions.preview
    file = saved.file
    position = saved.position
    hits = saved.hits
    header()
    get('#finderBody').replaceWith(saved.body)
    get('.path-crumbs').scrollLeft = saved.path
    const view = get('.blob-view')
    if (view) {
      markMatch(false)
      view.scrollTop = saved.top
      view.scrollLeft = saved.left
    }
    const focus =
      file.focus?.isConnected && !file.focus.hidden && !file.focus.disabled
        ? file.focus
        : view || get('#copyPath')
    focus.focus({ preventScroll: true })
    if (saved.selection && focus.selectionStart != null)
      focus.setSelectionRange(...saved.selection)
    announcePreview()
  }
  async function switchMode(next) {
    if (busy) return
    remember()
    if (mode === 'actions' && next === 'jump' && context.loadJump) {
      // Actions opens instantly on a restored workspace. Only a switch to
      // Go to needs the first graph read, just like opening Go to directly.
      const load = context.loadJump
      const saved = positions
      dialog.close()
      return load(saved)
    }
    if (file) {
      if (next === mode) return
      parkPreview()
    }
    mode = next
    position = positions[mode] ??= initial()
    file = null
    items = hits = []
    const { row, data } = context
    if (mode === 'tree') {
      if (positions.preview) return resumePreview()
      if (current()?.entries) return showFolder()
      stack = [{ ...rootFolder(), position }]
    }
    shell()
    if (mode === 'jump') {
      const local = [
        ...(data ? refs() : []),
        ...(data?.rows || []).map((commit) => ({
          id: commit.id,
          label: commit.message.split('\n', 1)[0] || '(no subject)',
          kind: 'commit',
          hint: commit.author,
          keywords: commit.email,
          graphic: commit.parents.length > 1 ? 'merge' : 'commit',
        })),
        ...(positions.recentFiles ?? []),
      ]
      items =
        model.page === 'history'
          ? [...local, ...destinations()]
          : [...destinations(), ...local]
    } else if (mode === 'actions') items = actionDestinations()
    else if (mode === 'refs') items = refs()
    else if (mode === 'tree' || mode === 'events' || mode === 'stashes') {
      const opened = context
      await task(async (live) => {
        const tree = mode === 'tree'
        if (tree || !events[mode]) {
          items = null
          get('#jumpResults').innerHTML =
            '<div class="finder-empty">Reading local history…</div>'
          const stash = mode === 'stashes'
          // A comparison endpoint can be outside the loaded graph.
          if (tree && !row.tree) {
            const detail = await api.detail(row.id)
            if (!live()) return
            if (!detail.tree || detail.id !== row.id)
              throw new Error('The selected commit has no readable tree.')
            context.row = { id: row.id, tree: detail.tree }
            current().id = detail.tree
          }
          const result = await (tree
            ? api.tree(current().id)
            : stash
              ? api.stashes()
              : api.reflog())
          if (!live()) return
          if (tree) {
            Object.assign(current(), result)
            items = folderItems()
          } else {
            events[mode] = result.map((entry, i) => ({
              id: entry.id,
              label: entry.label || (stash ? 'Saved work' : 'Moved HEAD'),
              hint: context.date(entry.date),
              kind: (stash ? 'stash' : 'HEAD') + '@' + '{' + i + '}',
              graphic: stash ? 'archive' : 'history',
            }))
          }
        }
        if (!tree) items = events[mode]
        // Use the live query and leave its caret and focus where the user put them.
        draw()
      })
      if (
        !dialog.open ||
        context !== opened ||
        !items ||
        mode !== 'tree' ||
        !opened.location
      )
        return
      const location = opened.location
      await task(
        (live) => openEntry(location, live),
        () => opened.location === location,
      )
      opened.location = null
      return
    }
    filters()
    draw()
  }
  function describe(item) {
    return {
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
    }
  }
  function folderItems() {
    return current()
      .entries.map(describe)
      .sort((a, b) => Number(b.kind === 'tree') - Number(a.kind === 'tree'))
  }
  function showFolder() {
    file = null
    position = current().position ??= initial()
    items = folderItems()
    const reveal = position.reveal
    if (reveal) {
      position.index = Math.max(
        0,
        items.findIndex((item) => item.name === reveal && !item.lossy),
      )
      delete position.reveal
    }
    shell()
    draw()
    if (reveal || position.revealSelection) {
      get('.jump-item.chosen')?.scrollIntoView({ block: 'nearest' })
      delete position.revealSelection
    }
  }
  function back() {
    if (file) remember()
    else stack.pop()
    showFolder()
  }
  async function openEntry(item, live) {
    const initialFocus = document.activeElement
    let trail = stack,
      entry = item,
      range
    if (item.path) {
      // Changes and recent files carry a literal path with an optional line.
      // Only typed locations may interpret a colon as a line separator.
      const found = await followPath(
        item.path,
        stack.length ? stack : [rootFolder()],
        (id) => api.tree(id),
        live,
        { literal: item === context.location || !!item.recent || !!item.line },
      )
      if (!live()) return
      trail = found.trail
      entry = found.entry && describe(found.entry)
      range = entry?.kind === 'blob' ? (item.line ?? found.range) : undefined
    } else if (item.kind === 'tree') {
      const result = await api.tree(item.id)
      if (!live()) return
      trail = [...stack, { ...item, ...result }]
      entry = null
    }
    const content = entry?.kind === 'blob' ? await api.blob(entry.id) : null
    if (!live()) return
    // Validate the requested lines before replacing a parked Files view.
    const next = entry && preparePreview(entry, content, range)
    stack = trail
    if (item.path) {
      mode = 'tree'
      delete positions.preview
      // Back should reveal the containing folder, not another path prompt.
      for (const [i, folder] of stack.entries())
        folder.position = {
          ...initial(),
          reveal: stack[i + 1]?.name,
        }
      if (entry) {
        position = current().position
        items = hits = folderItems()
        position.index = items.findIndex(
          (row) => !row.lossy && row.name === entry.name,
        )
        position.revealSelection = true
      }
    }
    const focus = document.activeElement
    if (entry) preview(next)
    else showFolder()
    if (
      focus !== initialFocus &&
      focus.isConnected &&
      focus.closest('.finder-head')
    )
      focus.focus({ preventScroll: true })
  }
  function previewTask(work) {
    const pending = file
    const revision = pending.revision
    return task(work, () => pending.revision === revision)
  }
  function stepFile(direction) {
    const index = file.neighbors?.[direction]
    if (!(index >= 0)) return
    const entry = hits[index]
    return previewTask(async (live) => {
      const content = await api.blob(entry.id)
      if (!live()) return
      const focus = document.activeElement
      const step = focus.dataset.fileStep
      const caret = focus.id === 'blobFind' && selection(focus)
      remember()
      position.index = index
      position.revealSelection = true
      preview(preparePreview(entry, content), file)
      if (step)
        (
          get(`[data-file-step="${step}"]:enabled`) ||
          get('[data-file-step]:enabled')
        )?.focus({ preventScroll: true })
      else if (caret && get('#blobFind')) {
        get('#blobFind').focus({ preventScroll: true })
        get('#blobFind').setSelectionRange(...caret)
      } else if (focus.isConnected && focus.closest('.finder-head'))
        focus.focus({ preventScroll: true })
    })
  }
  function preparePreview(entry, content, range) {
    const text = content?.text || ''
    const source = sourceLines(text)
    const selected = range
      ? lineRange(range, source.lines.length, content.clipped)
      : { anchor: 1, line: 1 }
    return {
      ...entry,
      ...content,
      text,
      ...source,
      ...selected,
    }
  }
  function preview(
    entry,
    { query = '', matchCase = false, wholeWord = false } = {},
  ) {
    const { text } = entry
    file = {
      ...entry,
      revision: 0,
      query,
      matchCase,
      wholeWord,
      neighbors: entry.kind === 'blob' && nearbyFiles(hits, position.index),
      start: 1,
      matches: [],
    }
    file.end = file.lines.length
    file.status = entry.clipped
      ? 'Preview limited to 256 KiB'
      : entry.mode === '120000'
        ? 'Link target shown as text'
        : 'Committed snapshot'
    shell()
    const display =
      entry.kind === 'commit'
        ? 'This submodule points to commit ' + entry.id + '.'
        : entry.binary
          ? 'Binary or non-UTF-8 file. Text preview is unavailable.'
          : entry.size === 0
            ? 'Empty file'
            : ''
    const copy = entry.clipped ? 'Copy preview' : 'Copy text'
    const trace = traceable(stack, file)
    const modifier = mac ? '⌘' : 'Ctrl+'
    get('#jumpResults').innerHTML = `<div class="blob-head">
      <span>${escape(entry.hint)}${entry.kind === 'blob' ? ' · ' + entry.size.toLocaleString() + ' bytes' : ''}</span>
      <button id="copyObject" title="Copy object ID ${entry.id}" aria-label="Copy object ID"><code>${short(entry.id)}</code>${icon('copy')}</button>
      <div class="grow"></div>
      ${
        text
          ? `<button id="copyLines" class="button mini quiet">${icon('copy')}<span></span></button>
        <button id="copyBlob" class="button mini quiet">${icon('copy')}${copy}</button>`
          : ''
      }
      ${trace && text ? `<button id="blameFile" aria-pressed="false" class="button mini quiet">${glyph('commit')}Blame</button>` : ''}
      ${trace ? `<button id="traceFile" class="button mini quiet">${icon('history')}File history</button>` : ''}
      </div>
      ${
        display
          ? `<div class="finder-empty">${escape(display)}</div>`
          : `
      <div class="blob-tools">
        <div class="blob-search">${glyph('search')}
          <input type="search" id="blobFind" spellcheck="false" autocomplete="off" maxlength="4096" aria-label="Find in preview" placeholder="Find in preview" title="Find in preview (${modifier}F)">
          <span role="status" id="blobMatches"></span>
          <button class="blob-option" data-find-option="matchCase" aria-label="Match case" title="Match case" aria-pressed="${matchCase}">Aa</button>
          <button class="blob-option" data-find-option="wholeWord" aria-label="Whole word" title="Whole word" aria-pressed="${wholeWord}">ab</button>
          <button id="blobPrevious" class="icon-button" aria-label="Previous matching line" title="Previous matching line (Shift+Enter or Shift+F3)" hidden>${glyph('up')}</button>
          <button id="blobNext" class="icon-button" aria-label="Next matching line" title="Next matching line (Enter or F3)" hidden>${glyph('down')}</button>
        </div>
        <label for="blobLine">Line</label><input id="blobLine" autocomplete="off" spellcheck="false" maxlength="24" value="1" aria-label="Go to line or range" title="Go to a line or range like 10-15 (${modifier}G)">
        <span>of ${file.lines.length.toLocaleString()}</span>
        <button id="goLine" class="icon-button" title="Go to line (Enter)" aria-label="Go to line">${glyph('arrow')}</button>
        ${trace ? `<button id="copyLocation" class="button mini quiet" aria-label="Copy path and line">${icon('copy')}path:line</button>` : ''}
      </div>
      <div class="blob-tools" id="originTools" hidden>
        <div class="blob-search">${glyph('search')}
          <input type="search" id="originFind" spellcheck="false" autocomplete="off" maxlength="256" aria-label="Find origins on this page by author, subject or commit ID" placeholder="Author, subject or commit ID on this page">
          <span role="status" id="originMatches"></span>
          <button data-origin-step="-1" class="icon-button" aria-label="Previous matching block" title="Previous matching block (Shift+Enter)" hidden>${glyph('up')}</button>
          <button data-origin-step="1" class="icon-button" aria-label="Next matching block" title="Next matching block (Enter)" hidden>${glyph('down')}</button>
        </div>
        <button id="originCurrent" class="button mini quiet" title="Find blocks from the selected line’s commit">This commit</button>
        <button id="originClose" class="icon-button" title="Close origin search" aria-label="Close origin search">${icon('x')}</button>
      </div>
      <div class="blob-view" tabindex="0" aria-label="Committed file contents. Use up and down arrows to select a line. Hold Shift to extend the range."></div>`
      }`
    if (text) {
      paintSource()
      if (query) {
        get('#blobFind').value = query
        updateMatches()
      }
    } else footer()
    ;(get('.blob-view') || get('#copyPath')).focus({ preventScroll: true })
    announcePreview()
  }
  function announcePreview() {
    get('#finderStatus').textContent =
      file.name + (file.text ? ', ' + selectionLabel(selectedLines(file)) : '')
  }
  function selectionLabel({ first, last }) {
    return first === last ? 'line ' + first : 'lines ' + first + '–' + last
  }
  function footer() {
    const { start, end, lines, attribution, blocks, status } = file
    get('.finder-footer').innerHTML = `${
      attribution
        ? `<button class="button mini quiet" id="copyOrigin" title="Copy originating commit ID" aria-label="Copy originating commit ID">${icon('copy')}<code></code></button>
         <bdi class="origin-summary"></bdi>${file.clipped ? '<span>Preview limited to 256 KiB</span>' : ''}
         <button class="button mini quiet" id="findOrigins" aria-controls="originTools" aria-expanded="${!get('#originTools').hidden}" title="Find origins on this page (${mac ? '⌘⇧F' : 'Ctrl+Shift+F'})">${glyph('search')}Find origins</button>
         ${
           blocks.length > 1
             ? `<div class="origin-nav" role="group" aria-label="Blocks of lines from the same commit on this page">
         <button class="icon-button" data-block-step="-1" title="Previous block on this page ([)" aria-label="Previous block on this page" aria-keyshortcuts="[">${glyph('up')}</button>
         <span role="status" id="originBlock"></span>
         <button class="icon-button" data-block-step="1" title="Next block on this page (])" aria-label="Next block on this page" aria-keyshortcuts="]">${glyph('down')}</button>
         </div>`
             : ''
         }`
        : `<span>${status}</span><div class="grow"></div>`
    }${
      attribution
        ? `<span>Lines ${start}–${end}</span>
      <button class="link" data-page-step="prev" data-start="${Math.max(1, start - blameSize)}" ${start === 1 ? 'disabled' : ''}>Previous</button>
      <button class="link" data-page-step="next" data-start="${end + 1}" ${end === lines.length ? 'disabled' : ''}>Next</button>`
        : (file.text ? '<kbd>Shift + ↑ ↓</kbd> Select lines ' : '') +
          '<kbd>Esc</kbd> Back to folder'
    }`
  }
  function paintSource() {
    const view = get('.blob-view')
    const { attribution, start, end, lines } = file
    get('#blameFile')?.setAttribute('aria-pressed', String(!!attribution))
    view.classList.toggle('annotated', !!attribution)
    if (attribution) {
      file.blocks = originBlocks(attribution, start)
      const labels = attribution
        .map((item, i) => {
          const repeat = item.id === attribution[i - 1]?.id
          return `<button data-origin="${item.id}" data-line="${start + i}" tabindex="-1" class="${repeat ? 'repeated' : ''}" title="${escape(item.author + ' · ' + item.subject + ' · original line ' + item.line)}" aria-label="Go to ${short(item.id)}, ${escape(item.author)}, line ${i + start}"><code>${short(item.id)}</code><bdi>${escape(item.author)}</bdi><span>${start + i}</span></button>`
        })
        .join('')
      view.innerHTML = `<div class="line-authors" role="group" aria-label="Line origins. Use arrows to navigate and Enter to view a commit.">${labels}</div><pre dir="ltr"></pre>`
    } else {
      get('#originTools').hidden = true
      get('#originFind').value = ''
      view.innerHTML =
        '<pre aria-hidden="true" title="Select a line. Shift+click to extend."></pre><pre dir="ltr"></pre>'
      view.firstElementChild.textContent = lines.map((_, i) => i + 1).join('\n')
    }
    // The source is always one inert text node, even for a matching line.
    view.lastElementChild.textContent = file.text.slice(
      file.offsets[start - 1],
      file.offsets[end],
    )
    footer()
    showLine(file.line, true, file.anchor)
    if (!get('#originTools').hidden) updateOrigins(false)
  }
  function visibleLines() {
    const view = get('.blob-view')
    const height = parseFloat(
      getComputedStyle(view.lastElementChild).lineHeight,
    )
    const padding = parseFloat(getComputedStyle(view).paddingTop)
    const first = (view.scrollTop - padding) / height + file.start
    const visible = view.clientHeight / height
    // After manual scrolling, navigate from the lines under inspection.
    const line =
      file.line >= first && file.line < first + visible
        ? file.line
        : Math.max(
            file.start,
            Math.min(file.end, Math.floor(first + visible / 2)),
          )
    return { line, page: Math.max(1, Math.floor(visible) - 1) }
  }
  function toggleAttribution() {
    const { line } = visibleLines()
    return showAttribution(
      file.attribution ? 0 : blameStart(line),
      line,
      line === file.line ? file.anchor : line,
    )
  }
  function showAttribution(start, line, anchor = line) {
    return previewTask(async (live) => {
      let attribution = null
      if (start) {
        const data = await api.blame({
          commit: context.row.id,
          file: file.id,
          path: targetPath(file),
          start,
        })
        if (!live()) return
        attribution = data.slice(0, file.lines.length - start + 1)
        if (!attribution.length || line >= start + attribution.length)
          throw new Error('No line history was returned for this line.')
      }
      const focus = document.activeElement
      const paging = focus.dataset.pageStep
      const wasOrigin = focus.dataset.origin
      file.attribution = attribution
      file.start = start || 1
      file.end = start ? start + attribution.length - 1 : file.lines.length
      file.line = line
      file.anchor = anchor
      paintSource()
      if (paging)
        (
          get('[data-page-step="' + paging + '"]:enabled') ||
          get('[data-start]:enabled') ||
          get('#blameFile')
        ).focus({
          preventScroll: true,
        })
      else if (wasOrigin)
        (get('.line-authors [tabindex="0"]') || get('.blob-view')).focus({
          preventScroll: true,
        })
    })
  }

  function updateMatches(keepLine = false) {
    file.revision++
    file.query = get('#blobFind').value
    const result = findLines(file.lines, file.query, 1, file.lines.length, file)
    file.matches = result.matches
    file.pattern = result.pattern
    get('#blobPrevious').hidden = get('#blobNext').hidden = !file.matches.length
    // Only an explicit Next, Previous or Enter may read another blame page.
    const first = matchCursor(file.matches, file.start - 1).next
    if (keepLine && matchCursor(file.matches, file.line).index >= 0) markMatch()
    else if (first >= file.start && first <= file.end) showLine(first)
    else markMatch()
  }
  function markMatch(reveal = true) {
    CSS.highlights.delete('finder-match')
    const { line, matches, start, offsets, lines, pattern, query } = file
    const i = matchCursor(matches, line).index
    get('#blobMatches').textContent = !query
      ? ''
      : !matches.length
        ? 'No matches'
        : i < 0
          ? matches.length.toLocaleString() +
            (matches.length === 1 ? ' match' : ' matches') +
            ' · Enter'
          : `${(i + 1).toLocaleString()} of ${matches.length.toLocaleString()}`
    if (i < 0) return
    const view = get('.blob-view')
    const node = view.lastElementChild.firstChild
    const match = pattern.exec(lines[line - 1])
    const offset = offsets[line - 1] - offsets[start - 1] + match.index
    const range = new Range()
    range.setStart(node, offset)
    range.setEnd(node, offset + match[0].length)
    CSS.highlights.set('finder-match', new Highlight(range))
    if (!reveal) return
    const rect = range.getBoundingClientRect()
    const left = view.firstElementChild.getBoundingClientRect().right + 16
    if (
      rect.left < left ||
      rect.right > view.getBoundingClientRect().right - 16
    )
      view.scrollLeft += rect.left - left
  }
  function stepMatch(delta) {
    const { matches, line } = file
    if (!matches.length) return
    const cursor = matchCursor(matches, line)
    return showLine(delta > 0 ? cursor.next : cursor.previous)
  }
  function showLine(line, center = true, anchor = line) {
    if (line < file.start || line > file.end)
      return showAttribution(blameStart(line), line, anchor)
    const view = get('.blob-view')
    file.line = line
    file.anchor = anchor
    const selected = selectedLines(file)
    const label = selectionLabel(selected)
    get('#blobLine').value = selected.range
    get('#blobLine').removeAttribute('aria-invalid')
    const lines = get('#copyLines')
    lines.querySelector('span').textContent = selected.partial
      ? 'Copy visible part'
      : anchor === line
        ? 'Copy line'
        : 'Copy lines'
    lines.title =
      'Copy ' +
      label +
      (selected.partial
        ? ' (last line may be incomplete)'
        : ' (' + (mac ? '⌘' : 'Ctrl+') + 'C)')
    const location = get('#copyLocation')
    if (location) {
      location.title = 'Copy path and ' + label
      location.setAttribute('aria-label', location.title)
    }
    get('#finderError').textContent = ''
    const height = parseFloat(
      getComputedStyle(view.lastElementChild).lineHeight,
    )
    const offset = (line - file.start) * height
    const first = Math.max(selected.first, file.start)
    const last = Math.min(selected.last, file.end)
    const rangeTop = (first - file.start) * height
    const rangeHeight = (last - first + 1) * height
    view.style.setProperty('--line-offset', rangeTop + 'px')
    view.style.setProperty('--line-size', rangeHeight + 'px')
    if (file.attribution) {
      const old = view.querySelector('[tabindex="0"]')
      if (old) old.tabIndex = -1
      const originButton = view.firstElementChild.children[line - file.start]
      originButton.tabIndex = 0
      if (document.activeElement.dataset.origin)
        originButton.focus({ preventScroll: true })
      const origin = file.attribution[line - file.start]
      get('#copyOrigin code').textContent = short(origin.id)
      file.block = file.blocks.findLastIndex((start) => start <= line)
      if (file.blocks.length > 1) {
        get('#originBlock').textContent =
          `Block ${file.block + 1} / ${file.blocks.length}`
      }
      const summary = get('.origin-summary')
      summary.textContent = origin.author + ' · ' + origin.subject
      summary.title = summary.textContent + ' · original line ' + origin.line
    }
    if (
      document.activeElement === view ||
      document.activeElement.dataset.origin
    )
      get('#finderStatus').textContent = 'Selected ' + label
    const padding = parseFloat(getComputedStyle(view).paddingTop)
    const top = offset + padding
    if (center && rangeHeight <= view.clientHeight)
      view.scrollTop =
        padding + rangeTop - (view.clientHeight - rangeHeight) / 2
    else if (center) view.scrollTop = top - (view.clientHeight - height) / 2
    else if (top < view.scrollTop) view.scrollTop = top
    else if (top + height > view.scrollTop + view.clientHeight)
      view.scrollTop = top + height - view.clientHeight
    markMatch(center)
  }
  function goLine() {
    const input = get('#blobLine')
    let selected
    try {
      selected = lineRange(input.value, file.lines.length, file.clipped)
    } catch (error) {
      input.setAttribute('aria-invalid', 'true')
      get('#finderError').textContent = error.message
      input.focus()
      input.select()
      return
    }
    showLine(selected.line, true, selected.anchor)
  }
  function draw() {
    const { term, group } = position
    const q = term.trim().toLowerCase()
    const path = mode === 'tree' && term.includes('/')
    hits = path ? [] : search(items, term)
    if ((mode === 'jump' || mode === 'tree') && context.row?.tree)
      hits = withSnapshotPath(hits, term, mode, group, context.row.id)
    if (mode === 'jump') {
      const input = get('#jumpQuery')
      input.placeholder =
        group === 'file'
          ? 'Find a recent file or enter an exact path from the snapshot root…'
          : input.getAttribute('aria-label')
    }
    if (mode === 'jump' && context.data && /^[a-f0-9]{7,64}$/.test(q))
      hits.unshift({
        label: 'Open local commit ' + q,
        hint: 'Search all objects',
        prefix: q,
        kind: 'ID',
        graphic: 'search',
      })
    if (groups[mode]) {
      const filtered = filterResults(hits, mode, group)
      hits = filtered.hits
      dialog.querySelectorAll('[data-finder-kind]').forEach((button) => {
        const kind = button.dataset.finderKind
        const count = filtered.counts.get(kind) || 0
        button.setAttribute('aria-pressed', String(kind === group))
        button.tabIndex = kind === group ? 0 : -1
        button.querySelector('span').textContent = count.toLocaleString()
      })
    }
    get('#jumpClear').hidden = !term
    position.index = Math.min(position.index, Math.max(0, hits.length - 1))
    paintResults()
    get('#jumpResults').scrollTop = position.scroll
  }
  function row(item, i) {
    const { index } = position
    const compare =
      mode !== 'tree' &&
      item.id &&
      context.data?.head &&
      item.id !== context.data.head
    const kind = mode === 'tree' ? item.hint : item.kind
    const copy =
      item.recent && item.line
        ? 'Copy path and line'
        : mode === 'tree' || item.recent
          ? 'Copy path'
          : item.ref
            ? 'Copy full ref name'
            : 'Copy commit ID'
    const folder = item.kind === 'Recent repository'
    const detail =
      folder ||
      ((item.kind === 'commit' || item.path) && mode === 'jump') ||
      ['actions', 'events', 'stashes'].includes(mode)
    const tab = i === index ? 0 : -1
    return `<div class="jump-item ${i === index ? 'chosen' : ''}" id="jump-${i}">
      <button data-pick="${i}" ${folder ? 'class="jump-folder"' : ''} title="${escape(item.hint)}" tabindex="${tab}">
        ${glyph(item.graphic)}<bdi>${escape(item.label)}</bdi>
        ${detail && item.hint ? `<em>${escape(item.hint)}</em>` : ''}
        ${item.ref && item.ref === context.data.branch ? '<span class="finder-head-ref">HEAD</span>' : ''}
        <small>${escape(kind)}</small>
        ${item.id ? `<code>${short(item.id)}</code>` : ''}</button>
      ${item.id || item.recent ? `<button data-copy-result="${i}" title="${copy}" aria-label="${copy}" tabindex="${tab}">${icon('copy')}</button>` : ''}
      ${compare ? `<button data-compare="${i}" title="Compare with HEAD" aria-label="Compare ${short(item.id)} with HEAD" tabindex="${tab}">${glyph('diff')}</button>` : mode !== 'tree' && item.id ? '<span></span>' : ''}
    </div>`
  }
  function paintResults() {
    const blurb = {
      jump: context.data
        ? 'No results. Try a different name or paste a commit ID.'
        : 'No results. Try a folder name or a setting.',
      actions: 'No matching actions.',
      refs: 'No matching references.',
      events: 'No matching HEAD movements.',
      stashes: 'No matching stashes.',
      tree: 'No matching files.',
    }
    const count = hits.length
    const empty =
      mode === 'jump' && position.group === 'file'
        ? 'Enter a path like src/main.rs or src/main.rs:42, or <button class="link" id="browseSnapshot">browse the snapshot</button>.'
        : position.group
          ? 'No matches in this category. <button class="link" id="showAllResults">Search all categories</button>'
          : blurb[mode]
    const first = pageStart(position.index)
    const end = Math.min(count, first + pageSize)
    get('#jumpResults').innerHTML =
      hits
        .slice(first, end)
        .map((item, i) => row(item, first + i))
        .join('') || `<div class="finder-empty">${empty}</div>`
    const note =
      mode === 'events'
        ? ' · Last 300 local HEAD movements'
        : mode === 'stashes'
          ? ' · Up to 300 stashes'
          : mode === 'tree' && current()?.clipped
            ? ' · Directory truncated'
            : ''
    const paging = count > pageSize
    const compare =
      !paging &&
      mode !== 'tree' &&
      context.data?.head &&
      hits.some(
        (item) => item.prefix || (item.id && item.id !== context.data.head),
      )
    get('.finder-footer').innerHTML =
      `<span>${paging ? `${first + 1}–${end} of ` : ''}${count.toLocaleString()} ${count === 1 ? 'result' : 'results'}${note}</span>
      ${
        paging
          ? `<button class="icon-button" id="jumpPrevious" title="Previous results" aria-label="Previous results" ${first ? '' : 'disabled'}>${glyph('previous')}</button>
      <button class="icon-button" id="jumpMore" title="Next results" aria-label="Next results" ${end === count ? 'disabled' : ''}>${glyph('arrow')}</button>`
          : ''
      }
      <div class="grow"></div><kbd>↑ ↓</kbd> Navigate <kbd>Enter</kbd> ${mode === 'actions' ? 'Choose' : 'Open'} ${compare ? '<kbd>Shift ↵</kbd> Compare' : ''}`
    announceResult()
  }
  function announceResult() {
    const item = hits[position.index]
    const status = get('#finderStatus')
    if (!item) {
      status.textContent = 'No results'
      return
    }
    const name = item.kind === 'Recent repository' ? item.hint : item.label
    status.textContent = [
      `${position.index + 1} of ${hits.length}. ${name}`,
      item.kind,
      mode === 'jump' && (item.kind === 'commit' || item.path) && item.hint,
      item.id && short(item.id),
    ]
      .filter(Boolean)
      .join(', ')
  }
  function move(to) {
    if (!hits.length) return
    const from = position.index
    const focus = document.activeElement
    const index = Math.max(0, Math.min(hits.length - 1, to))
    position.index = index
    if (pageStart(index) !== pageStart(from)) paintResults()
    else {
      const old = get('.jump-item.chosen')
      old.classList.remove('chosen')
      old.querySelectorAll('button').forEach((button) => {
        button.tabIndex = -1
      })
      announceResult()
    }
    const next = get('#jump-' + index)
    next.classList.add('chosen')
    next.querySelectorAll('button').forEach((button) => {
      button.tabIndex = 0
    })
    next.scrollIntoView({ block: 'nearest' })
    if (focus.id !== 'jumpQuery')
      next.querySelector('button').focus({ preventScroll: true })
  }
  function pick(i, compare = false) {
    const item = hits[i]
    if (!item || busy) return
    if (typeof item.open === 'function') {
      dialog.close()
      return item.open()
    }
    if (position.index !== i) move(i)
    if (
      item.recent &&
      positions.preview &&
      item.path === targetPath(positions.preview.file)
    )
      return switchMode('tree')
    remember()
    const revision = position.revision
    return task(
      async (live) => {
        if (mode === 'tree' || item.path) return openEntry(item, live)
        const id = item.prefix ? await api.resolve(item.prefix) : item.id
        if (live())
          go(
            compare && id !== context.data.head && context.data.head
              ? 'compare'
              : 'jump',
            id,
          )
      },
      () =>
        position.revision === revision &&
        position.index === i &&
        hits[i] === item,
    )
  }
  function copy(value, button, message) {
    return task(async (live) => {
      await api.copy(value)
      if (!live() || !button.isConnected) return
      get('#finderStatus').textContent = message
      const mark = button.querySelector('.i-copy')
      if (!mark) return
      mark.classList.replace('i-copy', 'i-check')
      setTimeout(() => mark.classList.replace('i-check', 'i-copy'), 1400)
    })
  }
  function changeQuery(term) {
    // Retyping the same query can bring the same result object back. The new
    // input must still supersede a pending jump, including one from Changes.
    context.location = null
    position.revision++
    position.term = term
    position.index = position.scroll = 0
    if (!items) {
      get('#jumpClear').hidden = !term
      return
    }
    get('#finderError').textContent = ''
    draw()
  }
  function clearQuery() {
    const input = get('#jumpQuery')
    input.value = ''
    input.focus()
    changeQuery('')
  }
  function adjacent(selector, step) {
    const buttons = [...dialog.querySelectorAll(selector)]
    const i = buttons.findIndex((button) => button.ariaPressed === 'true')
    return buttons[(i + step + buttons.length) % buttons.length]
  }
  function stepBlock(step) {
    const { blocks, block } = file
    showLine(blocks[(block + step + blocks.length) % blocks.length])
  }
  function setOriginSearch(open) {
    const toggle = get('#findOrigins')
    const input = get('#originFind')
    toggle.setAttribute('aria-expanded', String(open))
    get('#originTools').hidden = !open
    if (open) {
      updateOrigins(false)
      input.focus()
      input.select()
    } else {
      input.value = ''
      updateOrigins()
      toggle.focus({ preventScroll: true })
    }
  }
  // Blame search is local to the displayed page. Keep all source lines and
  // their gutters aligned, including when no blocks match the query.
  function updateOrigins(follow = true) {
    const { attribution, start, blocks, block } = file
    const query = get('#originFind').value.trim()
    const { matches, lines } = findOrigins(attribution, start, blocks, query)
    file.originHits = matches
    const ids = new Set(matches.map((line) => attribution[line - start].id))
    dialog.querySelectorAll('.line-authors button').forEach((button) => {
      button.classList.toggle('origin-match', ids.has(button.dataset.origin))
    })
    dialog.querySelectorAll('[data-origin-step]').forEach((button) => {
      button.hidden = !matches.length
    })
    get('#originMatches').textContent = !query
      ? ''
      : !matches.length
        ? 'No matches on this page'
        : matches.length +
          (matches.length === 1 ? ' block' : ' blocks') +
          ' · ' +
          lines +
          (lines === 1 ? ' line' : ' lines')
    if (follow && matches.length && !matches.includes(blocks[block]))
      showLine(matches[0])
  }
  function stepOrigin(step) {
    if (!file.originHits?.length) return
    const cursor = matchCursor(file.originHits, file.blocks[file.block])
    showLine(step > 0 ? cursor.next : cursor.previous)
  }
  function focusFind(input) {
    if (input.id === 'blobFind') {
      const selected = document.getSelection()
      const node = get('.blob-view pre:last-child').firstChild
      if (
        !selected.isCollapsed &&
        selected.anchorNode === node &&
        selected.focusNode === node
      ) {
        const text = selected.toString()
        if (text && text.length <= input.maxLength && !/[\r\n]/.test(text)) {
          input.value = text
          updateMatches(true)
        }
      }
    }
    input.focus()
    input.select()
  }
  function sourceKey(event) {
    const { key, target, shiftKey, altKey, ctrlKey, metaKey } = event
    if (
      altKey ||
      !(target.dataset.origin || target.matches('.blob-view')) ||
      (shiftKey && !document.getSelection().isCollapsed)
    )
      return false
    const whole = ctrlKey || metaKey
    if (
      whole &&
      !shiftKey &&
      key.toLowerCase() === 'c' &&
      document.getSelection().isCollapsed
    ) {
      event.preventDefault()
      if (!busy) get('#copyLines').click()
      return true
    }
    let next
    if (key === 'Home') next = whole ? 1 : file.start
    else if (key === 'End') next = whole ? file.lines.length : file.end
    else {
      if (
        whole ||
        !['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(key)
      )
        return false
      const visible = visibleLines()
      const line = Number(target.dataset.line) || visible.line
      const step = key.startsWith('Page') ? visible.page : 1
      next = line + (key.endsWith('Down') ? step : -step)
    }
    event.preventDefault()
    if (!busy)
      showLine(
        Math.min(file.lines.length, Math.max(1, next)),
        false,
        shiftKey ? file.anchor : undefined,
      )
    return true
  }
  dialog.addEventListener('focusin', (event) => {
    if (file && event.target.closest('#finderBody')) file.focus = event.target
  })
  dialog.addEventListener('click', (event) => {
    event.stopPropagation()
    const button = event.target.closest('button')
    if (
      !busy &&
      file &&
      event.detail === 1 &&
      event.target.matches('.blob-view pre') &&
      document.getSelection().isCollapsed
    ) {
      const source = event.target
      const height = parseFloat(getComputedStyle(source).lineHeight)
      const line =
        file.start +
        Math.floor(
          (event.clientY - source.getBoundingClientRect().top) / height,
        )
      if (line >= file.start && line <= file.end) {
        showLine(line, false, event.shiftKey ? file.anchor : line)
        get('.blob-view').focus({ preventScroll: true })
      }
      return
    }
    if (!button) return
    if (button.id === 'finderClose') return dialog.close()
    if (button.id === 'jumpClear') return clearQuery()
    if (busy) return
    const d = button.dataset
    if (d.mode) return switchMode(d.mode)
    if (d.fileStep) return stepFile(d.fileStep)
    if (button.id === 'browseSnapshot') return switchMode('tree')
    if (button.id === 'showAllResults') return selectGroup('')
    if (button.id === 'finderRetry') return switchMode(mode)
    if (d.finderKind !== undefined) return selectGroup(d.finderKind)
    if (d.origin) {
      if (event.shiftKey) return showLine(Number(d.line), false, file.anchor)
      return go('jump', d.origin)
    }
    if (d.start) return showAttribution(Number(d.start), Number(d.start))
    if (d.blockStep) return stepBlock(Number(d.blockStep))
    if (d.originStep) return stepOrigin(Number(d.originStep))
    if (button.id === 'findOrigins')
      return setOriginSearch(get('#originTools').hidden)
    if (button.id === 'originClose') return setOriginSearch(false)
    if (button.id === 'originCurrent') {
      const input = get('#originFind')
      input.value = file.attribution[file.line - file.start].id
      updateOrigins()
      input.focus()
      input.select()
      return
    }
    if (button.id === 'blameFile') return toggleAttribution()
    if (button.id === 'copyOrigin')
      return copy(
        file.attribution[file.line - file.start].id,
        button,
        'Origin ID copied',
      )
    if (button.id === 'folderUp') return back()
    if (d.level !== undefined) {
      if (!current().entries) return switchMode('tree')
      remember()
      stack.length = Number(d.level) + 1
      return showFolder()
    }
    if (d.copyResult !== undefined) {
      const item = hits[Number(d.copyResult)]
      if (mode === 'tree') return copy(targetPath(item), button, 'Path copied')
      if (item.recent)
        return copy(
          item.path + (item.line ? ':' + item.line : ''),
          button,
          item.line ? 'Location copied' : 'Path copied',
        )
      if (item.ref) return copy(item.ref, button, 'Ref name copied')
      return copy(item.id, button, 'Commit ID copied')
    }
    if (d.compare !== undefined) return pick(Number(d.compare), true)
    if (d.pick !== undefined) return pick(Number(d.pick), event.shiftKey)
    if (button.id === 'jumpMore')
      return move(pageStart(position.index) + pageSize)
    if (button.id === 'jumpPrevious')
      return move(pageStart(position.index) - pageSize)
    if (button.id === 'traceFile' && traceable(stack, file))
      return go('trace', targetPath(file))
    if (button.id === 'copyPath')
      return copy(targetPath(file), button, 'Path copied')
    if (button.id === 'copyLocation' && traceable(stack, file))
      return copy(
        targetPath(file) + ':' + selectedLines(file).range,
        button,
        'Copied path and ' + selectionLabel(selectedLines(file)),
      )
    if (button.id === 'copyLines')
      return copy(
        previewText(file),
        button,
        'Copied ' + selectionLabel(selectedLines(file)),
      )
    if (button.id === 'copyObject')
      return copy(file.id, button, 'Object ID copied')
    if (button.id === 'copyBlob')
      return copy(file.text, button, 'Preview text copied')
    if (d.findOption) {
      file[d.findOption] = !file[d.findOption]
      button.setAttribute('aria-pressed', String(file[d.findOption]))
      return updateMatches(true)
    }
    if (button.id === 'blobPrevious') return stepMatch(-1)
    if (button.id === 'blobNext') return stepMatch(1)
    if (button.id === 'goLine') return goLine()
  })
  dialog.addEventListener('input', (event) => {
    if (event.target.id === 'jumpQuery') changeQuery(event.target.value)
    if (event.target.id === 'blobFind') updateMatches()
    if (event.target.id === 'originFind') {
      file.revision++
      updateOrigins()
    }
    if (event.target.id === 'blobLine') {
      file.revision++
      event.target.removeAttribute('aria-invalid')
      get('#finderError').textContent = ''
    }
  })
  dialog.addEventListener('keydown', (event) => {
    if (event.isComposing) return
    const { key, target, shiftKey } = event
    if (file && sourceKey(event)) return
    if (key === 'Tab' && event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault()
      return switchMode(
        adjacent('[data-mode]:enabled', shiftKey ? -1 : 1).dataset.mode,
      )
    }
    if (event.ctrlKey || event.metaKey) {
      if (event.altKey) return
      const command = key.toUpperCase()
      if (shiftKey) {
        if (command === 'F' && file?.attribution) {
          event.preventDefault()
          setOriginSearch(true)
        }
        return
      }
      if (
        (mac ? event.metaKey : event.ctrlKey) &&
        ['K', 'P'].includes(command) &&
        !shortcutOwner(command)
      ) {
        event.preventDefault()
        return switchMode(command === 'K' ? 'actions' : 'jump')
      }
      if (
        command === 'C' &&
        !file &&
        !busy &&
        document.getSelection().isCollapsed &&
        (target.closest('.jump-item') ||
          (target.id === 'jumpQuery' &&
            target.selectionStart === target.selectionEnd))
      ) {
        const copyButton = (
          target.closest('.jump-item') || get('.jump-item.chosen')
        )?.querySelector('[data-copy-result]')
        if (copyButton) {
          event.preventDefault()
          copyButton.click()
        }
        return
      }
      const input =
        key.toLowerCase() === 'f'
          ? get(file ? '#blobFind' : '#jumpQuery')
          : key.toLowerCase() === 'g' && get('#blobLine')
      if (input) {
        event.preventDefault()
        focusFind(input)
      }
      return
    }
    if (key === 'Escape' && target.type === 'search' && target.value) {
      event.preventDefault()
      if (target.id === 'jumpQuery') clearQuery()
      else {
        target.value = ''
        if (target.id === 'originFind') {
          file.revision++
          updateOrigins()
        } else updateMatches()
      }
      return
    }
    if (busy) return
    if (
      file &&
      event.altKey &&
      !shiftKey &&
      ['ArrowUp', 'ArrowDown'].includes(key)
    ) {
      event.preventDefault()
      return stepFile(key === 'ArrowUp' ? 'previous' : 'next')
    }
    if (
      mode === 'tree' &&
      (file || stack.length > 1) &&
      ((event.altKey && key === 'ArrowLeft') ||
        (!event.altKey &&
          key === 'Backspace' &&
          target.id === 'jumpQuery' &&
          !target.value))
    ) {
      event.preventDefault()
      back()
      return
    }
    if (event.altKey) return
    if (
      target.dataset.finderKind !== undefined &&
      ['ArrowLeft', 'ArrowRight'].includes(key)
    ) {
      event.preventDefault()
      const next = adjacent('[data-finder-kind]', key === 'ArrowLeft' ? -1 : 1)
      selectGroup(next.dataset.finderKind, next)
      return
    }
    if (file) {
      if (key === 'Escape' && target.closest('#originTools')) {
        event.preventDefault()
        return setOriginSearch(false)
      }
      if (key === 'F3' && get('#blobFind')) {
        event.preventDefault()
        if (target.id === 'originFind') return stepOrigin(shiftKey ? -1 : 1)
        if (!file.query) return focusFind(get('#blobFind'))
        return stepMatch(shiftKey ? -1 : 1)
      }
      if (key === 'Enter' && target.id === 'originFind') {
        event.preventDefault()
        return stepOrigin(shiftKey ? -1 : 1)
      }
      if (
        file.attribution &&
        file.blocks.length > 1 &&
        !target.matches('input') &&
        (key === '[' || key === ']')
      ) {
        event.preventDefault()
        return stepBlock(key === ']' ? 1 : -1)
      }
      if (key === 'Enter' && ['blobFind', 'blobLine'].includes(target.id)) {
        event.preventDefault()
        return target.id === 'blobFind'
          ? stepMatch(shiftKey ? -1 : 1)
          : goLine()
      }
      return
    }
    const { index } = position
    const visible =
      key === 'PageDown' || key === 'PageUp'
        ? Math.max(
            1,
            Math.floor(
              get('#jumpResults').clientHeight /
                (get('.jump-item')?.offsetHeight || 1),
            ) - 1,
          )
        : 0
    const destination = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      PageDown: index + visible,
      PageUp: index - visible,
      ...(target.closest('.jump-item')
        ? { Home: 0, End: hits.length - 1 }
        : {}),
    }[key]
    if (typeof destination === 'number') {
      event.preventDefault()
      move(destination)
    } else if (key === 'Enter' && target.id === 'jumpQuery') {
      event.preventDefault()
      pick(index, shiftKey)
    }
  })
  dialog.addEventListener('cancel', (event) => {
    if (mode === 'tree' && !busy && (file || stack.length > 1)) {
      event.preventDefault()
      back()
    }
  })
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    if (busy) get('#cancelRead')?.click()
    CSS.highlights.delete('finder-match')
    context = positions = position = file = events = stack = items = hits = null
    dialog.replaceChildren()
  })
  return { open, isOpen: () => dialog.open }
})()
if (typeof module !== 'undefined') module.exports = historyFinder
