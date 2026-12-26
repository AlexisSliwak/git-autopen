'use strict'

// The finder keeps its own state so exploring old snapshots and reflog entries
// never changes the graph, the checked-out branch, or a draft in the editor.
const historyFinder = (() => {
  const pageSize = 120
  const blameSize = 400
  const groups = [
    ['branch', 'Branches'],
    ['remote', 'Remotes'],
    ['tag', 'Tags'],
    ['stash', 'Stash'],
    ['backup', 'Backups'],
  ]
  const groupOf = (item) => (item.kind === 'annotated' ? 'tag' : item.kind)
  const pageStart = (i) => Math.floor(i / pageSize) * pageSize
  const blameStart = (line) =>
    Math.floor((line - 1) / blameSize) * blameSize + 1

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

  // Resolve literal components only after an explicit Open. Pass only
  // returned tree IDs to the engine. Keep the old view intact on failure.
  async function followPath(path, stack, readTree, live) {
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
    for (const [i, name] of parts.entries()) {
      const parent = trail.at(-1)
      const entry = parent.entries.find(
        (row) => !row.lossy && row.name === name,
      )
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
  function findLines(lines, query, start = 1, end = lines.length) {
    const matches = []
    if (!query) return { matches }
    // A literal pattern gives original UTF-16 offsets even for characters
    // whose lowercase form expands to multiple code points.
    const pattern = new RegExp(
      query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      'iu',
    )
    for (let n = start; n <= end; n++)
      if (pattern.test(lines[n - 1])) matches.push(n)
    return { matches, pattern }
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
  if (typeof document === 'undefined')
    return {
      search,
      followPath,
      sourceLines,
      findLines,
      blameStart,
      pageStart,
      traceable,
    }

  const dialog = document.getElementById('finder')
  const get = (selector) => dialog.querySelector(selector)
  const short = (id) => id.slice(0, 8)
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
  const initial = () => ({ term: '', index: 0, scroll: 0, group: '' })
  const targetPath = (item) => snapshotPath(stack, item)
  function go(action, item) {
    const call = context[action]
    dialog.close()
    call(item)
  }
  // Chromium refocuses the opener with the caret at zero. Restore the
  // range synchronously so a selected action sees the original selection.
  function rememberSelection() {
    const field = document.activeElement
    if (field?.selectionStart == null) return
    const { value, selectionStart, selectionEnd, selectionDirection } = field
    function restore() {
      if (dialog.open) return
      field.removeEventListener('focus', restore)
      dialog.removeEventListener('close', restore)
      if (
        document.activeElement === field &&
        field.value === value &&
        field.selectionStart !== null
      )
        field.setSelectionRange(
          selectionStart,
          selectionEnd,
          selectionDirection,
        )
    }
    field.addEventListener('focus', restore)
    dialog.addEventListener('close', restore)
  }
  function open(tab, state) {
    if (dialog.open) return
    context = state
    busy = false
    events = {}
    positions = {}
    stack = []
    file = mode = null
    const modes = context.data ? tabs : tabs.slice(0, 2)
    dialog.innerHTML = `<div class="finder-head">${modes.map(([id, label, graphic]) => `<button data-mode="${id}" ${id === 'tree' && !context.row?.tree ? 'disabled' : ''}>${glyph(graphic)}${label}</button>`).join('')}
      <div class="grow"></div><button class="icon-button" id="finderClose" title="Close" aria-label="Close">${icon('x')}</button></div>
      <div id="finderBody"></div><div class="sr-only" id="finderStatus" role="status"></div>`
    dialog.setAttribute('aria-busy', 'false')
    rememberSelection()
    dialog.showModal()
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
    return `<div class="finder-path">
      ${file || stack.length > 1 ? `<button class="icon-button" id="folderUp" title="${up} (Esc)" aria-label="${up}">${glyph('previous')}</button>` : glyph('commit')}
      <nav class="path-crumbs" aria-label="Snapshot path">${levels.join('<span>/</span>')}</nav>
      ${file || stack.length > 1 ? `<button id="copyPath" class="icon-button" title="Copy path" aria-label="Copy path">${icon('copy')}</button>` : ''}
      </div>`
  }
  function shell() {
    CSS.highlights.delete('finder-match')
    dialog.classList.toggle('file-preview', !!file)
    dialog.setAttribute('aria-label', tabs.find(([id]) => id === mode)[1])
    dialog.querySelectorAll('[data-mode]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.mode === mode))
    })
    const labels = {
      jump: context.data
        ? 'Search commits, refs, recent folders and settings…'
        : 'Search recent folders, pages and settings…',
      actions: 'Find an action…',
      refs: 'Filter branches, tags, remotes and backups…',
      events: 'Search recent HEAD movements…',
      stashes: 'Search saved stashes…',
      tree: 'Filter this folder or enter a path from the snapshot root…',
    }
    get('#finderBody').innerHTML = `
      ${mode === 'tree' ? breadcrumbs() : ''}
      ${file ? '' : `<div class="finder-search">${glyph('search')}<input type="search" spellcheck="false" id="jumpQuery" aria-label="${labels[mode]}" placeholder="${labels[mode]}" value="${escape(position.term)}" autocomplete="off" maxlength="4096" aria-controls="jumpResults"><button class="icon-button" id="jumpClear" title="Clear search (Esc)" aria-label="Clear search" ${position.term ? '' : 'hidden'}>${icon('x')}</button></div>`}
      ${mode === 'refs' ? '<div class="finder-kinds" role="group" aria-label="Filter references"></div>' : ''}
      <div id="finderError" role="alert"></div>
      <div id="jumpResults"></div>
      <div class="finder-footer"></div>`
    const crumbs = get('.path-crumbs')
    if (crumbs) crumbs.scrollLeft = crumbs.scrollWidth
    if (!file) get('#jumpQuery').focus()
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
  function refFilters() {
    const counts = new Map()
    for (const item of items) {
      const kind = groupOf(item)
      counts.set(kind, (counts.get(kind) || 0) + 1)
    }
    counts.set('', items.length)
    get('.finder-kinds').innerHTML = [['', 'All'], ...groups]
      .filter(([kind]) => counts.has(kind))
      .map(
        ([kind, label]) =>
          `<button data-ref-kind="${kind}" aria-pressed="${kind === position.group}">${label}<span>${counts.get(kind).toLocaleString()}</span></button>`,
      )
      .join('')
  }
  function remember() {
    if (mode && !file) position.scroll = get('#jumpResults').scrollTop
  }
  function switchMode(next) {
    if (busy) return
    remember()
    mode = next
    position = positions[mode] ??= initial()
    file = null
    items = hits = []
    const { row, data } = context
    if (mode === 'tree') {
      if (current()?.entries) return showFolder()
      stack = [{ id: row.tree, name: short(row.id), position }]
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
      ]
      items =
        model.page === 'history'
          ? [...local, ...destinations()]
          : [...destinations(), ...local]
    } else if (mode === 'actions') items = actionDestinations()
    else if (mode === 'refs') {
      items = refs()
      refFilters()
    } else if (mode === 'tree' || mode === 'events' || mode === 'stashes') {
      return task(async (live) => {
        const tree = mode === 'tree'
        if (tree || !events[mode]) {
          items = null
          get('#jumpResults').innerHTML =
            '<div class="finder-empty">Reading local history…</div>'
          const stash = mode === 'stashes'
          const result = await (tree
            ? api.tree(row.tree)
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
    }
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
    if (reveal) get('.jump-item.chosen')?.scrollIntoView({ block: 'nearest' })
  }
  function back() {
    if (!file) stack.pop()
    showFolder()
  }
  async function openEntry(item, live) {
    const initialFocus = document.activeElement
    let trail = stack,
      entry = item
    if (item.path) {
      const found = await followPath(
        item.path,
        stack,
        (id) => api.tree(id),
        live,
      )
      if (!live()) return
      trail = found.trail
      entry = found.entry && describe(found.entry)
    } else if (item.kind === 'tree') {
      const result = await api.tree(item.id)
      if (!live()) return
      trail = [...stack, { ...item, ...result }]
      entry = null
    }
    const content = entry?.kind === 'blob' ? await api.blob(entry.id) : null
    if (!live()) return
    stack = trail
    if (item.path) {
      // Back should reveal the containing folder, not another path prompt.
      for (const [i, folder] of stack.entries())
        folder.position = {
          ...initial(),
          reveal: (stack[i + 1] || entry)?.name,
        }
    }
    const focus = document.activeElement
    if (entry) preview(entry, content)
    else showFolder()
    if (
      focus !== initialFocus &&
      focus.isConnected &&
      focus.closest('.finder-head')
    )
      focus.focus({ preventScroll: true })
  }
  function preview(entry, content) {
    const text = content?.text || ''
    file = {
      ...entry,
      text,
      ...sourceLines(text),
      line: 1,
      clipped: content?.clipped,
      start: 1,
      matches: [],
    }
    file.end = file.lines.length
    file.status = content?.clipped
      ? 'Preview limited to 256 KiB'
      : entry.mode === '120000'
        ? 'Link target shown as text'
        : 'Committed snapshot'
    shell()
    const display =
      content === null
        ? 'This submodule points to commit ' + entry.id + '.'
        : content.binary
          ? 'Binary or non-UTF-8 file. Text preview is unavailable.'
          : content.size === 0
            ? 'Empty file'
            : ''
    const copy = content?.clipped ? 'Copy preview' : 'Copy text'
    const trace = traceable(stack, file)
    const modifier = mac ? '⌘' : 'Ctrl+'
    get('#jumpResults').innerHTML = `<div class="blob-head">
      <span>${escape(entry.hint)}${content ? ' · ' + content.size.toLocaleString() + ' bytes' : ''}</span>
      <button id="copyObject" title="Copy object ID ${entry.id}" aria-label="Copy object ID"><code>${short(entry.id)}</code>${icon('copy')}</button>
      <div class="grow"></div>
      ${text ? `<button id="copyBlob" class="button mini quiet">${icon('copy')}${copy}</button>` : ''}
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
          <button id="blobPrevious" class="icon-button" aria-label="Previous matching line" title="Previous matching line (Shift+Enter)" hidden>${glyph('up')}</button>
          <button id="blobNext" class="icon-button" aria-label="Next matching line" title="Next matching line (Enter)" hidden>${glyph('down')}</button>
        </div>
        <label for="blobLine">Line</label><input id="blobLine" inputmode="numeric" autocomplete="off" spellcheck="false" maxlength="8" value="1" aria-label="Go to line" title="Go to line (${modifier}G)">
        <span>of ${file.lines.length.toLocaleString()}</span>
        <button id="goLine" class="icon-button" title="Go to line (Enter)" aria-label="Go to line">${glyph('arrow')}</button>
      </div>
      <div class="blob-view" tabindex="0" aria-label="Committed file contents"><pre aria-hidden="true"></pre><pre dir="ltr"></pre></div>`
      }`
    if (text) paintSource()
    else footer()
    ;(get('.blob-view') || get('#copyPath')).focus({ preventScroll: true })
  }
  function footer() {
    const { start, end, lines, attribution, status } = file
    get('.finder-footer').innerHTML = `${
      attribution
        ? `<button class="button mini quiet" id="copyOrigin" title="Copy originating commit ID" aria-label="Copy originating commit ID">${icon('copy')}<code></code></button>
         <bdi class="origin-summary"></bdi>${file.clipped ? '<span>Preview limited to 256 KiB</span>' : ''}`
        : `<span>${status}</span><div class="grow"></div>`
    }${
      attribution
        ? `<span>Lines ${start}–${end}</span>
      <button class="link" data-page-step="prev" data-start="${Math.max(1, start - blameSize)}" ${start === 1 ? 'disabled' : ''}>Previous</button>
      <button class="link" data-page-step="next" data-start="${end + 1}" ${end === lines.length ? 'disabled' : ''}>Next</button>`
        : '<kbd>Esc</kbd> Back to folder'
    }`
  }
  function paintSource() {
    const view = get('.blob-view')
    const { attribution, start, end, lines } = file
    get('#blameFile')?.setAttribute('aria-pressed', String(!!attribution))
    view.classList.toggle('annotated', !!attribution)
    const find = get('#blobFind')
    find.placeholder = attribution ? 'Find on this page' : 'Find in preview'
    find.setAttribute('aria-label', find.placeholder)
    find.title = find.placeholder + (mac ? ' (⌘F)' : ' (Ctrl+F)')
    if (attribution) {
      const labels = attribution
        .map((item, i) => {
          const repeat = item.id === attribution[i - 1]?.id
          return `<button data-origin="${item.id}" data-line="${start + i}" tabindex="-1" class="${repeat ? 'repeated' : ''}" title="${escape(item.author + ' · ' + item.subject + ' · original line ' + item.line)}" aria-label="Go to ${short(item.id)}, ${escape(item.author)}, line ${i + start}"><code>${short(item.id)}</code><bdi>${escape(item.author)}</bdi><span>${start + i}</span></button>`
        })
        .join('')
      view.innerHTML = `<div class="line-authors" role="group" aria-label="Line origins. Use arrows to navigate and Enter to view a commit.">${labels}</div><pre dir="ltr"></pre>`
    } else {
      view.innerHTML = '<pre aria-hidden="true"></pre><pre dir="ltr"></pre>'
      view.firstElementChild.textContent = lines.map((_, i) => i + 1).join('\n')
    }
    // The source is always one inert text node, even for a matching line.
    view.lastElementChild.textContent = file.text.slice(
      file.offsets[start - 1],
      file.offsets[end],
    )
    footer()
    updateMatches(false)
    showLine(file.line)
  }
  function toggleAttribution() {
    const view = get('.blob-view')
    const height = parseFloat(
      getComputedStyle(view.lastElementChild).lineHeight,
    )
    const padding = parseFloat(getComputedStyle(view).paddingTop)
    const first = (view.scrollTop - padding) / height + file.start
    const visible = view.clientHeight / height
    // Opening blame after scrolling should keep the lines under inspection.
    const line =
      file.line >= first && file.line < first + visible
        ? file.line
        : Math.max(
            file.start,
            Math.min(file.end, Math.floor(first + visible / 2)),
          )
    return showAttribution(file.attribution ? 0 : blameStart(line), line)
  }
  function showAttribution(start, line) {
    const pendingLine = get('#blobLine').value
    const pendingQuery = get('#blobFind').value
    return task(
      async (live) => {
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
      },
      () =>
        get('#blobLine')?.value === pendingLine &&
        get('#blobFind')?.value === pendingQuery,
    )
  }

  function updateMatches(jump = true) {
    const query = get('#blobFind').value
    const result = findLines(file.lines, query, file.start, file.end)
    file.matches = result.matches
    file.pattern = result.pattern
    get('#blobPrevious').hidden = get('#blobNext').hidden =
      file.matches.length < 2
    if (jump) {
      if (file.matches.length) showLine(file.matches[0])
      else markMatch()
    }
  }
  function markMatch() {
    CSS.highlights.delete('finder-match')
    const { line, matches, start, offsets, lines, pattern } = file
    const query = get('#blobFind').value
    const i = matches.indexOf(line)
    get('#blobMatches').textContent = !query
      ? ''
      : !matches.length
        ? 'No matches'
        : i < 0
          ? matches.length.toLocaleString() +
            (matches.length === 1 ? ' match' : ' matches')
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
    const next =
      delta > 0
        ? (matches.find((n) => n > line) ?? matches[0])
        : (matches.findLast((n) => n < line) ?? matches.at(-1))
    showLine(next)
  }
  function showLine(line) {
    if (line < file.start || line > file.end)
      return showAttribution(blameStart(line), line)
    const view = get('.blob-view')
    file.line = line
    get('#blobLine').value = line
    get('#blobLine').removeAttribute('aria-invalid')
    get('#finderError').textContent = ''
    const height = parseFloat(
      getComputedStyle(view.lastElementChild).lineHeight,
    )
    const offset = (line - file.start) * height
    view.style.setProperty('--line-offset', offset + 'px')
    if (file.attribution) {
      const old = view.querySelector('[tabindex="0"]')
      if (old) old.tabIndex = -1
      view.firstElementChild.children[line - file.start].tabIndex = 0
      const origin = file.attribution[line - file.start]
      get('#copyOrigin code').textContent = short(origin.id)
      const summary = get('.origin-summary')
      summary.textContent = origin.author + ' · ' + origin.subject
      summary.title = summary.textContent + ' · original line ' + origin.line
    }
    view.scrollTop =
      offset +
      parseFloat(getComputedStyle(view).paddingTop) -
      (view.clientHeight - height) / 2
    markMatch()
  }
  function goLine() {
    const input = get('#blobLine')
    const line = Number(input.value)
    if (!/^\d+$/.test(input.value) || line < 1 || line > file.lines.length) {
      input.setAttribute('aria-invalid', 'true')
      get('#finderError').textContent =
        `Enter a line from 1 to ${file.lines.length.toLocaleString()}.`
      input.focus()
      input.select()
      return
    }
    showLine(line)
  }
  function draw() {
    const { term, group } = position
    const q = term.trim().toLowerCase()
    hits =
      mode === 'tree' && term.includes('/') && current()?.entries
        ? [
            {
              path: term,
              label: term,
              hint: 'Open from snapshot root',
              kind: 'path',
              graphic: 'folder-open',
            },
          ]
        : search(items, term, group)
    if (mode === 'jump' && context.data && /^[a-f0-9]{7,64}$/.test(q))
      hits.unshift({
        label: 'Open local commit ' + q,
        hint: 'Search all objects',
        prefix: q,
        kind: 'ID',
        graphic: 'search',
      })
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
      mode === 'tree'
        ? 'Copy path'
        : item.ref
          ? 'Copy full ref name'
          : 'Copy commit ID'
    const folder = item.kind === 'Recent repository'
    const detail = folder || ['actions', 'events', 'stashes'].includes(mode)
    const tab = i === index ? 0 : -1
    return `<div class="jump-item ${i === index ? 'chosen' : ''}" id="jump-${i}">
      <button data-pick="${i}" ${folder ? 'class="jump-folder"' : ''} title="${escape(item.hint)}" tabindex="${tab}">
        ${glyph(item.graphic)}<bdi>${escape(item.label)}</bdi>
        ${detail && item.hint ? `<em>${escape(item.hint)}</em>` : ''}
        ${item.ref && item.ref === context.data.branch ? '<span class="finder-head-ref">HEAD</span>' : ''}
        <small>${escape(kind)}</small>
        ${item.id ? `<code>${short(item.id)}</code>` : ''}</button>
      ${item.id ? `<button data-copy-result="${i}" title="${copy}" aria-label="${copy}" tabindex="${tab}">${icon('copy')}</button>` : ''}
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
    const first = pageStart(position.index)
    const end = Math.min(count, first + pageSize)
    get('#jumpResults').innerHTML =
      hits
        .slice(first, end)
        .map((item, i) => row(item, first + i))
        .join('') || `<div class="finder-empty">${blurb[mode]}</div>`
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
      !paging && !['actions', 'tree'].includes(mode) && context.data?.head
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
    get('#finderStatus').textContent = item
      ? `${position.index + 1} of ${hits.length}. ${item.kind === 'Recent repository' ? item.hint : item.label}, ${item.kind}`
      : 'No results'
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
    remember()
    const term = position.term
    return task(
      async (live) => {
        if (mode === 'tree') return openEntry(item, live)
        const id = item.prefix ? await api.resolve(item.prefix) : item.id
        if (live())
          go(
            compare && id !== context.data.head && context.data.head
              ? 'compare'
              : 'jump',
            id,
          )
      },
      () => position.term === term && position.index === i && hits[i] === item,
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
  dialog.addEventListener('click', (event) => {
    event.stopPropagation()
    const button = event.target.closest('button')
    if (!button) return
    if (button.id === 'finderClose') return dialog.close()
    if (button.id === 'jumpClear') return clearQuery()
    if (busy) return
    const d = button.dataset
    if (d.mode) return switchMode(d.mode)
    if (button.id === 'finderRetry') return switchMode(mode)
    if (d.refKind !== undefined) {
      position.group = d.refKind
      refFilters()
      changeQuery(position.term)
      get('#jumpQuery').focus()
      return
    }
    if (d.origin) return go('jump', d.origin)
    if (d.start) return showAttribution(Number(d.start), Number(d.start))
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
    if (button.id === 'copyObject')
      return copy(file.id, button, 'Object ID copied')
    if (button.id === 'copyBlob')
      return copy(file.text, button, 'Preview text copied')
    if (button.id === 'blobPrevious') return stepMatch(-1)
    if (button.id === 'blobNext') return stepMatch(1)
    if (button.id === 'goLine') return goLine()
  })
  dialog.addEventListener('input', (event) => {
    if (event.target.id === 'jumpQuery') changeQuery(event.target.value)
    if (event.target.id === 'blobFind') updateMatches()
    if (event.target.id === 'blobLine') {
      event.target.removeAttribute('aria-invalid')
      get('#finderError').textContent = ''
    }
  })
  dialog.addEventListener('keydown', (event) => {
    if (event.isComposing) return
    const { key, target, shiftKey } = event
    if (event.ctrlKey || event.metaKey) {
      if (event.altKey || shiftKey) return
      const input =
        key.toLowerCase() === 'f'
          ? get(file ? '#blobFind' : '#jumpQuery')
          : key.toLowerCase() === 'g' && get('#blobLine')
      if (input) {
        event.preventDefault()
        input.focus()
        input.select()
      }
      return
    }
    if (key === 'Escape' && target.type === 'search' && target.value) {
      event.preventDefault()
      if (target.id === 'jumpQuery') clearQuery()
      else {
        target.value = ''
        updateMatches()
      }
      return
    }
    if (busy) return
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
    if (file) {
      if (key === 'Enter' && ['blobFind', 'blobLine'].includes(target.id)) {
        event.preventDefault()
        return target.id === 'blobFind'
          ? stepMatch(shiftKey ? -1 : 1)
          : goLine()
      }
      if (target.dataset.origin) {
        const line = Number(target.dataset.line)
        const next = {
          ArrowDown: line + 1,
          ArrowUp: line - 1,
          Home: file.start,
          End: file.end,
        }[key]
        if (typeof next === 'number') {
          event.preventDefault()
          showLine(Math.min(file.end, Math.max(file.start, next)))
          get('.line-authors [tabindex="0"]').focus({ preventScroll: true })
        }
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
