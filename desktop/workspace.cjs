const { execFile, spawn } = require('node:child_process')
const { promisify, isDeepStrictEqual } = require('node:util')
const { createHash } = require('node:crypto')
const { access, readFile, unlink, stat } = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const { tmpdir } = require('node:os')
const history = require('./history.cjs')
const { readJSON, writeJSON } = require('./storage.cjs')
const exec = promisify(execFile)

let cachedEnvironment
function engineEnvironment() {
  const git = process.env.GIT_AUTOPEN_GIT
  const search = process.env.PATH
  if (
    !cachedEnvironment ||
    cachedEnvironment.git !== git ||
    cachedEnvironment.search !== search
  ) {
    const promise = findEngineEnvironment().then(Object.freeze)
    cachedEnvironment = { git, search, promise }
    promise.catch(() => {
      if (cachedEnvironment?.promise === promise) cachedEnvironment = undefined
    })
  }
  return cachedEnvironment.promise
}

async function findEngineEnvironment() {
  const env = { ...process.env }
  // A desktop folder selection must remain authoritative when launched from a Git hook or a shell.
  for (const name of Object.keys(env)) {
    if (
      /^GIT_/i.test(name) &&
      !['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_AUTOPEN_GIT'].includes(
        name,
      )
    )
      delete env[name]
  }
  const dirs = (env.PATH || env.Path || '')
    .split(path.delimiter)
    .filter((dir) => path.isAbsolute(dir))
  if (process.platform === 'darwin')
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin')
  if (process.platform === 'win32' && env.ProgramFiles)
    dirs.push(path.join(env.ProgramFiles, 'Git', 'cmd'))
  env.PATH = [...new Set(dirs)].join(path.delimiter)
  const git = process.platform === 'win32' ? 'git.exe' : 'git'
  const candidates =
    env.GIT_AUTOPEN_GIT !== undefined
      ? [env.GIT_AUTOPEN_GIT]
      : dirs.map((dir) => path.join(dir, git))
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate)) continue
    try {
      await access(candidate, constants.X_OK)
      if (!(await stat(candidate)).isFile()) continue
    } catch {
      continue
    }
    env.GIT_AUTOPEN_GIT = candidate
    return env
  }
  if (env.GIT_AUTOPEN_GIT !== undefined)
    throw new Error(
      'GIT_AUTOPEN_GIT must point to an accessible Git executable using an absolute path. Correct or unset it, then reopen Git Autopen.',
    )
  throw new Error('Install Git 2.45 or newer, then reopen Git Autopen.')
}

class ReadLimitError extends Error {}

const maxBuffer = 16 * 1024 * 1024
const limitError = () =>
  new ReadLimitError(
    'Engine output exceeds the read limit of 16 MiB. Try a narrower query.',
  )

function killTree(child) {
  const windows = process.platform === 'win32'
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (windows) {
    const root = process.env.SystemRoot
    if (!root || !path.isAbsolute(root)) return child.kill()
    const kill = path.join(root, 'System32', 'taskkill.exe')
    execFile(
      kill,
      ['/PID', String(child.pid), '/T', '/F'],
      { windowsHide: true },
      (err) => {
        if (err) child.kill()
      },
    )
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      child.kill()
    }
  }
}

// Cancelable reads own a process group. Stopping the engine alone would
// leave a long Git search running after every retry. Writes still use execFile.
function startRead(executable, args, options) {
  const { signal, cwd, env, maxBuffer, timeout } = options
  signal.throwIfAborted()
  const windows = process.platform === 'win32'
  const child = spawn(executable, args, {
    cwd,
    env,
    windowsHide: true,
    detached: !windows,
  })
  const result = new Promise((resolve, reject) => {
    let failure
    const stop = (error) => {
      if (failure) return
      failure = error
      killTree(child)
    }
    const cancel = () => stop(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    const timer =
      timeout &&
      setTimeout(
        () =>
          stop(Object.assign(new Error('Read timed out.'), { killed: true })),
        timeout,
      )
    const collect = (stream) => {
      const chunks = []
      let size = 0
      stream.on('error', stop)
      stream.on('data', (chunk) => {
        if (failure) return
        size += chunk.length
        if (size > maxBuffer) stop(limitError())
        else chunks.push(chunk)
      })
      return () => Buffer.concat(chunks).toString('utf8')
    }
    const stdout = collect(child.stdout)
    const stderr = collect(child.stderr)
    child.once('error', stop)
    child.once('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      if (failure) reject(failure)
      else if (code !== 0)
        reject(
          Object.assign(new Error('Engine read failed.'), {
            code,
            stderr: stderr(),
          }),
        )
      else resolve({ stdout: stdout() })
    })
  })
  result.child = child
  return result
}

