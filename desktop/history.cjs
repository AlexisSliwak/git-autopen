// The engine accepts object IDs and a fixed vocabulary. Executable paths
// displayed in the renderer do not authorize execution.
const { isAbsolute } = require('node:path')
const invalid = 'Invalid history selection. Refresh the graph and try again.'
function requireText(value, limit = 4096) {
  if (
    typeof value !== 'string' ||
    value.length > limit ||
    !value.isWellFormed() ||
    value.includes('\0')
  )
    throw new Error(invalid)
  return value
}
function choice(value, allowed) {
  if (!allowed.includes(value)) throw new Error(invalid)
  return value
}
function id(value) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(requireText(value, 64)))
    throw new Error(invalid)
  return value
}
function count(value) {
  if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new Error('The history engine returned an invalid count.')
  return Number(value)
}
function flag(value) {
  return choice(value, ['0', '1']) === '1'
}
function chunks(fields, width, parse) {
  if (fields.length % width)
    throw new Error('The history engine returned an incomplete record.')
  const result = []
  for (let i = 0; i < fields.length; i += width)
    result.push(parse(fields.slice(i, i + width)))
  return result
}
async function trackedFiles(workspace) {
  const [more, ...fields] = await workspace.request('tracked-files')
  if (more === 'bare' && !fields.length)
    return { bare: true, more: false, rows: [] }
  const clipped = flag(more)
  const invalidReport =
    'Git returned incomplete tracked changes. Refresh and try again.'
  if (
    fields.length > 3000 ||
    (clipped && fields.length !== 3000) ||
    fields.length % 3
  )
    throw new Error(invalidReport)
  const rows = chunks(fields, 3, ([scope, label, paths]) => {
    if (
      !['staged', 'unstaged', 'both', 'conflict'].includes(scope) ||
      !label ||
      !paths ||
      /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(
        requireText(label, 96) + requireText(paths, 8192),
      )
    )
      throw new Error(invalidReport)
    return { scope, label, paths }
  })
  return { more: clipped, rows }
}
function commit(fields) {
  if (fields.length !== 13) throw new Error('The commit detail is incomplete.')
  const [
    oid,
    parents,
    tree,
    author,
    email,
    date,
    committer,
    committerEmail,
    committed,
    signature,
    encoding,
    flags,
    message,
  ] = fields
  return {
    id: id(oid),
    parents: parents ? parents.split(' ').map(id) : [],
    tree: tree && id(tree),
    author,
    email,
    date,
    committer,
    committerEmail,
    committed,
    signature,
    encoding,
    flags: flags.split(' ').filter(Boolean),
    message,
  }
}
function graphQuery(options) {
  const { scope, order, filter, query } = options || {}
  return {
    scope: ['head', 'all'].includes(scope) ? scope : id(scope),
    order: choice(order, ['topo', 'date', 'first']),
    filter: choice(filter, [
      '',
      'grep',
      'author',
      'committer',
      'path',
      'follow',
      'code',
    ]),
    query: requireText(query),
  }
}
async function graphSnapshot(workspace, options, engine) {
  const { scope, order, filter, query } = graphQuery(options)
  const args = [scope, order, filter, query]
  const added = options.added ?? []
  if (!Array.isArray(added)) throw new Error(invalid)
  if (added.length) {
    const names = added.map(({ name, tip }) => {
      if (!/^refs\/heads\/.+/.test(requireText(name)) || /\p{Cc}/u.test(name))
        throw new Error(invalid)
      return name + '\t' + id(tip)
    })
    args.push(requireText(names.join('\n'), 4 * 1024 * 1024))
  }
  const binding = workspace.binding
  const dir = await workspace.checkedDirectory()
  const fields = await engine(dir, 'graph-snapshot', binding, ...args)
  const [branch, head, snapshot, before] = fields
  if (fields.length !== (added.length ? 4 : 3)) throw new Error(invalid)
  return {
    branch: requireText(branch),
    head: head === '' ? '' : id(head),
    snapshot: id(snapshot),
    original: before === undefined ? snapshot : before && id(before),
  }
}
async function graph(workspace, options) {
  const { scope, order, filter, query } = graphQuery(options)
  const { offset, snapshot } = options
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > 0x7fffffff ||
    (offset && !snapshot)
  )
    throw new Error(invalid)
  const args = [
    scope,
    order,
    filter,
    query,
    String(offset),
    snapshot === '' ? '' : id(snapshot),
  ]
  const fields = await workspace.request('graph', ...args)
  const [head, branch, shallow, bare, version, more, refCount] = fields
  const start = 7 + 3 * count(refCount)
  if (fields.length < start) throw new Error('Missing branch information.')
  const refs = chunks(fields.slice(7, start), 3, ([name, oid, kind]) => ({
    name,
    id: id(oid),
    kind,
  }))
  const rows = chunks(fields.slice(start), 13, commit)
  return {
    head: head && id(head),
    branch,
    shallow: choice(shallow, ['true', 'false']) === 'true',
    bare: choice(bare, ['true', 'false']) === 'true',
    snapshot: id(version),
    more: flag(more),
    refs,
    rows,
  }
}
async function detail(workspace, oid) {
  return commit(await workspace.request('detail', id(oid)))
}
// Keep a comparison on the cancelable foreground reader. Single-commit
// navigation can still supersede its own detail reads independently.
async function compareDetails(workspace, left, right) {
  const fields = await workspace.request('compare-details', id(left), id(right))
  const pair = chunks(fields, 13, commit)
  if (pair.length !== 2 || pair[0].id !== left || pair[1].id !== right)
    throw new Error('Unexpected commits. Open the comparison again.')
  return pair
}
// Keep the command line bounded even for SHA-256 repositories on Windows.
// Check the fingerprint before displaying any badge from this batch.
async function verify(workspace, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 128)
    throw new Error(invalid)
  const expected = workspace.repo?.profile?.fingerprint
  if (!expected) throw new Error('Save a signing profile to verify signatures.')
  const fields = await workspace.request('verify', ...ids.map(id))
  if (fields.length !== ids.length * 2)
    throw new Error('Signature verification returned an incomplete result.')
  return chunks(fields, 2, ([status, fingerprint]) => {
    if (fingerprint !== expected)
      throw new Error(
        'The saved key changed. Reopen the repository before verifying signatures.',
      )
    return choice(status, ['verified', 'unverified']) === 'verified'
  })
}
async function resolve(workspace, prefix) {
  if (!/^[0-9a-f]{7,64}$/i.test(requireText(prefix, 64)))
    throw new Error(invalid)
  const [oid] = await workspace.request('resolve', prefix)
  if (!id(oid).startsWith(prefix.toLowerCase())) throw new Error(invalid)
  return oid
}
async function reflog(workspace, kind = 'reflog') {
  return chunks(
    await workspace.request(choice(kind, ['reflog', 'stashes'])),
    3,
    ([oid, date, label]) => ({ id: id(oid), date, label }),
  )
}
async function relation(workspace, left, right) {
  const [behind, ahead, ...bases] = await workspace.request(
    'relation',
    id(left),
    id(right),
  )
  return { behind: count(behind), ahead: count(ahead), bases: bases.map(id) }
}
async function tree(workspace, oid) {
  const [clipped, ...entries] = await workspace.request('tree', id(oid))
  return {
    clipped: flag(clipped),
    entries: chunks(entries, 5, ([mode, kind, object, name, lossy]) => ({
      mode,
      kind: choice(kind, ['blob', 'tree', 'commit']),
      id: id(object),
      name,
      lossy: flag(lossy),
    })),
  }
}
async function blob(workspace, oid) {
  const [size, clipped, binary, text] = await workspace.request('blob', id(oid))
  return {
    size: count(size),
    clipped: flag(clipped),
    binary: flag(binary),
    text: requireText(text, 256 * 1024),
  }
}
async function blame(workspace, { commit, file, path, start }) {
  if (!Number.isSafeInteger(start) || start < 1 || start > 262144)
    throw new Error(invalid)
  const rows = await workspace.request(
    'blame',
    id(commit),
    id(file),
    requireText(path),
    String(start),
  )
  if (rows.length > 1600) throw new Error(invalid)
  return chunks(rows, 4, ([oid, line, author, subject]) => ({
    id: id(oid),
    line: count(line),
    author,
    subject,
  }))
}
async function diff(workspace, options) {
  const { base, target, ignore, context } = options || {}
  if (typeof ignore !== 'boolean') throw new Error(invalid)
  const [clipped, patch, ...fields] = await workspace.request(
    'diff',
    base === '' ? '' : id(base),
    id(target),
    ignore ? 'ignore' : 'exact',
    String(choice(context, [0, 3, 10, 30])),
  )
  if (typeof patch !== 'string') throw new Error('No diff was returned.')
  const files = chunks(fields, 4, ([plus, minus, from, path]) => ({
    added: plus === '-' ? null : count(plus),
    deleted: minus === '-' ? null : count(minus),
    from,
    path,
  }))
  return { clipped: flag(clipped), patch, files }
}

