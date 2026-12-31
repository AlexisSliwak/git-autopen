const { readJSON, writeJSON } = require('./storage.cjs')
const { graphQuery, id, requireText } = require('./history.cjs')

const pages = [
  'workspace',
  'history',
  'profile',
  'backups',
  'settings',
  'guide',
]
const sections = ['general', 'editor', 'updates', 'shortcuts', 'support']
const zoomLevels = [80, 90, 100, 110, 125, 150]

function calendarDay(value) {
  return (
    value === '' ||
    (typeof value === 'string' &&
      /^(?!0000)\d{4}-\d\d-\d\d$/.test(value) &&
      new Date(value).toISOString().slice(0, 10) === value)
  )
}

// Keep at most ten pages of positions. Never persist commit contents, trust
// decisions or engine commands alongside the window layout.
function historyView(value) {
  if (!value) return null
  try {
    const { count, pin, folded, position } = value
    const { focus, anchor, scroll, laneStart, selected, searchMode, type } =
      position
    const request = graphQuery(value.request)
    if (
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > 2400 ||
      !Array.isArray(selected) ||
      selected.length > count ||
      new Set(selected).size !== selected.length ||
      !Number.isFinite(scroll) ||
      scroll < 0 ||
      scroll > 2400 * 128 ||
      !Number.isSafeInteger(laneStart) ||
      laneStart < 0 ||
      !Array.isArray(folded) ||
      folded.length > 5 ||
      !folded.every((name) =>
        ['Branches', 'Tags', 'Remotes', 'Stash', 'Backups'].includes(name),
      ) ||
      ![
        'all',
        'mine',
        'merges',
        'signed',
        'unsigned',
        'refs',
        'roots',
        'empty',
      ].includes(type) ||
      !!request.filter !== !!request.query ||
      /[\r\n]/.test(request.query) ||
      searchMode !== (request.filter || 'loaded')
    )
      return null
    const view = {
      snapshot: id(value.snapshot),
      request,
      count,
      pin: pin === '' ? '' : id(pin),
      folded: [...new Set(folded)],
      position: {
        sourceName: requireText(position.sourceName),
        focus: focus === '' ? '' : id(focus),
        anchor: anchor === '' ? '' : id(anchor),
        selected: selected.map(id),
        search: request.query || requireText(position.search),
        searchMode,
        type,
        scroll,
        laneStart,
      },
    }
    if (Object.hasOwn(position, 'refine')) {
      const { role, person, from, through } = position.refine
      if (
        !['author', 'committer'].includes(role) ||
        /[\r\n]/.test(requireText(person)) ||
        !calendarDay(from) ||
        !calendarDay(through) ||
        (from && through && from > through)
      )
        return null
      view.position.refine = { role, person, from, through }
    }
    if (Object.hasOwn(position, 'returnFocus'))
      view.position.returnFocus = id(position.returnFocus)
    return Buffer.byteLength(JSON.stringify(view, null, 2)) <= 216 * 1024
      ? view
      : null
  } catch {
    // Invalid history must not prevent restoring a usable window.
    return null
  }
}

function layout({
  page,
  section,
  collapsed,
  zoom,
  inspectorWidth = null,
  diffSplit,
} = {}) {
  if (
    !pages.includes(page) ||
    !sections.includes(section) ||
    typeof collapsed !== 'boolean'
  )
    throw new Error('Invalid window layout. Reopen the app to reset the view.')
  return {
    page,
    section,
    collapsed,
    zoom: zoomLevels.includes(zoom) ? zoom : 100,
    diffSplit: diffSplit === true,
    inspectorWidth:
      Number.isSafeInteger(inspectorWidth) &&
      inspectorWidth >= 290 &&
      inspectorWidth <= 32768
        ? inspectorWidth
        : null,
  }
}