function requestFrame(args, input) {
  const parts = [...args, input ?? ''].map((value) => Buffer.from(value))
  const size = parts.reduce((total, part) => total + 4 + part.length, 4)
  if (size > maxBuffer) throw limitError()
  const frame = Buffer.allocUnsafe(size + 4)
  frame.writeUInt32BE(size)
  let offset = frame.writeUInt32BE(args.length, 4)
  for (const part of parts) {
    offset = frame.writeUInt32BE(part.length, offset)
    offset += part.copy(frame, offset)
  }
  return frame
}

// One outstanding frame per pipe. A canceled or malformed frame retires the
// whole process group so its remaining bytes cannot reach a later request.
class ReadWorker {
  queue = Promise.resolve()
  generation = 0

  constructor(executable) {
    this.executable = executable
  }

  request(args, input, options) {
    const generation = this.generation
    const response = this.queue.then(() => {
      options.signal?.throwIfAborted()
      if (generation !== this.generation) throw new Error('Repository closed.')
      const frame = requestFrame(args, input)
      if (this.child && this.env !== options.env) this.retire()
      if (!this.child) this.start(options.env)
      return this.exchange(frame, options)
    })
    this.queue = response.catch(() => {})
    return response
  }

  start(env) {
    const child = spawn(this.executable, ['serve'], {
      cwd: tmpdir(),
      env,
      windowsHide: true,
      detached: process.platform !== 'win32',
    })
    this.env = env
    this.child = child
    this.closed = new Promise((resolve) => child.once('close', resolve))
    const fail = (error) => {
      if (child === this.child) this.retire(error)
    }
    child.on('error', fail)
    for (const stream of [child.stdin, child.stdout, child.stderr])
      stream.on('error', fail)
    child.stdout.on('data', (bytes) => {
      if (child !== this.child) return
      if (this.pending) this.pending.receive(bytes)
      else fail(new Error('Unexpected engine output.'))
    })
    child.stderr.on('data', (bytes) => {
      if (child === this.child) this.pending?.diagnostic(bytes)
    })
    child.once('close', (code) => {
      fail(
        Object.assign(new Error('Engine read failed.'), {
          code,
          stderr: this.pending?.stderr(),
        }),
      )
    })
  }

  exchange(frame, { signal, timeout }) {
    return new Promise((resolve, reject) => {
      const header = Buffer.alloc(5)
      let received = 0
      let payload
      const diagnostics = []
      let size = 0
      const cancel = () => this.retire(signal.reason)
      const timer =
        timeout &&
        setTimeout(
          () =>
            this.retire(
              Object.assign(new Error('Read timed out.'), { killed: true }),
            ),
          timeout,
        )
      const finish = (error) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        this.pending = null
        if (error) reject(error)
        else resolve(payload.toString('utf8'))
      }
      this.pending = {
        finish,
        stderr: () => Buffer.concat(diagnostics).toString('utf8'),
        diagnostic: (bytes) => {
          size += bytes.length
          if (size > maxBuffer) this.retire(limitError())
          else diagnostics.push(bytes)
        },
        receive: (bytes) => {
          if (!payload) {
            const n = bytes.copy(header, received)
            received += n
            if (received < 5) return
            const length = header.readUInt32BE(1)
            if (length > maxBuffer) return this.retire(limitError())
            if (header[0] !== 0 && header[0] !== 2)
              return this.retire(new Error('Invalid engine status.'))
            payload = Buffer.allocUnsafe(length)
            received = 0
            bytes = bytes.subarray(n)
          }
          if (bytes.length > payload.length - received)
            return this.retire(new Error('Unexpected engine output.'))
          received += bytes.copy(payload, received)
          if (received === payload.length) {
            if (header[0] === 2)
              finish(
                Object.assign(new Error('Engine read failed.'), {
                  code: 2,
                  stderr: payload.toString('utf8'),
                }),
              )
            else finish()
          }
        },
      }
      signal?.addEventListener('abort', cancel, { once: true })
      this.child.stdin.write(frame)
    })
  }

  retire(error) {
    const child = this.child
    if (!child) return this.closed
    this.child = null
    const pending = this.pending
    // A cancelled read releases the main process for the next action. Wait
    // for the child to exit before reporting cancellation or starting a retry.
    if (pending)
      this.closed.then(() =>
        pending.finish(error ?? new Error('Repository closed.')),
      )
    if (error || child.stdin.writableLength) killTree(child)
    else child.stdin.end()
    return this.closed
  }

  close() {
    this.generation++
    return this.retire(this.pending && new Error('Repository closed.'))
  }
}

