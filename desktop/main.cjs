const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  Menu,
  clipboard,
  screen,
} = require('electron')
const path = require('node:path')
const { stat } = require('node:fs/promises')
const { pathToFileURL } = require('node:url')
const { Workspace, nativeEngine, folderPath } = require('./workspace.cjs')
const { Controls, confirm } = require('./controls.cjs')
const { windowBounds, layout } = require('./session.cjs')
const history = require('./history.cjs')

const documentPath = path.join(__dirname, 'renderer', 'index.html')
const documentUrl = pathToFileURL(documentPath).href
let win, workspace, chosenProgram, chosenPublic, controls
let busy = false
let closing = false
let quitting = false
let dirty = false
let editingHistory = false
let detailReads = 0
let rendererLost = false
const active = () => win && !win.isDestroyed()
const engineName =
  'autopen-engine' + (process.platform === 'win32' ? '.exe' : '')
const executable = path.join(
  app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'build'),
  'engine',
  engineName,
)
// Only operations that cannot change a repository may be stopped mid-read.
const cancelable = new Set([
  'checkRepository',
  'trackedFiles',
  'preview',
  'previewEdits',
  'graph',
  'compareDetails',
  'diff',
  'verify',
  'keys',
  'discover',
  'backups',
  'resolve',
  'reflog',
  'stashes',
  'relation',
  'tree',
  'blob',
  'blame',
])
let read,
  sequence = 0
const engine = nativeEngine(executable, () => read?.controller.signal, {
  persistent: true,
})

function trusted(event) {
  return (
    active() &&
    event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame &&
    event.senderFrame?.url === documentUrl
  )
}

function handle(channel, action) {
  ipcMain.handle('autopen:' + channel, async (event, ...args) => {
    if (!trusted(event)) return { error: 'Unrecognized application window.' }
    if (busy || closing)
      return { error: 'Wait for the current operation to finish.' }
    busy = true
    try {
      if (
        controls.drafts.offer &&
        ['preview', 'previewEdits', 'save'].includes(channel)
      )
        throw new Error(
          'Recover or discard the earlier draft before editing or signing.',
        )
      if (cancelable.has(channel)) {
        read = { id: ++sequence, controller: new AbortController() }
        event.sender.send('autopen:reading', read.id)
      }
      const value = await action(...args)
      read?.controller.signal.throwIfAborted()
      if (channel !== 'check' && channel !== 'download')
        controls.log.record(channel, value === null ? 'canceled' : 'complete')
      return { value }
    } catch (error) {
      if (read?.controller.signal.aborted) {
        const preview = channel === 'preview' || channel === 'previewEdits'
        if (preview) workspace.review = null
        controls.log.record(channel, 'canceled')
        return {
          error: preview
            ? 'Canceled. Git history is unchanged. Try again when you’re ready.'
            : 'Read canceled.',
        }
      }
      controls.log.record(channel, 'failed')
      return { error: error.message }
    } finally {
      busy = false
      if (read) {
        read = null
        if (active() && !rendererLost)
          event.sender.send('autopen:reading', null)
      }
      if (rendererLost) recoverWindow()
    }
  })
}

function nativePath(value) {
  if (process.platform !== 'win32' && value.includes('\uFFFD'))
    throw new Error(
      'This native path cannot be represented reliably by the folder picker. Choose a Unicode path.',
    )
  return value
}
async function switchRepository(dir, draft, options) {
  const choice = await controls.confirmLeave(draft)
  if (!choice) return null
  // A canceled picker or a failed open must leave the previous workspace
  // and its only recovery copy intact.
  const state =
    dir === null
      ? workspace.close()
      : await workspace.open(nativePath(dir), options)
  if (dir === null) await engine.close()
  forgetWindow()
  controls.session.history = null
  controls.session.warning = ''
  if (choice !== 'keep' && !controls.drafts.offer) {
    try {
      await controls.drafts.discard()
    } catch (error) {
      controls.session.warning = error.message
    }
  }
  await controls.drafts.open(workspace.projectKey())
  await controls.saveSession()
  return { ...state, ...controls.view() }
}

