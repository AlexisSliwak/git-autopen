const { execFile } = require('node:child_process')
const { promisify, isDeepStrictEqual } = require('node:util')
const { createHash } = require('node:crypto')
const {
  access,
  readFile,
  writeFile,
  rename,
  mkdir,
  unlink,
  stat,
} = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const exec = promisify(execFile)

async function engineEnvironment() {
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

function nativeEngine(executable) {
  return async (cwd, action, ...args) => {
    const env = await engineEnvironment()
    let stdout
    try {
      const result = await exec(executable, [action, ...args], {
        cwd,
        env,
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
      })
      stdout = result.stdout
    } catch (error) {
      if (error.code === 2 && error.stderr?.trim())
        throw new Error(error.stderr.trim())
      if (action === 'apply')
        throw new Error(
          'The signing engine stopped before confirming the result. Inspect the current branch and Backups before retrying.',
        )
      throw new Error(
        error.code === 'ENOENT'
          ? 'The repository folder or bundled signing engine is unavailable.'
          : 'The signing engine could not complete this operation. ' +
              (error.stderr?.trim() || error.code || ''),
      )
    }
    if (!stdout) return []
    if (!stdout.endsWith('\0'))
      throw new Error('The signing engine returned an incomplete response.')
    return stdout.slice(0, -1).split('\0')
  }
}

function recoveryPath(storage, dir) {
  const key = process.platform === 'win32' ? dir.toLowerCase() : dir
  const id = createHash('sha256').update(key).digest('hex')
  return path.join(path.dirname(storage), 'pending-' + id)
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

class Workspace {
  constructor(engine, storage) {
    this.engine = engine
    this.storage = storage
    this.recent = []
    this.repo = null
    this.review = null
    this.pending = null
  }
  async load() {
    try {
      const data = JSON.parse(await readFile(this.storage, 'utf8'))
      if (Array.isArray(data))
        this.recent = [
          ...new Set(
            data.filter(
              (dir) => typeof dir === 'string' && path.isAbsolute(dir),
            ),
          ),
        ].slice(0, 8)
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError))
        throw error
    }
  }
  async remember(recent) {
    await mkdir(path.dirname(this.storage), { recursive: true })
    await writeFile(this.storage + '.tmp', JSON.stringify(recent), {
      mode: 0o600,
    })
    await rename(this.storage + '.tmp', this.storage)
    this.recent = recent
  }
  async open(dir, { recent = false } = {}) {
    const [binding, ...fields] = await this.engine(dir, 'inspect')
    const repo = repositoryFrom(fields)
    if (recent && repo.dir !== dir)
      throw new Error(
        'This recent repository moved. Choose its new location with Open repository.',
      )
    const receipt = recoveryPath(this.storage, repo.dir)
    const pending = await readRecovery(receipt)
    const id = await folderId(repo.dir)
    await this.remember(
      [repo.dir, ...this.recent.filter((entry) => entry !== repo.dir)].slice(
        0,
        8,
      ),
    )
    this.repo = repo
    this.binding = binding
    this.folderId = id
    this.receipt = receipt
    this.pending = pending
    this.review = null
    return this.state()
  }
  async request(action, ...args) {
    const dir = this.directory()
    if ((await folderId(dir)) !== this.folderId) {
      this.review = null
      throw new Error('The repository folder changed. Open it again.')
    }
    return this.engine(dir, action, this.binding, ...args)
  }
  async inspect() {
    const [binding, ...fields] = await this.request('inspect')
    const repo = repositoryFrom(fields)
    if (binding !== this.binding || repo.dir !== this.directory())
      throw new Error('The repository changed. Open it again.')
    return repo
  }
  state() {
    return {
      recent: this.recent.map((dir) => ({
        name: path.basename(dir) || dir,
        dir,
      })),
      repo: this.repo,
      pending: this.pending,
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
    )
      throw new Error(
        'The saved profile changed outside Git Autopen. Reopen the repository before editing it.',
      )
    await this.request(
      'configure',
      data.name,
      data.email,
      data.fingerprint,
      data.match,
      data.mode,
      data.mode === 'pick' ? program || '' : '',
    )
    this.repo = await this.inspect()
    return this.state()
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
    this.review = { summary, token: fields.join('\n') }
    return { summary, ...this.state() }
  }
  async apply(confirm) {
    const review = this.review
    if (!review || !review.summary.toSign)
      throw new Error('Run a fresh preview before signing.')
    if (this.pending)
      throw new Error(
        'Inspect the previous signing outcome before signing again.',
      )
    if (!(await confirm(review.summary))) return null
    this.review = null
    let fields
    try {
      fields = await this.request('apply', review.token, this.receipt)
    } finally {
      this.pending = await readRecovery(this.receipt)
    }
    const summary = summaryFrom(fields)
    const { branch, tip, newTip, backup } = summary
    if (
      !backup ||
      !newTip ||
      fields.slice(0, 10).join('\n') !== review.token ||
      !isDeepStrictEqual(this.pending, { branch, tip, newTip, backup })
    )
      throw new Error(
        'The engine did not confirm publication. Inspect the branch and backups before retrying.',
      )
    await unlink(this.receipt)
    this.pending = null
    return summary
  }
  async acknowledge(confirm) {
    const pending = this.pending
    if (!pending) throw new Error('No pending signing outcome.')
    const tips = pending.incomplete
      ? []
      : await this.request('outcome', pending.branch, pending.backup)
    if (!(await confirm(pending, ...tips))) return null
    if (!isDeepStrictEqual(await readRecovery(this.receipt), pending))
      throw new Error('The recovery record changed. Reopen the repository.')
    await unlink(this.receipt)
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
]) {
  if (!root || !path.isAbsolute(root) || profileError === undefined)
    throw new Error('Incomplete repository information.')
  const dir = path.normalize(root)
  return {
    dir,
    name: path.basename(dir) || dir,
    branch,
    profileError,
    profile: name ? { name, email, fingerprint, match, program } : null,
  }
}

function summaryFrom(fields) {
  if (![10, 12].includes(fields.length))
    throw new Error('Incomplete signing summary.')
  const [
    branch,
    tip,
    profile,
    reachable,
    matching,
    verified,
    toSign,
    descendants,
    replacements,
    resignatures,
    newTip,
    backup,
  ] = fields
  const [, encodedName, encodedEmail, fingerprint, match] = profile.split(':')
  return {
    branch,
    tip,
    name: Buffer.from(encodedName, 'hex').toString(),
    email: Buffer.from(encodedEmail, 'hex').toString(),
    fingerprint,
    match,
    reachable: Number(reachable),
    matching: Number(matching),
    verified: Number(verified),
    toSign: Number(toSign),
    descendants: Number(descendants),
    replacements: Number(replacements),
    resignatures: Number(resignatures),
    newTip,
    backup,
  }
}

module.exports = { Workspace, nativeEngine, engineEnvironment }
