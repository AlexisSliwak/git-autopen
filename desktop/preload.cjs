const { contextBridge, ipcRenderer } = require('electron')

const methods = {}
for (const name of [
  'state',
  'pick',
  'recent',
  'clearRecent',
  'program',
  'keys',
  'save',
  'preview',
  'apply',
  'acknowledge',
  'backups',
  'recover',
  'copy',
]) {
  methods[name] = async (...args) => {
    const result = await ipcRenderer.invoke('autopen:' + name, ...args)
    if (result.error) throw new Error(result.error)
    return result.value
  }
}
contextBridge.exposeInMainWorld('autopen', methods)
