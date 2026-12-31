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
const { validLanguages } = require('./spellcheck.cjs')

const defaults = {
  channel: 'stable',
  autoCheck: false,
  autoDownload: false,
  notify: true,
  restore: true,
  spellCheck: true,
  spellLanguages: [],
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
const legacy = 'git-autopen-preferences-v1'
const previous = 'git-autopen-preferences-v2'
const format = 'git-autopen-preferences-v3'
const formats = [format, previous, legacy]
const incompatible =
  'These preferences need a newer version of Git Autopen. Open the version that saved them before changing settings or installing an update.'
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
    } else if (key === 'spellLanguages') {
      if (!validLanguages(value)) throw new Error(invalid)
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
    !formats.includes(value?.format) ||
    !record(value.projects) ||
    Object.keys(value).some(
      (key) => !['format', 'global', 'projects'].includes(key),
    )
  )
    throw new Error(invalid)
  const global = checkOptions(value.global)
  if (value.format === legacy) {
    // Some v1 builds enabled checks by default. Only a refusal is unambiguous.
    if (
      typeof global.autoCheck !== 'boolean' ||
      Object.hasOwn(global, 'autoDownload')
    )
      throw new Error(invalid)
    global.autoCheck = false
    global.autoDownload = false
  }
  if (value.format !== format) {
    if (
      Object.hasOwn(global, 'spellCheck') ||
      Object.hasOwn(global, 'spellLanguages')
    )
      throw new Error(invalid)
    global.spellCheck = defaults.spellCheck
    global.spellLanguages = []
  }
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

function swapShortcuts(shortcuts, action, proposal) {
  if (!record(proposal)) throw new Error(invalid)
  const { owner, current, requested } = proposal
  if (
    Object.keys(proposal).length !== 3 ||
    typeof action !== 'string' ||
    !Object.hasOwn(shortcuts, action) ||
    typeof owner !== 'string' ||
    !Object.hasOwn(shortcuts, owner) ||
    owner === action ||
    !requested
  )
    throw new Error(invalid)
  // Require the exact pair shown in the conflict. replace() rechecks the
  // whole preferences file under lock before saving both changes together.
  if (shortcuts[action] !== current || shortcuts[owner] !== requested)
    throw new Error(
      'Shortcuts changed. Review the current bindings and try again.',
    )
  shortcuts[action] = requested
  shortcuts[owner] = current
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
  static inDirectory(directory) {
    // Older builds reject extra settings. Seed the new file once and leave their copies intact.
    return new Preferences(
      path.join(directory, 'preferences-v3.json'),
      path.join(directory, 'preferences-v2.json'),
      path.join(directory, 'preferences.json'),
    )
  }
  constructor(file, ...olderFiles) {
    this.file = file
    this.olderFiles = olderFiles
    this.data = initial()
    this.warning = ''
    this.needsConsent = false
  }

  async initialize() {
    await this.load()
    // A pending consent prompt writes the first copy with the user's choice.
    if (this.migrating && !this.needsConsent && !this.warning) {
      try {
        await this.replace(this.data)
      } catch (error) {
        this.warning ||= error.message
      }
    }
  }

  async load() {
    this.migrating = false
    try {
      let saved
      const files = [this.file, ...this.olderFiles]
      for (const file of files) {
        try {
          saved = await readJSON(file)
          this.migrating = file !== this.file
          break
        } catch (error) {
          if (error.code !== 'ENOENT' || file === files.at(-1)) throw error
        }
      }
      if (
        typeof saved?.format === 'string' &&
        saved.format.startsWith('git-autopen-preferences-') &&
        !formats.includes(saved.format)
      )
        throw new Error(incompatible)
      this.data = decodePreferences(saved)
      this.needsConsent = saved.format === legacy && saved.global.autoCheck
      this.warning = ''
    } catch (error) {
      this.data = initial()
      this.needsConsent = error.code === 'ENOENT'
      this.warning = ''
      if (!this.needsConsent) {
        this.data.global.restore = false
        this.data.global.spellCheck = false
        this.warning =
          error.message === incompatible
            ? incompatible
            : 'Preferences could not be read. Automatic checks, spell checking and workspace restoration are off. Import a backup or restore defaults in Settings.'
      }
    }
  }

  view(project) {
    const global = this.data.global
    const overrides = this.data.projects[project] || {}
    return {
      global,
      defaultGlobal: structuredClone(defaults),
      defaultShortcuts: { ...defaults.shortcuts },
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
    } else if (scope === 'swapShortcuts') {
      swapShortcuts(next.global.shortcuts, key, value)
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
    if (this.warning === incompatible) throw new Error(incompatible)
    const next = decodePreferences(input)
    const before = this.data
    const warning = this.warning
    const unanswered = this.needsConsent
    const unlock = await lockPreferences(this.file).catch((error) => {
      if (['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw new Error(busy)
      if (error.code) throw new Error(saveError)
      throw error
    })
    try {
      await this.load()
      if (
        this.needsConsent !== unanswered ||
        this.warning !== warning ||
        !isDeepStrictEqual(this.data, before)
      ) {
        throw new Error(
          'Preferences changed in another window. Review the latest settings and try again.',
        )
      }
      await writeJSON(this.file, next).catch(() => {
        throw new Error(saveError)
      })
      this.data = next
      this.needsConsent = false
      this.migrating = false
      this.warning = ''
    } finally {
      await unlock().catch(() => {
        this.warning =
          'The preferences folder is locked. Close any other copies of Git Autopen and reopen the app before saving again.'
      })
    }
  }

  async resetShortcuts() {
    if (this.warning) throw new Error(this.warning)
    const next = structuredClone(this.data)
    next.global.shortcuts = defaults.shortcuts
    await this.replace(next)
  }
  async reset() {
    await this.replace(initial())
  }
}

module.exports = { Preferences, decodePreferences, defaults }
