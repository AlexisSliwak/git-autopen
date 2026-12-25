const { readJSON, writeJSON } = require('./storage.cjs')

const pages = [
  'workspace',
  'history',
  'profile',
  'backups',
  'settings',
  'guide',
]
const sections = ['general', 'updates', 'shortcuts', 'support']

function layout({ page, section, collapsed, inspectorWidth = null } = {}) {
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
  constructor(file) {
    this.file = file
    this.layout = { page: 'workspace', section: 'general', collapsed: false }
    this.repository = null
    this.maximized = false
    this.warning = ''
    this.writing = Promise.resolve()
  }
  async load() {
    try {
      const data = await readJSON(this.file)
      this.layout = layout(data.layout)
      this.bounds = data.bounds
      this.maximized = data.maximized === true
      this.repository = data.repository
    } catch (error) {
      if (error.code !== 'ENOENT')
        this.warning =
          'The previous session could not be read. Open a repository to start a new session.'
    }
  }
  save(win, repository) {
    this.repository = repository
    this.bounds = win.getNormalBounds()
    if (!win.isMinimized()) this.maximized = win.isMaximized()
    const data = {
      bounds: this.bounds,
      maximized: this.maximized,
      layout: this.layout,
      repository,
    }
    this.writing = this.writing
      .then(() => writeJSON(this.file, data))
      .catch(() => {
        this.warning =
          'The last workspace could not be saved. Check disk space and access to your application data folder.'
      })
    return this.writing
  }
}

module.exports = { Session, layout, windowBounds }
