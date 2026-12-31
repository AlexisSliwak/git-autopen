// Only the main process can stage an installation. The renderer never gets
// to choose a path, installer command, digest or recovery version.
const { execFile, spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { constants } = require('node:fs')
const {
  access,
  chmod,
  copyFile,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rmdir,
  unlink,
  writeFile,
} = require('node:fs/promises')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { promisify } = require('node:util')
const { readJSON } = require('./storage.cjs')
const {
  ReleaseError,
  findRelease,
  installedRelease,
  downloadRelease,
  linuxPackageType,
  versionNumbers,
} = require('./releases.cjs')

const guid = '8097e62e-3b80-5581-8f9d-2edecca9b002'
const macId = 'com.gitautopen.desktop'
const macBinary = 'Git Autopen.app/Contents/MacOS/Git Autopen'
const helper = 'autopen-update' + (process.platform === 'win32' ? '.exe' : '')
const marker = 'update-pending.json'
const kinds = ['exe', 'pkg', 'deb', 'rpm']
const changed =
  'The selected release changed or is no longer compatible. Check for updates again.'
const unavailable =
  'Could not verify a recovery copy of the running build. Keep this version, check your connection and free space, then try again.'
const interrupted =
  'The previous update was interrupted. Check the running version in Settings → Updates before trying again.'
const run = promisify(execFile)
async function query(program, args, signal, maxBuffer = 16384) {
  const { stdout } = await run(program, args, {
    signal,
    windowsHide: true,
    timeout: 10000,
    maxBuffer,
  })
  return stdout.trim()
}

// A reverse lookup with pkgutil --file-info can omit the owning receipt.
// Check our package directly. Its file list is relative to its install root.
function macReceiptOwnsApp(info, files) {
  const lines = info.split('\n')
  return (
    lines.includes('package-id: ' + macId) &&
    lines.includes('volume: /') &&
    (lines.includes('location: Applications') ||
      lines.includes('location: /Applications')) &&
    files
      .split('\n')
      .some((file) => file === macBinary || file === './' + macBinary)
  )
}

async function registered(executable, kind, signal) {
  const directory = path.dirname(executable)
  if (process.platform === 'win32') {
    const reg = path.join(process.env.SystemRoot, 'System32', 'reg.exe')
    // Let reg compare the Unicode path instead of decoding OEM console text.
    // /v would override the data filter, even for a mismatched path.
    const match = await query(
      reg,
      [
        'query',
        'HKCU\\Software\\' + guid,
        '/reg:64',
        '/f',
        directory,
        '/d',
        '/e',
      ],
      signal,
    )
    return (
      kind === 'exe' &&
      path.basename(executable) === 'Git Autopen.exe' &&
      /^[ \t]*InstallLocation[ \t]+REG_SZ[ \t]+/im.test(match)
    )
  }
  if (process.platform === 'darwin') {
    if (kind !== 'pkg' || executable !== '/Applications/' + macBinary)
      return false
    const pkgutil = '/usr/sbin/pkgutil'
    const info = await query(pkgutil, ['--pkg-info', macId], signal)
    const files = await query(pkgutil, ['--files', macId], signal, 1024 * 1024)
    return macReceiptOwnsApp(info, files)
  }
  if (executable !== '/opt/git-autopen-desktop/git-autopen-desktop')
    return false
  if (kind === 'deb')
    return (
      (
        await query('/usr/bin/dpkg-query', ['-S', executable], signal)
      ).startsWith('git-autopen-desktop: ') &&
      (await query(
        '/usr/bin/dpkg-query',
        ['-W', '-f=${db:Status-Status}', 'git-autopen-desktop'],
        signal,
      )) === 'installed'
    )
  if (kind === 'rpm')
    return (
      (await query(
        '/usr/bin/rpm',
        ['-qf', '--qf', '%{NAME}', executable],
        signal,
      )) === 'git-autopen-desktop'
    )
  return false
}

async function checkInstallation(
  { packaged, executable, resources },
  kind,
  version,
  signal,
) {
  if (!packaged)
    throw new ReleaseError(
      'Updates can only replace an installed copy of Git Autopen. This development build will stay open.',
    )
  try {
    const directory = path.dirname(executable)
    const expected =
      process.platform === 'darwin'
        ? path.join(directory, '..', 'Resources')
        : path.join(directory, 'resources')
    if (
      !kinds.includes(kind) ||
      resources !== expected ||
      path.relative(await realpath(executable), executable) ||
      path.relative(await realpath(resources), resources) ||
      (process.platform === 'linux' && linuxPackageType(resources) !== kind) ||
      !(await registered(executable, kind, signal))
    )
      throw new Error()
    const stamp = path.join(resources, 'update-version')
    if ((await lstat(stamp)).size > 256) throw new Error()
    const content = await readFile(stamp, 'utf8')
    if (
      !content.startsWith(version + '\n') ||
      !/^[a-f0-9]{64}\n$/.test(content.slice(version.length + 1))
    )
      throw new Error()
    if (process.platform === 'linux')
      await access('/usr/bin/pkexec', constants.X_OK)
  } catch {
    throw new ReleaseError(
      'Could not verify this installation. Reopen Git Autopen from its original shortcut and check for updates again.' +
        (process.platform === 'linux'
          ? ' Linux also requires pkexec and a desktop authorization agent.'
          : ''),
    )
  }
}

function location(data, id) {
  return path.join(data, '.update-' + id)
}

async function removeRecord(data, id) {
  const file = path.join(data, marker)
  const record = await readJSON(file, 1024).catch(() => null)
  if (record?.id === id) await unlink(file)
}

// Remove only our own named files. Never recurse into a replaced directory.
async function clean(stage, kind) {
  if (!(await lstat(stage)).isDirectory()) return
  for (const name of [
    'previous.' + kind,
    'next.' + kind,
    'updated.ready',
    'restored.ready',
    'updated.accepted',
    'restored.accepted',
    helper,
  ]) {
    const file = path.join(stage, name)
    for (let i = 0; i < 10; i++) {
      try {
        await unlink(file)
        break
      } catch (error) {
        if (
          name !== helper ||
          !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)
        )
          break
        await delay(100)
      }
    }
  }
  await rmdir(stage)
}