function hex(value = '', limit = 1024 * 1024) {
  return Buffer.from(requireText(value, limit), 'utf8').toString('hex')
}
function stamp(value = '') {
  if (
    value !== '' &&
    !/^(?:\d+ [+-]\d{4}|~-?\d+)$/.test(requireText(value, 48))
  )
    throw new Error('Enter a valid date and time zone.')
  return value
}
function editInput(change) {
  const { branch, tip, operation, edits, message, paths = [] } = change || {}
  if (
    !requireText(branch).startsWith('refs/heads/') ||
    !Array.isArray(edits) ||
    !edits.length ||
    edits.length > 10000 ||
    !Array.isArray(paths) ||
    paths.length > 4096
  )
    throw new Error(invalid)
  choice(operation, ['edit', 'squash', 'fixup', 'drop', 'split', 'reorder'])
  const limit = 8 * 1024 * 1024
  let size = 0
  const parts = []
  const add = (line) => {
    size += line.length + 1
    if (size > limit)
      throw new Error(
        'The selected changes exceed 8 MiB. Review a smaller batch.',
      )
    parts.push(line)
  }
  add(
    [
      'v1',
      hex(branch),
      id(tip),
      operation,
      hex(message),
      paths.map((path) => hex(path, 4096)).join(','),
    ].join('\t'),
  )
  const seen = new Set()
  for (const item of edits) {
    if (!item || seen.has(id(item.id))) throw new Error(invalid)
    seen.add(item.id)
    add(
      [
        item.id,
        choice(item.sign ?? 'keep', ['keep', 'sign', 'renew', 'remove']),
        choice(item.mode ?? 'keep', [
          'keep',
          'reword',
          'prefix',
          'append',
          'replace',
        ]),
        hex(item.message),
        hex(item.find),
        hex(item.author, 4096),
        hex(item.email, 4096),
        stamp(item.date),
        hex(item.committer, 4096),
        hex(item.committerEmail, 4096),
        stamp(item.committed),
        hex(item.trailer, 4096),
      ].join('\t'),
    )
  }
  return parts.join('\n') + '\n'
}

