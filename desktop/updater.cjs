const {
  ReleaseError,
  findRelease,
  newer,
  downloadRelease,
  verifyDownload,
  offline,
} = require('./releases.cjs')

const writeFailure =
  'Could not save the download. Check free space and access to Downloads, then retry.'

class Updater {
  constructor({ version, device, downloads, fetch, changed, record }) {
    this.version = version
    this.running = version.includes('-nightly.') ? 'nightly' : 'stable'
    this.device = device
    this.downloads = downloads
    this.fetch = fetch
    this.changed = changed
    this.record = record
    this.status = { phase: 'idle' }
  }
  view() {
    const publicState = {
      version: this.version,
      running: this.running,
      channel: this.channel,
      ...this.status,
    }
    if (this.asset) {
      const { version, name, size, kind, sha256 } = this.asset
      publicState.available = { version, name, size, kind, sha256 }
    }
    return publicState
  }
  publish(status) {
    this.status = status
    this.changed(this.view())
  }
  configure({ channel, autoCheck, notify }) {
    const switched = this.channel !== channel
    const enabled = autoCheck && !this.autoCheck
    this.channel = channel
    this.autoCheck = autoCheck
    this.notify = notify
    if (switched) {
      this.asset = null
      this.file = null
      if (this.task) this.cancel()
      else this.publish({ phase: 'idle' })
    } else if (!autoCheck && this.task?.automatic) {
      this.cancel()
    } else if (!notify && this.status.announce) {
      this.publish({ ...this.status, announce: false })
    }
    if (autoCheck && (switched || enabled)) return this.check(true)
  }
  cancel() {
    if (!this.task) return
    const task = this.task
    this.task = null
    task.controller.abort()
    this.record(task.action, 'canceled')
    this.publish({
      phase: this.file ? 'ready' : this.asset ? 'available' : 'idle',
    })
  }
  async check(automatic = false) {
    if (this.task || (automatic && !this.autoCheck)) return
    const task = {
      controller: new AbortController(),
      action: 'check',
      automatic,
    }
    this.task = task
    this.publish({ phase: 'checking' })
    try {
      const signal = AbortSignal.any([
        task.controller.signal,
        AbortSignal.timeout(20000),
      ])
      const asset = await findRelease(
        this.fetch,
        this.channel,
        this.device,
        signal,
      )
      if (this.task !== task) return
      const offered =
        this.running !== this.channel || newer(asset.version, this.version)
      // Checking again should not download the same package twice. Only
      // reuse the exact release if its bytes still match fresh metadata.
      let verified = false
      if (offered && this.file && asset.url === this.asset?.url) {
        verified = await verifyDownload(this.file, asset).then(
          () => true,
          () => false,
        )
        if (this.task !== task) return
      }
      if (!verified) this.file = null
      this.asset = offered ? asset : null
      this.record('check', 'complete')
      this.publish({
        phase: verified ? 'ready' : offered ? 'available' : 'current',
        checked: new Date().toISOString(),
        announce: automatic && this.notify && offered && !verified,
      })
    } catch (error) {
      if (this.task !== task) return
      this.record('check', 'failed')
      this.asset = null
      this.file = null
      this.publish({
        phase: 'failed',
        error: error instanceof ReleaseError ? error.message : offline,
      })
    } finally {
      if (this.task === task) this.task = null
    }
  }
  async download() {
    if (!this.asset || this.task || this.file) return
    const task = { controller: new AbortController(), action: 'download' }
    this.task = task
    this.publish({ phase: 'downloading', percent: 0 })
    try {
      const signal = AbortSignal.any([
        task.controller.signal,
        AbortSignal.timeout(15 * 60 * 1000),
      ])
      const file = await downloadRelease(
        this.fetch,
        this.asset,
        this.downloads,
        signal,
        (percent) => {
          if (this.task === task)
            this.publish({ phase: 'downloading', percent })
        },
      )
      if (this.task !== task) return
      this.file = file
      this.record('download', 'complete')
      this.publish({ phase: 'ready' })
    } catch (error) {
      if (this.task !== task) return
      this.record('download', 'failed')
      const message =
        error instanceof ReleaseError
          ? error.message
          : [
                'EPERM',
                'EROFS',
                'ENOSPC',
                'EDQUOT',
                'EACCES',
                'ENOENT',
                'EIO',
                'EEXIST',
                'ENOTDIR',
                'EISDIR',
                'ENAMETOOLONG',
              ].includes(error.code)
            ? writeFailure
            : offline
      this.publish({ phase: 'available', error: message })
    } finally {
      if (this.task === task) this.task = null
    }
  }
  async open(confirm, openPath, showFile, revealOnly = false) {
    const { asset, file } = this
    if (!file || !asset || this.task)
      throw new Error(
        'Check for updates and download a verified package first.',
      )
    const reveal = revealOnly || ['portable', 'AppImage'].includes(asset.kind)
    if (!reveal && !(await confirm(asset))) return null
    try {
      await verifyDownload(file, asset)
    } catch {
      if (file === this.file) {
        this.file = null
        this.publish({ phase: 'available' })
      }
      throw new Error(
        'The verified download moved or changed. Download it again.',
      )
    }
    if (file !== this.file || asset !== this.asset)
      throw new Error('The selected release changed. Check for updates again.')
    if (reveal) {
      try {
        await showFile(file)
      } catch {
        throw new Error(
          'Could not open the folder. Look for ' +
            asset.name +
            ' in Downloads.',
        )
      }
    } else {
      try {
        if (await openPath(file)) throw new Error()
      } catch {
        throw new Error(
          'The system could not open the installer. Show the file in Downloads and check your operating system’s installation instructions.',
        )
      }
    }
    return true
  }
}

module.exports = { Updater }