function response(child, expected, signal) {
  return new Promise((resolve, reject) => {
    let reply = ''
    const finish = (ok) => {
      clearTimeout(timer)
      child.off('exit', fail)
      child.stdout.off('data', receive)
      signal.removeEventListener('abort', fail)
      if (ok) resolve()
      else
        reject(
          new ReleaseError(
            'Git Autopen could not verify the installation and start its update helper. Check for updates again.',
          ),
        )
    }
    const fail = () => finish(false)
    const receive = (chunk) => {
      reply += chunk
      if (!expected.startsWith(reply)) fail()
      else if (reply === expected) finish(true)
    }
    const timer = setTimeout(fail, 60000)
    child.once('exit', fail)
    child.stdout.on('data', receive)
    signal.addEventListener('abort', fail, { once: true })
    if (child.exitCode != null || child.signalCode != null || signal.aborted)
      fail()
  })
}

async function startHelper(file, args, signal) {
  const child = spawn(file, args, {
    cwd: path.dirname(file),
    windowsHide: true,
    detached: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const failed = new AbortController()
  const stop = () => failed.abort()
  const waiting = AbortSignal.any([signal, failed.signal])
  child.on('error', stop)
  child.stdin.on('error', stop)
  child.stdout.on('error', stop)
  child.stdout.setEncoding('utf8')
  try {
    await response(child, 'ready\n', waiting)
  } catch (error) {
    child.kill()
    throw error
  }
  return {
    pid: child.pid,
    kill: () => child.kill(),
    async authorize(id) {
      waiting.throwIfAborted()
      if (!child.stdin.writable) throw new Error()
      const receipt = response(child, 'accepted\n', waiting)
      child.stdin.end('apply ' + id + '\n')
      await receipt
      child.unref()
    },
  }
}

async function applyUpdate(
  { runtime, updater, file, asset, signal, checkpoint, progress, restart },
  { inspect = checkInstallation, launch = startHelper } = {},
) {
  const { data, executable, resources } = runtime
  const { device, fetch, channel, version } = updater
  const kind = path.extname(asset.name).slice(1)
  const id = randomBytes(16).toString('hex')
  const stage = location(data, id)
  const tool = path.join(stage, helper)
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(10 * 60 * 1000)])
  const current = () => {
    timeout.throwIfAborted()
    if (
      updater.asset !== asset ||
      updater.file !== file ||
      updater.channel !== channel ||
      updater.task ||
      !updater.offered(asset.version)
    )
      throw new ReleaseError(changed)
  }
  current()
  await inspect(runtime, kind, version, timeout)
  let worker,
    owned = false,
    authorized = false
  try {
    await mkdir(stage, { mode: 0o700 })
    owned = true
    let previous
    try {
      previous = await installedRelease(fetch, version, device, timeout)
      current()
      const recovery = await downloadRelease(
        fetch,
        previous,
        stage,
        timeout,
        progress,
      )
      await rename(recovery, path.join(stage, 'previous.' + kind))
      await rmdir(path.dirname(recovery))
    } catch {
      throw new ReleaseError(unavailable)
    }
    current()
    await copyFile(
      file,
      path.join(stage, 'next.' + kind),
      constants.COPYFILE_EXCL,
    )
    await copyFile(
      path.join(resources, 'engine', helper),
      tool,
      constants.COPYFILE_EXCL,
    )
    if (process.platform !== 'win32') await chmod(tool, 0o700)
    current()
    worker = await launch(
      tool,
      [
        String(process.pid),
        executable,
        kind,
        version,
        previous.sha256,
        asset.version,
        asset.sha256,
      ],
      timeout,
    )
    const latest = await findRelease(fetch, channel, device, timeout, version)
    if (
      !latest.compatible ||
      latest.version !== asset.version ||
      latest.name !== asset.name ||
      latest.sha256 !== asset.sha256 ||
      latest.size !== asset.size
    )
      throw new ReleaseError(changed)
    await inspect(runtime, kind, version, timeout)
    await checkpoint()
    current()
    const record = {
      id,
      pid: worker.pid,
      from: version,
      to: asset.version,
      kind,
    }
    await writeFile(path.join(data, marker), JSON.stringify(record), {
      flag: 'wx',
      mode: 0o600,
    })
    current()
    // The helper waits for the main process to exit. Until it acknowledges
    // the live request, cancellation can still leave the app open.
    await worker.authorize(id)
    authorized = true
    restart()
  } finally {
    if (!authorized) {
      worker?.kill()
      if (owned) {
        await removeRecord(data, id).catch(() => {})
        await clean(stage, kind).catch(() => {})
      }
    }
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// A pending record can keep a second launch out of an active replacement.
// It is never used to install, relaunch, or choose an executable.
async function startup(data, version, env = process.env) {
  const token = env.GIT_AUTOPEN_UPDATE,
    phase = env.GIT_AUTOPEN_PHASE
  delete env.GIT_AUTOPEN_UPDATE
  delete env.GIT_AUTOPEN_PHASE
  const file = path.join(data, marker)
  const stale = async () => {
    // Discard only the stale coordination file. Keep any recovery package.
    // A child we launched must stay hidden if it cannot prove its identity.
    if (token) return { quit: true }
    if ((await lstat(file).catch(() => null))?.isFile())
      await unlink(file).catch(() => {})
    return { warning: interrupted }
  }
  let record
  try {
    record = await readJSON(file, 1024)
  } catch (error) {
    if (error.code === 'ENOENT') return token ? { quit: true } : {}
    return stale()
  }
  const { id, pid, from, to, kind } = record ?? {}
  if (
    typeof id !== 'string' ||
    !/^[0-9a-f]{32}$/.test(id) ||
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    pid > 0x7fffffff ||
    !versionNumbers(from) ||
    !versionNumbers(to) ||
    from === to ||
    !kinds.includes(kind) ||
    !alive(pid)
  )
    return stale()
  const stage = location(data, id)
  const info = await lstat(stage).catch(() => null)
  if (
    !info?.isDirectory() ||
    !(await lstat(path.join(stage, helper)).catch(() => null))?.isFile()
  )
    return stale()
  // A PID can be recycled after a crash or reboot. Don't make an old
  // record suppress ordinary launches indefinitely, even if files remain.
  const stamp = await lstat(file).catch(() => null)
  if (
    !stamp ||
    (!token && Math.abs(Date.now() - stamp.mtimeMs) > 60 * 60 * 1000)
  )
    return stale()
  const restored = phase === 'restored'
  if (
    token !== id ||
    (!restored && phase !== 'updated') ||
    version !== (restored ? from : to)
  )
    return { quit: true }
  return {
    async accept() {
      await writeFile(path.join(stage, phase + '.ready'), version, {
        flag: 'wx',
        mode: 0o600,
      })
      for (let i = 0; i < 100; i++) {
        const ack = await lstat(path.join(stage, phase + '.accepted')).catch(
          () => null,
        )
        if (ack?.isFile() && ack.size === 0) {
          await removeRecord(data, id).catch(() => {})
          await clean(stage, kind).catch(() => {})
          return true
        }
        await delay(100)
      }
      return false
    },
    restored,
    version,
    kind,
  }
}
module.exports = {
  applyUpdate,
  startup,
  checkInstallation,
  guid,
  macReceiptOwnsApp,
}
