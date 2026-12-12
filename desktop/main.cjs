const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  Menu,
  clipboard,
} = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { Workspace, nativeEngine } = require('./workspace.cjs')

const documentPath = path.join(__dirname, 'renderer', 'index.html')
const documentUrl = pathToFileURL(documentPath).href
let win, workspace, chosenProgram
let busy = false
const active = () => win && !win.isDestroyed()
const engineName =
  'autopen-engine' + (process.platform === 'win32' ? '.exe' : '')
const executable = path.join(
  app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'build'),
  'engine',
  engineName,
)
const engine = nativeEngine(executable)

function handle(channel, action) {
  ipcMain.handle('autopen:' + channel, async (event, ...args) => {
    if (
      !active() ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== documentUrl
    )
      return { error: 'Unrecognized application window.' }
    if (busy) return { error: 'Wait for the current operation to finish.' }
    busy = true
    try {
      return { value: await action(...args) }
    } catch (error) {
      return { error: error.message }
    } finally {
      busy = false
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
async function open(dir, options) {
  const state = await workspace.open(nativePath(dir), options)
  chosenProgram = null
  return state
}

function register() {
  handle('state', () => ({ ...workspace.state(), version: app.getVersion() }))
  handle('pick', async () => {
    const { filePaths, canceled } = await dialog.showOpenDialog(win, {
      title: 'Open a trusted Git repository',
      properties: ['openDirectory'],
      buttonLabel: 'Open repository',
    })
    return canceled ? null : open(filePaths[0])
  })
  handle('recent', (dir) => {
    if (!workspace.recent.includes(dir))
      throw new Error('Choose a repository from the folder picker.')
    return open(dir, { recent: true })
  })
  handle('clearRecent', async () => {
    await workspace.remember([])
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
  handle('save', (data) => {
    if (
      !data ||
      !['name', 'email', 'fingerprint', 'match', 'mode'].every(
        (k) =>
          typeof data[k] === 'string' &&
          data[k].length <= 4096 &&
          !data[k].includes('\0'),
      )
    )
      throw new Error('Invalid signing profile.')
    if (data.mode === 'pick' && !chosenProgram)
      throw new Error('Choose the GnuPG executable first.')
    return workspace.save(data, chosenProgram)
  })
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
          'Primary key ' + s.fingerprint,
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
        title: 'Inspect signing outcome',
        message: record.incomplete
          ? 'The signing record is incomplete.'
          : current === record.newTip && saved === record.tip
            ? 'Both refs match the signing plan.'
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
    return workspace.request('recover', ref, tip, name)
  })
  handle('copy', (value) => {
    if (typeof value !== 'string' || value.length > 8192)
      throw new Error('Invalid clipboard text.')
    clipboard.writeText(value)
  })
}

function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 840,
    minWidth: 810,
    minHeight: 610,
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
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())
  win.webContents.session.setPermissionRequestHandler(
    (_contents, _permission, callback) => callback(false),
  )
  win.on('close', (event) => {
    if (busy) event.preventDefault()
  })
  win.on('closed', () => {
    win = null
    workspace.review = null
  })
  win.once('ready-to-show', () => win.show())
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
}
