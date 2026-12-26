const path = require('node:path')
const { lstat, unlink } = require('node:fs/promises')
const { readJSON, writeJSON } = require('./storage.cjs')
const { graphQuery, id, requireText } = require('./history.cjs')

const draftFormat = 'git-autopen-draft-v1'
const draftLimit = 16 * 1024 * 1024
const invalid =
  'This draft is incomplete or unsupported. Choose a Git Autopen draft export.'
const modes = ['keep', 'reword', 'prefix', 'append', 'replace']
const message = (value) => requireText(value, 1024 * 1024)
function choice(value, choices) {
  if (!choices.includes(value)) throw new Error(invalid)
  return value
}
function list(value, limit) {
  if (!Array.isArray(value) || value.length > limit) throw new Error(invalid)
  return value
}

// Accept incomplete form values, but never revive a signing source, graph
// record, verified result, reviewed request or authority to update a ref.
function fields(input) {
  const result = {
    mode: choice(input.mode, modes),
    sign: choice(input.sign, ['keep', 'sign', 'renew', 'remove']),
    dateMode: choice(input.dateMode, [
      'keep',
      'shift',
      'author',
      'committer',
      'both',
    ]),
    shiftField: choice(input.shiftField, ['author', 'committer', 'both']),
    changeAuthor: choice(input.changeAuthor, [true, false]),
    changeCommitter: choice(input.changeCommitter, [true, false]),
    message: message(input.message),
  }
  for (const key of [
    'find',
    'trailer',
    'author',
    'email',
    'committer',
    'committerEmail',
    'authorTime',
    'authorZone',
    'commitTime',
    'commitZone',
    'shift',
  ])
    result[key] = requireText(input[key])
  if (input.original !== undefined) result.original = message(input.original)
  if (input.textByMode !== undefined) {
    if (
      !input.textByMode ||
      typeof input.textByMode !== 'object' ||
      Array.isArray(input.textByMode)
    )
      throw new Error(invalid)
    result.textByMode = Object.fromEntries(
      Object.entries(input.textByMode).map(([mode, text]) => [
        choice(mode, modes),
        message(text),
      ]),
    )
  }
  return result
}

function edit(input) {
  const ids = list(input.ids, 10000).map(id)
  const selected = new Set(ids)
  const order = list(input.order, ids.length).map(id)
  const overrides = list(input.overrides, ids.length).map(([oid, values]) => {
    if (!selected.has(oid)) throw new Error(invalid)
    return [oid, fields(values)]
  })
  const { branch, count, request, scope, operation } = input
  const individual = new Map(overrides)
  const paths = list(input.paths, 4096).map((value) => requireText(value))
  if (
    !ids.length ||
    selected.size !== ids.length ||
    new Set(order).size !== ids.length ||
    order.some((oid) => !selected.has(oid)) ||
    individual.size !== overrides.length ||
    (scope !== 'all' && !individual.has(scope)) ||
    new Set(paths).size !== paths.length ||
    !requireText(branch).startsWith('refs/heads/') ||
    !Number.isSafeInteger(count) ||
    count < ids.length ||
    count > 100000 ||
    (ids.length === 1
      ? overrides.length || !['edit', 'split', 'drop'].includes(operation)
      : paths.length || operation === 'split' || input.common.mode === 'reword')
  )
    throw new Error(invalid)
  return {
    branch,
    tip: id(input.tip),
    ids,
    count,
    order,
    scope,
    overrides,
    request: graphQuery(request),
    operation: choice(operation, [
      'edit',
      'squash',
      'fixup',
      'reorder',
      'split',
      'drop',
    ]),
    common: fields(input.common),
    groupMessage: message(input.groupMessage),
    paths,
  }
}

function decodeDraft(input) {
  try {
    const { profile, history } = input
    if (!profile && !history) throw new Error(invalid)
    return {
      profile: profile
        ? {
            name: requireText(profile.name),
            email: requireText(profile.email),
            fingerprint: requireText(profile.fingerprint, 256),
            match: choice(profile.match, ['author', 'committer', 'either']),
            ssh: choice(profile.ssh, [true, false]),
          }
        : null,
      history: history ? edit(history) : null,
    }
  } catch {
    throw new Error(invalid)
  }
}

class Drafts {
  constructor(directory) {
    this.directory = directory
    this.writing = Promise.resolve()
    this.offer = null
    this.key = null
  }
  async open(key) {
    await this.writing
    if (key === null) {
      this.key = this.file = this.saved = this.offer = null
      return
    }
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error(invalid)
    this.key = key
    this.file = path.join(this.directory, 'draft-' + key + '.json')
    this.offer = null
    this.saved = null
    try {
      await this.#readCopy(key)
    } catch (error) {
      if (error.code !== 'ENOENT') this.offer = { unreadable: true }
    }
  }
  async #readCopy(key) {
    const data = await readJSON(this.file, draftLimit)
    if (this.key !== key || data.format !== draftFormat || data.project !== key)
      throw new Error(invalid)
    this.saved = decodeDraft(data)
    this.offer = {
      profile: !!this.saved.profile,
      history: !!this.saved.history,
    }
  }
  #requireUnreadable(key) {
    if (!key || this.key !== key)
      throw new Error('The workspace changed. Reopen the original folder.')
    if (!this.offer?.unreadable)
      throw new Error('There is no unreadable draft for this workspace.')
  }
  async unreadableFile(key) {
    this.#requireUnreadable(key)
    const file = this.file
    const info = await lstat(file).catch(() => null)
    if (!info?.isFile())
      throw new Error(
        'The draft file could not be located. Check file access and try again.',
      )
    return file
  }
  async recheck(key) {
    this.#requireUnreadable(key)
    // Keep the offer in place until a complete, matching copy can be decoded.
    try {
      await this.#readCopy(key)
    } catch {
      throw new Error(
        'The recovery copy is still unreadable. Check file access or use the app version that saved it.',
      )
    }
    return this.offer
  }
  read() {
    if (!this.saved) throw new Error(invalid)
    return this.saved
  }
  accept() {
    this.read()
    this.offer = null
  }
  async save(key, data) {
    if (!this.key || key !== this.key)
      throw new Error('The workspace changed. Reopen the original folder.')
    if (this.offer)
      throw new Error('Recover or discard the earlier draft before editing.')
    const draft = data === null ? null : decodeDraft(data)
    const file = this.file
    const writing = this.writing.then(async () => {
      if (draft)
        await writeJSON(
          file,
          { format: draftFormat, project: key, ...draft },
          draftLimit,
        )
      else if (this.saved) await unlink(file).catch(ignoreMissing)
      this.saved = draft
    })
    this.writing = writing.catch(() => {})
    await writing.catch(() => {
      throw new Error(
        'The recovery copy could not be saved. Check disk space and folder access, or reduce the draft below 16 MiB, then retry.',
      )
    })
  }
  async discard() {
    await this.writing
    if (this.file && (this.saved || this.offer)) {
      await unlink(this.file).catch(ignoreMissing)
      this.saved = null
      this.offer = null
    }
  }
}

function ignoreMissing(error) {
  if (error.code !== 'ENOENT')
    throw new Error(
      'Could not remove the local draft. Check access to the app data folder and try again.',
    )
}

module.exports = { Drafts, decodeDraft, draftFormat, draftLimit }