const reads = new Set([
  'inspect',
  'check-repository',
  'tracked-files',
  'detail',
  'compare-details',
  'graph',
  'graph-snapshot',
  'diff',
  'tree',
  'blob',
  'blame',
  'resolve',
  'reflog',
  'stashes',
  'relation',
  'backups',
  'verify',
  'preview',
  'edit-preview',
  'reverse-preview',
  'keys',
  'discover-keys',
  'outcome',
  'branch-tip',
])
const writes = new Set([
  'apply',
  'edit-apply',
  'reverse-apply',
  'configure',
  'branch',
  'recover',
])

function nativeEngine(
  executable,
  readSignal = () => undefined,
  { persistent = false } = {},
) {
  const detailWorker = new ReadWorker(executable)
  const readWorker = new ReadWorker(executable)
  let stopped = false
  let generation = 0
  const engine = async (cwd, action, ...args) => {
    const current = generation
    // Commit detail reads can overlap a foreground request.
    const signal = action === 'detail' ? undefined : readSignal()
    const env = await engineEnvironment()
    let stdout
    try {
      const editing = action === 'edit-preview' || action === 'edit-apply'
      const input = editing ? args.pop() : null
      const options = {
        cwd,
        env,
        signal,
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer,
        ...(action === 'discover-keys' ? { timeout: 20000 } : {}),
        ...(action === 'graph-snapshot' ? { timeout: 10000 } : {}),
      }
      if (persistent && reads.has(action)) {
        if (stopped || generation !== current)
          throw new Error('Repository closed.')
        if (action === 'inspect' && !args.length) detailWorker.close()
        const worker = action === 'detail' ? detailWorker : readWorker
        stdout = await worker.request([cwd, action, ...args], input, options)
      } else {
        const start = signal && !writes.has(action) ? startRead : exec
        if (writes.has(action)) delete options.signal
        const processResult = start(executable, [action, ...args], options)
        if (editing) {
          // An early refusal can close the pipe. Prefer the engine's actionable
          // error in that case. A short write can never count as a valid preview.
          let pipeError
          processResult.child.stdin.once('error', (error) => {
            pipeError = error
          })
          processResult.child.stdin.end(input)
          const result = await processResult
          if (pipeError) throw pipeError
          stdout = result.stdout
        } else {
          stdout = (await processResult).stdout
        }
      }
    } catch (error) {
      if (signal?.aborted && !writes.has(action)) throw signal.reason
      if (error instanceof ReadLimitError) throw error
      if (error.code === 2 && error.stderr?.trim())
        throw new Error(error.stderr.trim())
      if (action === 'discover-keys' && error.killed)
        throw new Error(
          'Key discovery timed out. Check your GPG and SSH agents, then refresh. You can still enter a GPG fingerprint manually.',
        )
      if (['apply', 'edit-apply', 'reverse-apply'].includes(action))
        throw new Error(
          'The history engine stopped before confirming the result. Inspect the current branch and Backups before retrying.',
        )
      throw new Error(
        error.code === 'ENOENT'
          ? 'The repository folder or bundled signing engine is unavailable.'
          : 'The signing engine could not complete this operation. ' +
              (error.stderr?.trim() || error.code || ''),
      )
    } finally {
      if (persistent && writes.has(action)) await engine.close()
    }
    if (!stdout) return []
    if (!stdout.endsWith('\0'))
      throw new Error('The signing engine returned an incomplete response.')
    return stdout.slice(0, -1).split('\0')
  }
  engine.close = () => {
    generation++
    return Promise.all([detailWorker.close(), readWorker.close()])
  }
  engine.stop = () => {
    stopped = true
    return engine.close()
  }
  return engine
}

function recoveryPath(storage, dir) {
  const key = process.platform === 'win32' ? dir.toLowerCase() : dir
  const id = createHash('sha256').update(key).digest('hex')
  return path.join(path.dirname(storage), 'pending-' + id)
}

