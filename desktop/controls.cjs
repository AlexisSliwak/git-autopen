const path = require('node:path')
const { watch } = require('node:fs')
const { app, session, shell } = require('electron')
const { SpellChecker } = require('./spellcheck.cjs')
const { dialog } = require('./dialogs.cjs')
const { Preferences, decodePreferences } = require('./preferences.cjs')
const { Session, layout } = require('./session.cjs')
const { Diagnostics } = require('./diagnostics.cjs')
const { Drafts, decodeDraft, draftFormat, draftLimit } = require('./drafts.cjs')
const { profileExport, profileDraft } = require('./profile-transfer.cjs')
const { readJSON, writeJSON, cleanInterruptedWrites } = require('./storage.cjs')
const { Updater } = require('./updater.cjs')
const { repo, linuxPackageType } = require('./releases.cjs')
const { whatsNew } = require('./release-info.cjs')

const checkDetails =
  'Git Autopen can check GitHub for releases on your selected channel at launch and every six hours while open. Repository and key data stay on this device. Downloads need separate permission. You can check manually or change your choice in Settings → Updates.'

async function importPermissions(win, current, requested) {
  const choices = [
    [
      'autoCheck',
      'Automatic update checks',
      'Allow automatic update checks?',
      checkDetails,
      'Check automatically',
    ],
    [
      'autoDownload',
      'Automatic downloads',
      'Allow automatic installer downloads?',
      'When automatic checks are on, Git Autopen can download installers from GitHub in the background. They stay in Downloads until you remove them. You decide when to install. You can turn this off in Settings → Updates.',
      'Download automatically',
    ],
  ]
  const declined = []
  for (const [key, title, message, detail, allow] of choices) {
    if (!requested[key] || current[key]) continue
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      title,
      message,
      detail,
      buttons: ['Keep off', allow],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    requested[key] = response === 1
    if (!requested[key]) declined.push(title.toLowerCase())
  }
  return declined
}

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

async function chooseJSON(win, name, limit) {
  const { filePaths, canceled } = await dialog.showOpenDialog(win, {
    title: 'Import ' + name,
    properties: ['openFile'],
    filters: [{ name: 'Git Autopen JSON', extensions: ['json'] }],
  })
  if (canceled) return null
  try {
    const data = await readJSON(filePaths[0], limit)
    if (!data) throw new Error()
    return data
  } catch {
    throw new Error(
      'Could not read this file. Choose an accessible Git Autopen JSON export under ' +
        (limit === draftLimit ? '16 MiB.' : '256 KB.'),
    )
  }
}

async function saveJSON(win, name, value, limit, source) {
  const { filePath, canceled } = await dialog.showSaveDialog(win, {
    title: 'Export ' + name,
    defaultPath: 'git-autopen-' + name + '.json',
    filters: [{ name: 'Git Autopen JSON', extensions: ['json'] }],
    properties: ['showOverwriteConfirmation'],
  })
  if (canceled) return null
  if (source && !path.relative(source, filePath))
    throw new Error(
      'Choose a separate file to keep the original recovery copy.',
    )
  if (path.extname(filePath).toLowerCase() !== '.json')
    throw new Error('Choose a filename ending in .json and export again.')
  try {
    await writeJSON(filePath, value, limit)
    return true
  } catch {
    throw new Error(
      'Could not save the export. Choose a writable folder with enough free space.',
    )
  }
}

