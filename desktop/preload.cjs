const { contextBridge, ipcRenderer } = require('electron')

const methods = {}
for (const name of [
  'state',
  'pick',
  'recent',
  'clearRecent',
  'program',
  'keys',
  'discover',
  'publicKey',
  'testSign',
  'copyPublicKey',
  'graph',
  'resolve',
  'reflog',
  'stashes',
  'relation',
  'tree',
  'blob',
  'blame',
  'detail',
  'diff',
  'verify',
  'branch',
  'discardHistory',
  'previewEdits',
  'applyEdits',
  'reverse',
  'save',
  'preview',
  'apply',
  'acknowledge',
  'backups',
  'recover',
  'copy',
  'layout',
  'settings',
  'preferences',
  'reset',
  'exportPreferences',
  'importPreferences',
  'exportProfile',
  'importProfile',
  'discardDraft',
  'saveDraft',
  'readDraft',
  'acceptDraft',
  'recoverProfileOnly',
  'discardRecovery',
  'exportDraft',
  'importDraft',
  'feedback',
  'check',
  'download',
  'cancelUpdate',
  'later',
  'install',
]) {
  methods[name] = async (...args) => {
    const result = await ipcRenderer.invoke('autopen:' + name, ...args)
    if (result.error) throw new Error(result.error)
    return result.value
  }
}
methods.onUpdate = (receive) => {
  ipcRenderer.on('autopen:update', (_event, update) => receive(update))
}
methods.onReading = (receive) => {
  ipcRenderer.on('autopen:reading', (_event, id) => receive(id))
}
methods.cancelRead = (id) => ipcRenderer.send('autopen:cancelRead', id)
methods.inspectorWidth = (width) =>
  ipcRenderer.send('autopen:inspectorWidth', width)
methods.draftChanged = (edited, editingHistory) => {
  ipcRenderer.send(
    'autopen:draftChanged',
    edited === true,
    editingHistory === true,
  )
}
contextBridge.exposeInMainWorld('autopen', methods)
