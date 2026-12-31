const { dialog } = require('electron')

// Open native dialogs through this module. Time spent answering one is not
// work, so the window pauses its progress until the dialog closes.
let changed = () => {}
async function ask(method, args) {
  changed(true)
  try {
    return await dialog[method](...args)
  } finally {
    changed(false)
  }
}

module.exports = {
  onDialog: (listener) => {
    changed = listener
  },
  dialog: {
    showErrorBox: (...args) => dialog.showErrorBox(...args),
    showMessageBox: (...args) => ask('showMessageBox', args),
    showOpenDialog: (...args) => ask('showOpenDialog', args),
    showSaveDialog: (...args) => ask('showSaveDialog', args),
  },
}