class Controls {
  constructor(workspace, window, hasEdits) {
    this.workspace = workspace
    this.window = window
    this.hasEdits = hasEdits
    const data = app.getPath('userData')
    // Keep the established settings path across Stable and Nightly updates.
    const settings = app.isPackaged
      ? path.join(app.getPath('appData'), 'Git Autopen Preferences')
      : data
    this.preferences = Preferences.inDirectory(settings)
    this.session = new Session(path.join(data, 'session.json'), workspace)
    this.log = new Diagnostics(path.join(data, 'diagnostics.json'))
    this.drafts = new Drafts(data)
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
      receipt: path.join(data, 'verified-download.json'),
      fetch: (...args) => fetch(...args),
      readPermissions: () => this.readPermissions(),
      record: (action, result) => this.log.record(action, result),
      changed: (update) => {
        const win = this.window()
        if (win && !win.isDestroyed())
          win.webContents.send('autopen:update', update)
      },
    })
  }
  async load() {
    try {
      await cleanInterruptedWrites(app.getPath('userData'))
    } catch (error) {
      if (error.code !== 'ENOENT')
        this.session.warning =
          'Some temporary recovery files could not be cleared. Check access to your app data folder.'
    }
    await Promise.all([
      this.preferences.initialize(),
      this.session.load(),
      this.log.load(),
      this.updater.load(),
    ])
    this.log.record('start', 'complete')
    if (this.preferences.needsConsent) {
      const { response } = await dialog.showMessageBox({
        type: 'question',
        title: 'Git Autopen updates',
        message: 'Check automatically for Git Autopen updates?',
        detail: checkDetails,
        buttons: ['Manual checks only', 'Check automatically'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      try {
        await this.preferences.change('global', 'autoCheck', response === 1)
      } catch (error) {
        this.session.warning = error.message
      }
    }
    const { restore } = this.preferences.data.global
    if (restore && this.session.repository) {
      try {
        await this.workspace.restore(this.session.repository)
        await this.drafts.open(this.workspace.projectKey())
        this.log.record('restore', 'complete')
      } catch {
        this.session.warning =
          'The last repository could not be reopened safely. Check that the folder is available and choose it again with Open repository.'
        this.session.layout.page = 'workspace'
        this.session.history = null
        this.log.record('restore', 'failed')
      }
    } else if (!restore) {
      this.session.layout.page = 'workspace'
      this.session.history = null
    }
    this.spelling = new SpellChecker(
      session.defaultSession,
      process.platform,
      app.getSystemLocale(),
      (state) => {
        const win = this.window()
        if (win && !win.isDestroyed())
          win.webContents.send('autopen:spelling', state)
      },
    )
    this.configure(this.preferences.data.global)
    this.watchPermissions()
    this.timer = setInterval(
      async () => {
        // Preferences may have changed outside this process.
        await this.sync()
        await this.updater.check(true)
      },
      6 * 60 * 60 * 1000,
    )
    this.timer.unref()
  }
  configure(settings) {
    this.spelling.configure(settings)
    this.updater.configure(settings)
  }
  async readPermissions() {
    const current = new Preferences(this.preferences.file)
    await current.load()
    return current.data.global
  }
  watchPermissions() {
    // Atomic replacement changes the inode. Watch the shared directory so an
    // saved opt-out also stops an in-flight automatic transfer.
    const file = this.preferences.file
    try {
      this.watcher = watch(
        path.dirname(file),
        { persistent: false },
        (_, name) => {
          if (name && name !== path.basename(file)) return
          clearTimeout(this.reloadTimer)
          const timer = setTimeout(async () => {
            const permissions = await this.readPermissions()
            if (this.watcher && this.reloadTimer === timer)
              this.configure(permissions)
          }, 100)
          this.reloadTimer = timer
        },
      )
      this.watcher.on('error', () => this.watcher?.close())
    } catch {
      // Every automatic request also reloads the shared preferences.
    }
  }
  async confirmLeave(draft, quitting = false) {
    const downloading = quitting && this.updater.status.phase === 'downloading'
    if (!draft && !downloading) return 'leave'
    const { response } = await dialog.showMessageBox(this.window(), {
      type: 'question',
      title: quitting ? 'Close Git Autopen' : 'Close repository',
      message: draft ? 'Keep your unfinished work?' : 'Close this workspace?',
      detail: [
        draft?.profile && 'Unsaved signing profile edits',
        draft?.history && 'Unsaved history edits',
        draft &&
          'Keep a local draft to recover when you reopen this repository. Discard edits removes the draft. Neither choice changes Git.',
        downloading &&
          'The current download will be canceled. You can download it again in Settings.',
      ]
        .filter(Boolean)
        .join('\n\n'),
      buttons: draft
        ? ['Cancel', 'Keep draft', 'Discard edits']
        : ['Cancel', 'Close workspace'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    if (response === 1 && draft) {
      try {
        await this.drafts.save(this.workspace.projectKey(), draft)
        return 'keep'
      } catch (error) {
        await dialog.showMessageBox(this.window(), {
          type: 'error',
          title: 'Could not keep draft',
          message: 'Your edits are still open.',
          detail:
            error.message +
            ' Check available space and try again, or export a copy from History guide.',
          buttons: ['Return to edits'],
          defaultId: 0,
          cancelId: 0,
        })
        return null
      }
    }
    return response === (draft ? 2 : 1) ? 'leave' : null
  }
  async prepareClose(choice) {
    this.updater.cancel()
    if (choice === 'keep') {
      // macOS can reopen a window in this process without another startup.
      await this.drafts.open(this.drafts.key)
    } else if (!this.drafts.offer) {
      try {
        await this.drafts.discard()
      } catch {
        // A new window can reuse this process on macOS. Protect the copy
        // there too, even when the user chose to discard before closing.
        await this.drafts.open(this.drafts.key)
        await dialog.showMessageBox(this.window(), {
          type: 'warning',
          title: 'Recovery copy kept',
          message: 'Git Autopen could not remove the recovery copy.',
          detail:
            'The last saved draft may be offered next time you open this repository. Check access to your app data folder before discarding it.',
          buttons: ['Close'],
        })
      }
    }
    await Promise.all([
      ...this.updater.transfers,
      this.saveSession(),
      this.log.writing,
    ])
  }
  stop() {
    clearInterval(this.timer)
    clearTimeout(this.reloadTimer)
    this.watcher?.close()
    this.watcher = null
    this.updater.cancel()
  }
  sessionRepository() {
    return this.preferences.data.global.restore
      ? this.workspace.session()
      : null
  }
  saveSession() {
    return this.session.save(this.window(), this.sessionRepository())
  }
  view() {
    return {
      draftKey: this.drafts.key,
      recoveryDraft: this.drafts.offer,
      preferences: this.preferences.view(this.workspace.projectKey()),
      spelling: this.spelling.view(),
      runningNotes: whatsNew(app.getVersion()),
      update: this.updater.view(),
      layout: this.session.layout,
      sessionWarning: this.session.warning,
      diagnostics: this.log.text(),
      logWarning: this.log.warning,
    }
  }
  async sync() {
    await this.preferences.load()
    this.configure(this.preferences.data.global)
    return this.view()
  }
  async edit(work) {
    try {
      await work()
    } finally {
      this.configure(this.preferences.data.global)
    }
    await this.saveSession()
    return this.view()
  }
  async checkInstall() {
    await this.sync()
    if (this.preferences.warning) throw new Error(this.preferences.warning)
    if (this.workspace.pending)
      throw new Error(
        'Inspect the interrupted rewrite in this workspace before installing or switching builds.',
      )
    if (this.drafts.offer)
      throw new Error(
        'Recover or discard the unfinished draft before installing. Choose Later to keep the download.',
      )
    if (this.hasEdits())
      throw new Error(
        'Finish your history edits and save your signing profile before installing. Choose Later to keep the download.',
      )
  }
  register(handle, install) {
    const win = this.window
    handle('pinRecent', (dir, pinned) =>
      this.session.pinRecent(win(), this.sessionRepository(), dir, pinned),
    )
    handle('movePin', (dir, position) =>
      this.session.movePin(win(), this.sessionRepository(), dir, position),
    )
    handle('labelRecent', (dir, label) =>
      this.session.labelRecent(win(), this.sessionRepository(), dir, label),
    )
    handle('layout', async (data, history) => {
      // Zoom is changed independently, including during an in-flight operation.
      this.session.layout = layout({ ...data, zoom: this.session.layout.zoom })
      this.session.rememberHistory(history)
      await this.saveSession()
      return this.session.warning
    })
    handle('settings', () => this.sync())
    handle('retryDictionaries', async () => {
      await this.sync()
      this.spelling.retry()
      return this.view()
    })
    handle('readDraft', () => this.drafts.read())
    handle('recheckDraft', () =>
      this.drafts.recheck(this.workspace.projectKey()),
    )
    handle('revealDraft', async () => {
      const file = await this.drafts.unreadableFile(this.workspace.projectKey())
      shell.showItemInFolder(file)
    })
    handle('acceptDraft', () => {
      this.drafts.accept()
      this.workspace.review = null
    })
    handle('recoverProfileOnly', async () => {
      const local = this.drafts.offer
      if (
        !(await confirm(
          win(),
          'Recover signing profile only',
          'The history edits no longer match this checkout.',
          local
            ? 'Save a private copy of the profile and history edits first. Only the profile will reopen now. Import that file when the original branch and commits are available.'
            : 'The original file will keep all history edits. You can import it again when the branch and commits match. Review the profile before saving it.',
          local ? 'Save copy and recover profile…' : 'Recover profile',
        ))
      )
        return null
      if (!local) return true
      return saveJSON(
        win(),
        'draft',
        { format: draftFormat, ...this.drafts.read() },
        draftLimit,
        this.drafts.file,
      )
    })
    handle('discardRecovery', async () => {
      if (
        !this.drafts.offer ||
        !(await confirm(
          win(),
          'Discard recovery copy',
          'Discard the unfinished work for this repository?',
          'This permanently removes the local draft. The saved signing profile and Git history stay unchanged.',
          'Discard draft',
        ))
      )
        return null
      await this.drafts.discard()
      return true
    })
    handle('exportDraft', (data) => {
      this.workspace.directory()
      const draft = this.drafts.offer ? this.drafts.read() : decodeDraft(data)
      return saveJSON(
        win(),
        'draft',
        { format: draftFormat, ...draft },
        draftLimit,
        this.drafts.file,
      )
    })
    handle('importDraft', async () => {
      this.workspace.directory()
      if (this.drafts.offer || this.hasEdits())
        throw new Error(
          'Finish, export or discard your current draft before importing another one.',
        )
      const input = await chooseJSON(win(), 'draft', draftLimit)
      if (input === null) return null
      if (input.format !== draftFormat)
        throw new Error('Choose a Git Autopen draft export.')
      const draft = decodeDraft(input)
      this.workspace.review = null
      return draft
    })
    handle('preferences', (scope, key, value) =>
      this.edit(() =>
        this.preferences.change(scope, key, value, this.workspace.projectKey()),
      ),
    )
    handle('resetShortcuts', async () => {
      if (
        !(await confirm(
          win(),
          'Restore shortcut defaults',
          'Restore the original keyboard shortcuts?',
          'This replaces custom shortcuts in both channels. Other preferences and project overrides stay the same.',
          'Restore shortcuts',
        ))
      )
        return null
      return this.edit(() => this.preferences.resetShortcuts())
    })
    handle('reset', async () => {
      if (
        !(await confirm(
          win(),
          'Restore defaults',
          'Restore default preferences for both channels?',
          'This switches to Stable and manual checks, turns off automatic installer downloads, restores spell checking in the system language and resets shortcuts, notices and appearance overrides. Your profiles, Git history, recent folders and recovery records will stay intact.',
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
            '\nAutomatic installer downloads: ' +
            (settings.autoDownload ? 'On' : 'Off') +
            '\nRestore last repository: ' +
            (settings.restore ? 'On' : 'Off') +
            '\nSpell checking: ' +
            this.spelling.describe(settings) +
            '\nThis also replaces shortcuts and appearance overrides. Signing profiles and recovery records stay intact. You’ll choose separately before enabling new automatic update checks or installer downloads.',
          'Import preferences',
        ))
      )
        return null
      const declined = await importPermissions(
        win(),
        this.preferences.data.global,
        settings,
      )
      const view = await this.edit(() => this.preferences.replace(data))
      return { ...view, declined }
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
      this.updater.download()
      return this.view()
    })
    handle('later', async () => {
      await this.updater.later()
      return this.view()
    })
    handle('cancelUpdate', () => {
      this.updater.cancel()
      return this.view()
    })
    handle('install', async (revealOnly) => {
      if (revealOnly === true) await this.sync()
      else await this.checkInstall()
      return this.updater.open(
        async (asset) => {
          const accepted = await confirm(
            win(),
            'Update and Restart',
            'Replace this copy with Git Autopen ' + asset.version + '?',
            asset.name +
              '\n\nGit Autopen will download a recovery copy of your current version from GitHub, verify both packages, then close and restart here. Your settings and repositories stay in place. Your system may ask for permission to install or restore the app.',
            'Update and Restart',
          )
          if (accepted) await this.checkInstall()
          return accepted
        },
        install,
        (file) => shell.showItemInFolder(file),
        revealOnly === true,
      )
    })
  }
}

module.exports = { Controls, confirm }
