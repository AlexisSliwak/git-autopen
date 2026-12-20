const path = require('node:path')
const { app, dialog, shell } = require('electron')
const { Preferences, decodePreferences } = require('./preferences.cjs')
const { Session, layout } = require('./session.cjs')
const { Diagnostics } = require('./diagnostics.cjs')
const { profileExport, profileDraft } = require('./profile-transfer.cjs')
const { readJSON, writeJSON } = require('./storage.cjs')
const { Updater } = require('./updater.cjs')
const { repo, linuxPackageType } = require('./releases.cjs')

async function confirm(win, title, message, detail, action) {
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    title,
    message,
    detail,
    buttons: ['Cancel', action],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  })
  return response === 1
}

async function chooseJSON(win, name) {
  const { filePaths, canceled } = await dialog.showOpenDialog(win, {
    title: 'Import ' + name,
    properties: ['openFile'],
    filters: [{ name: 'Git Autopen JSON', extensions: ['json'] }],
  })
  if (canceled) return null
  try {
    const data = await readJSON(filePaths[0])
    if (!data) throw new Error()
    return data
  } catch {
    throw new Error(
      'Could not read this file. Choose an accessible Git Autopen JSON export under 256 KB.',
    )
  }
}

async function saveJSON(win, name, value) {
  const { filePath, canceled } = await dialog.showSaveDialog(win, {
    title: 'Export ' + name,
    defaultPath: 'git-autopen-' + name + '.json',
    filters: [{ name: 'Git Autopen JSON', extensions: ['json'] }],
    properties: ['showOverwriteConfirmation'],
  })
  if (canceled) return null
  if (path.extname(filePath).toLowerCase() !== '.json')
    throw new Error('Choose a filename ending in .json and export again.')
  try {
    await writeJSON(filePath, value)
    return true
  } catch {
    throw new Error(
      'Could not save the export. Choose a writable folder with enough free space.',
    )
  }
}