// Work areas and BrowserWindow bounds are both in device-independent pixels.
// Prefer the largest remaining intersection. A disconnected display falls back
// to the primary display, including on desktops with negative coordinates.
function windowBounds(saved, primary, displays) {
  const valid =
    saved &&
    ['x', 'y', 'width', 'height'].every((k) =>
      Number.isSafeInteger(saved[k]),
    ) &&
    saved.width > 0 &&
    saved.height > 0
  let area = primary
  let best = 0
  if (valid) {
    for (const display of displays) {
      const width =
        Math.min(display.x + display.width, saved.x + saved.width) -
        Math.max(display.x, saved.x)
      const height =
        Math.min(display.y + display.height, saved.y + saved.height) -
        Math.max(display.y, saved.y)
      if (width > 0 && height > 0 && width * height > best) {
        area = display
        best = width * height
      }
    }
  }
  const minWidth = Math.min(810, area.width)
  const minHeight = Math.min(610, area.height)
  const width = Math.min(
    area.width,
    Math.max(minWidth, valid ? saved.width : 1240),
  )
  const height = Math.min(
    area.height,
    Math.max(minHeight, valid ? saved.height : 840),
  )
  const position = (key, size) =>
    best
      ? Math.min(area[key] + size, Math.max(area[key], saved[key]))
      : area[key] + Math.floor(size / 2)
  return {
    width,
    height,
    minWidth,
    minHeight,
    x: position('x', area.width - width),
    y: position('y', area.height - height),
  }
}

class Session {
  constructor(file, workspace) {
    this.file = file
    this.workspace = workspace
    this.layout = layout({
      page: 'workspace',
      section: 'general',
      collapsed: false,
    })
    this.repository = null
    this.history = null
    this.maximized = false
    this.warning = ''
    this.writing = Promise.resolve()
  }
  async load() {
    try {
      const data = await readJSON(this.file)
      this.workspace?.restoreRecent(data.pinnedRecent, data.recentLabels)
      this.layout = layout(data.layout)
      this.bounds = data.bounds
      this.maximized = data.maximized === true
      this.repository = data.repository
      if (this.repository) this.rememberHistory(data.history)
    } catch (error) {
      if (error.code !== 'ENOENT')
        this.warning =
          'The previous session could not be read. Open a repository to start a new session.'
    }
  }
  rememberHistory(value) {
    this.history = historyView(value)
  }
  async pinRecent(win, repository, dir, pinned) {
    return this.savePins(win, repository, this.workspace.nextPins(dir, pinned))
  }
  async movePin(win, repository, dir, position) {
    return this.savePins(
      win,
      repository,
      this.workspace.movedPins(dir, position),
    )
  }
  async savePins(win, repository, next) {
    if (next && !(await this.save(win, repository, { pins: next })))
      throw new Error(
        'The pin change could not be saved. Check disk space and access to your application data folder, then try again.',
      )
    return this.workspace.state()
  }
  async labelRecent(win, repository, dir, value) {
    const next = this.workspace.nextLabels(dir, value)
    if (next && !(await this.save(win, repository, { labels: next })))
      throw new Error(
        'The label could not be saved. Check disk space and access to your application data folder, then try again.',
      )
    return this.workspace.state()
  }
  save(win, repository, { pins, labels } = {}) {
    this.repository = repository
    if (!repository) this.history = null
    this.bounds = win.getNormalBounds()
    if (!win.isMinimized()) this.maximized = win.isMaximized()
    const data = {
      bounds: this.bounds,
      maximized: this.maximized,
      layout: this.layout,
      repository,
      history: this.history,
    }
    this.writing = this.writing
      .then(async () => {
        // Read the latest committed pins and labels inside the queue so a
        // resize during a save cannot undo or resurrect a change.
        await writeJSON(this.file, {
          ...data,
          pinnedRecent: this.workspace?.pinKeys(pins),
          recentLabels: this.workspace?.recentLabels(labels),
        })
        if (pins) this.workspace.pinned = pins
        if (labels) this.workspace.labels = labels
        return true
      })
      .catch(() => {
        // Explicit changes to the recent list report their own error.
        if (!pins && !labels)
          this.warning =
            'The last workspace could not be saved. Check disk space and access to your application data folder.'
        return false
      })
    return this.writing
  }
}

module.exports = { Session, layout, windowBounds, zoomLevels }