// A pasted path may come from "Copy as path". Keep actual filename bytes
// intact and refuse ambiguous input before showing the native confirmation.
function folderPath(input, platform = process.platform) {
  const invalid = 'Enter one absolute folder path or use Open repository.'
  if (typeof input !== 'string' || input.length > 32767)
    throw new Error(invalid)
  const quoted = /^(['"])(.*)\1$/u.exec(input)
  const dir = quoted?.[2] ?? input
  if (
    !dir.isWellFormed() ||
    /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(dir) ||
    (platform === 'win32'
      ? !/^(?:[a-z]:[\\/]|\\\\(?![?.]\\)[^\\/]+\\[^\\/]+)/i.test(dir)
      : !dir.startsWith('/'))
  )
    throw new Error(invalid)
  return dir
}

// Node exposes the filesystem's file ID on Windows as well as Unix. Check
// the root again after native confirmation, even for an identical clone.
async function folderId(dir) {
  try {
    const info = await stat(dir, { bigint: true })
    return [info.dev, info.ino].join(':')
  } catch {
    throw new Error(
      'The selected repository folder is unavailable. Open it again.',
    )
  }
}

async function readRecovery(file) {
  let value
  try {
    value = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new Error(
      'Cannot read the local recovery record. Check access to the application data folder.',
    )
  }
  const fields = value.split('\0')
  const [branch, tip, newTip, backup] = fields
  const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
  if (
    fields.length !== 5 ||
    fields[4] !== '' ||
    !branch.startsWith('refs/heads/') ||
    !backup.startsWith('refs/git-autopen/backups/') ||
    !oid.test(tip) ||
    !oid.test(newTip) ||
    tip.length !== newTip.length
  )
    return { incomplete: true }
  return { branch, tip, newTip, backup }
}

const recentLimit = 8
const pinLimit = recentLimit - 1
const recentKey = (dir) => createHash('sha256').update(dir).digest('hex')
const validLabel = (value) =>
  typeof value === 'string' &&
  value.length <= 64 &&
  value.isWellFormed() &&
  !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(value)

class Workspace {
  constructor(engine, storage) {
    this.engine = engine
    this.storage = storage
    this.recent = []
    this.pinned = new Set()
    this.labels = new Map()
    this.recentWarning = ''
    this.close()
  }
  close() {
    this.repo = null
    this.binding = null
    this.folderId = null
    this.receipt = null
    this.review = null
    this.pending = null
    this.cleanupPending = false
    this.reversal = null
    return this.state()
  }
  async load() {
    this.recent = []
    this.pinned.clear()
    this.labels.clear()
    this.recentWarning = ''
    try {
      const data = await readJSON(this.storage)
      if (!Array.isArray(data)) throw new Error('Invalid recent list.')
      this.recent = [
        ...new Set(
          data.filter(
            (dir) =>
              typeof dir === 'string' &&
              dir.isWellFormed() &&
              !dir.includes('\0') &&
              path.isAbsolute(dir),
          ),
        ),
      ].slice(0, recentLimit)
    } catch (error) {
      if (error.code !== 'ENOENT')
        this.recentWarning =
          'The recent list could not be read. Choose a trusted folder with Open repository.'
    }
  }
  restoreRecent(keys, labels) {
    // Pin order is independent of the MRU list used for session recovery.
    // Saved keys can only decorate paths already in that list.
    const byKey = new Map(this.recent.map((dir) => [recentKey(dir), dir]))
    this.pinned.clear()
    if (Array.isArray(keys)) {
      for (const key of keys) {
        const dir = byKey.get(key)
        if (dir) this.pinned.add(dir)
        if (this.pinned.size === pinLimit) break
      }
    }
    this.labels.clear()
    for (const dir of this.recent) {
      const label = labels?.[recentKey(dir)]
      if (validLabel(label) && label.trim()) this.labels.set(dir, label.trim())
    }
  }
  pinKeys(pins = this.pinned) {
    return [...pins].map(recentKey)
  }
  recentLabels(labels = this.labels) {
    return Object.fromEntries(
      Array.from(labels, ([dir, label]) => [recentKey(dir), label]),
    )
  }
  nextLabels(dir, value) {
    if (!this.recent.includes(dir))
      throw new Error('Choose a recent repository.')
    if (!validLabel(value))
      throw new Error(
        'Use a single-line label of up to 64 characters without control characters.',
      )
    const label = value.trim()
    if (label === (this.labels.get(dir) || '')) return null
    const next = new Map(this.labels)
    if (label) next.set(dir, label)
    else next.delete(dir)
    return next
  }
  nextPins(dir, pinned) {
    if (!this.recent.includes(dir))
      throw new Error('Choose a recent repository.')
    if (typeof pinned !== 'boolean')
      throw new Error('Choose whether to pin or unpin this repository.')
    if (this.pinned.has(dir) === pinned) return null
    const next = new Set(this.pinned)
    if (pinned) {
      if (next.size >= pinLimit)
        throw new Error(
          `You can pin up to ${pinLimit} repositories. Unpin one before pinning another.`,
        )
      next.add(dir)
    } else next.delete(dir)
    return next
  }
  movedPins(dir, position) {
    if (!this.pinned.has(dir) || !this.recent.includes(dir))
      throw new Error('Choose a pinned repository.')
    if (
      !Number.isInteger(position) ||
      position < 1 ||
      position > this.pinned.size
    )
      throw new Error('Choose a position in the pinned list.')
    const next = [...this.pinned]
    const index = next.indexOf(dir)
    if (index === position - 1) return null
    next.splice(index, 1)
    next.splice(position - 1, 0, dir)
    return new Set(next)
  }
  async remember(recent) {
    try {
      await writeJSON(this.storage, recent)
    } catch {
      throw new Error(
        'The recent list could not be saved. Check disk space and access to the app data folder, then try again.',
      )
    }
    this.recent = recent
    for (const dir of this.pinned)
      if (!recent.includes(dir)) this.pinned.delete(dir)
    for (const dir of this.labels.keys())
      if (!recent.includes(dir)) this.labels.delete(dir)
    this.recentWarning = ''
  }
  async forget(dir) {
    if (!this.recent.includes(dir))
      throw new Error('Choose a recent repository.')
    await this.remember(this.recent.filter((entry) => entry !== dir))
  }
  projectKey() {
    if (!this.repo) return null
    return createHash('sha256')
      .update(this.folderId + '\0' + this.binding)
      .digest('hex')
  }
  session() {
    if (!this.repo || this.recent[0] !== this.repo.dir) return null
    return {
      dir: this.repo.dir,
      binding: this.binding,
      folderId: this.folderId,
    }
  }
  async restore(saved) {
    if (
      !saved ||
      typeof saved.dir !== 'string' ||
      saved.dir !== this.recent[0] ||
      typeof saved.binding !== 'string' ||
      !saved.binding ||
      saved.binding.length > 512 ||
      saved.binding.includes('\0') ||
      (await folderId(saved.dir)) !== saved.folderId
    )
      throw new Error(
        'The last workspace changed. Choose the trusted folder again with Open repository.',
      )
    return this.open(saved.dir, { recent: true, saved })
  }
  async open(dir, { recent = false, saved } = {}) {
    const [binding, ...fields] = await this.engine(
      dir,
      'inspect',
      ...(saved ? [saved.binding] : []),
    )
    const repo = repositoryFrom(fields)
    if (recent && repo.dir !== dir)
      throw new Error(
        'This recent repository moved. Choose its new location with Open repository.',
      )
    const receipt = recoveryPath(this.storage, repo.dir)
    const pending = await readRecovery(receipt)
    const id = await folderId(repo.dir)
    if (saved && (id !== saved.folderId || binding !== saved.binding))
      throw new Error(
        'The last repository changed. Open it again from the folder picker.',
      )
    if (this.recent[0] !== repo.dir) {
      try {
        const entries = [
          repo.dir,
          ...this.recent.filter((entry) => entry !== repo.dir),
        ]
        if (entries.length > recentLimit)
          entries.splice(
            entries.findLastIndex((dir) => !this.pinned.has(dir)),
            1,
          )
        await this.remember(entries)
      } catch (error) {
        this.recentWarning = error.message
      }
    }
    this.repo = repo
    this.binding = binding
    this.folderId = id
    this.receipt = receipt
    this.pending = pending
    this.cleanupPending = false
    this.review = null
    this.reversal = null
    return this.state()
  }
  async checkedDirectory(expireReview = false) {
    const dir = this.directory()
    if ((await folderId(dir)) !== this.folderId) {
      if (expireReview) this.review = null
      throw new Error('The repository folder changed. Open it again.')
    }
    return dir
  }
  async request(action, ...args) {
    const dir = await this.checkedDirectory(true)
    return this.engine(dir, action, this.binding, ...args)
  }
  async inspect() {
    const [binding, ...fields] = await this.request('inspect')
    const repo = repositoryFrom(fields)
    if (binding !== this.binding || repo.dir !== this.directory())
      throw new Error('The repository changed. Open it again.')
    return repo
  }
  async checkRepository() {
    const fields = await this.request('check-repository')
    const [branch, tip] = fields
    if (
      fields.length !== 2 ||
      !branch.startsWith('refs/heads/') ||
      branch === 'refs/heads/'
    )
      throw new Error('The repository check returned an incomplete result.')
    history.id(tip)
    // Observing a moved tip can expire a review, never establish one.
    const plan = this.review?.summary
    const expired = !!plan && (plan.branch !== branch || plan.tip !== tip)
    if (expired) this.review = null
    this.repo.branch = branch.slice('refs/heads/'.length)
    return { branch, tip, expired }
  }
  async createBranch(tip, name, backup) {
    history.id(tip)
    try {
      const result =
        backup === undefined
          ? await this.request('branch', tip, name)
          : await this.request('recover', backup, tip, name)
      if (!isDeepStrictEqual(result, [name]))
        throw new Error('Git did not confirm branch creation.')
      return 'created'
    } catch (error) {
      // Never repeat a write just because its reply was interrupted.
      const result = await this.request('branch-tip', name).catch(() => null)
      if (isDeepStrictEqual(result, [tip])) return 'present'
      if (result?.length === 1 && result[0])
        throw new Error(
          'A branch with this name points to a different commit. Inspect it in History or choose a new name.',
        )
      throw new Error(
        error.message + ' Check the local branches in History before retrying.',
      )
    }
  }
  async reloadProfile() {
    this.review = null
    this.repo = await this.inspect()
    return this.state()
  }
  state() {
    const pins = [...this.pinned]
    return {
      recentWarning: this.recentWarning,
      recent: this.recent.map((dir) => ({
        name: path.basename(dir) || dir,
        dir,
        ...(this.labels.has(dir) && { label: this.labels.get(dir) }),
        ...(this.pinned.has(dir) && { pinned: true }),
        ...(pins.length > 1 &&
          this.pinned.has(dir) && {
            pinPosition: pins.indexOf(dir) + 1,
          }),
      })),
      repo: this.repo,
      pending: this.cleanupPending
        ? { ...this.pending, confirmed: true }
        : this.pending,
      reversal: this.pending ? null : this.reversal,
    }
  }
  directory() {
    if (!this.repo) throw new Error('Open a repository first.')
    return this.repo.dir
  }
  async save(data, program) {
    this.review = null
    const current = await this.inspect()
    if (
      !isDeepStrictEqual(current.profile, this.repo.profile) ||
      current.profileError !== this.repo.profileError
    ) {
      this.repo = current
      throw new Error(
        'The saved profile changed outside Git Autopen. Review the saved profile and your edits before continuing.',
      )
    }
    let failure
    try {
      const result = await this.request(
        'configure',
        data.name,
        data.email,
        data.fingerprint,
        data.match,
        data.mode,
        ['pick', 'ssh-pick'].includes(data.mode) ? program || '' : '',
      )
      if (!isDeepStrictEqual(result, ['saved']))
        throw new Error('The signing engine did not confirm the save.')
    } catch (error) {
      failure = error
    }
    // Git may have written the profile even if the engine lost its reply.
    // Never retry a write or infer a selected executable from display text.
    try {
      this.repo = await this.inspect()
    } catch (error) {
      throw new Error(
        'The profile may have been saved. Check the folder and reload the saved profile before retrying. ' +
          error.message,
      )
    }
    const saved = this.repo.profile
    if (
      failure &&
      isDeepStrictEqual(saved, current.profile) &&
      this.repo.profileError === current.profileError
    )
      throw failure
    const keep = ['keep', 'ssh-keep'].includes(data.mode)
    const fingerprint = data.mode.startsWith('ssh-')
      ? data.fingerprint
      : data.fingerprint
          .replace(/[\t\n\f\r ]/g, '')
          .replace(/^0x/i, '')
          .toUpperCase()
    if (
      !saved ||
      saved.name !== data.name ||
      saved.email !== data.email ||
      saved.match !== data.match ||
      saved.fingerprint !== fingerprint ||
      (keep &&
        (saved.encodedProgram !== current.profile?.encodedProgram ||
          saved.program !== current.profile?.program)) ||
      (failure && !keep)
    )
      throw new Error(
        'Could not confirm the saved profile. Review the current identity and signing source before retrying.',
      )
    return {
      ...this.state(),
      saveNotice: failure
        ? 'The reply was interrupted. The saved profile was verified in Git.'
        : '',
    }
  }
  async preview() {
    this.review = null
    const fields = await this.request('preview')
    const summary = summaryFrom(fields)
    const repo = await this.inspect()
    // The engine token binds apply to the original selection. Also ensure the
    // labels shown alongside these counts still describe that selection.
    if (
      'refs/heads/' + repo.branch !== summary.branch ||
      !repo.profile ||
      repo.profile.fingerprint !== summary.fingerprint ||
      repo.profile.name !== summary.name ||
      repo.profile.email !== summary.email ||
      repo.profile.match !== summary.match
    ) {
      throw new Error('The branch or signing profile changed. Preview again.')
    }
    this.repo = repo
    this.review = { summary, token: signingToken(fields) }
    return { summary, ...this.state() }
  }
  // Called only after the engine reply, reviewed request and on-disk
  // publication record agree. Failed cleanup cannot undo that Git write.
  async finishPublication(redo = false) {
    this.reversal = { ...this.pending, redo }
    try {
      await unlink(this.receipt)
      this.pending = null
    } catch {
      this.cleanupPending = true
    }
  }
  endEditReview() {
    if (this.review?.input) this.review = null
  }
  async confirmReview(review, confirm) {
    // The editor or workspace can invalidate a review while a prompt is open.
    const requireCurrent = () => {
      if (this.review !== review)
        throw new Error(
          review.input
            ? 'Run a fresh edit preview before rewriting history.'
            : 'Run a fresh preview before signing.',
        )
    }
    requireCurrent()
    if (!(await confirm(review.summary))) return false
    requireCurrent()
    this.review = null
    return true
  }
  async apply(confirm) {
    const review = this.review
    if (!review || review.input || !review.summary.toSign)
      throw new Error('Run a fresh preview before signing.')
    if (this.pending || (this.pending = await readRecovery(this.receipt)))
      throw new Error('Inspect the previous outcome before signing again.')
    if (!(await this.confirmReview(review, confirm))) return null
    let fields
    try {
      fields = await this.request('apply', review.token, this.receipt)
    } finally {
      this.pending = await readRecovery(this.receipt)
    }
    const summary = summaryFrom(fields, true)
    const { branch, tip, newTip, backup } = summary
    if (
      !backup ||
      !newTip ||
      signingToken(fields) !== review.token ||
      !isDeepStrictEqual(this.pending, { branch, tip, newTip, backup })
    )
      throw new Error(
        'The engine did not confirm publication. Inspect the branch and backups before retrying.',
      )
    await this.finishPublication()
    return { ...summary, changes: review.summary.changes }
  }
  async previewEdits(change) {
    this.review = null
    const input = history.editInput(change)
    const fields = await this.request('edit-preview', input)
    const summary = history.summary(fields)
    const repo = await this.inspect()
    if (
      summary.branch !== change.branch ||
      summary.tip !== change.tip ||
      'refs/heads/' + repo.branch !== summary.branch ||
      summary.operation !== change.operation ||
      summary.selected !== change.edits.length ||
      (summary.signatures + summary.removals &&
        summary.fingerprint !== repo.profile?.fingerprint)
    )
      throw new Error(
        'The branch, profile or proposed changes changed. Refresh history and preview again.',
      )
    this.repo = repo
    this.review = { summary, input, header: fields.slice(0, 14) }
    return { summary, ...this.state() }
  }
  async applyEdits(confirm) {
    const review = this.review
    if (!review?.input || !review.summary.affected)
      throw new Error('Run a fresh edit preview before rewriting history.')
    if (this.pending || (this.pending = await readRecovery(this.receipt)))
      throw new Error('Inspect the previous outcome before editing again.')
    if (!(await this.confirmReview(review, confirm))) return null
    let fields
    try {
      fields = await this.request(
        'edit-apply',
        review.summary.token,
        this.receipt,
        review.input,
      )
    } finally {
      this.pending = await readRecovery(this.receipt)
    }
    const [newTip, backup] = fields.slice(14)
    const { branch, tip } = review.summary
    if (
      fields.length !== 16 ||
      !isDeepStrictEqual(fields.slice(0, 14), review.header) ||
      !isDeepStrictEqual(this.pending, { branch, tip, newTip, backup })
    )
      throw new Error(
        'The engine did not confirm the edit. Inspect the branch and backups before retrying.',
      )
    await this.finishPublication()
    return { branch, tip, newTip, backup, affected: review.summary.affected }
  }
  // Only the last completely confirmed operation in this open folder is
  // reversible. No ref name, target or direction comes from the renderer.
  async reverse(confirm) {
    const prior = this.reversal
    if (!prior)
      throw new Error('There is no confirmed rewrite to undo in this session.')
    if (this.pending || (this.pending = await readRecovery(this.receipt)))
      throw new Error('Inspect the previous outcome before restoring history.')
    const { branch, newTip: tip, tip: newTip, backup: source, redo } = prior
    const request = [branch, tip, source, newTip]
    const checked = await this.request('reverse-preview', ...request)
    if (!isDeepStrictEqual(checked, request))
      throw new Error(
        'The backup or branch changed. Inspect Backups before retrying.',
      )
    if (!(await confirm({ ...prior }))) return null
    if (this.reversal !== prior)
      throw new Error('The workspace changed during confirmation.')
    this.review = null
    let fields
    try {
      fields = await this.request('reverse-apply', ...request, this.receipt)
    } finally {
      this.pending = await readRecovery(this.receipt)
      if (this.pending) this.reversal = null
    }
    const backup = fields[4]
    if (
      fields.length !== 5 ||
      backup === source ||
      !isDeepStrictEqual(fields.slice(0, 4), request) ||
      !isDeepStrictEqual(this.pending, { branch, tip, newTip, backup })
    )
      throw new Error(
        'The engine did not confirm restoration. Inspect the branch and backups before retrying.',
      )
    await this.finishPublication(!redo)
    return this.state()
  }
  async acknowledge(confirm) {
    const pending = this.pending
    if (!pending) throw new Error('No pending rewrite outcome.')
    const tips = pending.incomplete
      ? []
      : await this.request('outcome', pending.branch, pending.backup)
    if (!(await confirm(pending, ...tips))) return null
    if (!isDeepStrictEqual(await readRecovery(this.receipt), pending))
      throw new Error('The recovery record changed. Reopen the repository.')
    try {
      await unlink(this.receipt)
    } catch {
      throw new Error(
        'Could not dismiss the recovery record. Check access to the app data folder and choose Inspect outcome again. Do not repeat the rewrite.',
      )
    }
    if (
      !this.cleanupPending ||
      tips[0] !== pending.newTip ||
      tips[1] !== pending.tip
    )
      this.reversal = null
    this.cleanupPending = false
    this.pending = null
    this.review = null
    return this.state()
  }
}

function repositoryFrom([
  root,
  branch,
  profileError,
  name,
  email,
  fingerprint,
  match,
  program,
  encodedProgram,
]) {
  if (!root || !path.isAbsolute(root) || profileError === undefined)
    throw new Error('Incomplete repository information.')
  const dir = path.normalize(root)
  return {
    dir,
    name: path.basename(dir) || dir,
    branch,
    profileError,
    profile: name
      ? { name, email, fingerprint, match, program, encodedProgram }
      : null,
  }
}

// The header includes a digest of all decisions. A preview also carries a
// bounded list for display, which must never become a command-line argument.
const signingFields = 12
function signingToken(fields) {
  return fields.slice(0, signingFields).join('\n')
}
function summaryFrom(fields, published = false) {
  if (
    fields.length < signingFields ||
    (published && fields.length !== signingFields + 2) ||
    !fields[0].startsWith('refs/heads/') ||
    !fields
      .slice(10, signingFields)
      .every((value) => /^[a-f0-9]{64}$/.test(value))
  )
    throw new Error('Incomplete signing summary.')
  const [branch, tip, profile] = fields
  history.id(tip)
  const [
    reachable,
    matching,
    verified,
    toSign,
    descendants,
    replacements,
    resignatures,
  ] = fields.slice(3, 10).map(history.count)
  const first = toSign - replacements - resignatures
  if (
    first < 0 ||
    resignatures > verified ||
    matching !== verified - resignatures + toSign ||
    matching + descendants > reachable ||
    (descendants && !toSign)
  )
    throw new Error('Inconsistent signing counts.')
  const tail = fields.slice(signingFields)
  const [newTip, backup] = published ? tail : []
  if (
    published &&
    (history.id(newTip).length !== tip.length ||
      !backup.startsWith('refs/git-autopen/backups/'))
  )
    throw new Error('Invalid signing publication.')
  const changes = published
    ? []
    : history.signingChanges(tail, tip, {
        sign: first,
        replace: replacements,
        resign: resignatures,
        recreate: descendants,
      })
  if (!published) {
    const digest = createHash('sha256')
    for (const row of tail) digest.update(row + '\n')
    if (
      digest.digest('hex') !== fields[11] ||
      (changes.length === toSign + descendants && fields[11] !== fields[10])
    )
      throw new Error(
        'The signing decisions do not match the reviewed plan. Preview again.',
      )
  }
  const [version, encodedName, encodedEmail, key, match] = profile.split(':')
  const fingerprint = version === 'v3' ? 'SHA256:' + key : key
  return {
    branch,
    tip,
    name: Buffer.from(encodedName, 'hex').toString(),
    email: Buffer.from(encodedEmail, 'hex').toString(),
    fingerprint,
    match,
    reachable,
    matching,
    verified,
    toSign,
    descendants,
    replacements,
    resignatures,
    changes,
    newTip,
    backup,
  }
}

module.exports = { Workspace, nativeEngine, engineEnvironment, folderPath }