// A close may arrive before the autosave timer fires. Collect the live
// fields from this window only and keep the window open if it cannot reply.
function stateForClose() {
  if (!workspace.repo) return null
  const id = ++sequence
  const contents = win.webContents
  return new Promise((resolve, reject) => {
    const finish = (data) => {
      clearTimeout(timer)
      ipcMain.off('autopen:closeState', receive)
      contents.off('render-process-gone', failed)
      if (
        !data ||
        data.key !== workspace.projectKey() ||
        (dirty && !data.draft?.profile)
      )
        reject(new Error('Could not read the current draft.'))
      else resolve(data)
    }
    const receive = (event, request, data) => {
      if (trusted(event) && request === id) finish(data)
    }
    const failed = () => finish(undefined)
    const timer = setTimeout(failed, 5000)
    contents.once('render-process-gone', failed)
    ipcMain.on('autopen:closeState', receive)
    contents.send('autopen:closeState', id)
  })
}

function selectionPath(data) {
  if (
    !data ||
    !['name', 'email', 'fingerprint', 'match', 'mode'].every(
      (k) =>
        typeof data[k] === 'string' &&
        data[k].length <= 4096 &&
        data[k].isWellFormed() &&
        !data[k].includes('\0'),
    )
  )
    throw new Error('Invalid signing profile.')
  if (data.mode === 'pick' && !chosenProgram)
    throw new Error('Choose the GnuPG executable first.')
  if (data.mode === 'ssh-pick' && !chosenPublic)
    throw new Error('Choose an SSH public key first.')
  if (data.mode === 'ssh-select')
    throw new Error('Select the matching local SSH key before saving.')
  if (
    ![
      'auto',
      'pick',
      'keep',
      'ssh-pick',
      'ssh-file',
      'ssh-agent',
      'ssh-keep',
    ].includes(data.mode)
  )
    throw new Error(
      'Choose a trusted local GnuPG executable or select automatic discovery before saving.',
    )
  return data.mode === 'pick'
    ? chosenProgram
    : data.mode === 'ssh-pick'
      ? chosenPublic
      : ''
}

