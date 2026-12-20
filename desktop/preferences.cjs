const { isDeepStrictEqual } = require('node:util')
const { randomUUID } = require('node:crypto')
const {
  mkdir,
  lstat,
  readdir,
  rmdir,
  unlink,
  writeFile,
} = require('node:fs/promises')
const path = require('node:path')
const { readJSON, writeJSON } = require('./storage.cjs')

const defaults = {
  channel: 'stable',
  autoCheck: true,
  notify: true,
  restore: true,
  match: 'author',
  density: 'comfortable',
  dates: 'local',
  shortcuts: {
    pick: 'O',
    workspace: '1',
    history: '4',
    profile: '2',
    backups: '3',
    preview: 'Shift+P',
    settings: ',',
    guide: 'Shift+G',
    toggleRail: 'B',
  },
}
const projectOptions = {
  match: ['author', 'committer', 'either'],
  density: ['comfortable', 'compact'],
  dates: ['local', 'utc'],
}
const format = 'git-autopen-preferences-v1'
const invalid =
  'Invalid preferences. Choose a Git Autopen preferences export or restore defaults.'

function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
}

function checkOptions(data, project = false) {
  if (!record(data)) throw new Error(invalid)
  const result = {}
  for (const [key, value] of Object.entries(data)) {
    if (Object.hasOwn(projectOptions, key)) {
      if (!projectOptions[key].includes(value)) throw new Error(invalid)
    } else if (project || !Object.hasOwn(defaults, key)) {
      throw new Error(invalid)
    } else if (key === 'channel') {
      if (!['stable', 'nightly'].includes(value)) throw new Error(invalid)
    } else if (key === 'shortcuts') {
      if (!record(value)) throw new Error(invalid)
      const used = new Set()
      for (const [action, shortcut] of Object.entries(value)) {
        if (
          !Object.hasOwn(defaults.shortcuts, action) ||
          typeof shortcut !== 'string'
        )
          throw new Error(invalid)
        if (shortcut === '') continue
        if (
          !/^(?:Shift\+)?[A-Z0-9,]$/.test(shortcut) ||
          /^(?:Shift\+)?[ACVXZYQWRMH]$/.test(shortcut) ||
          shortcut === 'Shift+I'
        )
          throw new Error(
            'That shortcut is reserved. Choose another letter or number.',
          )
        if (used.has(shortcut))
          throw new Error(
            'That shortcut is already in use. Choose another combination.',
          )
        used.add(shortcut)
      }
      if (
        !Object.hasOwn(value, 'history') &&
        Object.keys(value).length === Object.keys(defaults.shortcuts).length - 1
      ) {
        result[key] = {
          ...value,
          history: used.has(defaults.shortcuts.history)
            ? ''
            : defaults.shortcuts.history,
        }
        continue
      }
      if (Object.keys(value).length !== Object.keys(defaults.shortcuts).length)
        throw new Error(invalid)
    } else if (typeof value !== 'boolean') throw new Error(invalid)
    result[key] = value
  }
  return result
}

function decodePreferences(value) {
  if (
    value?.format !== format ||
    !record(value.projects) ||
    Object.keys(value).some(
      (key) => !['format', 'global', 'projects'].includes(key),
    )
  )
    throw new Error(invalid)
  const global = checkOptions(value.global)
  if (Object.keys(global).length !== Object.keys(defaults).length)
    throw new Error(invalid)
  const projects = {}
  for (const [key, options] of Object.entries(value.projects)) {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error(invalid)
    projects[key] = checkOptions(options, true)
  }
  return { format, global, projects }
}

function initial() {
  return { format, global: structuredClone(defaults), projects: {} }
}

const saveError =
  'Could not save preferences. Check disk space and access to your application data folder, then retry.'
const busy =
  'Another window is saving preferences. Wait a moment, reopen Settings and try again.'

function ownerExited(pid) {
  try {
    // Signal zero checks existence without delivering a signal.
    process.kill(pid, 0)
    return false
  } catch (error) {
    return error.code === 'ESRCH'
  }
}

// Stable and Nightly run in separate processes. Serialize the reload and
// replace together. A writer that exits unexpectedly leaves only its own
// marker, which can be reclaimed without removing a future writer's marker.
async function lockPreferences(file) {
  const dir = file + '.lock'
  const owner = path.join(dir, process.pid + '-' + randomUUID())
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  try {
    await mkdir(dir, { mode: 0o700 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const info = await lstat(dir)
    if (!info.isDirectory()) throw error
    const entries = await readdir(dir)
    if (entries.length) {
      const match = /^([1-9]\d{0,9})-[a-f0-9-]{36}$/.exec(entries[0])
      if (!match || entries.length !== 1) throw error
      if (!ownerExited(Number(match[1]))) throw new Error(busy)
      await unlink(path.join(dir, entries[0]))
    } else if (Date.now() - info.mtimeMs < 30000) throw new Error(busy)
    await rmdir(dir)
    await mkdir(dir, { mode: 0o700 })
  }
  try {
    await writeFile(owner, '', { flag: 'wx', mode: 0o600 })
  } catch (error) {
    await rmdir(dir).catch(() => {})
    throw error
  }
  return async () => {
    await unlink(owner)
    await rmdir(dir)
  }
}

class Preferences {
  constructor(file) {
    this.file = file
    this.data = initial()
    this.warning = ''
  }

  async load() {
    try {
      this.data = decodePreferences(await readJSON(this.file))
      this.warning = ''
    } catch (error) {
      this.data = initial()
      if (error.code !== 'ENOENT') {
        this.data.global.autoCheck = false
        this.data.global.restore = false
      }
      this.warning =
        error.code === 'ENOENT'
          ? ''
          : 'Preferences could not be read. Automatic checks and workspace restoration are off. Import a backup or restore defaults in Settings.'
    }
  }

  view(project) {
    const global = this.data.global
    const overrides = this.data.projects[project] || {}
    return {
      global,
      overrides,
      effective: { ...global, ...overrides },
      warning: this.warning,
    }
  }

  async change(scope, key, value, project) {
    if (this.warning) throw new Error(this.warning)
    const next = structuredClone(this.data)
    if (scope === 'shortcut' && Object.hasOwn(defaults.shortcuts, key)) {
      next.global.shortcuts[key] = value
    } else if (
      scope === 'global' &&
      Object.hasOwn(defaults, key) &&
      key !== 'shortcuts'
    ) {
      next.global[key] = value
    } else if (
      scope === 'project' &&
      project &&
      Object.hasOwn(projectOptions, key)
    ) {
      const options = (next.projects[project] ||= {})
      if (value === null) delete options[key]
      else options[key] = value
      if (!Object.keys(options).length) delete next.projects[project]
    } else throw new Error(invalid)
    await this.replace(next)
  }

  async replace(input) {
    const next = decodePreferences(input)
    const before = this.data
    const warning = this.warning
    const unlock = await lockPreferences(this.file).catch((error) => {
      if (['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw new Error(busy)
      if (error.code) throw new Error(saveError)
      throw error
    })
    try {
      await this.load()
      if (this.warning !== warning || !isDeepStrictEqual(this.data, before)) {
        throw new Error(
          'Preferences changed in another window. Review the latest settings and try again.',
        )
      }
      await writeJSON(this.file, next).catch(() => {
        throw new Error(saveError)
      })
      this.data = next
      this.warning = ''
    } finally {
      await unlock().catch(() => {
        this.warning =
          'The preferences folder is locked. Close both channels and reopen Git Autopen before saving again.'
      })
    }
  }

  async reset() {
    await this.replace(initial())
  }
}

module.exports = { Preferences, decodePreferences, defaults }
