const {
  ReleaseError,
  findRelease,
  newer,
  versionNumbers,
  downloadRelease,
  verifyDownload,
  offline,
} = require('./releases.cjs')
const { lstat } = require('node:fs/promises')
const path = require('node:path')
const { readJSON, writeJSON } = require('./storage.cjs')

const writeFailure =
  'Could not save the download. Check free space and access to Downloads, then retry.'
const incompatible =
  'This release has not confirmed compatible settings, profiles and recovery data. Keep using this build and check again for a compatible release.'

class Updater {
  constructor({
    version,
    device,
    downloads,
    receipt,
    fetch,
    readPermissions,
    changed,
    record,
  }) {
    this.version = version
    this.running = version.includes('-nightly.') ? 'nightly' : 'stable'
    this.device = device
    this.downloads = downloads
    this.receipt = receipt
    this.transfers = new Set()
    this.fetch = fetch
    this.readPermissions = readPermissions
    this.changed = changed
    this.record = record
    this.status = { phase: 'idle' }
  }
  async load() {
    if (!this.receipt) return
    // A local record can locate bytes, never authorize them. Reconstruct the
    // filename from fresh GitHub metadata and verify it before offering it.
    this.previous = null
    try {
      const { version, directory, later } = await readJSON(this.receipt, 2048)
      if (!versionNumbers(version) || typeof directory !== 'string') return
      if (
        directory.slice(0, -6) !== 'Git Autopen ' + version + '-' ||
        !/^[A-Za-z0-9]{6}$/.test(directory.slice(-6))
      )
        return
      const dir = path.join(this.downloads, directory)
      if (!(await lstat(dir)).isDirectory()) return
      this.previous = { version, directory, later: later === true }
    } catch {
      // A missing or invalid pointer only costs a fresh download.
    }
  }
  async remember(later) {
    if (!this.receipt) return
    const record = {
      version: this.asset.version,
      directory: path.basename(path.dirname(this.file)),
      later,
    }
    this.previous = record
    try {
      await writeJSON(this.receipt, record)
    } catch {
      return 'The installer is in Downloads. Check access to your app data folder to remember it after closing.'
    }
  }
  async later() {
    if (this.status.phase !== 'ready' || !this.file || this.task) return
    const file = this.file
    const error = await this.remember(true)
    if (this.file === file && !this.task)
      this.publish({ phase: 'ready', announce: false, later: true, error })
  }
  view() {
    const publicState = {
      version: this.version,
      running: this.running,
      channel: this.channel,
      permissions: {
        autoCheck: this.autoCheck,
        autoDownload: this.autoDownload,
        notify: this.notify,
      },
      ...this.status,
      // Keep the origin of the offer while notifications are muted. A
      // preference change can reveal it without making another request.
      announce: !!(this.status.announce && this.autoCheck && this.notify),
    }
    if (this.asset) {
      const { version, name, size, sha256, notes } = this.asset
      publicState.available = { version, name, size, sha256, notes }
    } else if (this.previous && this.offered(this.previous.version)) {
      publicState.previous = this.previous.version
    }
    return publicState
  }
  offered(version) {
    const channel = version.includes('-nightly.') ? 'nightly' : 'stable'
    return (
      channel === this.channel &&
      (this.running !== this.channel || newer(version, this.version))
    )
  }
  publish(status) {
    this.status = status
    this.changed(this.view())
  }
  configure({ channel, autoCheck, autoDownload = false, notify }) {
    const switched = this.channel !== channel
    const enabled = autoCheck && !this.autoCheck
    const changed =
      autoCheck !== this.autoCheck ||
      autoDownload !== this.autoDownload ||
      notify !== this.notify
    this.channel = channel
    this.autoCheck = autoCheck
    this.autoDownload = autoDownload
    this.notify = notify
    if (switched) {
      this.asset = null
      this.file = null
      if (this.task) this.cancel()
      else this.publish({ phase: 'idle' })
    } else if (
      this.task?.automatic &&
      (!autoCheck || (!autoDownload && this.task.action === 'download'))
    ) {
      this.cancel()
    } else if (changed) this.changed(this.view())
    if (autoCheck && (switched || enabled)) return this.check(true)
  }
  cancel() {
    if (!this.task) return
    const task = this.task
    this.task = null
    task.controller.abort()
    this.record(task.action, 'canceled')
    if (task.action === 'check' && task.channel === this.channel) {
      this.publish(task.previous)
      return
    }
    this.publish({
      phase: this.file
        ? 'ready'
        : this.asset?.compatible
          ? 'available'
          : this.asset
            ? 'blocked'
            : 'idle',
      ...(this.asset && !this.asset.compatible ? { error: incompatible } : {}),
    })
  }
  fetchFor(task) {
    if (!task.automatic || !this.readPermissions) return this.fetch
    // A file watcher can lag behind an opt-out during startup, a metadata
    // request or a redirect. Recheck before each automatic network request.
    return async (url, options) => {
      const permissions = await this.readPermissions()
      options.signal.throwIfAborted()
      this.configure(permissions)
      options.signal.throwIfAborted()
      return this.fetch(url, options)
    }
  }
  async check(automatic = false) {
    if (this.task || (automatic && !this.autoCheck)) return
    const task = {
      controller: new AbortController(),
      action: 'check',
      automatic,
      previous: this.status,
      channel: this.channel,
    }
    this.task = task
    this.publish({
      phase: 'checking',
      announce: automatic && this.status.announce === true,
    })
    try {
      const signal = AbortSignal.any([
        task.controller.signal,
        AbortSignal.timeout(20000),
      ])
      const asset = await findRelease(
        this.fetchFor(task),
        this.channel,
        this.device,
        signal,
        this.version,
      )
      if (this.task !== task) return
      const offered = this.offered(asset.version)
      if (offered && !asset.compatible) {
        this.file = null
        this.asset = asset
        this.record('check', 'complete')
        this.publish({
          phase: 'blocked',
          error: incompatible,
          announce: automatic,
        })
        return
      }
      // Checking again should not download the same package twice. Only
      // reuse the exact release if its bytes still match fresh metadata.
      let verified
      if (offered) {
        await this.load()
        if (this.task !== task) return
        const candidate =
          this.file && asset.url === this.asset?.url
            ? this.file
            : this.previous?.version === asset.version
              ? path.join(this.downloads, this.previous.directory, asset.name)
              : null
        if (candidate) {
          try {
            await verifyDownload(candidate, asset)
            verified = candidate
          } catch {
            this.previous = null
          }
        }
        if (this.task !== task) return
      }
      this.file = verified
      this.asset = offered ? asset : null
      this.record('check', 'complete')
      const later =
        !!verified &&
        this.previous?.version === asset.version &&
        this.previous.later
      this.publish({
        phase: verified ? 'ready' : offered ? 'available' : 'current',
        checked: new Date().toISOString(),
        announce: automatic && offered && !later,
        later,
      })
      if (
        this.task === task &&
        automatic &&
        this.autoCheck &&
        this.autoDownload &&
        offered &&
        !verified
      ) {
        this.task = null
        return this.download(true)
      }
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
  download(automatic = false) {
    if (
      !this.asset?.compatible ||
      this.task ||
      this.file ||
      (automatic && !(this.autoCheck && this.autoDownload))
    )
      return
    const transfer = this.transfer(automatic)
    this.transfers.add(transfer)
    transfer.finally(() => this.transfers.delete(transfer))
    return transfer
  }
  async transfer(automatic) {
    const task = {
      controller: new AbortController(),
      action: 'download',
      automatic,
    }
    this.task = task
    this.publish({ phase: 'downloading', percent: 0, announce: automatic })
    try {
      const signal = AbortSignal.any([
        task.controller.signal,
        AbortSignal.timeout(15 * 60 * 1000),
      ])
      const file = await downloadRelease(
        this.fetchFor(task),
        this.asset,
        this.downloads,
        signal,
        (percent) => {
          if (this.task === task)
            this.publish({
              phase: 'downloading',
              percent,
              announce: automatic,
            })
        },
      )
      if (this.task !== task) return
      this.file = file
      const error = await this.remember(false)
      if (this.task !== task) return
      this.record('download', 'complete')
      this.publish({ phase: 'ready', announce: automatic, error })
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
      this.publish({ phase: 'available', error: message, announce: automatic })
    } finally {
      if (this.task === task) this.task = null
    }
  }
  async open(confirm, install, showFile, revealOnly = false) {
    const { asset, file } = this
    if (!file || !asset?.compatible || this.task)
      throw new Error(
        'Check for updates and download a verified package first.',
      )
    if (!revealOnly && !(await confirm(asset))) return null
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
    if (revealOnly) {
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
        await install(file, asset)
      } catch (error) {
        if (error instanceof ReleaseError) throw error
        throw new Error(
          'Could not prepare the update. Check disk space, your connection and access to the app data folder, then try again.',
        )
      }
    }
    return true
  }
}

module.exports = { Updater }