function register() {
  controls.register(handle)
  ipcMain.on('autopen:cancelRead', (event, id) => {
    if (trusted(event) && read && read.id === id) read.controller.abort()
  })
  ipcMain.on('autopen:endEditReview', (event) => {
    if (trusted(event)) workspace.endEditReview()
  })
  ipcMain.handle('autopen:saveDraft', async (event, key, data) => {
    if (!trusted(event) || closing || key !== workspace.projectKey())
      return { error: 'The workspace changed. Reopen the original folder.' }
    try {
      await controls.drafts.save(key, data)
      return { value: true }
    } catch (error) {
      return { error: error.message }
    }
  })
  ipcMain.on('autopen:draftChanged', (event, edited, historyEdited) => {
    if (trusted(event) && typeof edited === 'boolean') {
      dirty = edited
      editingHistory = historyEdited === true
      // A selective review belongs to its editor. A whole-branch plan
      // belongs to the clean saved profile and expires on new work.
      if (workspace.review?.input ? !editingHistory : dirty || editingHistory)
        workspace.review = null
    }
  })
  handle('state', () => ({
    ...workspace.state(),
    ...controls.view(),
    historyView: workspace.session() ? controls.session.history : null,
    version: app.getVersion(),
  }))
  handle('pick', async (draft) => {
    const { filePaths, canceled } = await dialog.showOpenDialog(win, {
      title: 'Open a trusted Git repository',
      properties: ['openDirectory'],
      buttonLabel: 'Open repository',
    })
    return canceled ? null : switchRepository(filePaths[0], draft)
  })
  handle('openFolder', async (input, draft) => {
    // An IPC value alone never authorizes probing a path or invoking Git.
    const dir = nativePath(folderPath(input))
    if (
      !(await confirm(
        win,
        'Open repository',
        'Open this trusted folder?',
        dir +
          '\n\nA subfolder opens its containing worktree. Git may use repository configuration and hooks.',
        'Open repository',
      ))
    )
      return null
    const info = await stat(dir).catch(() => null)
    if (!info?.isDirectory())
      throw new Error(
        'Choose an accessible folder containing a Git repository, or a subfolder of one.',
      )
    return switchRepository(dir, draft)
  })
  handle('recent', (dir, draft) => {
    if (!workspace.recent.includes(dir))
      throw new Error('Choose a repository from the folder picker.')
    return switchRepository(dir, draft, { recent: true })
  })
  handle('closeRepository', (draft) => switchRepository(null, draft))
  handle('checkRepository', () => workspace.checkRepository())
  handle('trackedFiles', () => history.trackedFiles(workspace))
  handle('reloadProfile', () => workspace.reloadProfile())
  handle('forgetRecent', async (dir) => {
    if (!workspace.recent.includes(dir))
      throw new Error('Choose a recent repository.')
    if (
      !(await confirm(
        win,
        'Remove recent repository',
        'Remove this folder from the recent list?',
        [
          dir,
          dir === workspace.repo?.dir &&
            'The current folder will stay open. It will not reopen next time unless you choose it again.',
          'This also removes the folder’s label and pin. Repository files, profiles and recovery records stay in place.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        'Remove from list',
      ))
    )
      return null
    await workspace.forget(dir)
    await controls.saveSession()
    return workspace.state()
  })
  handle('clearRecent', async () => {
    if (
      !(await confirm(
        win,
        'Clear recent repositories',
        'Clear the recent list for this channel?',
        'This clears recent folders, labels and pins. The current folder will stay open. It will not reopen next time unless you choose it again. Repository files and recovery records stay in place.',
        'Clear recent list',
      ))
    )
      return null
    await workspace.remember([])
    await controls.saveSession()
    return workspace.state()
  })
  handle('program', async () => {
    const pick = await dialog.showOpenDialog(win, {
      title: 'Choose GnuPG executable',
      properties: ['openFile'],
    })
    if (pick.canceled) return null
    chosenProgram = nativePath(pick.filePaths[0])
    return chosenProgram
  })
  handle('keys', (mode) =>
    workspace.request('keys', mode, mode === 'pick' ? chosenProgram || '' : ''),
  )
  handle('discover', (mode) =>
    history.discover(
      workspace,
      mode,
      mode === 'ssh-pick' ? chosenPublic : chosenProgram,
    ),
  )
  handle('publicKey', async () => {
    const pick = await dialog.showOpenDialog(win, {
      title: 'Choose an SSH public key',
      properties: ['openFile'],
      filters: [{ name: 'OpenSSH public key', extensions: ['pub'] }],
    })
    if (pick.canceled) return null
    const file = nativePath(pick.filePaths[0])
    const result = await history.discover(workspace, 'ssh-pick', file)
    if (result.keys.some((key) => key.source === 'ssh-pick' && !key.issue))
      chosenPublic = file
    return result
  })
  handle('copyPublicKey', async (data) => {
    const selected = selectionPath(data)
    const result = await workspace.request(
      'public-key',
      data.name,
      data.email,
      data.fingerprint,
      data.match,
      data.mode,
      selected,
    )
    if (
      result.length !== 1 ||
      !result[0] ||
      result[0].includes('PRIVATE KEY') ||
      result[0].length > 2 * 1024 * 1024
    )
      throw new Error('No complete public key was returned.')
    await clipboard.writeText(result[0])
    return true
  })
  handle('testSign', async (data) => {
    const path = selectionPath(data)
    const result = await workspace.request(
      'test-sign',
      data.name,
      data.email,
      data.fingerprint,
      data.match,
      data.mode,
      path,
    )
    if (result.length !== 1 || result[0] !== 'verified')
      throw new Error('The signing test was not verified.')
    return true
  })
  handle('save', async (data) => {
    const path = selectionPath(data)
    if (
      (workspace.repo?.profile || workspace.repo?.profileError) &&
      !(await confirm(
        win,
        'Update signing profile',
        'Replace the saved signing profile?',
        [
          workspace.directory(),
          data.name + ' <' + data.email + '>',
          'Match ' + data.match,
          (data.mode.startsWith('ssh-') ? 'SSH key ' : 'Primary key ') +
            data.fingerprint,
          'This changes the profile used by all worktrees and app channels for this repository. Git history stays unchanged.',
        ].join('\n\n'),
        'Save profile',
      ))
    )
      return null
    return workspace.save(data, path)
  })
  handle('graph', (options) => history.graph(workspace, options))
  handle('compareDetails', (left, right) =>
    history.compareDetails(workspace, left, right),
  )
  handle('resolve', (prefix) => history.resolve(workspace, prefix))
  handle('reflog', () => history.reflog(workspace))
  handle('stashes', () => history.reflog(workspace, 'stashes'))
  handle('relation', (left, right) => history.relation(workspace, left, right))
  handle('tree', (id) => history.tree(workspace, id))
  handle('blob', (id) => history.blob(workspace, id))
  handle('blame', (request) => history.blame(workspace, request))
  // A fast keyboard traversal may supersede a previous detail read. These
  // bounded, immutable object reads must not block the next user action.
  ipcMain.handle('autopen:detail', async (event, id) => {
    if (!trusted(event) || closing || detailReads >= 3)
      return { error: 'Wait for the current commit read to finish.' }
    detailReads++
    try {
      return { value: await history.detail(workspace, id) }
    } catch (error) {
      return { error: error.message }
    } finally {
      detailReads--
    }
  })
  handle('diff', (options) => history.diff(workspace, options))
  handle('verify', (ids) => history.verify(workspace, ids))
  handle('branch', async (id, name) => {
    history.id(id)
    if (!history.requireText(name, 1024).trim() || /[\p{Cc}]/u.test(name))
      throw new Error('Enter a valid branch name.')
    if (
      !(await confirm(
        win,
        'Create branch',
        `Create ${name} at ${id.slice(0, 12)}?`,
        [
          workspace.directory(),
          id,
          'The current checkout and existing branches will stay unchanged.',
        ].join('\n\n'),
        'Create branch',
      ))
    )
      return null
    return workspace.createBranch(id, name)
  })
  handle('discardHistory', () =>
    confirm(
      win,
      'Unsaved history edits',
      'Discard your history edits?',
      'Your selection and draft will be cleared. Nothing will be written to Git.',
      'Discard edits',
    ),
  )
  handle('previewEdits', (change) => workspace.previewEdits(change))
  handle('applyEdits', () =>
    workspace.applyEdits((s) =>
      confirm(
        win,
        'Apply history edits',
        `Rewrite ${s.branch.slice('refs/heads/'.length)}?`,
        [
          workspace.directory(),
          s.tip,
          `Review · ${s.operation} · ${s.selected} selected · ${s.affected} affected · ${s.descendants} additional descendants`,
          `${s.written} new commit(s). The final file tree stays unchanged.`,
          s.signatures &&
            `Sign ${s.signatures} commit(s), including ${s.renewals} renewals, with ${s.fingerprint}.`,
          s.replacements &&
            `Replace ${s.replacements} signature(s) that may belong to a different key.`,
          s.removals &&
            `Remove ${s.removals} verified signature(s) from ${s.fingerprint}.`,
          'A backup will preserve the original tip. Coordinate with anyone sharing this branch.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        'Apply edits and back up',
      ),
    ),
  )
  handle('preview', () => workspace.preview())
  handle('apply', () =>
    workspace.apply(async (s) => {
      const branch = s.branch.slice('refs/heads/'.length)
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        title: 'Apply reviewed plan',
        message: 'Sign history on ' + branch + '?',
        detail: [
          workspace.directory(),
          s.tip,
          (s.fingerprint.startsWith('SHA256:') ? 'SSH key ' : 'Primary key ') +
            s.fingerprint,
          `Sign ${s.toSign} matching commit(s) and recreate ${s.descendants} unsigned descendant(s).`,
          s.replacements &&
            `Replace existing signatures on ${s.replacements} matching commit(s) that did not verify with this key. These may be valid signatures from another key.`,
          s.resignatures &&
            `Re-sign ${s.resignatures} verified commit(s) because their parents change.`,
          'A backup will preserve the original tip. Coordinate with anyone sharing this branch.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        buttons: [
          'Cancel',
          s.replacements ? 'Replace signatures and sign' : 'Sign history',
        ],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      return response === 1
    }),
  )
  handle('acknowledge', () =>
    workspace.acknowledge(async (record, current, saved) => {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        title: 'Inspect rewrite outcome',
        message: record.incomplete
          ? 'The rewrite record is incomplete.'
          : current === record.newTip && saved === record.tip
            ? 'Both refs match the reviewed rewrite.'
            : current === record.tip && !saved
              ? 'The original tip is still in place and no matching backup was found.'
              : 'The refs differ from the expected result. Check your repository before retrying.',
        detail: [
          workspace.directory(),
          ...(record.incomplete
            ? ['Check the branch and Backups manually before retrying.']
            : [
                record.branch +
                  '\nCurrent tip  ' +
                  (current || 'Missing') +
                  '\nPlanned tip  ' +
                  record.newTip,
                record.backup +
                  '\nBackup tip  ' +
                  (saved || 'Missing') +
                  '\nOriginal tip  ' +
                  record.tip,
              ]),
          'Dismiss only after inspection. This removes the local notice and leaves Git history untouched.',
        ].join('\n\n'),
        buttons: ['Keep record', 'Dismiss record'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      return response === 1
    }),
  )
  handle('reverse', () => {
    if (editingHistory)
      throw new Error('Finish or discard the current history edit first.')
    return workspace.reverse(({ redo, branch, newTip, tip, backup }) => {
      const action = redo ? 'Redo' : 'Undo'
      return confirm(
        win,
        action + ' history rewrite',
        action +
          ' the last rewrite on ' +
          branch.slice('refs/heads/'.length) +
          '?',
        [
          workspace.directory(),
          'Current tip · ' + newTip,
          'Restore tip · ' + tip,
          'From · ' + backup,
          'File contents stay the same. Git Autopen will save another backup and restore the exact earlier commits and signatures. Other branches and remotes stay in place.',
        ].join('\n\n'),
        action + ' and back up',
      )
    })
  })
  handle('backups', async () => {
    const fields = await workspace.request('backups')
    return fields.flatMap((ref, i) =>
      i % 2 === 0 ? [{ ref, tip: fields[i + 1] }] : [],
    )
  })
  handle('recover', (ref, tip, name) => {
    if (
      ![ref, tip, name].every(
        (s) =>
          typeof s === 'string' &&
          s.length > 0 &&
          s.length < 4096 &&
          !s.includes('\0'),
      )
    )
      throw new Error('Enter a valid recovery branch name.')
    return workspace.createBranch(tip, name, ref)
  })
  handle('copy', (value) => {
    if (typeof value !== 'string' || value.length > 2 * 1024 * 1024)
      throw new Error('Invalid clipboard text.')
    return clipboard.writeText(value)
  })
}

function forgetWindow() {
  dirty = false
  editingHistory = false
  workspace.review = null
  workspace.reversal = null
  chosenProgram = null
  chosenPublic = null
}

// A renderer can disappear while a Git transaction is still in progress.
// Let the main process settle its result before reopening the workspace.
async function recoverWindow() {
  if (busy || closing || !active()) return
  busy = true
  rendererLost = false
  forgetWindow()
  try {
    const key = workspace.projectKey()
    if (key) await controls.drafts.open(key)
    controls.session.warning =
      'The window stopped unexpectedly. Review recovered work and check Backups before retrying a rewrite.'
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: 'Git Autopen',
      message: 'The workspace window stopped unexpectedly.',
      detail:
        'Reopen to check saved drafts and any interrupted Git operation. Recent typing may have been lost.',
      buttons: ['Reopen workspace', 'Quit'],
      defaultId: 0,
      cancelId: 1,
    })
    busy = false
    if (response === 0) await win.loadFile(documentPath)
    else app.quit()
  } catch {
    busy = false
    dialog.showErrorBox(
      'Could not reopen Git Autopen',
      'Restart the app and reopen your repository to check for recovered work.',
    )
    app.quit()
  }
}

function createWindow() {
  closing = false
  const geometry = windowBounds(
    controls.session.bounds,
    screen.getPrimaryDisplay().workArea,
    screen.getAllDisplays().map((display) => display.workArea),
  )
  win = new BrowserWindow({
    ...geometry,
    backgroundColor: '#111315',
    title: app.getName(),
    icon: path.join(__dirname, 'renderer', 'icon.png'),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.on('render-process-gone', () => {
    if (closing) return
    rendererLost = true
    read?.controller.abort()
    recoverWindow()
  })
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())
  win.webContents.session.setPermissionRequestHandler(
    (_contents, _permission, callback) => callback(false),
  )
  let saveTimer
  const rememberWindow = () => {
    clearTimeout(saveTimer)
    if (!closing) saveTimer = setTimeout(() => controls.saveSession(), 350)
  }
  for (const event of ['move', 'resize', 'maximize', 'unmaximize'])
    win.on(event, rememberWindow)
  const rememberInspector = (event, inspectorWidth, diffSplit) => {
    if (!trusted(event) || closing) return
    controls.session.layout = layout({
      ...controls.session.layout,
      inspectorWidth,
      diffSplit,
    })
    rememberWindow()
  }
  ipcMain.on('autopen:inspectorLayout', rememberInspector)
  win.on('close', async (event) => {
    event.preventDefault()
    if (busy || closing) return
    // Keep accepting autosaves while the user can still cancel the close.
    busy = true
    try {
      // Quit from the crash dialog has no renderer to query. Keep the last
      // autosave and finish teardown in the main process.
      const crashed = win.webContents.isCrashed()
      const state = crashed ? null : await stateForClose()
      const choice = crashed
        ? 'keep'
        : await controls.confirmLeave(state?.draft, true)
      busy = false
      if (!choice || rendererLost) {
        quitting = false
        if (rendererLost) recoverWindow()
        else win.webContents.send('autopen:closeState', null)
        return
      }
      closing = true
      clearTimeout(saveTimer)
      if (state) controls.session.rememberHistory(state.history)
      await controls.prepareClose(choice)
      if (active()) win.destroy()
      if (quitting) app.quit()
    } catch {
      busy = false
      closing = false
      quitting = false
      if (rendererLost) return recoverWindow()
      if (active()) win.webContents.send('autopen:closeState', null)
      dialog.showErrorBox(
        'Could not close Git Autopen',
        'Save any profile edits, cancel active downloads and try closing the window again.',
      )
    }
  })
  win.on('closed', () => {
    engine.close()
    ipcMain.removeListener('autopen:inspectorLayout', rememberInspector)
    clearTimeout(saveTimer)
    win = null
    forgetWindow()
  })
  win.once('ready-to-show', () => {
    if (controls.session.maximized) win.maximize()
    win.show()
  })
  win.loadFile(documentPath)
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (active()) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
  app
    .whenReady()
    .then(async () => {
      workspace = new Workspace(
        engine,
        path.join(app.getPath('userData'), 'recent-repositories.json'),
      )
      await workspace.load()
      controls = new Controls(
        workspace,
        () => win,
        () => dirty || editingHistory,
      )
      await controls.load()
      register()
      Menu.setApplicationMenu(
        process.platform === 'darwin'
          ? Menu.buildFromTemplate([
              { role: 'appMenu' },
              { role: 'editMenu' },
              { role: 'windowMenu' },
            ])
          : null,
      )
      createWindow()
      app.on('activate', () => {
        if (!active()) createWindow()
      })
    })
    .catch((error) => {
      dialog.showErrorBox('Git Autopen could not start', error.message)
      app.quit()
    })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('before-quit', (event) => {
    if (busy) {
      event.preventDefault()
      return
    }
    quitting = true
  })
  app.on('will-quit', () => {
    engine.stop()
    controls?.stop()
  })
}