function signingChanges(fields, tip, totals) {
  // Each action has its own limit in the engine so common actions cannot
  // crowd out the details for a rarer replacement or re-signature.
  const remaining = new Map(
    Object.entries(totals).map(([action, total]) => [
      action,
      Math.min(10_000, total),
    ]),
  )
  const seen = new Set()
  const changes = fields.map((field) => {
    const [action, oid] = field.split(' ')
    if (
      !remaining.get(action) ||
      field !== action + ' ' + oid ||
      id(oid).length !== tip.length ||
      seen.has(oid)
    )
      throw new Error('Invalid signing decision.')
    seen.add(oid)
    remaining.set(action, remaining.get(action) - 1)
    return { action, id: oid }
  })
  if ([...remaining.values()].some(Boolean))
    throw new Error('Incomplete signing decisions.')
  return changes
}

function summary(fields) {
  const [token, branch, tip, operation, fingerprint, ...metrics] = fields.slice(
    0,
    14,
  )
  if (metrics.length !== 9 || !branch.startsWith('refs/heads/'))
    throw new Error('Incomplete edit summary.')
  const [
    reachable,
    selected,
    affected,
    descendants,
    signatures,
    replacements,
    renewals,
    removals,
    written,
  ] = metrics.map(count)
  const impacts = chunks(
    fields.slice(14),
    10,
    ([
      oid,
      role,
      signature,
      subject,
      author,
      committer,
      oldMessage,
      newMessage,
      oldAuthor,
      oldCommitter,
    ]) => ({
      id: id(oid),
      role,
      signature,
      subject,
      author,
      committer,
      oldMessage,
      newMessage,
      oldAuthor,
      oldCommitter,
    }),
  )
  if (
    affected > reachable ||
    descendants > affected ||
    selected > reachable ||
    impacts.length > affected ||
    replacements + renewals > signatures ||
    signatures + removals > affected ||
    !selected
  )
    throw new Error('The history engine returned inconsistent counts.')
  return {
    token: id(token),
    branch,
    tip: id(tip),
    operation,
    fingerprint,
    reachable,
    selected,
    affected,
    descendants,
    signatures,
    replacements,
    renewals,
    removals,
    written,
    impacts,
  }
}

async function discover(workspace, mode, path) {
  const [
    name,
    email,
    format,
    program,
    gpgIssue,
    sshIssue,
    sshProgram,
    ...fields
  ] = await workspace.request(
    'discover-keys',
    choice(mode, ['auto', 'keep', 'pick', 'ssh-pick']),
    ['pick', 'ssh-pick'].includes(mode) ? requireText(path) : '',
  )
  if (
    sshProgram === undefined ||
    (sshProgram ? !isAbsolute(sshProgram) : !sshIssue)
  )
    throw new Error('Key discovery returned an incomplete response.')
  const keys = chunks(
    fields,
    6,
    ([source, fingerprint, label, algorithm, issue, preferred]) => ({
      source: choice(source, ['gpg', 'ssh-file', 'ssh-agent', 'ssh-pick']),
      fingerprint,
      label,
      algorithm,
      issue,
      preferred: flag(preferred),
    }),
  )
  return { name, email, format, program, gpgIssue, sshIssue, sshProgram, keys }
}
module.exports = {
  graph,
  graphSnapshot,
  trackedFiles,
  graphQuery,
  detail,
  compareDetails,
  verify,
  diff,
  resolve,
  reflog,
  relation,
  tree,
  blob,
  blame,
  id,
  count,
  signingChanges,
  requireText,
  editInput,
  summary,
  discover,
}
