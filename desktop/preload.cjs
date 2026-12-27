const { contextBridge, ipcRenderer, webUtils } = require('electron')

const methods = {}
async function invoke(name, ...args) {
  const result = await ipcRenderer.invoke('autopen:' + name, ...args)
  if (result.error) throw new Error(result.error)
  return result.value
}
for (const name of [
  'state',
  'pick',
  'recent',
  'closeRepository',
  'checkRepository',
  'trackedFiles',
  'reloadProfile',
  'clearRecent',
  'forgetRecent',
  'pinRecent',
  'movePin',
  'labelRecent',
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
  'compareDetails',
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
  'resetShortcuts',
  'exportPreferences',
  'importPreferences',
  'exportProfile',
  'importProfile',
  'discardDraft',
  'saveDraft',
  'readDraft',
  'recheckDraft',
  'revealDraft',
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
  methods[name] = (...args) => invoke(name, ...args)
}
methods.openFolder = (input, draft) =>
  invoke(
    'openFolder',
    typeof input === 'string' ? input : webUtils.getPathForFile(input),
    draft,
  )
methods.onUpdate = (receive) => {
  ipcRenderer.on('autopen:update', (_event, update) => receive(update))
}
methods.onReading = (receive) => {
  ipcRenderer.on('autopen:reading', (_event, id) => receive(id))
}
methods.onCloseState = (snapshot, resume) => {
  ipcRenderer.on('autopen:closeState', (_event, id) => {
    if (id === null) resume()
    else ipcRenderer.send('autopen:closeState', id, snapshot())
  })
}
methods.cancelRead = (id) => ipcRenderer.send('autopen:cancelRead', id)
methods.endEditReview = () => ipcRenderer.send('autopen:endEditReview')
methods.inspectorLayout = (width, split) =>
  ipcRenderer.send('autopen:inspectorLayout', width, split)
methods.draftChanged = (edited, editingHistory) => {
  ipcRenderer.send(
    'autopen:draftChanged',
    edited === true,
    editingHistory === true,
  )
}
contextBridge.exposeInMainWorld('autopen', methods)