class Controls {
  constructor(workspace, window) {
    this.workspace = workspace
    this.window = window
    const data = app.getPath('userData')
    // The selected channel must survive an install in either direction. Keep
    // session paths, logs and pending Git transactions private to each build.
    const settings = app.isPackaged
      ? path.join(app.getPath('appData'), 'Git Autopen Preferences')
      : data
    this.preferences = new Preferences(path.join(settings, 'preferences.json'))
    this.session = new Session(path.join(data, 'session.json'))
    this.log = new Diagnostics(path.join(data, 'diagnostics.json'))
    this.transfers = new Set()
    this.updater = new Updater({
      version: app.getVersion(),
      device: {
        platform: process.platform,
        arch: process.arch,
        packageType:
          process.platform === 'linux'
            ? linuxPackageType(app.isPackaged ? process.resourcesPath : null)
            : undefined,
      },
      downloads: app.getPath('downloads'),
      fetch: (...args) => fetch(...args),
      record: (action, result) => this.log.record(action, result),
      changed: (update) => {
        const win = this.window()
        if (win && !win.isDestroyed())
          win.webContents.send('autopen:update', update)
      },
    })
  }
  async load() {
    await Promise.all([
      this.preferences.load(),
      this.session.load(),
      this.log.load(),
    ])
    this.log.record('start', 'complete')
    const { restore } = this.preferences.data.global
    if (restore && this.session.repository) {
      try {
        await this.workspace.restore(this.session.repository)
        this.log.record('restore', 'complete')
      } catch {
        this.session.warning =
          'The last repository could not be reopened safely. Check that the folder is available and choose it again with Open repository.'
        this.session.layout.page = 'workspace'
        this.log.record('restore', 'failed')
      }
    } else if (!restore) this.session.layout.page = 'workspace'
    this.updater.configure(this.preferences.data.global)
    this.timer = setInterval(
      async () => {
        // The other channel may have disabled background requests.
        await this.sync()
        await this.updater.check(true)
      },
      6 * 60 * 60 * 1000,
    )
    this.timer.unref()
  }
  async prepareClose(dirty, editingHistory = false) {
    const downloading = this.updater.status.phase === 'downloading'
    if (dirty || editingHistory || downloading) {
      const accepted = await confirm(
        this.window(),
        'Close Git Autopen',
        'Close this workspace?',
        [
          dirty && 'Unsaved signing profile edits will be discarded.',
          editingHistory && 'Unsaved history edits will be discarded.',
          downloading &&
            'The current download will be canceled. You can download it again in Settings.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        'Close workspace',
      )
      if (!accepted) return false
    }
    this.updater.cancel()
    await Promise.all([...this.transfers, this.saveSession(), this.log.writing])
    return true
  }
  stop() {
    clearInterval(this.timer)
    this.updater.cancel()
  }
  saveSession() {
    return this.session.save(
      this.window(),
      this.preferences.data.global.restore ? this.workspace.session() : null,
    )
  }
  view() {
    return {
      preferences: this.preferences.view(this.workspace.projectKey()),
      update: this.updater.view(),
      layout: this.session.layout,
      sessionWarning: this.session.warning,
      diagnostics: this.log.text(),
      logWarning: this.log.warning,
    }
  }
  async sync() {
    await this.preferences.load()
    this.updater.configure(this.preferences.data.global)
    return this.view()
  }
  async edit(work) {
    try {
      await work()
    } finally {
      this.updater.configure(this.preferences.data.global)
    }
    await this.saveSession()
    return this.view()
  }
  register(handle) {
    const win = this.window
    handle('layout', async (data) => {
      this.session.layout = layout(data)
      await this.saveSession()
      return this.session.warning
    })
    handle('settings', () => this.sync())
    handle('preferences', (scope, key, value) =>
      this.edit(() =>
        this.preferences.change(scope, key, value, this.workspace.projectKey()),
      ),
    )
    handle('reset', async () => {
      if (
        !(await confirm(
          win(),
          'Restore defaults',
          'Restore default preferences for both channels?',
          'This turns on automatic GitHub checks and update notices, and resets shortcuts, channel and appearance overrides. Your signing profiles, Git history, recent folders and recovery records will stay intact.',
          'Restore defaults',
        ))
      )
        return null
      return this.edit(() => this.preferences.reset())
    })
    handle('exportPreferences', () => {
      if (this.preferences.warning) throw new Error(this.preferences.warning)
      return saveJSON(win(), 'preferences', this.preferences.data)
    })
    handle('importPreferences', async () => {
      const file = await chooseJSON(win(), 'preferences')
      if (file === null) return null
      const data = decodePreferences(file)
      const settings = data.global
      if (
        !(await confirm(
          win(),
          'Import preferences',
          'Replace preferences for both channels?',
          'Update channel: ' +
            (settings.channel === 'stable' ? 'Stable' : 'Nightly') +
            '\nAutomatic GitHub checks: ' +
            (settings.autoCheck ? 'On' : 'Off') +
            '\nRestore last repository: ' +
            (settings.restore ? 'On' : 'Off') +
            '\nThis also replaces shortcuts and appearance overrides. Signing profiles and recovery records stay intact.',
          'Import preferences',
        ))
      )
        return null
      return this.edit(() => this.preferences.replace(data))
    })
    handle('exportProfile', async () => {
      const { profile } = await this.workspace.inspect()
      return saveJSON(win(), 'signing-profile', profileExport(profile))
    })
    handle('importProfile', async () => {
      this.workspace.directory()
      const file = await chooseJSON(win(), 'signing profile')
      if (file === null) return null
      const draft = profileDraft(file, this.workspace.repo.profile)
      this.workspace.review = null
      return draft
    })
    handle('discardDraft', () =>
      confirm(
        win(),
        'Unsaved signing profile',
        'Discard your unsaved edits?',
        'The currently saved repository profile stays unchanged.',
        'Discard edits',
      ),
    )
    handle('feedback', async (kind) => {
      const links = {
        bug:
          repo +
          '/issues/new?title=%5BBug%5D%20&body=What%20happened%3F%0A%0ASteps%20to%20reproduce%0A%0AExpected%20result%0A%0AVersion%20and%20operating%20system%0A',
        idea:
          repo +
          '/issues/new?title=%5BFeature%5D%20&body=What%20would%20you%20like%20to%20do%3F%0A%0AHow%20would%20this%20help%3F%0A',
        releases: repo + '/releases',
      }
      if (typeof kind !== 'string' || !Object.hasOwn(links, kind))
        throw new Error('Unknown support link.')
      try {
        await shell.openExternal(links[kind])
      } catch {
        throw new Error(
          'Could not open the browser. Visit ' +
            repo +
            (kind === 'releases' ? '/releases' : '/issues') +
            ' to continue.',
        )
      }
    })
    handle('check', async () => {
      await this.sync()
      this.updater.check()
      return this.view()
    })
    handle('download', async () => {
      await this.sync()
      const transfer = this.updater.download()
      this.transfers.add(transfer)
      transfer.finally(() => this.transfers.delete(transfer))
      return this.view()
    })
    handle('cancelUpdate', () => {
      this.updater.cancel()
      return this.view()
    })
    handle('install', async (revealOnly) => {
      await this.sync()
      return this.updater.open(
        (asset) =>
          confirm(
            win(),
            'Open verified download',
            'Open the Git Autopen ' + asset.version + ' installer?',
            asset.name +
              '\n\nThe SHA-256 matches the GitHub release. Finish any work before installing. Review the publisher and any warnings from your operating system.',
            'Open installer',
          ),
        (file) => shell.openPath(file),
        (file) => shell.showItemInFolder(file),
        revealOnly === true,
      )
    })
  }
}

module.exports = { Controls, confirm }
