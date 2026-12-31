'use strict'

// A lane names the next ancestor expected on that track. Reusing a free
// slot leaves all unrelated branches vertical. Each edge ends at the exact
// parent, including shared parents and merges with more than two parents.
const commitGraph = (() => {
  // Keep view state, including the display name for shared tips. Re-read Git
  // on navigation and never restore an editor, verification or reviewed request.
  function bookmark(state) {
    const {
      scope,
      order,
      filter,
      query,
      data,
      focus,
      anchor,
      scroll,
      laneStart,
    } = state
    const local = state.searchMode === 'loaded' && !query
    return {
      request: { scope, order, filter, query },
      snapshot: data.snapshot,
      count: data.rows.length,
      position: {
        sourceName: state.sourceName,
        focus,
        anchor,
        scroll,
        laneStart,
        searchMode: local ? 'loaded' : filter || 'loaded',
        search: local ? state.search : query,
        type: ['verified', 'unverified'].includes(state.type)
          ? 'all'
          : state.type,
        ...(state.refine && { refine: { ...state.refine } }),
        ...(state.returnFocus && { returnFocus: state.returnFocus }),
        selected: new Set(state.selected),
      },
    }
  }
  // A session can restore ten pages. A filtered scroll offset counts visible
  // rows, while focus and selection always refer to the original graph.
  function sessionView(view, rows, rowHeight, visible) {
    const position = { ...view.position, selected: [...view.position.selected] }
    const count = Math.min(rows.length, 2400)
    if (rows.length > count) {
      const first = rows.slice(0, count)
      const present = new Set(first.map((row) => row.id))
      if (
        (position.focus && !present.has(position.focus)) ||
        position.selected.some((id) => !present.has(id)) ||
        (position.scroll > 0 && position.scroll >= visible(first) * rowHeight)
      )
        return null
      if (!present.has(position.anchor)) position.anchor = ''
      if (!present.has(position.returnFocus)) delete position.returnFocus
    }
    return { ...view, count, position }
  }
  // A local branch addition must not revive a dismissed notice. If the
  // added ref has itself moved or disappeared, only the full snapshot applies.
  const changeKey = (current) => current.original || current.snapshot
  function changed(data, current, dismissed) {
    if (dismissed.has(changeKey(current))) return false
    return (
      data.branch !== current.branch ||
      data.head !== current.head ||
      data.snapshot !== current.original
    )
  }
  // A source is read by object ID, even when several names share a tip.
  // Keep the chosen name only for display and only while it still matches.
  function sources({ branch, refs }, scope, name) {
    const groups = new Map([
      ['Branches', []],
      ['Remotes', []],
      ['Tags', []],
      ['Stash', []],
      ['Backups', []],
    ])
    const kinds = {
      branch: 'Branches',
      remote: 'Remotes',
      tag: 'Tags',
      annotated: 'Tags',
      stash: 'Stash',
      backup: 'Backups',
    }
    let active
    for (const ref of refs) {
      if (ref.name === branch) continue
      groups.get(kinds[ref.kind])?.push(ref)
      if (ref.id === scope && (!active || ref.name === name)) active = ref
    }
    return { groups, active }
  }
  async function restorePages(saved, data, read) {
    if (data.snapshot !== saved.snapshot) return false
    while (data.more && data.rows.length < saved.count) {
      const page = await read({
        ...saved.request,
        offset: data.rows.length,
        snapshot: saved.snapshot,
      })
      if (!page.rows.length || page.snapshot !== saved.snapshot)
        throw new Error(
          'History changed while restoring the previous view. Refresh the graph.',
        )
      data.rows.push(...page.rows)
      data.more = page.more
    }
    const present = new Set(data.rows.map((row) => row.id))
    return (
      data.rows.length === saved.count &&
      (!saved.position.focus || present.has(saved.position.focus)) &&
      (!saved.position.returnFocus ||
        present.has(saved.position.returnFocus)) &&
      (!saved.position.anchor || present.has(saved.position.anchor)) &&
      [...saved.position.selected].every((id) => present.has(id))
    )
  }
  // Stage every page before publishing. A failed or canceled search leaves
  // the original snapshot, loaded rows and selection together.
  async function morePages(data, request, read, find, limit = find ? 10 : 1) {
    let page = data
    const added = []
    for (let i = 0; i < limit && page.more; i++) {
      page = await read({
        ...request,
        offset: data.rows.length + added.length,
        snapshot: data.snapshot,
      })
      if (!page.rows.length || page.snapshot !== data.snapshot)
        throw new Error(
          'History changed while loading more commits. Refresh the graph.',
        )
      added.push(...page.rows)
      if (find?.(page.rows, added)) break
    }
    return { ...page, rows: data.rows.concat(added) }
  }
  // A Git search has its own snapshot. Locate the exact result in a fresh
  // unfiltered walk, bounded to the same ten pages a session can remember.
  async function locateCommit({ scope, order }, id, read) {
    const request = {
      scope,
      order,
      filter: '',
      query: '',
      offset: 0,
      snapshot: '',
    }
    const hit = (rows) => rows.some((row) => row.id === id)
    let data = await read(request)
    if (hit(data.rows)) return { scope, data }
    if (data.more) {
      data = await morePages(data, request, read, hit, 9)
      if (hit(data.rows)) return { scope, data }
    }
    data = await read({ ...request, scope: id })
    if (data.rows[0]?.id !== id)
      throw new Error(
        'Could not find the commit. Refresh history and try again.',
      )
    return { scope: id, data }
  }
  // Almost every commit has at most two different parents. Build a set only
  // when a repeated parent is possible.
  function distinctParents(parents) {
    return parents.length < 2 ||
      (parents.length === 2 && parents[0] !== parents[1])
      ? parents
      : new Set(parents)
  }
  function layout(
    rows,
    {
      more = false,
      first = false,
      filtered = false,
      laneStart = 0,
      laneSpan = 9,
    } = {},
  ) {
    const lanes = [],
      waiting = new Map()
    // Most parents are on the very next row. Only index every ID, and only
    // look one up, when a parent is somewhere else.
    let ids
    const visible = (id, index) => {
      if (rows[index + 1]?.id === id) return true
      ids ??= new Set(rows.map((row) => row.id))
      return ids.has(id)
    }
    let colors = 0,
      width = 1,
      free = 0
    const nextColor = () => colors++ % 8
    // Every lane before `free` is taken, so each search resumes from there.
    const vacant = () => {
      while (free < lanes.length && lanes[free]) free++
      return free
    }
    const release = (i) => {
      lanes[i] = null
      if (i < free) free = i
    }
    const entries = rows.map((row, index) => {
      // First-parent tracks can converge. Join them at the ancestor itself
      // so a side branch cannot steal the main line several rows early.
      const sources = waiting.get(row.id) || []
      const incoming = !!sources.length
      if (incoming) waiting.delete(row.id)
      const column = incoming
        ? sources.reduce((a, b) => Math.min(a, b))
        : vacant()
      const color = incoming ? lanes[column].color : nextColor()
      const arrivals = sources.map((i) => ({
        column: i,
        color: lanes[i].color,
      }))
      sources.forEach(release)
      release(column)
      const through = []
      for (
        let i = laneStart;
        i < Math.min(lanes.length, laneStart + laneSpan);
        i++
      ) {
        if (lanes[i]) through.push({ column: i, color: lanes[i].color })
      }
      const links = []
      let parentIndex = 0,
        hidden = 0
      for (const id of distinctParents(row.parents)) {
        const primary = parentIndex++ === 0
        if (
          row.flags?.includes('shallow') ||
          (!primary && first) ||
          ((!more || filtered) && !visible(id, index))
        ) {
          hidden++
          continue
        }
        const waiters = waiting.get(id)
        let target = primary ? undefined : waiters?.[0]
        if (target === undefined) {
          target = primary ? column : vacant()
          lanes[target] = { id, color: primary ? color : nextColor() }
          if (waiters) waiters.push(target)
          else waiting.set(id, [target])
        }
        links.push({ id, column: target, color: lanes[target].color })
      }
      while (lanes.at(-1) === null) lanes.pop()
      free = Math.min(free, lanes.length)
      width = Math.max(width, column + 1, lanes.length)
      return {
        row,
        index,
        incoming,
        column,
        color,
        arrivals,
        through,
        links,
        hidden,
      }
    })
    return { width, entries }
  }

  // Add the inclusive last day in calendar space before applying the
  // display zone. A local day can last 23 or 25 hours, or be skipped.
  function midnight(value, utc, nextDay = false) {
    const date = new Date(value + 'T00:00:00Z')
    if (!Number.isFinite(+date)) return NaN
    if (nextDay) date.setUTCDate(date.getUTCDate() + 1)
    if (utc) return +date / 1000
    return Date.parse(date.toISOString().slice(0, -1)) / 1000
  }
  function dateRange(key, { utc, role, rows = [], now = new Date() }) {
    if (key === 'clear') return { from: '', through: '' }
    // Compare wall times in the display zone, formatting only the endpoints.
    const cursor = new Date()
    const shown = (ms) => {
      if (utc) return ms
      cursor.setTime(ms)
      return ms - cursor.getTimezoneOffset() * 60000
    }
    let start, end
    if (key === 'focused' || key === 'selection') {
      const field = role === 'committer' ? 'committed' : 'date'
      let first = Infinity,
        last = -Infinity
      for (const row of rows) {
        const time = shown(timestampSeconds(row[field]) * 1000)
        if (!Number.isFinite(time)) return
        first = Math.min(first, time)
        last = Math.max(last, time)
      }
      if (first > last || last >= Date.UTC(10000, 0, 1)) return
      start = new Date(first)
      end = new Date(last)
    } else {
      // Calendar arithmetic avoids losing a day around daylight saving.
      end = new Date(shown(+now))
      if (key === 'yesterday') end.setUTCDate(end.getUTCDate() - 1)
      if (key === 'lastMonth') end.setUTCDate(0)
      start = new Date(end)
      if (key === 'lastMonth' || key === 'thisMonth') start.setUTCDate(1)
      if (key === 'week' || key === 'month')
        start.setUTCDate(start.getUTCDate() - (key === 'week' ? 6 : 29))
    }
    return {
      from: start.toISOString().slice(0, 10),
      through: end.toISOString().slice(0, 10),
    }
  }
  function filter(rows, query, kind, refs, profile, checks, refine = {}) {
    const text = query.trim().toLocaleLowerCase()
    const contains = (value) => value?.toLocaleLowerCase().includes(text)
    const { role = 'author', person = '', from, through, utc } = refine
    const address = role === 'author' ? 'email' : 'committerEmail'
    const time = role === 'author' ? 'date' : 'committed'
    const identity = person.trim().toLocaleLowerCase()
    const start = from ? midnight(from, utc) : -Infinity
    const end = through ? midnight(through, utc, true) : Infinity
    const match = (item, who) =>
      profile &&
      item[who] === profile.name &&
      item[who === 'author' ? 'email' : 'committerEmail'] === profile.email
    const byId = kind === 'empty' && new Map(rows.map((r) => [r.id, r]))
    return rows.filter((row) => {
      if (kind === 'merges' && row.parents.length < 2) return false
      if (kind === 'roots' && row.parents.length) return false
      if (kind === 'signed' && !row.signature) return false
      if (kind === 'verified' && checks?.get(row.id) !== true) return false
      if (kind === 'unverified' && checks?.get(row.id) !== false) return false
      if (kind === 'unsigned' && row.signature) return false
      if (
        kind === 'empty' &&
        (row.parents.length !== 1 ||
          row.tree !== byId.get(row.parents[0])?.tree)
      )
        return false
      if (kind === 'refs' && !refs.get(row.id)?.length) return false
      if (
        kind === 'mine' &&
        !(
          profile &&
          ((profile.match !== 'committer' && match(row, 'author')) ||
            (profile.match !== 'author' && match(row, 'committer')))
        )
      )
        return false
      if (from || through) {
        const seconds = timestampSeconds(row[time])
        if (!(seconds >= start && seconds < end)) return false
      }
      if (
        identity &&
        !row[role]?.toLocaleLowerCase().includes(identity) &&
        !row[address]?.toLocaleLowerCase().includes(identity)
      )
        return false
      if (!text) return true
      // IDs arrive as lowercase hex. Stop at the first hit instead of
      // allocating a list of fields and refs for every row on every key.
      return (
        row.id.includes(text) ||
        contains(row.message) ||
        contains(row.author) ||
        contains(row.email) ||
        contains(row.committer) ||
        contains(row.committerEmail) ||
        refs.get(row.id)?.some((ref) => contains(ref.name))
      )
    })
  }

  // Both lists use graph order. In context the focused row can sit between
  // two matches, so locate the next one without walking all the loaded rows.
  function matchNavigation(matches, entries, focus) {
    const at = entries.get(focus)?.index ?? -1
    let lo = 0,
      hi = matches.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (entries.get(matches[mid].id).index < at) lo = mid + 1
      else hi = mid
    }
    const current = lo < matches.length && matches[lo].id === focus
    return {
      previous: matches.at(lo - 1)?.id,
      position: current ? lo + 1 : 0,
      next: (matches[current ? lo + 1 : lo] ?? matches[0])?.id,
    }
  }

  // The sets are immutable snapshots. Keep at least the most recent action
  // reversible, even if a single selection exceeds the usual memory budget.
  function rememberSelection(stack, state) {
    let ids = state.selected.size
    for (let i = stack.length - 1; i >= 0; i--) {
      ids += stack[i].selected.size
      if (stack.length - i >= 32 || ids > 100000) {
        stack.splice(0, i + 1)
        break
      }
    }
    stack.push(state)
  }

  function subject(message) {
    // Git splits subjects on LF. A bare CR would start a new ID on paste.
    const line = message.trimStart().split('\n', 1)[0].trimEnd()
    return line.replaceAll('\r', ' ') || '(no subject)'
  }

  // Copy compact IDs unless another loaded commit, even a hidden one,
  // would make the summary ambiguous when pasted back.
  function summaryIds(byId, rows) {
    const short = new Map(rows.map(({ id }) => [id.slice(0, 8), id]))
    for (const id of byId.keys()) {
      const prefix = id.slice(0, 8)
      if (short.get(prefix) !== id) short.delete(prefix)
      if (!short.size) break
    }
    return (id) => (short.has(id.slice(0, 8)) ? id.slice(0, 8) : id)
  }
  // Full IDs use the graph index directly. Only sort once, and only if the
  // user pastes abbreviated IDs. Prefix matches are adjacent in hex order.
  function selectionParser(byId) {
    let sorted
    return (text) => {
      if (text.length > 2 * 1024 * 1024)
        throw new Error('This list is too long. Paste a smaller batch.')
      const lines = text.trimEnd().split(/\r\n?|\n/, 10001)
      if (lines.length > 10000)
        throw new Error('Paste at most 10,000 lines at a time.')
      const ids = new Set()
      for (const [i, line] of lines.entries()) {
        const token = line.trimStart().split(/[ \t]/, 1)[0].toLowerCase()
        if (!token) continue
        const at = 'Line ' + (i + 1)
        if (!/^[a-f0-9]{7,64}$/.test(token))
          throw new Error(at + ' needs a commit ID of at least 7 hex digits.')
        if (byId.has(token)) {
          ids.add(token)
          continue
        }
        sorted ??= [...byId.keys()].sort()
        let lo = 0,
          hi = sorted.length
        while (lo < hi) {
          const mid = Math.floor((lo + hi) / 2)
          if (sorted[mid] < token) lo = mid + 1
          else hi = mid
        }
        if (!sorted[lo]?.startsWith(token))
          throw new Error(
            at +
              ' is outside the loaded commits. Load more history or check the ID.',
          )
        if (sorted[lo + 1]?.startsWith(token))
          throw new Error(
            at + ' matches more than one loaded commit. Use a longer ID.',
          )
        ids.add(sorted[lo])
      }
      return ids
    }
  }

  function toggle(selection, rows, id, anchor, range = false) {
    const result = new Set(selection)
    const a = rows.findIndex((row) => row.id === anchor),
      b = rows.findIndex((row) => row.id === id)
    if (b < 0) return result
    if (range && a >= 0) {
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++)
        result.add(rows[i].id)
    } else if (result.has(id)) result.delete(id)
    else result.add(id)
    return result
  }

  function timestampSeconds(value) {
    const seconds = Number(/^(\d+) [+-]\d{4}$/.exec(value)?.[1])
    // Use the same upper bound as Date without allocating one per row.
    return seconds <= 8_640_000_000_000 ? seconds : NaN
  }
  function timestamp(value) {
    const seconds = timestampSeconds(value)
    return Number.isFinite(seconds) ? new Date(seconds * 1000) : null
  }
  // Git's topological and date-order walks visit every child before its
  // parents. First mark descendants of the lower endpoint in reverse,
  // then follow only those edges from the upper endpoint. This avoids
  // swallowing unrelated rows interleaved by the graph walk.
  function ancestry(rows, selected, first = false) {
    const endpoints = rows.filter((row) => selected.has(row.id))
    if (endpoints.length !== 2)
      throw new Error('Select the two endpoints of a commit range.')
    const [tip, base] = endpoints
    const connects = new Set([base.id])
    const parents = (row) => (first ? row.parents.slice(0, 1) : row.parents)
    for (let i = rows.indexOf(base) - 1; i >= 0; i--) {
      const row = rows[i]
      if (
        !row.flags?.includes('shallow') &&
        parents(row).some((parent) => connects.has(parent))
      )
        connects.add(row.id)
      if (row === tip) break
    }
    if (!connects.has(tip.id))
      throw new Error(
        first
          ? 'These commits do not share a loaded first-parent path.'
          : 'There is no loaded ancestry path between those commits. Clear filters or choose different endpoints.',
      )
    const result = new Set([tip.id])
    for (const row of rows) {
      if (row === base) break
      if (result.has(row.id))
        for (const id of parents(row)) if (connects.has(id)) result.add(id)
    }
    return result
  }
  function localDate(value) {
    const date = timestamp(value)
    if (!date) return ''
    const zone = value.split(' ')[1]
    const offset =
      (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3))) *
      (zone[0] === '-' ? -1 : 1)
    const local = new Date(+date + offset * 60000)
    if (!Number.isFinite(+local)) return ''
    return local.toISOString().slice(0, 19)
  }
  function validZone(zone) {
    return /^(?:[+-](?:0\d|1[0-3])[0-5]\d|[+-]1400)$/.test(zone)
  }
  function gitDate(value, zone) {
    if (!validZone(zone))
      throw new Error('Use a UTC offset such as +0530 or -0800.')
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?$/.test(value))
      throw new Error('Choose a full date and time.')
    const date = new Date(value + zone.slice(0, 3) + ':' + zone.slice(3))
    const result = Math.floor(+date / 1000) + ' ' + zone
    if (
      !Number.isFinite(+date) ||
      +date < 0 ||
      localDate(result) !== (value.length === 16 ? value + ':00' : value)
    )
      throw new Error('Choose a valid date after the Unix epoch.')
    return result
  }
  return {
    sources,
    layout,
    filter,
    matchNavigation,
    rememberSelection,
    subject,
    summaryIds,
    selectionParser,
    toggle,
    ancestry,
    timestamp,
    midnight,
    localDate,
    dateRange,
    validZone,
    gitDate,
    bookmark,
    sessionView,
    changeKey,
    changed,
    restorePages,
    morePages,
    locateCommit,
  }
})()
if (typeof module !== 'undefined') module.exports = commitGraph
