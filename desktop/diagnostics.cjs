const { readJSON, writeJSON } = require('./storage.cjs')

// The log is an allowlist of event codes. Never serialize an Error, an IPC
// argument, tool output, repository data, or an unvalidated on-disk record.
const events = new Set([
  'start',
  'restore',
  'pick',
  'openFolder',
  'recent',
  'closeRepository',
  'checkRepository',
  'showInFolder',
  'trackedFiles',
  'reloadProfile',
  'clearRecent',
  'forgetRecent',
  'pinRecent',
  'movePin',
  'labelRecent',
  'keys',
  'discover',
  'testSign',
  'publicKey',
  'graph',
  'compareDetails',
  'diff',
  'verify',
  'branch',
  'previewEdits',
  'applyEdits',
  'reverse',
  'program',
  'save',
  'preview',
  'apply',
  'backups',
  'recover',
  'acknowledge',
  'preferences',
  'reset',
  'resetShortcuts',
  'importPreferences',
  'exportPreferences',
  'importProfile',
  'exportProfile',
  'acceptDraft',
  'recheckDraft',
  'revealDraft',
  'recoverProfileOnly',
  'discardRecovery',
  'exportDraft',
  'importDraft',
  'feedback',
  'check',
  'download',
  'later',
  'install',
])
const results = new Set(['complete', 'failed', 'canceled'])
const limit = 80

function entry({ time, action, result }) {
  if (
    events.has(action) &&
    results.has(result) &&
    typeof time === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(time)
  )
    return { time, action, result }
}

class Diagnostics {
  constructor(file) {
    this.file = file
    this.lines = []
    this.writing = Promise.resolve()
    this.warning = ''
  }
  async load() {
    try {
      const lines = await readJSON(this.file)
      this.lines = lines.slice(-limit).map(entry).filter(Boolean)
    } catch (error) {
      if (error.code !== 'ENOENT')
        this.warning =
          'Previous diagnostics could not be read. Only this session is shown.'
    }
  }
  record(action, result) {
    const item = entry({ time: new Date().toISOString(), action, result })
    if (!item) return
    this.lines = [...this.lines.slice(1 - limit), item]
    const snapshot = this.lines
    this.writing = this.writing
      .then(() => writeJSON(this.file, snapshot))
      .catch(() => {
        this.warning =
          'Diagnostics are available in this window. Check disk space to save them across sessions.'
      })
  }
  text() {
    return this.lines
      .map(({ time, action, result }) => [time, action, result].join('  '))
      .join('\n')
  }
}

module.exports = { Diagnostics }
