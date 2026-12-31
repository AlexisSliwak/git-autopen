'use strict'

const historyIcons = {
  search: '<circle cx="10.5" cy="10.5" r="6.8"/><path d="m16 16 5 5"/>',
  expand: '<path d="M8 4H4v4m12-4h4v4M4 16v4h4m8 0h4v-4"/>',
  contract: '<path d="M4 8h4V4m8 0v4h4M4 16h4v4m8 0v-4h4"/>',
  edit: '<path d="m4 16-1 5 5-1 12-12-4-4L4 16ZM13.5 6.5l4 4M13 20h8"/>',
  commit: '<circle cx="12" cy="12" r="5"/><path d="M2 12h5m10 0h5"/>',
  merge:
    '<circle cx="6" cy="5" r="2"/><circle cx="18" cy="7" r="2"/><circle cx="6" cy="19" r="2"/><path d="M6 7v10m12-8c0 6-12 1-12 7"/>',
  tag: '<path d="M3 3h9l9 9-9 9-9-9Z"/><circle cx="8" cy="8" r="1.3"/>',
  pin: '<path d="m14 3 7 7-3 1-4 5v3l-9-9h3l5-4zM9 15l-6 6"/>',
  undo: '<path d="M9 4 4 9l5 5M4 9h10a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="m15 4 5 5-5 5m5-5H10a6 6 0 0 0 0 12h3"/>',
  previous: '<path d="M20 12H4m7-7-7 7 7 7"/>',
  file: '<path d="M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h5"/>',
  fold: '<path d="m6 9 6 6 6-6"/>',
  minus: '<path d="M5 12h14"/>',
  grip: '<path stroke-width="3" d="M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01"/>',
  up: '<path d="M12 20V4m-6 6 6-6 6 6"/>',
  down: '<path d="M12 4v16m-6-6 6 6 6-6"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  skip: '<path d="m5 6 6 6-6 6m8-12 6 6-6 6"/>',
  diff: '<path d="M4 8h7M7.5 4.5v7M13 17h7M18 4 6 20"/>',
  filter: '<path d="M3 5h18M6 12h12M10 19h4"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 5 2.2c-1 1-2 1-2 2.8m0 3h.01"/>',
  keyboard:
    '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01m4 0h.01m4 0h.01m4 0h.01M7 14h10"/>',
}
function glyph(name) {
  return Object.hasOwn(historyIcons, name)
    ? `<svg class="glyph" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${historyIcons[name]}</svg>`
    : icon(name)
}
function histButton(action, label, graphic = '', variant = '', extra = '') {
  return `<button type="button" data-h="${action}" class="button mini ${variant}" ${extra}>${graphic ? glyph(graphic) : ''}${escape(label)}</button>`
}
function histIcon(action, label, graphic, extra = '') {
  return `<button type="button" data-h="${action}" class="icon-button" title="${escape(label)}" aria-label="${escape(label)}" ${extra}>${glyph(graphic)}</button>`
}
function htmlOptions(items, value) {
  return items
    .map(
      ([key, label]) =>
        `<option value="${escape(key)}" ${key === value ? 'selected' : ''}>${escape(label)}</option>`,
    )
    .join('')
}
const historyWorkspace = (() => {
  const initial = () => ({
    data: null,
    external: null,
    dismissed: new Set(),
    staleHead: false,
    scope: 'head',
    sourceName: '',
    folded: new Set(),
    order: 'topo',
    filter: '',
    query: '',
    search: '',
    type: 'all',
    refine: null,
    filtersOpen: false,
    matches: null,
    neighbors: null,
    returnFocus: '',
    searchMode: 'loaded',
    selected: new Set(),
    selectionView: null,
    undoSelection: [],
    redoSelection: [],
    range: null,
    anchor: '',
    focus: '',
    details: new Map(),
    refs: new Map(),
    byId: new Map(),
    children: new Map(),
    entries: new Map(),
    layout: { entries: [], width: 1 },
    laneStart: 0,
    visible: [],
    scroll: 0,
    tab: 'details',
    expanded: false,
    showBranch: false,
    branchName: '',
    comparison: null,
    pin: null,
    back: [],
    forward: [],
    editor: null,
    review: null,
    result: null,
    checks: new Map(),
    checked: '',
    issue: '',
    hotkeys: false,
  })
  let s = initial(),
    counter = 0,
    loader,
    scrollFrame
  function reset() {
    clearTimeout(loader)
    counter++
    s = initial()
    model.historyView = null
    changedDraft()
  }
  function session() {
    if (
      !model.preferences?.global.restore ||
      model.pending ||
      model.recoveryDraft ||
      s.editor
    )
      return null
    if (!s.data) return model.historyView
    const saved = bookmark()
    const view = commitGraph.sessionView(
      saved,
      s.data.rows,
      height(),
      (rows) =>
        matchRows({ ...s, ...saved.position, selectionView: null }, rows)
          .matches?.length ?? rows.length,
    )
    if (!view) return null
    return { ...view, pin: s.pin?.id || '', folded: [...s.folded] }
  }
  function bookmark() {
    // Save the last matching commit, even while inspecting a neighboring
    // row or a selection. These temporary views never become saved filters.
    const position = s.selectionView?.position
    const neighbors = position?.neighbors ?? s.neighbors
    return commitGraph.bookmark({ ...s, ...position, ...neighbors })
  }
  function changedDraft() {
    api.draftChanged(!!model.draft?.dirty, !!s.editor)
    scheduleDraft(true)
  }
  async function restoreDraft(saved) {
    // Reload trusted commit data. A changed branch must never retarget edits.
    const request = saved.request
    const data = await api.graph({ ...request, offset: 0, snapshot: '' })
    if (data.branch !== saved.branch || data.head !== saved.tip || data.shallow)
      throw new HistoryDraftMismatch(
        'This draft belongs to ' +
          shortBranch(saved.branch) +
          ' at ' +
          short(saved.tip) +
          '. Reopen that branch and tip, or export the draft to keep the text.',
      )
    const missing = new Set(saved.ids)
    for (const row of data.rows) missing.delete(row.id)
    // New refs can push unchanged selections beyond their old page in All
    // branches. Search to the draft format's limit, still on one snapshot.
    const limit = request.scope === 'all' ? 100000 : saved.count
    while (missing.size && data.more && data.rows.length < limit) {
      const page = await api.graph({
        ...request,
        offset: data.rows.length,
        snapshot: data.snapshot,
      })
      if (!page.rows.length || page.snapshot !== data.snapshot)
        throw new Error(
          'History changed while recovering your draft. Refresh history and retry.',
        )
      const rows = page.rows.slice(0, limit - data.rows.length)
      for (const row of rows) missing.delete(row.id)
      data.rows.push(...rows)
      data.more = page.more || rows.length < page.rows.length
    }
    const editor = historyEditor.restore(saved, data.rows)
    if (editor.scope !== 'all') {
      await historyEditor.readRow(editor, editor.scope)
    } else if (editor.rows.length === 1) {
      const full = await historyEditor.readRow(editor, editor.rows[0].id)
      if (editor.operation === 'split' || editor.paths.size) {
        editor.files = await historyEditor.splitFiles(full)
        const current = new Set(
          editor.files.flatMap((f) => [f.path, f.from]).filter(Boolean),
        )
        if (
          [...editor.paths].some((value) => !current.has(value)) ||
          editor.files.some(
            (file) =>
              file.from &&
              editor.paths.has(file.from) !== editor.paths.has(file.path),
          )
        )
          throw new HistoryDraftMismatch(
            'The split files changed. Export your draft and review the file selection again.',
          )
      }
    }
    clearTimeout(loader)
    counter++
    model.historyView = null
    s = {
      ...initial(),
      ...request,
      data,
      editor,
      tab: 'edit',
      search: request.query,
      searchMode: request.filter || 'loaded',
      focus: saved.ids[0],
      selected: new Set(saved.ids),
      expanded: innerWidth < 990,
    }
    if (editor.rows.length === 1) retain(editor.rows[0])
    index()
  }
  async function discard() {
    return !s.editor?.dirty || (await api.discardHistory())
  }
  function savedProfileChanged() {
    historyEditor.endReview(s)
    clearChecks()
    filter()
  }
  function clearChecks(state = s) {
    state.checks = new Map()
    state.checked = ''
    if (['verified', 'unverified'].includes(state.type)) state.type = 'all'
  }
  const current = () => s.details.get(s.focus) || s.byId.get(s.focus)
  const atBoundary = (id) => s.byId.get(id)?.flags.includes('shallow')
  function retain(item) {
    if (s.details.size >= 32) s.details.delete(s.details.keys().next().value)
    s.details.set(item.id, item)
  }
  function index(state = s) {
    state.byId = new Map()
    state.children = new Map()
    for (const row of state.data.rows) {
      state.byId.set(row.id, row)
      if (row.flags.includes('shallow')) continue
      for (const parent of row.parents) {
        if (!state.children.has(parent)) state.children.set(parent, [])
        const list = state.children.get(parent)
        if (list.at(-1) !== row) list.push(row)
      }
    }
    indexRefs(state)
  }
  function branchCreated(name, tip) {
    if (!s.data) return
    // A confirmed branch can be shown immediately, including during edits.
    // Keep the original Git snapshot so a later page still checks every ref.
    const fullName = 'refs/heads/' + name
    const refs = s.data.refs.slice()
    const existing = refs.findIndex((ref) => ref.name === fullName)
    if (refs[existing]?.id === tip) return
    refs[existing < 0 ? refs.length : existing] = {
      name: fullName,
      id: tip,
      kind: 'branch',
    }
    const added = (s.data.added || []).filter((ref) => ref.name !== fullName)
    added.push({ name: fullName, tip })
    s.data = { ...s.data, refs, added }
    indexRefs()
  }
  function indexRefs(state = s) {
    state.sources = commitGraph.sources(
      state.data,
      state.scope,
      state.sourceName,
    )
    state.sourceName = state.sources.active?.name || ''
    state.refs = new Map()
    for (const ref of state.data.refs) {
      if (!state.refs.has(ref.id)) state.refs.set(ref.id, [])
      state.refs.get(ref.id).push(ref)
    }
    for (const list of state.refs.values())
      list.sort(
        (a, b) =>
          Number(b.name === state.data.branch) -
          Number(a.name === state.data.branch),
      )
    filter(state)
  }
  function hasCriteria(refine) {
    return !!(refine?.person.trim() || refine?.from || refine?.through)
  }
  function highlightPattern(text) {
    const term = text?.trim()
    return term ? new RegExp(RegExp.escape(term), 'iu') : null
  }
  function highlighted(value, pattern) {
    // Bound the number of marks per row, even for a very long subject.
    const hit = pattern?.exec(value)
    if (!hit) return escape(value)
    return (
      escape(value.slice(0, hit.index)) +
      '<mark>' +
      escape(hit[0]) +
      '</mark>' +
      escape(value.slice(hit.index + hit[0].length))
    )
  }
  function matchRows(state, rows) {
    const query =
      state.selectionView?.search ??
      (state.searchMode === 'loaded' ? state.search : '')
    const kind = state.selectionView ? 'all' : state.type
    const refine = state.selectionView ? null : state.refine
    const filtered = kind !== 'all' || !!query.trim() || hasCriteria(refine)
    const matches = !filtered
      ? null
      : commitGraph.filter(
          rows,
          query,
          kind,
          state.refs,
          model.repo?.profile,
          state.checks,
          { ...refine, utc: state.dates === 'utc' },
        )
    return { matches, query, refine }
  }
  function filter(state = s) {
    if (!state.data) return
    const rows = state.selectionView ? selectedRows(state) : state.data.rows
    state.dates = model.preferences.effective.dates
    const { matches, query, refine } = matchRows(state, rows)
    state.matches = matches
    if (!state.matches?.length) state.neighbors = null
    state.visible = state.neighbors ? rows : (state.matches ?? rows)
    state.highlight = highlightPattern(query)
    state.personHighlight = highlightPattern(refine?.person) || state.highlight
    const settings = {
      more: state.data.more,
      first: state.order === 'first',
      filtered:
        !!state.selectionView ||
        !!state.query ||
        (!!matches && !state.neighbors),
      laneStart: state.laneStart,
    }
    state.layout = commitGraph.layout(state.visible, settings)
    if (state.laneStart >= state.layout.width && state.laneStart) {
      state.laneStart = 0
      state.layout = commitGraph.layout(state.visible, {
        ...settings,
        laneStart: 0,
      })
    }
    state.entries = new Map()
    for (const entry of state.layout.entries)
      state.entries.set(entry.row.id, entry)
    if (state.neighbors)
      state.matches.forEach((row, i) => {
        state.entries.get(row.id).match = i + 1
      })
    // A temporary filter can hide the inspected row. Revisit it when
    // possible unless the user has chosen another result in the meantime.
    const restore = state.entries.has(state.returnFocus)
    if (!state.editor && (restore || !state.entries.has(state.focus))) {
      const id = restore ? state.returnFocus : state.visible[0]?.id || ''
      if (restore) state.returnFocus = ''
      if (id === state.focus) return
      state.focus = id
      state.comparison = null
      state.showBranch = false
      state.branchName = ''
      if (state.tab === 'files') state.tab = 'details'
    }
  }
  function restorePages(saved, data) {
    return commitGraph.restorePages(saved, data, (request) => {
      document.querySelector('.busy-line span').textContent =
        `Restoring history · ${request.offset.toLocaleString()} of ${saved.count.toLocaleString()}`
      return api.graph(request)
    })
  }
  function olderMatch(page, added) {
    // A commit can first qualify as empty when a later page supplies its
    // parent. Include children on both sides of the old page boundary.
    const candidates =
      s.type === 'empty'
        ? added.concat(page.flatMap((row) => s.children.get(row.id) || []))
        : page
    return matchRows(s, candidates).matches.length
  }
  async function load(
    append = false,
    patch = {},
    direction = '',
    sourceName = '',
  ) {
    if (!model.repo) return
    clearTimeout(loader)
    counter++
    const options = {
      scope: s.scope,
      order: s.order,
      filter: s.filter,
      query: s.query,
      offset: append ? s.data.rows.length : 0,
      snapshot: append ? s.data.snapshot : '',
      ...patch,
    }
    const older = direction === 'older'
    const many = direction === 'many'
    const saved = ['back', 'forward'].includes(direction) && s[direction].at(-1)
    const previous =
      direction === 'refresh' && s.data && !s.editor && bookmark()
    let page = 0
    const located =
      direction === 'reveal' &&
      (await commitGraph.locateCommit(options, s.focus, (request) => {
        document.querySelector('.busy-line span').textContent =
          request.scope === s.scope
            ? 'Finding commit in history · Page ' + ++page + ' of 10'
            : 'Opening history from the matching commit…'
        return api.graph(request)
      }))
    if (located) options.scope = located.scope
    const data = append
      ? await commitGraph.morePages(
          s.data,
          options,
          (request) => {
            if (older || many)
              document.querySelector('.busy-line span').textContent =
                (older ? 'Finding older matches' : 'Loading more history') +
                ' · Page ' +
                ++page +
                ' of 10'
            return api.graph(request)
          },
          older ? olderMatch : undefined,
          many ? 10 : undefined,
        )
      : located
        ? located.data
        : await api.graph(options)
    const restore = saved && (await restorePages(saved, data))
    // Selection undo can name any loaded row. Keep it on a manual refresh
    // only when the snapshot and every previously loaded ID match in order.
    const keepPosition =
      previous &&
      (await restorePages(previous, data)) &&
      data.rows.every((row, i) => row.id === s.data.rows[i].id)
    // Publish the new graph and navigation stacks only after all reads
    // succeed. A canceled or failed detail read must leave drafts intact.
    const same = s.data?.head === data.head && s.data?.branch === data.branch
    const next = { ...s, back: s.back.slice(), forward: s.forward.slice() }
    if (!append) {
      if (
        next.data &&
        (saved ||
          (sourceName && sourceName !== next.sourceName) ||
          ['scope', 'order', 'filter', 'query'].some(
            (field) => s[field] !== options[field],
          ))
      ) {
        const stack = direction === 'back' ? next.forward : next.back
        stack.push(bookmark())
        if (stack.length > 12) stack.shift()
        if (saved) next[direction].pop()
        else next.forward = []
      }
      if (!keepPosition) {
        next.scroll = 0
        next.laneStart = 0
        next.selected = new Set()
        next.selectionView = null
        next.neighbors = null
        next.undoSelection = []
        next.redoSelection = []
        next.anchor = ''
        next.returnFocus = ''
      }
      next.range = null
      if (saved || located || Object.hasOwn(patch, 'scope')) {
        next.refine = null
        next.filtersOpen = false
      }
      next.comparison = null
      clearChecks(next)
      next.review = null
      next.editor = null
      next.staleHead = false
      next.external = null
      next.dismissed = new Set()
      next.showBranch = false
      next.branchName = ''
      next.issue = ''
      next.tab = 'details'
      next.expanded = false
      if (located) {
        next.focus = next.anchor = s.focus
        if (options.scope !== s.scope) next.sourceName = ''
      } else if (patch.scope === 'head') next.focus = data.head
      else if (
        !same ||
        options.scope !== next.scope ||
        (previous && !keepPosition)
      )
        next.focus = ''
      next.details = new Map()
    }
    if (Object.hasOwn(patch, 'scope')) next.sourceName = sourceName
    Object.assign(next, {
      scope: options.scope,
      order: options.order,
      filter: options.filter,
      query: options.query,
      data,
    })
    if (!append && !options.query && patch.query === '') {
      next.search = ''
      next.searchMode = 'loaded'
      next.type = 'all'
    }
    if (!append && options.query && patch.query) {
      next.search = options.query
      next.searchMode = options.filter
      next.type = 'all'
    }
    if (restore) {
      Object.assign(next, saved.position)
      next.filtersOpen = !!next.refine
    } else if (saved || (previous && !keepPosition && s.selected.size))
      next.issue =
        'Refs or results changed. Showing current history with the old selection cleared.'
    index(next)
    const hit = older && next.matches.find((row, i) => row !== s.matches[i])
    const focus = hit?.id || next.focus
    const detail =
      focus && !next.details.has(focus) ? await api.detail(focus) : null
    s = next
    if (detail) retain(detail)
    if (model.repo.branch !== shortBranch(data.branch)) {
      model.repo.branch = shortBranch(data.branch)
      resetPlan()
    }
    changedDraft()
    return hit?.id
  }
  async function open() {
    if (!model.repo) return
    if (s.data) {
      if (
        s.dates !== model.preferences.effective.dates &&
        (s.refine?.from || s.refine?.through)
      ) {
        filter()
        if (!s.editor && s.focus) {
          alignFocus()
          if (!s.details.has(s.focus)) retain(await api.detail(s.focus))
        }
      }
      return
    }
    const saved = session()
    model.historyView = null
    if (!saved) return load()
    try {
      const data = await api.graph({
        ...saved.request,
        offset: 0,
        snapshot: '',
      })
      if (await restorePages(saved, data)) {
        const pinned =
          saved.pin &&
          (data.rows.find((row) => row.id === saved.pin) ||
            (await api.detail(saved.pin)))
        s = {
          ...initial(),
          ...saved.request,
          ...saved.position,
          filtersOpen: !!saved.position.refine,
          selected: new Set(saved.position.selected),
          folded: new Set(saved.folded),
          pin: pinned ? comparisonPin(pinned) : null,
          data,
        }
        index()
        if (s.focus) retain(await api.detail(s.focus))
        return
      }
    } catch (error) {
      if (error.message === 'Read canceled.') throw error
      // A previously reachable tip or comparison pin can disappear.
      s = initial()
    }
    await load()
    s.issue =
      'The previous view no longer matches this history. Showing the current branch with the selection cleared.'
  }
  function rowSubject(row) {
    // Full details can arrive between focus and Copy. Use the same
    // bounded subject the graph shows for both single and batch copies.
    const shown = s.byId.get(row.id) || row
    return commitGraph.subject(shown.message)
  }
  function comparisonPin(row) {
    return { id: row.id, subject: rowSubject(row) }
  }
  function invalidate(
    reason = 'The branch was rewritten. Discard the old draft and refresh history.',
  ) {
    if (s.editor) {
      s.staleHead = true
      historyEditor.endReview(s)
      s.issue = reason
    } else reset()
  }
  function checkHead(branch, tip) {
    if (s.data && (s.data.branch !== branch || s.data.head !== tip))
      invalidate(
        'The branch or tip changed. Your edits are intact. Check the current branch and tip before reviewing again.',
      )
  }
  // A focus check owns only the notice. The loaded rows, editor and reviewed
  // plan stay bound to the original graph until an explicit user action.
  async function observe() {
    if (!s.data || model.busy || model.pending || s.staleHead) return
    const { data, scope, order, filter, query, editor, review } = s
    const operation = editor?.operation
    const { repo, review: signing, activity } = model
    try {
      const current = await api.graphSnapshot({
        scope,
        order,
        filter,
        query,
        added: data.added,
      })
      if (
        !current ||
        model.busy ||
        model.activity !== activity ||
        model.repo !== repo ||
        s.data !== data ||
        s.editor !== editor ||
        s.editor?.operation !== operation ||
        s.review !== review ||
        model.review !== signing
      )
        return
      s.external = commitGraph.changed(data, current, s.dismissed)
        ? current
        : null
      externalNotice()
    } catch {
      // A failed background check is not a reason to interrupt editing.
    }
  }
  function externalNotice() {
    const notice = document.querySelector('#externalChange')
    if (!notice) return
    notice.hidden = !s.external
    if (!s.external) return
    const protect = !!(s.editor || s.review || model.review)
    const moved =
      s.data.head !== s.external.head || s.data.branch !== s.external.branch
    const detail = protect
      ? (moved ? 'The branch or tip moved. ' : 'Other refs changed. ') +
        (s.editor ? 'Your edits are intact. ' : 'Your review is intact. ') +
        'Git Autopen rechecks the branch and tip before applying changes.'
      : 'Refresh to see the latest commits and refs.'
    const message = notice.querySelector('span')
    if (message.textContent !== detail) message.textContent = detail
    notice.querySelector('[data-h=refreshExternal]').hidden = protect
  }
  function reload(patch, sourceName = '') {
    return run('Reading local history…', async () => {
      if (!(await discard())) return
      await load(false, patch, patch ? '' : 'refresh', sourceName)
    })
  }
  function travel(direction) {
    const saved = s[direction].at(-1)
    if (!saved) return
    return run('Restoring history…', async () => {
      if (await discard()) await load(false, saved.request, direction)
    })
  }
  async function revealResult() {
    if (!s.focus || !s.query || s.editor || s.selectionView) return
    const { scope, focus } = s
    await run('Finding commit in history…', () =>
      load(false, { query: '', filter: '' }, 'reveal'),
    )
    if (model.error || model.page !== 'history') return
    focusRow(focus, { center: true })
    if (s.scope !== scope)
      toast(
        'Outside the first 10 pages. Showing history from ' +
          short(focus) +
          '.',
      )
  }
  function refName(ref) {
    return ref.name
      .replace(/^refs\/(?:heads|tags|remotes|git-autopen\/backups)\//, '')
      .replace(/^refs\/stash$/, 'stash')
  }
  function refBadges(row, limit = 3) {
    const refs = s.refs.get(row.id) || []
    const parts = refs
      .slice(0, limit)
      .map(
        (ref) =>
          `<span class="ref-badge ${escape(ref.kind)} ${ref.name === s.data.branch ? 'current' : ''}" title="${escape(ref.name)}">${glyph(ref.kind === 'tag' || ref.kind === 'annotated' ? 'tag' : ref.kind === 'backup' ? 'archive' : 'git-branch')}<bdi>${escape(refName(ref))}</bdi></span>`,
      )
    if (refs.length > limit)
      parts.push(
        `<span class="ref-badge" title="${escape(
          refs
            .slice(limit)
            .map((r) => r.name)
            .join('\n'),
        )}">+${refs.length - limit}</span>`,
      )
    return parts.join('')
  }
  // The virtualized graph formats each visible timestamp twice per paint.
  const dateFormats = new Map()
  function date(value, short = false) {
    const t = commitGraph.timestamp(value)
    if (!t) return 'Unknown date'
    const utc = model.preferences.effective.dates === 'utc'
    const key = (utc ? 'utc' : 'local') + (short ? '-date' : '-time')
    if (dateFormats.has(key)) return dateFormats.get(key).format(t)
    const opts = {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      ...(utc ? { timeZone: 'UTC' } : {}),
    }
    if (!short)
      Object.assign(opts, {
        hour: '2-digit',
        minute: '2-digit',
        timeZoneName: 'short',
      })
    const formatter = new Intl.DateTimeFormat(undefined, opts)
    dateFormats.set(key, formatter)
    return formatter.format(t)
  }
  const short = (id) => id.slice(0, 8)
  function initials(name) {
    const parts = name.trim().split(/\s+/u)
    return (
      ([...parts[0]][0] || '?') + (parts.length > 1 ? [...parts.at(-1)][0] : '')
    )
  }
  function avatar(name) {
    const color = [...name].reduce((v, c) => (v * 31 + c.codePointAt(0)) % 7, 0)
    return `<span class="avatar av-${color}" aria-hidden="true">${escape(initials(name).toLocaleUpperCase())}</span>`
  }
  function headName() {
    return shortBranch(s.data.branch) || 'Detached HEAD'
  }
  function scopeName() {
    if (s.scope === 'head') return headName()
    if (s.scope === 'all') return 'All branches and tags'
    if (s.sources.active) return refName(s.sources.active)
    return s.scope === s.data.head ? 'HEAD' : short(s.scope)
  }
  function overview() {
    if (!s.data) return null
    const row = current()
    return {
      branch: s.data.branch,
      head: s.data.head,
      scope: scopeName(),
      sourceName: s.sourceName,
      focus: s.focus,
      subject: row ? rowSubject(row) : '',
      selected: s.selected.size,
      loaded: s.data.rows.length,
      visible: s.visible.length,
      more: s.data.more,
      stale: s.staleHead,
    }
  }
  function scopeOptions() {
    const { groups, active } = s.sources
    let text = htmlOptions(
      [
        ['head', headName()],
        ['all', 'All branches and tags'],
      ],
      s.scope,
    )
    for (const [label, list] of groups) {
      if (list.length)
        text += `<optgroup label="${label}">${list
          .map(
            (ref) =>
              `<option value="${ref.id}" data-ref="${escape(ref.name)}" ${active === ref ? 'selected' : ''}>${escape(refName(ref))}</option>`,
          )
          .join('')}</optgroup>`
    }
    if (!active && !['head', 'all'].includes(s.scope))
      text += `<option value="${s.scope}" selected>${escape(scopeName())}</option>`
    return text
  }
  function sources() {
    if (!s.data) return ''
    const { groups, active } = s.sources
    const item = (id, name, graphic, ref) => {
      const selected = ref ? active === ref : s.scope === id
      const source = `<button type="button" class="source" data-h="source" data-id="${id}" data-ref="${escape(ref?.name)}" title="${escape(ref?.name || name)}" ${selected ? 'aria-current="true"' : ''}>
        ${glyph(graphic)}<bdi>${escape(name)}</bdi>${id === 'head' && s.data.branch ? '<span class="source-head">HEAD</span>' : ''}</button>`
      const tip = ref?.id || (id === 'head' && s.data.head)
      if (!tip || s.editor) return source
      return `<div class="source-row">${source}${histIcon('compareRef', 'Compare ' + (ref?.name || name) + ' with the focused commit', 'diff', `data-id="${tip}"`)}</div>`
    }
    let text = `<div class="sources-head"><span class="section-label">Browse refs</span>${histIcon('refs', 'Find a reference', 'search')}</div>
       ${item('all', 'All branches and tags', 'merge')}
       ${s.data.branch ? '' : item('head', headName(), 'commit')}`
    for (const [label, list] of groups) {
      const branch = label === 'Branches' && !!s.data.branch
      if (!list.length && !branch) continue
      // Keep the sidebar bounded even in repositories with thousands of tags.
      const visible = list.slice(0, 8)
      if (active && !visible.includes(active) && list.includes(active))
        visible[visible.length - 1] = active
      const folded = s.folded.has(label)
      text += `<button type="button" class="source-group" data-h="fold" data-group="${label}" aria-expanded="${!folded}">
        ${glyph('fold')}${label}<span>${list.length + Number(branch)}</span></button>
        <div ${folded ? 'hidden' : ''}>
          ${branch ? item('head', headName(), 'git-branch') : ''}
          ${visible.map((ref) => item(ref.id, refName(ref), ['tag', 'annotated'].includes(ref.kind) ? 'tag' : ['stash', 'backup'].includes(ref.kind) ? 'archive' : 'git-branch', ref)).join('')}
          ${list.length > visible.length ? histButton('refs', 'Find all refs…', 'search', 'quiet') : ''}
        </div>`
    }
    return text
  }
  function sourceKey(rail, event) {
    if (event.shiftKey || event.metaKey || event.ctrlKey) return false
    const compare = event.target.dataset.h === 'compareRef'
    const row = compare ? event.target.previousElementSibling : event.target
    const right = event.key === 'ArrowRight'
    if (right || event.key === 'ArrowLeft') {
      if (row.dataset.h === 'fold') {
        const group = row.nextElementSibling
        const expanded = !group.hidden
        if (right !== expanded) row.click()
        else if (right) group.querySelector('.source')?.focus()
      } else if (right) {
        const action = row.nextElementSibling
        if (action?.matches('[data-h=compareRef]:enabled')) action.focus()
      } else if (compare) row.focus()
      else row.closest('.source-group + div')?.previousElementSibling.focus()
      return true
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key))
      return false
    // Visit each visible row once. Right enters its comparison action.
    const rows = Array.from(
      rail.querySelectorAll('button:enabled:not([data-h=compareRef])'),
    ).filter((button) => !button.closest('[hidden]'))
    const index = rows.indexOf(row)
    const next = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: rows.length - 1,
    }
    rows[next[event.key]]?.focus()
    return true
  }
  function header() {
    const navigation =
      s.back.length || s.forward.length
        ? `<div class="graph-nav">
      ${histIcon('back', 'Previous history view · Alt+←', 'previous', s.back.length ? '' : 'data-block')}
      ${histIcon('forward', 'Next history view · Alt+→', 'arrow', s.forward.length ? '' : 'data-block')}
    </div>`
        : ''
    const signing = model.repo.profile
      ? ['preview', 'Preview history signing', 'fingerprint']
      : ['profile', 'Set up signing profile', 'key-round']
    return `<div class="history-name"><h1 tabindex="-1">History</h1>${navigation}</div><span class="grow"></span>
      <div class="hero history-commands">${s.data ? histButton('finder', 'Go to', 'search', 'quiet') : goToButton()}${actionsButton()}${s.data ? histIcon('reflog', 'Recent HEAD movements · Reflog', 'history') : ''}${histIcon('help', 'Keyboard shortcuts', 'help')}${histIcon('reload', 'Refresh history', 'refresh-cw')}
      <button type="button" class="button mini" data-action="${signing[0]}" aria-label="${signing[1]}" title="${signing[1]}">${icon(signing[2])}<span>${signing[1]}</span></button></div>`
  }
  function searchView() {
    if (s.selectionView)
      return `<div class="graph-tools selection-tools">
        ${histButton('resumeGraph', 'Back to graph', 'previous', 'quiet')}
        <form class="commit-search" id="commitSearch">${glyph('search')}<input type="search" id="historyQuery" aria-label="Search selected commits" maxlength="4096" placeholder="Search selected commits…" title="Use ↑ and ↓ to inspect matches" value="${escape(s.selectionView.search)}"></form>
        ${histButton('copySelection', 'Copy selected IDs', 'copy', '', 'title="Copy IDs for all selected commits, including hidden rows"')}
      </div>`
    const hint =
      {
        loaded: 'Search commits…',
        path: 'Exact file or folder path…',
        follow: 'File path, following renames…',
        code: 'Exact text added or removed…',
      }[s.searchMode] || 'Search full history…'
    return `<div class="graph-tools"><label class="scope-control" title="Browse a branch, tag or backup">${icon('git-branch')}<select aria-label="History source" id="historyScope">${scopeOptions()}</select></label>
    <form class="commit-search" id="commitSearch">${glyph('search')}<input type="search" aria-label="Search commits" id="historyQuery" maxlength="4096" placeholder="${hint}" title="${s.searchMode === 'loaded' ? 'Search loaded commits, people and refs · ↑ and ↓ inspect matches' : hint}" value="${escape(s.search)}">
      <select id="historySearchMode" aria-label="Search field" title="Search loaded commits or press Enter to search Git history">${htmlOptions(
        [
          ['loaded', 'Loaded'],
          ['grep', 'Messages'],
          ['author', 'Authors'],
          ['committer', 'Committers'],
          ['path', 'File path'],
          ['follow', 'With renames'],
          ['code', 'Code changes'],
        ],
        s.searchMode,
      )}</select>
      ${s.searchMode === 'loaded' ? '' : `<button class="icon-button" aria-label="Search full history" type="submit">${glyph('arrow')}</button>`}</form>
      <select id="historyKind" aria-label="Filter loaded commits">${htmlOptions(
        [
          ['all', 'All commits'],
          ['mine', 'My commits'],
          ['merges', 'Merges'],
          ['signed', 'Signed'],
          ...(s.checks.size
            ? [
                ['verified', 'Verified'],
                ['unverified', 'Needs review'],
              ]
            : []),
          ['unsigned', 'Unsigned'],
          ['refs', 'With refs'],
          ['roots', 'Roots'],
          ['empty', 'Empty'],
        ],
        s.type,
      )}</select>
      <select id="historyOrder" aria-label="History order">${htmlOptions(
        [
          ['topo', 'Topology'],
          ['date', 'Commit date'],
          ['first', 'First parent'],
        ],
        s.order,
      )}</select>
      ${histButton('filters', 'Filters', 'filter', 'quiet', 'aria-controls="historyFilters"')}
    </div>
    <div class="graph-tools history-filters" role="group" aria-label="Filter loaded commits" id="historyFilters" hidden>
      <div class="filter-person">
        <select id="historyRole" aria-label="Person and date to show" title="Filter and display the author or committer and their date">
          <option value="author">Author</option><option value="committer">Committer</option>
        </select>
        <input type="search" id="historyPerson" aria-label="Filter by name or email" title="Match a name or email · ↑ and ↓ inspect matches" placeholder="Name or email" maxlength="4096" autocomplete="off" spellcheck="false">
      </div>
      <div class="filter-days">
        <select id="historyDates" aria-label="Date shortcuts" title="Set dates for the displayed author or committer">
          <option value="">Dates…</option>
          <option value="focused">Focused commit’s day</option>
          <option value="selection">Selection date range</option>
          <option value="today">Today</option>
          <option value="yesterday">Yesterday</option>
          <option value="week">Last 7 days</option>
          <option value="month">Last 30 days</option>
          <option value="thisMonth">This month to date</option>
          <option value="lastMonth">Previous month</option>
          <option value="clear">Clear dates</option>
        </select>
        <label>From <input type="date" id="historyFrom" max="9999-12-31"></label>
        <label>Through <input type="date" id="historyThrough" max="9999-12-31"></label>
      </div>
      <div class="filter-summary">
        <div><span id="filteredCount" role="status"></span><span>${model.preferences.effective.dates === 'utc' ? 'UTC' : 'Local time'}</span></div>
        ${histButton('resetFilters', 'Clear', 'x', 'quiet', 'aria-label="Clear person and date filters"')}
      </div>
    </div>`
  }
  function updateFilters() {
    const group = document.getElementById('historyFilters')
    if (!group) return
    const {
      role = 'author',
      person = '',
      from = '',
      through = '',
    } = s.refine || {}
    group.hidden = !s.filtersOpen
    const toggle = document.querySelector('[data-h=filters]')
    toggle.setAttribute('aria-expanded', String(s.filtersOpen))
    toggle.toggleAttribute('data-active', hasCriteria(s.refine))
    toggle.title = [
      'Filter loaded commits by person and date',
      person && (role === 'author' ? 'Author ' : 'Committer ') + person,
      from && 'From ' + from,
      through && 'Through ' + through,
    ]
      .filter(Boolean)
      .join(' · ')
    const committer = role === 'committer'
    document.getElementById('graphRole').textContent = committer
      ? 'Committer'
      : 'Author'
    document.getElementById('graphDate').title = committer
      ? 'Committer date'
      : 'Author date'
    for (const [id, value] of Object.entries({
      historyRole: role,
      historyPerson: person,
      historyFrom: from,
      historyThrough: through,
    })) {
      const input = document.getElementById(id)
      if (input.value !== value) input.value = value
    }
    const count = document.getElementById('filteredCount')
    count.textContent =
      (s.matches ?? s.visible).length.toLocaleString() +
      ' of ' +
      s.data.rows.length.toLocaleString() +
      ' loaded'
    const inverted = !!(through && from > through)
    for (const field of group.querySelectorAll('[type=date]'))
      field.setAttribute(
        'aria-invalid',
        String(inverted || !field.validity.valid),
      )
  }
  function readFilters() {
    const role = document.getElementById('historyRole').value
    const person = document.getElementById('historyPerson').value
    const from = document.getElementById('historyFrom').value
    const through = document.getElementById('historyThrough').value
    s.refine =
      person || from || through || role === 'committer'
        ? { role, person, from, through }
        : null
    localFilter()
  }
  function setDates(key) {
    if (!key || s.selectionView) return
    const rows =
      key === 'selection'
        ? Array.from(s.selected, (id) => s.byId.get(id))
        : s.focus
          ? [current()]
          : []
    const range = commitGraph.dateRange(key, {
      rows,
      utc: model.preferences.effective.dates === 'utc',
      role: s.refine?.role,
    })
    if (!range)
      return toast('A commit has no usable date. Choose dates manually.')
    document.getElementById('historyFrom').value = range.from
    document.getElementById('historyThrough').value = range.through
    readFilters()
  }
  function personFilter(row, role) {
    const email = role === 'author' ? row.email : row.committerEmail
    const value = email || row[role]
    if (!value || value.length > 4096 || /[\r\n]/.test(value)) return ''
    return value
  }
  function renderWorkspace() {
    if (!model.repo)
      return (
        title(
          'History',
          'Explore commit ancestry, compare changes and prepare edits.',
        ) +
        empty(
          'git-branch',
          'Open a repository',
          'Browse local branches, tags and backups.',
          openButton(),
        )
      )
    if (!s.data)
      return empty(
        'git-branch',
        'History is unavailable',
        'Refresh to read this repository again.',
        histButton('reload', 'Refresh', 'refresh-cw'),
      )
    const hint = s.data.shallow
      ? 'Shallow history · missing parents are marked. Fetch full history before editing.'
      : !s.data.branch
        ? 'Detached HEAD · check out a local branch before editing.'
        : s.data.bare
          ? 'Bare repository · edits move only the local branch named by HEAD.'
          : s.scope !== 'head'
            ? 'Browsing other refs · only commits on ' +
              shortBranch(s.data.branch) +
              ' can be edited.'
            : ''
    return `<div class="history-workspace">
      <div id="externalChange" class="history-hint" role="status" hidden>
        <strong>History changed outside Git Autopen</strong><span></span>
        ${histButton('refreshExternal', 'Refresh', 'refresh-cw', 'quiet')}
        ${histButton('dismissExternal', 'Dismiss', '', 'quiet')}
      </div>${searchView()}
      <div id="historyMatches" role="group" aria-label="Matching commits" hidden></div>
      ${hint ? `<div class="history-hint">${icon('alert-circle')}${escape(hint)}</div>` : ''}
      ${s.checked ? `<div class="history-hint">${icon('shield-check')}<span>${escape(s.checked)}</span>${histIcon('hideChecks', 'Dismiss verification summary', 'x')}</div>` : ''}
      ${s.hotkeys ? `<div class="history-hint history-keys"><span><kbd>↑ ↓</kbd> Inspect</span> <span><kbd>← →</kbd> Parent / child</span> <span><kbd>PgUp PgDn</kbd> Page</span> <span><kbd>F5</kbd> Refresh</span> <span><kbd>F3 / Shift F3</kbd> Next / previous match</span> <span><kbd>Space</kbd> Select</span> <span><kbd>Shift + click</kbd> Range</span> <span><kbd>S</kbd> Selected only</span> <span><kbd>${shortcutLabel('Z')}</kbd> Undo selection</span> <span><kbd>${shortcutLabel('C')}</kbd> Copy IDs</span> ${shortcutOwner('F') ? '' : `<span><kbd>${shortcutLabel('F')}</kbd> Search</span>`}${shortcutOwner('P') ? '' : `<span><kbd>${shortcutLabel('P')}</kbd> Go to</span>`} <span><kbd>E</kbd> Edit</span> <span><kbd>D</kbd> Diff</span> <span><kbd>Shift D</kbd> Compare with HEAD</span> <span><kbd>H</kbd> Go to HEAD</span> <span><kbd>P</kbd> Pin</span> <span><kbd>C</kbd> Compare</span> <span><kbd>Shift F10</kbd> Menu</span> <span><kbd>Alt ← →</kbd> Navigate</span> <span><kbd>Esc</kbd> Back</span> ${histIcon('help', 'Close shortcuts', 'x')}</div>` : ''}
      ${s.query ? `<div class="history-hint">${glyph('search')}<span>Filtered history · ${escape({ follow: 'with renames', code: 'code changes', grep: 'messages' }[s.filter] || s.filter)} · ${escape(s.query)}</span>${['path', 'follow'].includes(s.filter) ? histButton('follow', s.filter === 'path' ? 'Follow renames' : 'Exact path', 'history', 'quiet') : ''}${!s.editor && !s.selectionView ? histButton('revealResult', 'Show in history', 'git-branch', 'quiet', 'title="Find this commit in the unfiltered graph. Back returns to these results."') : ''}${histButton('resetSearch', 'Clear', 'x', 'quiet')}</div>` : ''}
      <div id="comparePin"></div>
      <div id="historySplit" class="history-split ${s.expanded ? 'expanded' : ''} ${s.editor ? 'editing' : ''}">
        <section class="commit-list" aria-label="Commit graph"><div id="graphLabels" class="graph-labels"><span><button type="button" data-h="toggleVisible" role="checkbox" aria-checked="false"></button><span id="tracksLabel">Graph</span></span><span>${s.selectionView ? 'Selected commits' : 'Commit'}</span><span id="graphRole">Author</span><span id="graphDate">Date</span></div>
          <div class="graph-viewport" role="listbox" aria-label="Commits" aria-multiselectable="true" tabindex="0" id="graphViewport"><div id="graphContent"></div></div>
          <div id="graphFooter" class="graph-footer"></div></section>
        <div id="paneDivider" role="separator" tabindex="0" aria-orientation="vertical" aria-controls="inspector"
          aria-label="Commit inspector" title="Drag or use ← → to resize. Double-click or press Enter to reset."></div>
        <aside id="inspector" class="inspector" aria-label="Commit inspector"></aside>
      </div></div>`
  }
  function tracks(entry, height) {
    const { column, color, arrivals, through, links, row, hidden } = entry
    const slots = Math.min(s.layout.width, 9)
    const width = trackWidth()
    const inside = (value) => value >= s.laneStart && value < s.laneStart + 9
    const x = (value) =>
      !inside(value)
        ? value < s.laneStart
          ? -4
          : width + 4
        : Math.round(
            13 +
              (value - s.laneStart) *
                Math.min(19, (width - 26) / Math.max(1, slots - 1)),
          )
    const cx = x(column),
      cy = height / 2
    let content = through
      .map(
        (line) =>
          `<path class="lane-${line.color}" d="M${x(line.column)} 0V${height}"/>`,
      )
      .join('')
    for (const line of arrivals) {
      if (!inside(line.column) && !inside(column)) continue
      const px = x(line.column)
      content += `<path class="lane-${line.color}" d="M${px} 0 ${px === cx ? 'V' + cy : 'C' + px + ' ' + (cy - 10) + ' ' + cx + ' 8 ' + cx + ' ' + cy}"/>`
    }
    for (const line of links) {
      if (!inside(line.column) && !inside(column)) continue
      const px = x(line.column)
      content += `<path class="lane-${line.color}" d="M${cx} ${cy} ${px === cx ? 'V' + height : 'C' + cx + ' ' + (cy + 12) + ' ' + px + ' ' + (height - 12) + ' ' + px + ' ' + height}"/>`
    }
    if (hidden)
      content += `<path class="lane-${color}" stroke-dasharray="2 4" opacity=".8" d="M${cx} ${cy}q10 6 10 16"/>`
    if (!inside(column))
      return `<svg class="graph-edges" width="${width}" height="${height}" fill="none" stroke-width="1.8" aria-hidden="true">${content}<text fill="currentColor" x="${column < s.laneStart ? 1 : width - 15}" y="${cy + 4}">${column < s.laneStart ? '←' : '→'}</text></svg>`
    if (row.id === s.data.head)
      content += `<circle class="lane-${color}" cx="${cx}" cy="${cy}" r="9" opacity=".35"/>`
    const point =
      row.parents.length > 1
        ? `<rect class="dot-merge lane-${color}" x="${cx - 4}" y="${cy - 4}" width="8" height="8" rx="1.5" transform="rotate(45 ${cx} ${cy})"/>`
        : `<circle class="point lane-${color} ${row.parents.length ? '' : 'root'}" cx="${cx}" cy="${cy}" r="${row.id === s.data.head ? 5 : 4}"/>`
    return `<svg class="graph-edges" width="${width}" height="${height}" fill="none" stroke-width="1.8" aria-hidden="true">${content}${point}</svg>`
  }
  function trackWidth() {
    return Math.max(33, Math.min(160, 26 + (s.layout.width - 1) * 19))
  }
  function height() {
    return model.preferences.effective.density === 'compact' ? 36 : 42
  }
  function drawRow(entry) {
    const { row, index } = entry,
      chosen = s.selected.has(row.id),
      active = s.focus === row.id
    const label = row.message || '(no subject)'
    const committer = !s.selectionView && s.refine?.role === 'committer'
    const name = committer ? row.committer : row.author
    const email = committer ? row.committerEmail : row.email
    const when = committer ? row.committed : row.date
    const valid = s.checks.get(row.id)
    const signature = row.signature
      ? `<span class="row-signed ${valid === true ? 'matches' : valid === false ? 'unchecked-key' : ''}" title="${escape(row.signature)} · ${valid === true ? 'Matches your saved key' : valid === false ? 'Could not verify with your saved key' : 'Signature present · verify in Details'}">${icon(valid === true ? 'shield-check' : valid === false ? 'alert-circle' : 'fingerprint')}</span>`
      : ''
    const hidden = entry.hidden
      ? `<span class="row-gap" title="Some parents are outside the view">${entry.hidden}↘</span>`
      : ''
    const mark = !s.neighbors || entry.match
    const hit = entry.match
      ? '<span class="row-match" title="Matches the current filters">' +
        glyph('search') +
        '</span>'
      : ''
    return `<div class="commit-row ${active ? 'focused' : ''} ${chosen ? 'selected' : ''}" data-oid="${row.id}" id="commit-${row.id}" role="option" aria-selected="${chosen}" aria-posinset="${index + 1}" aria-setsize="${s.visible.length}" aria-label="${escape(label + ', ' + name + ', ' + short(row.id))}${entry.match ? ', matches filters' : ''}">
      <div class="row-left"><span class="row-check" data-check="${row.id}" title="Select commit · Shift for a range">${chosen ? icon('check') : ''}</span>${tracks(entry, height())}</div>
      <div class="subject"><bdi title="${escape(label)}">${highlighted(label, mark ? s.highlight : null)}</bdi><div class="row-meta">${hit}<code>${highlighted(short(row.id), mark ? s.highlight : null)}</code>${signature}${hidden}${row.id === s.data.head ? '<span class="head-label">HEAD</span>' : ''}${refBadges(row, 2)}</div></div>
      <div class="row-author" title="${escape(name + ' <' + email + '>')}">${avatar(name)}<bdi>${highlighted(name || 'Unknown', mark ? s.personHighlight : null)}</bdi></div>
      <time title="${escape(date(when))}">${escape(date(when, true))}</time>
    </div>`
  }
  function selectedRows(state = s) {
    return state.data?.rows.filter((row) => state.selected.has(row.id)) || []
  }
  function alignFocus(center = false) {
    const index = s.entries.get(s.focus)?.index || 0
    const viewport = center && document.getElementById('graphViewport')
    const above = viewport?.clientHeight
      ? Math.floor(viewport.clientHeight / (2 * height()))
      : 2
    s.scroll = Math.max(0, (index - above) * height())
  }
  function olderButton() {
    if (
      !s.data.more ||
      !s.matches ||
      s.selectionView ||
      s.editor ||
      ['verified', 'unverified'].includes(s.type) ||
      (s.type === 'mine' && !model.repo.profile)
    )
      return ''
    return histButton(
      'findOlder',
      'Find older matches',
      'down',
      'quiet',
      'title="Load up to 10 more pages and go to the first new match"',
    )
  }
  async function findOlder() {
    if (!s.data.more || !s.matches || s.selectionView || s.editor) return
    let hit
    const start = s.data.rows.length
    await run('Finding older matches…', async () => {
      hit = await load(true, {}, 'older')
    })
    if (model.error || model.page !== 'history') return
    if (hit) return focusRow(hit, { center: true })
    toast(
      s.data.more
        ? 'No matches in ' +
            (s.data.rows.length - start).toLocaleString() +
            ' more commits. Search again to continue.'
        : 'No more matches in this history.',
    )
    document.getElementById('graphViewport').focus({ preventScroll: true })
  }
  function matchControls(matched) {
    const bar = document.getElementById('historyMatches')
    const count = s.matches?.length
    bar.hidden = !count || !!s.editor || s.expanded
    if (bar.hidden) {
      if (bar.firstChild) bar.replaceChildren()
      return
    }
    const { position } = commitGraph.matchNavigation(
      s.matches,
      s.entries,
      s.focus,
    )
    const label =
      (position && count > 1 ? position.toLocaleString() + ' of ' : '') +
      count.toLocaleString() +
      (count === 1 ? ' match' : ' matches') +
      (s.neighbors ? ' · All loaded rows shown' : '')
    const context = s.neighbors
      ? histButton(
          'matchOnly',
          'Matches only',
          'filter',
          'quiet',
          'title="Return to matching commits · Esc"',
        )
      : !s.query && !s.selectionView && count < s.data.rows.length
        ? histButton(
            'showNeighbors',
            'Show context',
            'git-branch',
            'quiet',
            'title="Show matching commits alongside the other loaded rows"',
          )
        : ''
    const navigate =
      count > 1 || s.neighbors
        ? histIcon(
            'previousMatch',
            'Previous matching commit · Shift+F3',
            'up',
          ) + histIcon('nextMatch', 'Next matching commit · F3', 'down')
        : ''
    const selection =
      matched === count
        ? histButton(
            'deselectMatches',
            'Deselect matches',
            'list-checks',
            'quiet',
            'title="Remove only matching loaded commits from the selection"',
          )
        : histButton(
            'selectMatches',
            'Select matches',
            'list-checks',
            'quiet',
            'title="Add matching loaded commits to the selection"',
          )
    bar.innerHTML = `<span role="status">${label}</span>${navigate}${context}
      ${olderButton()}${s.selectionView ? '' : selection}
      <span class="grow"></span>${histButton('clearFilters', s.selectionView ? 'Clear search' : 'Clear filters', 'x', 'quiet')}`
  }
  function moveMatch(direction, focus = true) {
    if (!s.matches?.length || s.editor) return
    const step = commitGraph.matchNavigation(s.matches, s.entries, s.focus)
    focusRow(step[direction], { focus, center: !!s.neighbors })
  }
  function showNeighbors(show, target) {
    if (s.editor || s.query || s.selectionView || !s.matches?.length) return
    if (show) {
      if (s.neighbors) return
      const { focus, anchor, scroll, laneStart } = s
      s.neighbors = { focus, anchor, scroll, laneStart }
      s.returnFocus = ''
      s.laneStart = 0
    } else {
      if (!s.neighbors) return
      s.returnFocus = s.neighbors.focus
      s.anchor = s.neighbors.anchor
      s.scroll = s.neighbors.scroll
      s.laneStart = s.neighbors.laneStart
      s.neighbors = null
    }
    s.expanded = false
    s.range = null
    filter()
    if (target) return focusRow(target, { center: true })
    if (show) alignFocus(true)
    refresh({ focus: true })
    detailSoon()
  }
  function showSelection(show) {
    if (show) {
      if (s.editor || !s.selected.size || s.selectionView) return
      const { focus, anchor, scroll, laneStart, returnFocus, neighbors } = s
      s.selectionView = {
        position: { focus, anchor, scroll, laneStart, returnFocus, neighbors },
        search: '',
      }
      s.neighbors = null
      s.returnFocus = ''
      s.laneStart = 0
    } else {
      if (!s.selectionView) return
      Object.assign(s, s.selectionView.position)
      s.selectionView = null
    }
    s.range = null
    s.comparison = null
    s.showBranch = false
    if (!s.editor) s.issue = ''
    s.expanded = false
    s.tab = s.editor ? 'edit' : 'details'
    filter()
    if (show) {
      s.anchor = s.focus
      alignFocus()
    }
    render()
    document.querySelector('#graphViewport').focus({ preventScroll: true })
    detailSoon()
  }
  function selectionChanged() {
    if (s.selectionView) {
      if (!s.selected.size) return showSelection(false)
      const before = s.focus
      const index = s.entries.get(before)?.index
      filter()
      if (before !== s.focus && index !== undefined)
        s.focus = s.visible[Math.min(index, s.visible.length - 1)]?.id || ''
      if (before !== s.focus) detailSoon()
    }
    refresh({ focus: true, reveal: !!s.selectionView })
  }
  function selectionState() {
    return { selected: s.selected, anchor: s.anchor }
  }
  function choose(next, anchor, range = false) {
    // The previous Set is immutable. A Shift gesture is one undo step even
    // when its endpoint moves backwards over previously selected rows.
    if (next.size === s.selected.size && next.isSubsetOf(s.selected)) {
      if (!range) s.range = null
      s.anchor = anchor
      return
    }
    if (!range || !s.range) {
      commitGraph.rememberSelection(s.undoSelection, selectionState())
      s.redoSelection = []
    } else if (next.size === s.range.selected.size) {
      // Ranges only add rows. Retracting to the starting size undoes the
      // entire gesture, so don't consume the next Undo on a duplicate.
      s.undoSelection.pop()
      range = false
    }
    s.range = range ? s.undoSelection.at(-1) : null
    s.selected = next
    s.anchor = anchor
  }
  function restoreSelection(action) {
    if (s.editor || !s[action].length) return
    const undo = action === 'undoSelection'
    commitGraph.rememberSelection(
      undo ? s.redoSelection : s.undoSelection,
      selectionState(),
    )
    Object.assign(s, s[action].pop())
    s.range = null
    s.issue = ''
    selectionChanged()
    announce(
      `${undo ? 'Undid' : 'Redid'} selection · ${s.selected.size} selected.`,
    )
  }
  async function copyRows(rows, summaries = false) {
    if (!rows.length) return
    const summaryId = summaries && commitGraph.summaryIds(s.byId, rows)
    const lines = []
    let length = 0
    for (const row of rows) {
      const line = summaries
        ? summaryId(row.id) + ' ' + rowSubject(row)
        : row.id
      length += line.length + (lines.length ? 1 : 0)
      if (length > 2 * 1024 * 1024)
        return toast('Too much text to copy. Select fewer commits.')
      lines.push(line)
    }
    try {
      await copy(
        lines.join('\n'),
        rows.length === 1
          ? summaries
            ? 'Commit summary'
            : 'Commit ID'
          : rows.length.toLocaleString() +
              (summaries ? ' commit summaries' : ' commit IDs'),
      )
    } catch (error) {
      toast(error.message)
    }
  }
  function tools(count, hidden, signed) {
    const options = [['', 'Select…']]
    if (s.visible.length && !s.selectionView) {
      options.push(
        ['all', 'Select all visible'],
        ['invert', 'Invert visible selection'],
      )
      if (s.focus)
        options.push(['author', 'Same author'], ['committer', 'Same committer'])
      if (model.repo.profile) options.push(['unsigned', 'My unsigned commits'])
    }
    if (model.repo.profile && signed)
      options.push([
        'verify',
        count ? 'Verify selected signatures' : 'Verify visible signatures',
      ])
    if (count === 2) {
      options.push(['linear', 'First-parent range'])
      if (s.order !== 'first') options.push(['paths', 'All connecting paths'])
    }
    if (hidden) options.push(['shown', 'Deselect hidden commits'])
    if (!s.selectionView) options.push(['paste', 'Paste commit IDs…'])
    if (count) {
      if (!s.selectionView) options.push(['selection', 'Show selected commits'])
      options.push(
        ['copy', 'Copy selected IDs'],
        ['summaries', 'Copy selected summaries'],
      )
    }
    return (
      '<select aria-label="Selection tools" title="Select within loaded history" id="selectionTools">' +
      htmlOptions(options, '') +
      '</select>'
    )
  }
  function checkSignatures(rows, many = false) {
    const ids = rows.filter((item) => item.signature).map((item) => item.id)
    if (!ids.length) return
    return run('Verifying with the saved key…', async () => {
      const results = new Map()
      s.checked = ''
      for (const id of ids) s.checks.delete(id)
      // Publish all new badges together, even across Windows-sized batches.
      try {
        for (let i = 0; i < ids.length; i += 128) {
          const batch = ids.slice(i, i + 128)
          if (many)
            document.querySelector('.busy-line span').textContent =
              `Verifying signatures · ${i + 1}–${i + batch.length} of ${ids.length}`
          const status = await api.verify(batch)
          batch.forEach((id, j) => results.set(id, status[j]))
        }
        for (const [id, valid] of results) s.checks.set(id, valid)
        if (many) {
          const valid = [...results.values()].filter(Boolean).length
          s.checked = `Checked against your saved key · ${valid} verified · ${ids.length - valid} need review · ${rows.length - ids.length} without a displayed signature`
        }
        s.issue = ''
      } catch (error) {
        clearChecks()
        throw error
      } finally {
        filter()
      }
    })
  }
  function select(mode) {
    if (s.editor || !mode) return
    const row = current()
    const visible = s.visible
    let next
    switch (mode) {
      case 'selection':
        return showSelection(true)
      case 'paste':
        if (s.selectionView) return
        return showSelectionPaste(s, (ids) => {
          s.issue = ''
          choose(s.selected.union(ids), s.anchor)
          selectionChanged()
          announce(ids.size.toLocaleString() + ' added to the selection.')
        })
      case 'verify':
        return checkSignatures(s.selected.size ? selectedRows() : visible, true)
      case 'selectMatches':
      case 'all':
        next = new Set(s.selected)
        for (const item of mode === 'selectMatches' ? s.matches : visible)
          next.add(item.id)
        if (next.size === s.selected.size) return
        break
      case 'deselectMatches':
      case 'noneShown':
        next = new Set(s.selected)
        for (const item of mode === 'deselectMatches' ? s.matches : visible)
          next.delete(item.id)
        break
      case 'invert':
        next = new Set(s.selected)
        for (const item of visible) if (!next.delete(item.id)) next.add(item.id)
        break
      case 'shown':
        next = new Set(
          visible
            .filter((item) => s.selected.has(item.id))
            .map((item) => item.id),
        )
        break
      case 'author':
      case 'committer': {
        const address = mode === 'author' ? 'email' : 'committerEmail'
        next = new Set(
          visible
            .filter(
              (item) =>
                item[mode] === row[mode] && item[address] === row[address],
            )
            .map((item) => item.id),
        )
        break
      }
      case 'unsigned':
        next = new Set(
          commitGraph
            .filter(visible, '', 'mine', s.refs, model.repo.profile)
            .filter((item) => !item.signature)
            .map((item) => item.id),
        )
        break
      case 'linear':
      case 'paths':
        try {
          if (s.query)
            throw new Error(
              'Clear the full-history search before selecting an ancestry path.',
            )
          next = commitGraph.ancestry(
            s.data.rows,
            s.selected,
            mode === 'linear',
          )
        } catch (error) {
          s.issue = error.message
          refresh()
          return
        }
        break
      case 'copy':
      case 'summaries':
        return copyRows(selectedRows(), mode === 'summaries')
      default:
        return
    }
    s.issue = ''
    choose(next, s.focus)
    selectionChanged()
  }
  function footer() {
    const el = document.querySelector('#graphFooter')
    if (!el) return
    pinBar()
    const count = s.selected.size
    const dates = document.getElementById('historyDates')
    if (dates) {
      dates.querySelector('[value=focused]').disabled = !s.focus
      dates.querySelector('[value=selection]').disabled = !count
    }
    const reveal = document.querySelector('[data-h=revealResult]')
    if (reveal) reveal.hidden = !s.focus
    const rail = document.getElementById('railContext')
    for (const button of rail.querySelectorAll('[data-h=compareRef]')) {
      const blocked = !s.focus || button.dataset.id === s.focus
      button.toggleAttribute('data-block', blocked)
      if (button.disabled !== blocked && !model.busy) button.disabled = blocked
    }
    // Keyboard inspection should not rescan every loaded row on each move.
    if (
      s.summary?.selection !== s.selected ||
      s.summary.visible !== s.visible ||
      s.summary.matches !== s.matches
    ) {
      let hidden = 0
      let matched = 0
      let signed = false
      for (const id of s.selected) {
        const entry = s.entries.get(id)
        if (!entry) hidden++
        else if (!s.neighbors || entry.match) matched++
        if (s.byId.get(id)?.signature) signed = true
      }
      if (!count) signed = s.visible.some((row) => row.signature)
      s.summary = {
        selection: s.selected,
        visible: s.visible,
        matches: s.matches,
        matched,
        hidden,
        signed,
      }
    }
    const { hidden, signed } = s.summary
    matchControls(s.summary.matched)
    const master = document.querySelector(
      '#graphLabels [data-h="toggleVisible"]',
    )
    const shown = count - hidden
    const all = shown > 0 && shown === s.visible.length
    master.toggleAttribute('data-block', !!s.editor || !s.visible.length)
    master.disabled = !!model.busy || master.hasAttribute('data-block')
    master.setAttribute(
      'aria-checked',
      all ? 'true' : shown ? 'mixed' : 'false',
    )
    master.title =
      (all ? 'Deselect' : 'Select') +
      (s.neighbors
        ? ' all loaded commits, including nonmatching rows'
        : ' all visible commits')
    master.setAttribute('aria-label', master.title)
    master.innerHTML = all ? icon('check') : ''
    const countLabel = count
      ? `${count} selected${hidden ? ' · ' + hidden + ' hidden' : ''}`
      : `${s.visible.length.toLocaleString()}${s.data.more ? '+' : ''} commit${s.visible.length === 1 ? '' : 's'}`
    const status =
      count && !s.editor && (!s.selectionView || hidden)
        ? `<button type="button" class="selection-count ${hidden ? 'has-hidden' : ''}" data-h="${s.selectionView ? 'clearFilters' : 'selection'}" title="${s.selectionView ? 'Clear search to show all selected commits' : 'Show selected commits, including hidden rows · S'}" aria-label="Show selected commits · ${escape(countLabel)}">${escape(countLabel)}${icon('chevron-right')}</button>`
        : escape(countLabel)
    el.innerHTML = `<span id="graphCount" role="status">${status}</span>
      ${
        s.editor
          ? histButton('resumeEdit', 'Resume edit', 'edit', 'quiet')
          : `
      ${count ? histIcon('clear', 'Clear selection', 'x') : ''}
      ${s.undoSelection.length ? histIcon('undoSelection', 'Undo selection · ' + shortcutLabel('Z'), 'undo') : ''}
      ${s.redoSelection.length ? histIcon('redoSelection', 'Redo selection · ' + shortcutLabel('Shift+Z'), 'redo') : ''}
      ${s.data.rows.length ? tools(count, hidden, signed) : ''}
      ${s.data.more && !s.selectionView ? histButton('more', 'Load more', 'down', 'quiet') + histButton('morePages', 'Load 2,400', '', 'quiet', 'aria-label="Load 2,400 more commits" title="Load up to 10 more pages"') : ''}
      <span class="grow"></span>
      ${count === 2 ? histButton('compare', 'Compare', 'diff', 'quiet') : ''}
      ${count && model.repo.profile ? histIcon('signMany', 'Sign selected commits', 'fingerprint') : ''}
      ${count || s.focus ? histButton('edit', count ? 'Edit selection' : 'Edit commit', 'edit', 'primary') : ''}`
      }`
  }
  function paint() {
    const viewport = document.querySelector('#graphViewport')
    const list = document.querySelector('#graphContent')
    if (!list || !s.data || s.expanded) return
    const label = document.querySelector('#tracksLabel')
    const layoutToken = s.layout.width + ':' + s.laneStart
    if (label.dataset.lanes !== layoutToken) {
      label.dataset.lanes = layoutToken
      label.innerHTML =
        s.layout.width <= 9
          ? 'Graph'
          : `<button class="link" data-h="lanes" title="Show next set of branch lanes">Tracks ${s.laneStart + 1}–${Math.min(s.laneStart + 9, s.layout.width)} / ${s.layout.width} →</button>`
    }
    const n = s.visible.length
    if (!n) {
      viewport.removeAttribute('aria-activedescendant')
      const matches = s.data.rows.length || s.query
      if (!s.selectionView && s.type === 'mine' && !model.repo.profile) {
        list.innerHTML = `<div class="no-commits">${glyph('key-round')}<h3>Set up your identity</h3><p>My commits uses the name, email and match rule in your saved signing profile.</p>${button('profile', 'Set up signing profile', 'key-round', 'mini')}${histButton('clearFilters', 'Clear filters', 'x', 'quiet')}</div>`
        return
      }
      if (
        !s.selectionView &&
        s.refine?.through &&
        s.refine.from > s.refine.through
      ) {
        list.innerHTML = `<div class="no-commits" role="alert">${glyph('filter')}<h3>Check date range</h3><p>Choose a start date on or before the end date.</p>${histButton('resetFilters', 'Clear person and date filters', 'x')}</div>`
        return
      }
      const query =
        !s.selectionView &&
        !s.editor &&
        !s.query &&
        s.type === 'all' &&
        !hasCriteria(s.refine) &&
        s.searchMode === 'loaded' &&
        s.search.trim()
      const search =
        query && matches
          ? /^[0-9a-f]{7,64}$/i.test(query)
            ? histButton('resolveCommit', 'Look up commit ID', 'commit')
            : histButton('searchMessages', 'Search all messages', 'search')
          : ''
      const older = olderButton()
      list.innerHTML = `<div class="no-commits">${icon('git-branch')}<h3>${matches ? 'No matching commits' : 'No commits here yet'}</h3><p>${s.selectionView ? 'Try another search within the selection.' : search || older ? 'No matches in the loaded rows.' : matches ? 'Try another search or clear your filters.' : 'Choose another ref or make a first commit with Git.'}</p>${older}${search}${matches ? histButton('clearFilters', 'Clear filters', 'refresh-cw') : ''}</div>`
      return
    }
    const start = Math.max(0, Math.floor(viewport.scrollTop / height()) - 7)
    const end = Math.min(
      n,
      start + Math.ceil(viewport.clientHeight / height()) + 15,
    )
    list.innerHTML = `<div class="painted-rows">${s.layout.entries.slice(start, end).map(drawRow).join('')}</div>`
    list.firstElementChild.style.transform =
      'translateY(' + start * height() + 'px)'
    if (document.getElementById('commit-' + s.focus))
      viewport.setAttribute('aria-activedescendant', 'commit-' + s.focus)
    else viewport.removeAttribute('aria-activedescendant')
  }
  // Keep the requested width when the current display can only fit less.
  function sizeInspector(requested) {
    const handle = document.querySelector('#paneDivider')
    if (!handle?.offsetWidth) return
    const split = handle.parentElement
    const min = 290
    const max = Math.max(min, split.clientWidth - 320)
    const bounded = (n) => Math.max(min, Math.min(max, Math.round(n)))
    if (requested !== undefined)
      model.inspectorWidth = requested === null ? null : bounded(requested)
    if (model.inspectorWidth === null)
      split.style.removeProperty('--inspector-width')
    else
      split.style.setProperty(
        '--inspector-width',
        bounded(model.inspectorWidth) + 'px',
      )
    const width = split.querySelector('#inspector').offsetWidth
    handle.setAttribute('aria-valuemin', min)
    handle.setAttribute('aria-valuemax', max)
    handle.setAttribute('aria-valuenow', width)
    handle.setAttribute('aria-valuetext', width + ' pixels')
  }
  function mountDivider() {
    const handle = document.querySelector('#paneDivider')
    sizeInspector()
    if (model.busy) {
      handle.tabIndex = -1
      return
    }
    let origin
    handle.addEventListener('pointerdown', (event) => {
      if (event.isPrimary && event.button === 0) {
        // Layout may have changed before the next window resize event.
        sizeInspector()
        origin = event.clientX + Number(handle.getAttribute('aria-valuenow'))
        handle.setPointerCapture(event.pointerId)
      }
    })
    handle.addEventListener('pointermove', (event) => {
      if (handle.hasPointerCapture(event.pointerId))
        sizeInspector(origin - event.clientX)
    })
    const remember = () =>
      api.inspectorLayout(model.inspectorWidth, model.diffSplit)
    handle.addEventListener('lostpointercapture', remember)
    handle.addEventListener('dblclick', () => {
      sizeInspector(null)
      remember()
    })
    handle.addEventListener('keydown', (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      sizeInspector()
      const width = Number(handle.getAttribute('aria-valuenow'))
      const sizes = {
        ArrowLeft: width + 24,
        ArrowRight: width - 24,
        Home: Number(handle.getAttribute('aria-valuemin')),
        End: Number(handle.getAttribute('aria-valuemax')),
        Enter: null,
      }
      if (!Object.hasOwn(sizes, event.key)) return
      event.preventDefault()
      event.stopPropagation()
      sizeInspector(sizes[event.key])
      remember()
    })
  }
  function mount() {
    const viewport = document.querySelector('#graphViewport')
    if (!viewport || !s.data) return
    externalNotice()
    dateFormats.clear()
    const parent = viewport.closest('.commit-list')
    parent.style.setProperty('--tree-width', trackWidth() + 'px')
    parent.style.setProperty('--row-height', height() + 'px')
    mountDivider()
    updateFilters()
    footer()
    positionGraph(viewport, false)
    viewport.addEventListener('contextmenu', (event) => {
      const row = event.target.closest('[data-oid]')
      if (!row || model.busy || s.editor) return
      event.preventDefault()
      menuFor(row.dataset.oid, { x: event.clientX, y: event.clientY })
    })
    viewport.addEventListener('scroll', () => {
      if (
        !viewport.isConnected ||
        s.expanded ||
        viewport.scrollTop === s.scroll
      )
        return
      s.scroll = viewport.scrollTop
      cancelAnimationFrame(scrollFrame)
      scrollFrame = requestAnimationFrame(paint)
    })
    inspector()
  }
  function pinBar() {
    const bar = document.querySelector('#comparePin')
    if (!bar) return
    const pin = s.pin
    if (!pin || s.editor) {
      bar.replaceChildren()
      return
    }
    const other = s.focus && pin.id !== s.focus
    bar.innerHTML = `<div class="history-hint compare-anchor">
      ${glyph('pin')}<strong>Compare from</strong>
      <button class="id-button" data-h="jump" data-id="${pin.id}" title="Go to pinned commit ${pin.id}">${short(pin.id)}</button>
      <span class="grow"><bdi>${escape(pin.subject)}</bdi></span>
      ${other ? histButton('comparePin', 'Compare to ' + short(s.focus), 'diff') : '<span>Choose another commit</span>'}
      ${histIcon('unpin', 'Clear pinned commit', 'x')}
    </div>`
  }
  function details() {
    const row = current()
    if (!row)
      return `<div class="no-commits">${glyph('commit')}<p>Select a commit to inspect it.</p></div>`
    const message = row.message.replace(/\n$/, '')
    const lines = message.split('\n')
    const subject = lines.shift() || '(no subject)'
    const body = lines.join('\n').trimStart()
    const boundary = atBoundary(row.id)
    const children = s.children.get(row.id) || []
    const related = (items, parent) => {
      const kind = parent ? 'parents' : 'children'
      const choose = items.length > 1 && !s.editor && !(parent && boundary)
      const listed = choose ? items.slice(0, 2) : items.slice(0, 12)
      const ids = listed
        .map((item, i) => {
          const id = parent ? item : item.id
          if (parent && boundary)
            return `<code title="Parent outside the shallow history">${short(id)}</code>`
          const target = s.byId.get(id)
          const hint = [
            parent ? 'Go to parent ' + (i + 1) : 'Go to child',
            target && rowSubject(target),
            id,
          ]
            .filter(Boolean)
            .join(' · ')
          return `<button class="id-button" data-h="relative" data-id="${id}" title="${escape(hint)}">${glyph('commit')}${short(id)}</button>`
        })
        .join('')
      const extra = items.length - listed.length
      const count = extra ? '+' + extra : ''
      if (!choose) return ids + count
      const label = parent ? 'Choose a parent · ←' : 'Choose a loaded child · →'
      return (
        ids +
        `<button type="button" class="id-button" data-h="${kind}" aria-haspopup="menu" title="${label}" aria-label="${label}">${count}${glyph('fold')}</button>`
      )
    }
    const same =
      row.author === row.committer && row.email === row.committerEmail
    const person = (name, email, time, label, role) =>
      `<div class="person">${avatar(name)}<div><h3>${escape(name || 'Unknown')}</h3><bdi>${escape(email)}</bdi><p title="${escape(time)}">${label} ${escape(date(time))}</p></div>${
        !s.editor && !s.selectionView && personFilter(row, role)
          ? histIcon(
              'filterPerson',
              'Filter loaded commits by ' + role + (email ? ' email' : ' name'),
              'filter',
              `data-role="${role}"`,
            )
          : ''
      }</div>`
    const verified = s.checks.get(row.id)
    const warning = row.flags.filter((flag) =>
      ['legacy', 'lossy', 'truncated', 'malformed'].includes(flag),
    )
    const tags = refBadges(row, 9)
    const id = s.editor
      ? `<code title="${row.id}">${row.id.slice(0, 12)}</code>`
      : `<button type="button" class="link" data-h="showContext" aria-label="Reveal commit ${row.id} in graph" title="Reveal commit in graph · ${row.id}"><code>${row.id.slice(0, 12)}</code></button>`
    return `<div class="detail-scroll scroll-pane">
      <div class="detail-id">${glyph(row.parents.length > 1 ? 'merge' : 'commit')}${id}${histIcon('copyId', 'Copy full commit ID', 'copy')}${histIcon('pin', s.pin?.id === row.id ? 'Unpin commit' : 'Pin for comparison', 'pin', `aria-pressed="${s.pin?.id === row.id}"`)}<span class="grow"></span>
      <span class="kind-badge">${row.parents.length > 1 ? row.parents.length + '-parent merge' : !row.parents.length ? 'Root commit' : row.tree === s.byId.get(row.parents[0])?.tree ? 'Empty commit' : 'Commit'}</span></div>
      <h2 id="commitSubject" dir="auto">${escape(subject)}</h2>
      ${tags ? `<div class="detail-refs">${tags}</div>` : ''}
      ${body ? `<div class="commit-message" dir="auto">${escape(body)}</div>` : ''}
      ${warning.length ? `<p class="key-warning">Display may be incomplete · ${escape(warning.join(', '))} ${escape(row.encoding)}</p>` : ''}
      <div class="persons">${person(row.author, row.email, row.date, same && row.date === row.committed ? 'Created' : 'Authored', 'author')}
      ${same ? (row.date !== row.committed ? `<p class="same-person">Committed ${escape(date(row.committed))}</p>` : '') : person(row.committer, row.committerEmail, row.committed, 'Committed', 'committer')}</div>
      <div class="signature-state ${verified ? 'is-verified' : ''}">${glyph(verified ? 'shield-check' : row.signature ? 'fingerprint' : 'lock-keyhole')}<div><strong>${row.signature ? escape(row.signature) + (verified ? ' · verified' : ' signature') : 'Unsigned'}</strong>
        ${row.signature ? `<p>${verified !== undefined ? (verified ? 'Matches your saved key.' : 'Could not verify with your saved key.') : 'Signature present. Not yet verified.'}</p>` : ''}</div><span class="grow"></span>
        ${row.signature ? (model.repo.profile ? histButton('verify', 'Verify', '', 'quiet') : button('profile', 'Set up key', null, 'quiet mini')) : histButton('sign', 'Sign', 'fingerprint', 'quiet')}</div>
      <div class="object-meta">
        <div><span>Tree</span><code title="${row.tree}">${short(row.tree)}</code>${row.tree ? histIcon('copyTree', 'Copy tree ID', 'copy') + histButton('tree', 'Files', 'folder-open', 'quiet') : ''}</div>
        <div><span>Parents</span><div class="id-list">${related(row.parents, true) || 'None'}</div></div>
        ${
          children.length
            ? `<div><span>Children</span><div class="id-list">${related(children, false)}</div></div>`
            : ''
        }
        ${row.flags.includes('mergetag') ? '<p class="hint">Includes an embedded signed merge tag.</p>' : ''}
      </div>
      <div class="detail-commands">${histButton('branch', 'Create branch', 'git-branch', 'quiet')}${histButton('copyMessage', 'Copy message', 'copy', 'quiet')}</div>
      ${s.showBranch ? `<form id="newBranch"><label for="newBranchName">New branch at ${short(row.id)}</label><div class="keyline"><input id="newBranchName" value="${escape(s.branchName)}" required maxlength="230"><button class="button mini primary" type="submit">Create</button></div><p class="hint">The current checkout stays unchanged.</p></form>` : ''}
      </div>`
  }
  function inspector() {
    const el = document.querySelector('#inspector')
    if (!el || !s.data) return
    diffViewer.remember()
    const inactive = (key) => {
      if (key === 'files' && !s.focus && !s.comparison)
        return 'disabled data-block'
      if (key === 'edit' && !s.editor && !s.focus && !s.selected.size)
        return 'disabled data-block'
      return ''
    }
    const tabs = [
      ['details', 'Details'],
      ['files', 'Changes'],
      ['edit', s.review ? 'Review' : 'Edit'],
    ]
    const view =
      s.tab === 'details'
        ? details()
        : s.tab === 'files'
          ? diffViewer.view(s)
          : historyEditor.view(s)
    el.innerHTML = `<div class="inspector-nav">${tabs.map(([key, label]) => `<button type="button" data-h="${key}" ${inactive(key)} aria-pressed="${key === s.tab}">${label}</button>`).join('')}<span class="grow"></span>
      ${s.expanded ? histButton('expand', 'Show graph', 'contract', 'quiet') : histIcon('expand', 'Expand inspector', 'expand')}</div>
      ${s.issue ? `<div class="pane-error" role="alert">${escape(s.issue)}${histIcon('dismiss', 'Dismiss error', 'x')}</div>` : ''}
      ${s.result ? `<div class="edit-result">${icon('circle-check')}<span>Saved ${short(s.result.newTip)} with a backup.</span>${button('backups', 'Backups', null, 'mini quiet')}${histIcon('clearResult', 'Dismiss confirmation', 'x')}</div>` : ''}
      ${view}`
    if (s.tab === 'files' && s.comparison) diffViewer.mount(s.comparison)
    if (s.tab === 'edit' && s.editor && !s.review)
      historyEditor.mount(s, inspector)
  }
  function refresh({
    reveal = false,
    focus = false,
    keepInspector = false,
  } = {}) {
    const split = document.querySelector('#historySplit')
    if (!split || !s.data) return
    if (
      split.classList.contains('expanded') !== s.expanded ||
      split.classList.contains('editing') !== !!s.editor
    ) {
      split.classList.toggle('expanded', s.expanded)
      split.classList.toggle('editing', !!s.editor)
      keepInspector = false
      sizeInspector()
    }
    split
      .querySelector('.commit-list')
      .style.setProperty('--tree-width', trackWidth() + 'px')
    const viewport = split.querySelector('#graphViewport')
    footer()
    positionGraph(viewport, reveal)
    if (!keepInspector) inspector()
    if (focus) viewport.focus({ preventScroll: true })
  }
  function positionGraph(viewport, reveal) {
    // Size the virtual list before computing the viewport, then draw just
    // the rows around the destination, even on a long keyboard jump.
    viewport.firstElementChild.style.height = s.visible.length
      ? s.visible.length * height() + 'px'
      : '100%'
    if (!s.expanded) {
      if (!reveal) viewport.scrollTop = s.scroll
      else if (s.entries.has(s.focus)) {
        const top = s.entries.get(s.focus).index * height()
        if (viewport.scrollTop > top) viewport.scrollTop = top
        if (viewport.scrollTop + viewport.clientHeight < top + height())
          viewport.scrollTop = top + height() - viewport.clientHeight
      }
      s.scroll = viewport.scrollTop
    }
    paint()
  }
  function detailSoon() {
    clearTimeout(loader)
    const id = s.focus,
      epoch = ++counter
    if (!id || s.details.has(id)) return
    let issue
    const update = () => {
      if (
        epoch !== counter ||
        id !== s.focus ||
        model.busy ||
        model.page !== 'history' ||
        s.tab !== 'details' ||
        s.showBranch
      )
        return
      const pane = document.querySelector('#inspector')
      if (!pane) return
      // Leave selected text in place until the user finishes copying it.
      const selection = getSelection()
      if (!selection.isCollapsed && selection.containsNode(pane, true)) {
        document.addEventListener('selectionchange', update, { once: true })
        return
      }
      const active = document.activeElement
      const top = pane.querySelector('.detail-scroll')?.scrollTop
      const focus = pane.contains(active) && active.dataset
      if (issue) s.issue = issue
      inspector()
      if (top) pane.querySelector('.detail-scroll').scrollTop = top
      if (focus) {
        const target = [...pane.querySelectorAll('button')].find(
          ({ dataset }) =>
            dataset.h === focus.h &&
            dataset.role === focus.role &&
            dataset.id === focus.id &&
            dataset.action === focus.action,
        )
        target?.focus({ preventScroll: true })
      }
    }
    loader = setTimeout(async () => {
      try {
        const full = await api.detail(id)
        if (epoch !== counter || id !== s.focus) return
        retain(full)
      } catch (error) {
        issue = error.message
      }
      update()
    }, 85)
  }
  function focusRow(
    id,
    { select = false, range = false, focus = true, center = false } = {},
  ) {
    if (!s.entries.has(id) || s.editor) return
    s.returnFocus = ''
    if (select || range) {
      const anchor = s.entries.has(s.anchor) ? s.anchor : s.focus
      if (!range || !s.selectionView) {
        const next = commitGraph.toggle(
          range && s.range ? s.range.selected : s.selected,
          s.visible,
          id,
          anchor,
          range,
        )
        choose(next, range ? anchor : id, range)
      }
    } else {
      s.anchor = id
      s.range = null
    }
    const changed = s.focus !== id
    const match = s.entries.get(id).match
    if (s.neighbors && match)
      s.neighbors = {
        focus: id,
        anchor: id,
        scroll: Math.max(0, (match - 3) * height()),
        laneStart: 0,
      }
    s.focus = id
    s.issue = ''
    s.showBranch = false
    s.branchName = ''
    if (changed) s.comparison = null
    if (changed || s.tab === 'edit') s.tab = 'details'
    if (s.selectionView && !s.selected.has(id)) return selectionChanged()
    const column = s.entries.get(id).column
    if (column < s.laneStart || column >= s.laneStart + 9) {
      s.laneStart = Math.floor(column / 9) * 9
      filter()
    }
    if (center) alignFocus(true)
    refresh({ reveal: !center, focus })
    detailSoon()
  }
  function enterGraph() {
    const viewport = document.getElementById('graphViewport')
    if (!s.focus || s.editor) return
    s.returnFocus = ''
    s.anchor = s.focus
    s.range = null
    positionGraph(viewport, true)
    viewport.focus({ preventScroll: true })
  }
  function localFilter() {
    const previous = s.focus
    if (!s.editor) s.returnFocus ||= previous
    s.neighbors = null
    s.range = null
    filter()
    updateFilters()
    refresh({ reveal: true, keepInspector: previous === s.focus })
    if (previous !== s.focus) detailSoon()
  }
  function jump(id) {
    if (s.editor || !s.byId.has(id))
      return reload({ scope: id, query: '', filter: '' })
    const selectedOnly = !!s.selectionView
    if (selectedOnly) {
      s.selectionView = null
      filter()
    }
    if (!s.entries.has(id)) {
      clearLocalFilters()
      filter()
      render()
    } else if (selectedOnly) render()
    s.expanded = false
    focusRow(id)
  }
  async function followRelative(id) {
    if (s.editor) return jump(id)
    if (s.entries.has(id)) {
      s.expanded = false
      return focusRow(id)
    }
    if (s.byId.has(id) && s.matches?.length && !s.query && !s.selectionView)
      return showNeighbors(true, id)
    await jump(id)
    if (!model.error && model.page === 'history' && s.focus === id) enterGraph()
  }
  function follow(relation) {
    const row = current()
    if (s.editor || !row) return
    const parent = relation === 'parents'
    if (parent && atBoundary(row.id))
      return toast('Parents are outside this shallow history.')
    const ids = parent
      ? row.parents
      : (s.children.get(row.id) || []).map((child) => child.id)
    if (!ids.length)
      return toast(
        parent
          ? 'This commit has no parent.'
          : 'No children in the loaded history.',
      )
    if (ids.length === 1) return followRelative(ids[0])
    showRelativeMenu(s, relation, ids, followRelative)
  }
  function clearLocalFilters() {
    s.search = s.query
    s.type = 'all'
    s.neighbors = null
    s.refine = null
    s.filtersOpen = false
    s.searchMode = s.filter || 'loaded'
    s.range = null
  }
  function trace(id, path) {
    if (!path || /[\r\n�]/.test(path)) {
      s.issue =
        'File history needs a path representable as a single line of UTF-8.'
      inspector()
      return
    }
    return reload({ scope: id, order: 'topo', filter: 'path', query: path })
  }
  async function finder(tab, positions, location) {
    if (tab !== 'actions' && model.repo && !s.data)
      await run('Reading local history…', open)
    const row = location
      ? { id: location.id, tree: s.byId.get(location.id)?.tree }
      : current()
    const inHistory = (callback) => async (value) => {
      if (model.page !== 'history') {
        await actions.history()
        if (model.error) return
      }
      if (s.data && model.page === 'history') callback(value)
    }
    historyFinder.open(
      tab,
      {
        data: s.data,
        loadJump:
          model.repo && !s.data ? (saved) => finder('jump', saved) : null,
        row,
        location,
        refName,
        date,
        jump: inHistory(jump),
        compare: inHistory((id) =>
          openFiles(false, { target: s.data.head, base: id, comparing: true }),
        ),
        trace: inHistory((path) => trace(row.id, path)),
      },
      positions,
    )
  }
  function menuFor(id, point) {
    const viewport = document.querySelector('#graphViewport')
    if (!viewport || !s.byId.has(id) || s.editor) return
    const anchor = s.anchor || s.focus
    focusRow(id)
    s.anchor = anchor
    if (!point) {
      const bounds = document
        .getElementById('commit-' + id)
        ?.getBoundingClientRect()
      if (!bounds) return
      point = { x: bounds.left + trackWidth() + 48, y: bounds.bottom - 6 }
    }
    const range = !s.selectionView && anchor !== id && s.entries.has(anchor)
    showCommitMenu(viewport, s, point, range, (action) => {
      if (action === 'toggle' || action === 'range')
        return focusRow(id, { select: true, range: action === 'range' })
      if (action === 'editOne') return openEditor(false, false)
      command(action)
    })
  }
  function openEditor(sign = false, many = !sign) {
    if (model.recoveryDraft) {
      revealDraftNotice()
      return toast(
        model.recoveryDraft.unreadable
          ? 'Resolve the unreadable draft before editing history.'
          : 'Recover or discard the earlier draft first.',
      )
    }
    if (s.editor) {
      s.tab = 'edit'
      refresh()
      return
    }
    if (sign && !model.repo.profile) return actions.profile()
    if (!s.data.branch || !s.data.head || s.data.shallow) {
      s.issue =
        'Editing needs a checked-out local branch with complete history.'
      inspector()
      return
    }
    const selection = many && s.selected.size ? selectedRows() : [current()]
    if (!selection[0]) return
    return run('Preparing selected commits…', async () => {
      const fresh =
        selection.length === 1 ? await api.detail(selection[0].id) : null
      if (fresh) retain(fresh)
      s.editor = historyEditor.create(
        fresh ? [fresh] : selection,
        sign,
        s.data.rows.length,
      )
      s.editor.dirty = sign
      model.review = null
      s.issue = ''
      s.review = null
      s.tab = 'edit'
      s.expanded = innerWidth < 990
      changedDraft()
    })
  }
  async function compareBackup(tip, otherTip) {
    // An open graph can be filtered or have an active draft. Read HEAD
    // independently only when it is one of the comparison endpoints.
    const hadGraph = !!s.data
    // Resolve a changed display time zone before installing the new comparison.
    await open()
    let target = otherTip || s.data.head
    if (!otherTip && hadGraph) {
      const page = await api.graph({
        scope: 'head',
        order: 'topo',
        filter: '',
        query: '',
        offset: 0,
        snapshot: '',
      })
      target = page.head
    }
    if (!target)
      throw new Error('HEAD has no commit to compare with this backup.')
    const comparison = await diffViewer.load(
      s,
      { id: target, parents: [] },
      null,
      {
        base: tip,
        target,
        comparing: true,
        backup: tip,
        bothBackups: !!otherTip,
      },
    )
    s.comparison = comparison
    s.tab = 'files'
    s.expanded = true
  }
  function openFiles(compare = false, options = {}) {
    const selected = compare ? selectedRows() : null
    const other = options.target || s.comparison?.target
    const target =
      selected?.[0] || current() || (other && { id: other, parents: [] })
    if (!target) return
    if (!compare && !Object.keys(options).length && atBoundary(target.id)) {
      s.issue =
        'The parent is outside this shallow history. Fetch more history in Git, or select two local commits to compare.'
      inspector()
      return
    }
    if (
      !compare &&
      !Object.keys(options).length &&
      s.comparison?.target === target.id
    ) {
      s.tab = 'files'
      inspector()
      patchTarget()?.focus({ preventScroll: true })
      return
    }
    return run(
      'Reading changes…',
      async () => {
        const next = await diffViewer.load(s, target, selected, options)
        s.comparison = next
        s.tab = 'files'
        s.issue = ''
        s.expanded = true
      },
      { focusDiff: true },
    )
  }
  function patchTarget() {
    return (
      content.querySelector('#patchView .patch') ||
      content.querySelector('#inspector [data-h=expand]')
    )
  }
  async function copy(value, label) {
    await api.copy(value)
    toast(label + ' copied.')
  }
  function command(action, button) {
    if (!s.data && action !== 'reload') return
    const row = current()
    switch (action) {
      case 'lanes':
        s.laneStart = s.laneStart + 9 < s.layout.width ? s.laneStart + 9 : 0
        filter()
        refresh()
        break
      case 'help':
        s.hotkeys = !s.hotkeys
        render()
        break
      case 'finder':
        return finder('jump')
      case 'refs':
        return finder('refs')
      case 'fold': {
        const label = button.dataset.group
        if (!s.folded.delete(label)) s.folded.add(label)
        button.setAttribute('aria-expanded', String(!s.folded.has(label)))
        button.nextElementSibling.hidden = s.folded.has(label)
        break
      }
      case 'source':
        if (button.hasAttribute('aria-current')) return
        return reload(
          { scope: button.dataset.id, query: '', filter: '' },
          button.dataset.ref,
        )
      case 'compareRef': {
        const base = button.dataset.id
        if (!s.editor && row && base !== row.id)
          return openFiles(false, { base, target: row.id, comparing: true })
        break
      }
      case 'tree':
        return finder('tree')
      case 'filters':
        s.filtersOpen = !s.filtersOpen || s.expanded
        s.expanded = false
        updateFilters()
        refresh({ reveal: true, keepInspector: true })
        if (s.filtersOpen) document.getElementById('historyPerson').focus()
        else document.querySelector('[data-h=filters]').focus()
        break
      case 'filterPerson': {
        const role = button.dataset.role
        const person = personFilter(row, role)
        if (!person || s.selectionView || s.editor) return
        s.refine = { from: '', through: '', ...s.refine, role, person }
        s.filtersOpen = true
        s.expanded = false
        localFilter()
        const input = document.getElementById('historyPerson')
        input.focus()
        input.select()
        break
      }
      case 'resetFilters':
        s.refine = null
        s.filtersOpen = true
        localFilter()
        document.getElementById('historyPerson').focus()
        break
      case 'reflog':
        return finder('events')
      case 'trace':
        return trace(
          s.comparison.target,
          s.comparison.files[s.comparison.index].path,
        )
      case 'reload':
        return reload()
      case 'refreshExternal':
        if (s.external && !s.editor && !s.review && !model.review)
          return reload()
        break
      case 'dismissExternal':
        if (s.external) s.dismissed.add(commitGraph.changeKey(s.external))
        s.external = null
        externalNotice()
        break
      case 'back':
      case 'forward':
        return travel(action)
      case 'more':
        return run('Loading more history…', () => load(true))
      case 'morePages':
        return run('Loading more history…', () => load(true, {}, 'many'))
      case 'findOlder':
        return findOlder()
      case 'selection':
        return showSelection(true)
      case 'resumeGraph':
        return showSelection(false)
      case 'showNeighbors':
      case 'matchOnly':
        return showNeighbors(action === 'showNeighbors')
      case 'previousMatch':
      case 'nextMatch':
        return moveMatch(action === 'nextMatch' ? 'next' : 'previous')
      case 'selectMatches':
      case 'deselectMatches':
        if (s.matches?.length && !s.selectionView) return select(action)
        break
      case 'showContext':
        if (s.query && !s.selectionView) return revealResult()
        if (s.matches?.length && !s.query && !s.selectionView && !s.neighbors)
          return showNeighbors(true)
        if (row && !s.editor) return jump(row.id)
        break
      case 'undoSelection':
      case 'redoSelection':
        return restoreSelection(action)
      case 'toggleVisible':
        if (!s.visible.length || s.editor) return
        return select(
          button.getAttribute('aria-checked') === 'true' ? 'noneShown' : 'all',
        )
      case 'clear':
        if (s.selected.size && !s.editor) {
          choose(new Set(), '')
          s.issue = ''
          selectionChanged()
        }
        break
      case 'signMany':
        return openEditor(true, true)
      case 'details':
        s.tab = 'details'
        s.issue = ''
        inspector()
        detailSoon()
        break
      case 'edit':
      case 'resumeEdit':
        return openEditor()
      case 'sign':
        return openEditor(true)
      case 'splitPatch':
        return historyEditor.showSplitPatch(s, button)
      case 'expand':
        s.expanded = !s.expanded
        refresh({ reveal: true })
        break
      case 'files':
        return openFiles()
      case 'compare':
        return openFiles(true)
      case 'compareDetails':
        return commitComparison.compareDetails(s.comparison)
      case 'pin':
        if (!row) return
        s.pin = s.pin?.id === row.id ? null : comparisonPin(row)
        announce(
          s.pin
            ? 'Pinned ' + short(row.id) + ' for comparison.'
            : 'Comparison pin cleared.',
        )
        refresh({ reveal: true, focus: true })
        break
      case 'unpin':
        s.pin = null
        refresh({ focus: !s.expanded })
        break
      case 'comparePin':
        if (s.pin && row && s.pin.id !== row.id && !s.editor)
          return openFiles(false, {
            base: s.pin.id,
            target: row.id,
            comparing: true,
          })
        break
      case 'ownPatch':
        s.comparison = null
        s.tab = 'details'
        return openFiles()
      case 'swap':
        return openFiles(false, {
          target: s.comparison.base,
          base: s.comparison.target,
        })
      case 'copyId':
        return copyRows([row])
      case 'copySelection':
        return copyRows(selectedRows())
      case 'copySummary':
        return copyRows([row], true)
      case 'copyTree':
        return run('Copying tree ID…', () => copy(row.tree, 'Tree ID'))
      case 'copyMessage':
        return run('Copying message…', async () =>
          copy((await api.detail(row.id)).message, 'Message'),
        )
      case 'branch':
        s.showBranch = !s.showBranch
        inspector()
        document.querySelector('#newBranchName')?.focus()
        break
      case 'verify':
        return checkSignatures([row])
      case 'hideChecks':
        s.checked = ''
        render()
        break
      case 'jump':
        return jump(button.dataset.id)
      case 'relative':
        return followRelative(button.dataset.id)
      case 'parents':
      case 'children':
        return follow(action)
      case 'head':
        if (!s.data.head || s.editor) return
        if (s.byId.has(s.data.head)) return jump(s.data.head)
        return reload({ scope: 'head', query: '', filter: '' }).then(() => {
          if (!model.error && model.page === 'history') enterGraph()
        })
      case 'compareHead':
        if (s.data.head && row && s.data.head !== row.id && !s.editor)
          return openFiles(false, {
            base: row.id,
            target: s.data.head,
            comparing: true,
          })
        break
      case 'dismiss':
        s.issue = ''
        inspector()
        break
      case 'clearResult':
        s.result = null
        inspector()
        break
      case 'clearFilters':
        if (s.selectionView) s.selectionView.search = ''
        else if (s.query && s.type === 'all' && !hasCriteria(s.refine))
          return reload({ query: '', filter: '' })
        else clearLocalFilters()
        filter()
        s.scroll = 0
        render()
        enterGraph()
        detailSoon()
        break
      case 'resetSearch':
        return reload({ query: '', filter: '' })
      case 'revealResult':
        return revealResult()
      case 'searchMessages':
        return reload({ query: s.search.trim(), filter: 'grep' })
      case 'resolveCommit':
        return run('Looking up commit…', async () => {
          if (!(await discard())) return
          const id = await api.resolve(s.search.trim())
          await load(false, { scope: id, query: '', filter: '' })
        })
      case 'follow':
        return reload({
          query: s.query,
          filter: s.filter === 'path' ? 'follow' : 'path',
        })
      case 'discardEdit':
        return run('Closing editor…', async () => {
          if (!(await discard())) return
          if (s.staleHead)
            return load(false, { scope: 'head', query: '', filter: '' })
          s.editor = null
          s.review = null
          s.tab = 'details'
          s.issue = ''
          s.expanded = false
          // A filter may have hidden the focused commit while the editor held it.
          filter()
          changedDraft()
          detailSoon()
        })
      case 'previewEdit': {
        const request = historyEditor.prepare(s, inspector)
        if (!request) return
        return run(
          'Checking every affected commit…',
          async () => {
            s.review = null
            resetPlan()
            const result = await api.previewEdits(request)
            adopt(result)
            s.review = result.summary
            s.issue = ''
            s.expanded = true
          },
          { focusPlan: true },
        )
      }
      case 'backEdit':
        historyEditor.endReview(s)
        inspector()
        document
          .querySelector('#edit-operation, #editForm [data-h="doneSubjects"]')
          ?.focus()
        break
      case 'applyEdit':
        return run(
          'Applying reviewed changes and verifying signatures…',
          async () => {
            try {
              const result = await api.applyEdits()
              if (!result) return
              adopt(await api.state())
              reset()
              resetPlan()
              s.result = result
              await refreshAfterWrite(
                'History updated. The original branch tip is backed up.',
                () => load(),
              )
            } catch (error) {
              historyEditor.endReview(s)
              adopt(await api.state())
              throw error
            }
          },
        )
      default:
        if (action.startsWith('diff-'))
          return diffViewer.command(s, action, button, inspector)
        historyEditor.command(s, action, button, inspector)
        if (!s.review && s.editor?.dirty) scheduleDraft()
    }
  }
  function click(event) {
    const row = event.target.closest('[data-oid]')
    if (row) {
      focusRow(row.dataset.oid, {
        select:
          !!event.target.closest('[data-check]') ||
          event.ctrlKey ||
          event.metaKey,
        range: event.shiftKey,
      })
      return true
    }
    const el = event.target.closest('button[data-h]')
    if (el) {
      command(el.dataset.h, el)
      return true
    }
    return false
  }
  function input(el) {
    if (['historyPerson', 'historyFrom', 'historyThrough'].includes(el.id))
      return readFilters()
    if (el.id === 'historyQuery') {
      if (s.selectionView) s.selectionView.search = el.value
      else s.search = el.value
      if (s.selectionView || s.searchMode === 'loaded') localFilter()
    }
    if (el.id === 'newBranchName') s.branchName = el.value
    if (el.closest('.edit-review')) return historyEditor.input(s, el)
    if (el.closest('#editForm')) {
      if (historyEditor.input(s, el) && s.editor?.dirty) scheduleDraft()
    }
    if (el.id === 'diffFind') {
      s.comparison.search = el.value
      s.comparison.match = 0
      diffViewer.find(s.comparison)
    }
  }
  function change(el) {
    switch (el.id) {
      case 'historyRole':
        return readFilters()
      case 'historyDates': {
        const preset = el.value
        el.value = ''
        return setDates(preset)
      }
      case 'historyScope':
        return reload(
          { scope: el.value, query: '', filter: '' },
          el.selectedOptions[0]?.dataset.ref,
        )
      case 'selectionTools': {
        const mode = el.value
        el.value = ''
        return select(mode)
      }
      case 'historyOrder':
        return reload({ order: el.value })
      case 'historyKind':
        s.type = el.value
        localFilter()
        break
      case 'historySearchMode':
        if (el.value === 'loaded' && s.query)
          return reload({ query: '', filter: '' })
        s.searchMode = el.value
        s.neighbors = null
        s.range = null
        filter()
        if (!s.editor) alignFocus()
        render()
        document.querySelector('#historyQuery')?.focus()
        detailSoon()
        break
      case 'diffBase':
        return openFiles(false, { base: el.value })
      case 'diffAncestor':
        if (el.value) return openFiles(false, { base: el.value })
        break
      case 'diffFile':
        return diffViewer.choose(s.comparison, Number(el.value))
      case 'diffContext':
        return openFiles(false, { context: Number(el.value) })
      case 'diffWhitespace':
        return openFiles(false, { ignore: el.checked })
      default:
        if (el.id !== 'splitFind' && el.closest('#editForm')) {
          historyEditor.change(s, el, inspector)
          if (s.editor?.dirty) scheduleDraft()
        }
    }
  }
  function submit(form) {
    if (form.id === 'commitSearch') {
      if (s.selectionView || s.searchMode === 'loaded') {
        return enterGraph()
      }
      const query = ['path', 'follow', 'code'].includes(s.searchMode)
        ? s.search
        : s.search.trim()
      return reload({ query, filter: query ? s.searchMode : '' })
    }
    if (form.id === 'newBranch')
      return run('Creating branch…', async () => {
        const name = s.branchName
        const status = await api.branch(s.focus, name)
        if (status) {
          s.showBranch = false
          s.branchName = ''
          const outcome = branchOutcome(status, name)
          branchCreated(name, s.focus)
          if (s.editor) toast(outcome)
          else await refreshAfterWrite(outcome, () => load())
        }
      })
    if (form.id === 'editForm') return command('previewEdit')
  }
  function key(event) {
    if (!s.data || event.isComposing) return false
    if (s.editor && historyEditor.key(event, s)) return true
    if (
      event.key === 'F3' &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !s.expanded &&
      !s.editor &&
      s.matches?.length &&
      ['graphViewport', 'historyQuery', 'historyPerson'].includes(
        event.target.id,
      )
    ) {
      moveMatch(event.shiftKey ? 'previous' : 'next', false)
      return true
    }
    if (
      event.target.id === 'diffFind' &&
      event.key === 'Enter' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      diffViewer.moveMatch(s.comparison, event.shiftKey ? -1 : 1)
      return true
    }
    if (event.altKey) {
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.repeat ||
        event.target.closest?.('input,select,textarea,[contenteditable]')
      )
        return false
      if (event.key === 'ArrowLeft') travel('back')
      else if (event.key === 'ArrowRight') travel('forward')
      else return false
      return true
    }
    const mod = mac ? event.metaKey : event.ctrlKey
    const letter = event.key.toLowerCase()
    if (
      mod &&
      (shortcutOwner(
        (event.shiftKey ? 'Shift+' : '') + event.key.toUpperCase(),
      ) ||
        (!event.shiftKey && letter === 'p'))
    )
      return false
    if (mod && !event.shiftKey && event.key.toLowerCase() === 'f') {
      if (s.expanded && s.tab !== 'files') command('expand')
      const input = document.querySelector(
        s.tab === 'files' ? '#diffFind' : '#historyQuery',
      )
      if (input) {
        input.focus()
        input.select()
        return true
      }
    }
    if (
      event.key === 'Escape' &&
      event.target.id === 'historyQuery' &&
      s.selectionView &&
      !s.selectionView.search
    ) {
      showSelection(false)
      return true
    }
    if (
      !s.editor &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      s.focus &&
      (event.target.id === 'historyPerson' ||
        (event.target.id === 'historyQuery' &&
          (s.selectionView || s.searchMode === 'loaded')))
    ) {
      if (event.key === 'Enter') {
        enterGraph()
        return true
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        if (s.neighbors) {
          moveMatch(event.key === 'ArrowUp' ? 'previous' : 'next', false)
          return true
        }
        const index = s.entries.get(s.focus).index
        const next = s.visible[index + (event.key === 'ArrowUp' ? -1 : 1)]
        if (next) focusRow(next.id, { focus: false })
        return true
      }
    }
    if (event.target.closest?.('input,select,textarea,[contenteditable]'))
      return false
    const rail = event.target.closest?.('#railContext')
    if (rail) return sourceKey(rail, event)
    const graph = event.target.id === 'graphViewport'
    if (graph && !s.editor && mod) {
      if (letter === 'z' || (letter === 'y' && !event.shiftKey)) {
        if (!event.repeat)
          restoreSelection(
            event.shiftKey || letter === 'y'
              ? 'redoSelection'
              : 'undoSelection',
          )
      } else if (
        !event.shiftKey &&
        letter === 'c' &&
        getSelection().isCollapsed &&
        (s.selected.size || s.focus)
      ) {
        if (!event.repeat)
          copyRows(s.selected.size ? selectedRows() : [current()])
      } else if (!event.shiftKey && letter === 'a') {
        if (!event.repeat && !s.selectionView && s.visible.length) select('all')
      } else return false
      return true
    }
    if (event.key === 'Escape') {
      if (s.expanded) command('expand')
      else if (s.hotkeys) command('help')
      else if (s.selectionView) showSelection(false)
      else if (s.neighbors && !s.editor) showNeighbors(false)
      else if (!s.editor) command('clear')
      return true
    }
    if (!mod && !s.editor && graph && event.key === 's' && s.selected.size) {
      if (!event.repeat) showSelection(!s.selectionView)
      return true
    }
    if (!mod && !s.editor && graph && s.data.head && event.key === 'h') {
      if (!event.repeat) command('head')
      return true
    }
    if (mod || s.editor || s.expanded || !s.visible.length) return false
    if (
      graph &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
    ) {
      if (!event.repeat)
        follow(event.key === 'ArrowLeft' ? 'parents' : 'children')
      return true
    }
    if (
      event.target.id === 'graphViewport' &&
      (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))
    ) {
      menuFor(s.focus)
      return true
    }
    const index = s.entries.get(s.focus)?.index ?? 0
    const moves = {
      ArrowUp: index - 1,
      ArrowDown: index + 1,
      j: index + 1,
      k: index - 1,
      Home: 0,
      End: s.visible.length - 1,
    }
    if (graph && (event.key === 'PageDown' || event.key === 'PageUp')) {
      const page = Math.max(
        1,
        Math.floor(event.target.clientHeight / height()) - 1,
      )
      const delta = event.key === 'PageDown' ? page : -page
      moves[event.key] = index + delta
      event.target.scrollTop += delta * height()
    }
    if (Object.hasOwn(moves, event.key)) {
      const next = Math.max(0, Math.min(s.visible.length - 1, moves[event.key]))
      focusRow(s.visible[next].id, { range: event.shiftKey })
      return true
    }
    if (event.key === ' ' && event.target.id === 'graphViewport')
      focusRow(s.focus, { select: true, range: event.shiftKey })
    else if (event.key === 'e') openEditor()
    else if (graph && event.shiftKey && letter === 'd') {
      if (!event.repeat) command('compareHead')
    } else if (event.key === 'd') openFiles()
    else if (event.key === 'p' && event.target.id === 'graphViewport')
      command('pin')
    else if (
      event.key === 'c' &&
      event.target.id === 'graphViewport' &&
      s.pin &&
      s.pin.id !== s.focus
    )
      command('comparePin')
    else return false
    return true
  }
  window.addEventListener('resize', () => {
    if (model.page === 'history') {
      sizeInspector()
      paint()
    }
  })
  return {
    reset,
    open,
    finder,
    pasteSelection: () => select('paste'),
    render: renderWorkspace,
    header,
    overview,
    sources,
    mount,
    click,
    input,
    change,
    submit,
    key,
    discard,
    changedDraft,
    branchCreated,
    compareBackup,
    patchTarget,
    snapshot: () => historyEditor.snapshot(s),
    session,
    restoreDraft,
    savedProfileChanged,
    checkHead,
    observe,
    identities: (match) => signingKeys.identities(s.data?.rows || [], match),
    invalidate,
    hasEditor: () => !!s.editor,
    hasDraft: () => !!s.editor?.dirty,
    hasReview: () => !!s.review,
    clearReview: () => historyEditor.endReview(s),
    showAt: async (id, name) => {
      await load(false, { scope: id, query: '', filter: '' }, '', name)
    },
  }
})()
