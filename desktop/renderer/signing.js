'use strict'

// Ranking is deterministic. A suggestion populates a draft only. Saving and
// signing tests still require explicit actions and a fresh native key lookup.
const signingKeys = (() => {
  const isSSH = (key) => key.source.startsWith('ssh-')
  const hasEmail = (label, email) =>
    !!email?.includes('@') &&
    (label === email || label.endsWith('<' + email + '>'))
  const byEmail = (key, email) =>
    key.label.split('\n').some((label) => hasEmail(label, email))
  function keyLabel(key, email, query = '') {
    if (!key.label.includes('\n')) return key.label || key.algorithm
    const labels = key.label.split('\n')
    const words = query.trim().toLowerCase().split(/\s+/, 16).filter(Boolean)
    let best = labels.find((label) => hasEmail(label, email)) || labels[0]
    if (words.length) {
      const score = (label) => {
        const lower = label.toLowerCase()
        return words.filter((word) => lower.includes(word)).length
      }
      let high = score(best)
      for (const label of labels) {
        const hits = score(label)
        if (hits > high) {
          best = label
          high = hits
        }
      }
    }
    return best
  }
  function suggest(list, email, format) {
    if (format && !['ssh', 'openpgp'].includes(format)) return null
    const usable = list.filter((key) => !key.issue)
    const candidates = usable.filter((key) =>
      format === 'ssh' ? isSSH(key) : format === 'openpgp' ? !isSSH(key) : true,
    )
    const chosen = candidates.filter((key) => key.preferred)
    if (chosen.length === 1) return chosen[0]
    const matches = candidates.filter((key) => byEmail(key, email))
    if (matches.length === 1) return matches[0]
    if (candidates.length === 1) return candidates[0]
    return null
  }
  function identityIssue(name, email) {
    for (const [field, value] of [
      ['name', name],
      ['email', email],
    ]) {
      if (!value) return 'Enter the exact ' + field + ' from your commits.'
      if (/^\p{White_Space}|\p{White_Space}$/u.test(value))
        return 'Remove leading or trailing whitespace from the ' + field + '.'
      if (/[\p{Cc}<>]/u.test(value))
        return (
          'Remove control characters and angle brackets from the ' + field + '.'
        )
      if (value.length > 4096)
        return 'The ' + field + ' exceeds 4,096 characters.'
    }
    return email.includes('@')
      ? ''
      : 'Include @ in the historical email address.'
  }
  function usableIdentity(name, email) {
    return (
      !identityIssue(name, email) && !name.includes('�') && !email.includes('�')
    )
  }
  function parseIdentity(text) {
    // Accept one copied line, including its optional line ending. Never
    // silently merge lines, trim fields or take the first of several pairs.
    if (
      text.length > 2 * 4096 + 5 ||
      !text.isWellFormed() ||
      /[\p{Bidi_Control}\u2028\u2029]/u.test(text)
    )
      return null
    const pair = text.match(/^([^<>\r\n]+) <([^<>\r\n]+)>(?:\r?\n)?$/)
    return pair && usableIdentity(pair[1], pair[2])
      ? { name: pair[1], email: pair[2] }
      : null
  }
  function trimIdentity(name, email) {
    const strip = (value) =>
      value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '')
    const trimmed = { name: strip(name), email: strip(email) }
    if (trimmed.name === name && trimmed.email === email) return null
    return usableIdentity(trimmed.name, trimmed.email) ? trimmed : null
  }
  function uid(key, email) {
    if (key?.source && isSSH(key)) return null
    const labels = key?.label?.split('\n') || []
    const selected =
      labels.find((label) => email && label.endsWith('<' + email + '>')) ||
      labels[0]
    const match = selected?.match(/^(.+?)\s+<([^<>\s]+@[^<>\s]+)>$/)
    return match && usableIdentity(match[1], match[2])
      ? { name: match[1], email: match[2] }
      : null
  }
  function userIds(key) {
    if (!key || key.issue || isSSH(key)) return []
    return key.label
      .split('\n')
      .map((label) => uid({ label }))
      .filter(Boolean)
  }
  // Index both roles together. Changing the rule only rebuilds the picker,
  // and typing in either field never has to scan the loaded graph.
  const tallies = new WeakMap()
  const breakdowns = new WeakMap()
  const incomplete = (row) =>
    row.flags?.some((flag) =>
      ['lossy', 'malformed', 'truncated'].includes(flag),
    )
  function tally(rows) {
    const counts = new Map()
    let skipped = 0
    // Keep insertion order per role as the tie-breaker in the picker.
    const order = { author: [], committer: [], either: [] }
    function person(name, email) {
      if (!name || !email) return
      const id = name + '\0' + email
      let entry = counts.get(id)
      if (!entry && usableIdentity(name, email)) {
        entry = { name, email, author: 0, committer: 0, either: 0 }
        counts.set(id, entry)
      }
      return entry
    }
    function add(entry, rule) {
      if (!entry) return
      if (!entry[rule]) order[rule].push(entry)
      entry[rule]++
    }
    for (const row of rows) {
      if (incomplete(row)) {
        skipped++
        continue
      }
      const author = person(row.author, row.email)
      const committer =
        row.author === row.committer && row.email === row.committerEmail
          ? author
          : person(row.committer, row.committerEmail)
      add(author, 'author')
      add(committer, 'committer')
      add(author, 'either')
      if (committer !== author) add(committer, 'either')
    }
    return { length: rows.length, skipped, counts, order }
  }
  function identities(rows, match = 'either') {
    let cached = tallies.get(rows)
    if (!cached || cached.length !== rows.length) {
      cached = tally(rows)
      tallies.set(rows, cached)
    }
    if (cached.match === match) return cached.values
    const values = cached.order[match].map((entry) => ({
      name: entry.name,
      email: entry.email,
      count: entry[match],
    }))
    values.sort((a, b) => b.count - a.count)
    cached.match = match
    cached.values = values
    // The draft can outlive a graph reload. Keep the counts, but let History
    // release the old commit rows when it switches to a different snapshot.
    breakdowns.set(values, {
      counts: cached.counts,
      skipped: cached.skipped,
      rows: new WeakRef(rows),
    })
    return values
  }
  function matchCounts(history, name, email) {
    const entry = breakdowns.get(history)?.counts.get(name + '\0' + email)
    if (!entry) return
    const { author, committer, either } = entry
    return { author, committer, either }
  }
  // Collect examples only on request. The same commit can appear in both
  // roles, but belongs to just one group in this breakdown.
  function matchDetails(history, name, email) {
    const totals = matchCounts(history, name, email)
    if (!totals) return
    const { rows, skipped } = breakdowns.get(history)
    const author = { count: totals.either - totals.committer, examples: [] }
    const committer = { count: totals.either - totals.author, examples: [] }
    const both = {
      count: totals.author + totals.committer - totals.either,
      examples: [],
    }
    let remaining = [author, committer, both].reduce(
      (sum, group) => sum + Math.min(group.count, 3),
      0,
    )
    for (const row of rows.deref() || []) {
      const a = row.author === name && row.email === email
      const c = row.committer === name && row.committerEmail === email
      if ((!a && !c) || incomplete(row)) continue
      const group = a && c ? both : a ? author : committer
      if (group.examples.length < 3) {
        group.examples.push(row)
        if (--remaining === 0) break
      }
    }
    return { author, committer, both, skipped }
  }
  function relatedIdentities(options, field, value) {
    const lower = value.toLowerCase()
    return options.filter(
      (item) => item.count && item[field].toLowerCase() === lower,
    )
  }
  function similarIdentities(options, draft) {
    const name = draft.name.toLowerCase()
    const email = draft.email.toLowerCase()
    return options.filter(
      (item) =>
        item.count &&
        (item.name.toLowerCase() === name ||
          item.email.toLowerCase() === email),
    )
  }
  function sources(keys, history) {
    const options = new Map()
    function add({ name, email, count }, source, origin) {
      const id = name + '\0' + email
      const option = options.get(id)
      if (!option) {
        options.set(id, { name, email, count, source, [origin]: true })
        return
      }
      if (count) {
        option.count = count
        option.source += ' · ' + source
      } else if (!option.openpgp) option.source += ' · OpenPGP'
      option[origin] = true
    }
    if (usableIdentity(keys?.name, keys?.email))
      add(keys, 'Git identity', 'git')
    for (const item of history) add(item, item.count + ' loaded', 'history')
    for (const key of keys?.keys || []) {
      for (const identity of userIds(key))
        add(identity, 'OpenPGP · ' + key.fingerprint.slice(-8), 'openpgp')
    }
    return [...options.values()]
  }
  function identityFilters(options, key) {
    const filters = [{ id: 'all', label: 'All identities', items: options }]
    function add(id, label, matches) {
      const items = options.filter(matches)
      if (items.length && items.length < options.length)
        filters.push({ id, label, items })
    }
    add('history', 'Loaded history', (item) => item.history)
    add('git', 'Git identity', (item) => item.git)
    add('openpgp', 'OpenPGP user IDs', (item) => item.openpgp)
    if (key && !key.issue && !isSSH(key)) {
      const labels = new Set(
        key.label.split('\n').map((label) => {
          const address = label.match(/<([^<>]+)>$/)
          return address?.[1] ?? label
        }),
      )
      add('keyEmail', 'Email on selected key', (item) => labels.has(item.email))
    }
    return filters
  }

  // Mirror native OpenPGP input syntax for display and comparison only.
  // Keep the draft as typed, and never fold the case of SSH fingerprints.
  const primaryDigits = (value) =>
    value.replace(/[\t\n\f\r ]/g, '').replace(/^0x/i, '')
  function fingerprint(value, ssh) {
    if (ssh) return /^SHA256:[A-Za-z0-9+/]{43}$/.test(value) ? value : ''
    const hex = primaryDigits(value)
    return /^(?:[A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$/.test(hex)
      ? hex.toUpperCase()
      : ''
  }
  // Both values are complete normalized public fingerprints. Compare only
  // like formats, keeping the original case of each SSH character.
  function fingerprintDifferences(left, right) {
    const positions = []
    if (left.length === right.length)
      for (let i = 0; i < left.length; i++)
        if (left[i] !== right[i]) positions.push(i)
    return positions
  }
  function profileChanges(draft, original) {
    if (!original || draft.conflict) return []
    const changes = ['name', 'email', 'match'].filter(
      (field) => draft[field] !== original[field],
    )
    // Only a saved profile can supply a trusted local signer. The starting
    // values of a new draft are for comparing identity fields only.
    if (original.fingerprint) {
      const ssh = original.fingerprint.startsWith('SHA256:')
      if (
        draft.mode !== (ssh ? 'ssh-keep' : 'keep') ||
        fingerprint(draft.fingerprint, ssh) !== original.fingerprint
      )
        changes.push('key')
    }
    return changes
  }
  function source(key) {
    return {
      'ssh-agent': 'SSH agent',
      'ssh-file': key.issue ? 'Public file' : 'Local key pair',
      'ssh-pick': 'Chosen .pub file',
      gpg: 'GnuPG keyring',
    }[key.source]
  }
  function keyFilters(keys, email) {
    const filters = [{ id: 'all', label: 'All keys', keys }]
    function add(id, label, matches) {
      const subset = keys.filter(matches)
      if (subset.length && subset.length < keys.length)
        filters.push({ id, label, keys: subset })
    }
    add('available', 'Available', (key) => !key.issue)
    add('unavailable', 'Unavailable', (key) => key.issue)
    add(
      'email',
      'Email on key',
      (key) => !key.issue && !isSSH(key) && byEmail(key, email),
    )
    add('preferred', 'Git default', (key) => key.preferred)
    add('gpg', 'OpenPGP', (key) => !isSSH(key))
    add('ssh-agent', 'SSH agent', (key) => key.source === 'ssh-agent')
    add(
      'ssh-file',
      'Local key pairs',
      (key) => key.source === 'ssh-file' && !key.issue,
    )
    add('ssh-pick', 'Chosen .pub file', (key) => key.source === 'ssh-pick')
    return filters
  }
  // Fingerprint terms can only match the key itself, even alongside a
  // source or name. A user ID or comment could contain another key's ID.
  function keyTerm(word) {
    if (/^sha256:/i.test(word))
      return (item) => item.fingerprint.startsWith(word)
    const complete = fingerprint(word, false)
    if (complete) return (item) => item.fingerprint === complete
    const fragment = primaryDigits(word).toUpperCase()
    if (/^[A-F0-9]{8,}$/.test(fragment) || /^0x/i.test(word))
      return (item) =>
        !isSSH(item) &&
        fragment.length > 0 &&
        item.fingerprint.includes(fragment)
    const lower = word.toLowerCase()
    const upper = word.toUpperCase()
    return (item, metadata) =>
      item.fingerprint.includes(isSSH(item) ? word : upper) ||
      metadata().includes(lower)
  }
  const identityText = new WeakMap()
  function search(items, query) {
    const term = query.trim()
    if (!term || !items.length) return items
    if (!items[0].fingerprint) {
      const lower = term.toLowerCase()
      const words = lower.split(/\s+/, 17)
      const terms = words.length > 16 ? [lower] : words
      return items.filter((item) => {
        let text = identityText.get(item)
        if (!text) {
          text = (
            item.name +
            ' <' +
            item.email +
            '>\n' +
            item.source
          ).toLowerCase()
          identityText.set(item, text)
        }
        return terms.every((word) => text.includes(word))
      })
    }
    const words = /^[a-f0-9]{8,}$/i.test(primaryDigits(term))
      ? [term]
      : term.match(/(?:0x)?[a-f0-9]{4}(?:[ \t]+[a-f0-9]{4})+\b|\S+/gi)
    // Bound the number of metadata scans for a long paste.
    const matches = (words.length > 16 ? [term] : words).map(keyTerm)
    return items.filter((item) => {
      let text
      const metadata = () =>
        (text ??= [
          item.label,
          item.algorithm,
          source(item),
          item.issue,
          item.preferred ? 'Git default' : '',
        ]
          .join('\n')
          .toLowerCase())
      return matches.every((match) => match(item, metadata))
    })
  }
  return {
    isSSH,
    byEmail,
    keyLabel,
    suggest,
    uid,
    userIds,
    identities,
    sources,
    identityFilters,
    parseIdentity,
    identityIssue,
    trimIdentity,
    matchCounts,
    matchDetails,
    relatedIdentities,
    similarIdentities,
    profileChanges,
    fingerprint,
    fingerprintDifferences,
    source,
    keyFilters,
    search,
  }
})()

if (typeof module !== 'undefined') module.exports = signingKeys

const signerIsSSH = () => model.draft?.mode?.startsWith('ssh-')
// Keep UI-only choices out of the profile, proof and recovery snapshot. A new
// draft or repository starts with no previous choices.
const signingIdentities = new WeakMap()
const previousSigner = new WeakMap()
const signingRules = {
  author: 'Author',
  committer: 'Committer',
  either: 'Author or committer',
}

function signingSearchButton(kind, label) {
  return `<button type="button" class="link signing-search" data-signing="${kind}" aria-haspopup="dialog">${glyph('search')}${label}</button>`
}
function copyableIdentity({ name, email } = model.draft) {
  const line = name + ' <' + email + '>'
  return signingKeys.parseIdentity(line) ? line : ''
}
function signingCounts(counts) {
  return `Author ${counts.author.toLocaleString()} · Committer ${counts.committer.toLocaleString()} · Either ${counts.either.toLocaleString()}`
}
function identityPicker() {
  const history = historyWorkspace.identities(model.draft.match)
  let list = signingIdentities.get(model.draft)
  if (!list || list.history !== history || list.keys !== model.keys) {
    const names = new Map(),
      emails = new Map()
    const count = (map, text) => {
      const key = text.toLowerCase()
      map.set(key, (map.get(key) || 0) + 1)
    }
    for (const { name, email } of history) {
      count(names, name)
      count(emails, email)
    }
    list = {
      initial: list?.initial,
      options: signingKeys.sources(model.keys, history),
      history,
      keys: model.keys,
      names,
      emails,
    }
    signingIdentities.set(model.draft, list)
  }
  if (!model.repo.profile && !model.busy && !model.draft.dirty) {
    const { name, email, match } = model.draft
    list.initial = { name, email, match }
  }
  const { options } = list
  const transfer = `<div class="identity-transfer">
    <button type="button" class="link" data-signing="paste" aria-haspopup="dialog">Paste identity…</button>
    <button type="button" class="link" data-signing="copyIdentity" ${copyableIdentity() ? '' : 'disabled data-block'}>${icon('copy')}Copy identity</button></div>`
  if (!options.length) return transfer
  // Keep the native menu short. Search includes every loaded identity.
  return `<div class="identity-choices">
    <div class="signing-label"><label for="identityPicker">Fill identity from…</label>${signingSearchButton('identities', options.length > 150 ? 'Search all ' + options.length.toLocaleString() : 'Search identities')}</div>
    <select id="identityPicker" aria-label="Use an identity from Git, loaded history or your OpenPGP keys"><option value="">Choose a name and email…</option>${options
      .slice(0, 150)
      .map(
        ({ source, name, email }, i) =>
          `<option value="${i}">${escape(name)} &lt;${escape(email)}&gt; · ${escape(source)}</option>`,
      )
      .join('')}</select>${transfer}</div>`
}
function chooseIdentity(index) {
  const option = signingIdentities.get(model.draft)?.options[index]
  if (!option) return
  const d = model.draft
  if (d.name === option.name && d.email === option.email && d.fingerprint) {
    const picker = document.querySelector('#identityPicker')
    picker.value = ''
    picker.focus()
    return
  }
  d.name = option.name
  d.email = option.email
  if (!d.fingerprint && model.keys) {
    useSigningKey(
      signingKeys.suggest(
        model.keys.keys,
        d.email,
        signerIsSSH() ? 'ssh' : 'openpgp',
      ),
      true,
    )
  }
  markDraftEdited()
  render()
  document.querySelector('#identityPicker')?.focus()
}
function identityMatches() {
  const d = model.draft
  const { history, names, emails, initial } = signingIdentities.get(d)
  const saved = model.repo.profile
  const changes = signingKeys.profileChanges(d, saved || initial)
  const review = changes.length
    ? `<button type="button" class="link" data-signing="review" aria-haspopup="dialog">Review ${saved ? 'profile' : 'identity'} edits (${changes.length})</button>`
    : saved && d.dirty && !d.conflict
      ? '<span>Draft matches the saved profile.</span>'
      : ''
  const issue = signingKeys.identityIssue(d.name, d.email)
  if (issue) {
    const fix = signingKeys.trimIdentity(d.name, d.email)
      ? '<button type="button" class="link" data-signing="trim">Trim extra whitespace</button>'
      : ''
    return `<span class="${!d.name || !d.email ? '' : 'match-none'}">${issue}</span>${fix}${review}`
  }
  const counts = signingKeys.matchCounts(history, d.name, d.email)
  if (!history.length && !counts)
    return (
      '<span>Name and email must both match exactly. Load commits in History to see a count.</span>' +
      review
    )
  const count = counts?.[d.match] || 0
  const breakdown = counts
    ? `<span class="match-counts" title="Either counts each commit once, even when both roles match.">${signingCounts(counts)}</span>`
    : ''
  const sameEmail = emails.get(d.email.toLowerCase()) > (count ? 1 : 0)
  const sameName = names.get(d.name.toLowerCase()) > (count ? 1 : 0)
  const nearby =
    sameEmail || sameName
      ? `<button type="button" class="link" data-signing="${count ? 'similar' : sameEmail ? 'email' : 'name'}" aria-haspopup="dialog">Compare similar identities</button>`
      : ''
  return `<span class="match-total"><strong class="${count ? 'match-some' : 'match-none'}">${count.toLocaleString()} loaded commit${count === 1 ? '' : 's'} match${count === 1 ? 'es' : ''}</strong>
  ${counts ? '<button type="button" class="link" data-signing="matches" aria-haspopup="dialog">Inspect matches</button>' : ''}</span>
  ${breakdown}<span>Both fields must match exactly, including case. Preview checks the full branch.</span>${nearby}${review}`
}
function currentKey() {
  const ssh = signerIsSSH()
  const id = signingKeys.fingerprint(model.draft.fingerprint, ssh)
  return id
    ? model.keys?.keys.find(
        (key) => key.fingerprint === id && signingKeys.isSSH(key) === ssh,
      )
    : undefined
}
function sshSource() {
  if (model.draft.mode !== 'ssh-keep') return model.draft.mode
  // A saved file may have moved. Only the user can choose a new path,
  // even when discovery finds a pair with the same public fingerprint.
  return model.repo.profile?.encodedProgram === 'ssh:agent'
    ? 'ssh-agent'
    : 'ssh-keep'
}
function refreshSigningFields(field) {
  const form = field.form
  const copy = form.querySelector('[data-signing=copyIdentity]')
  copy.disabled = !copyableIdentity()
  copy.toggleAttribute('data-block', copy.disabled)
  if (field.id === 'fingerprint') {
    form.querySelector('#localKey').value = currentKey()?.fingerprint || ''
    form.querySelector('[data-signing=compare]').textContent =
      fingerprintAction()
  }
  form.querySelector('#keyInfo').innerHTML = keyInformation()
  form.querySelector('#identityMatches').innerHTML = identityMatches()
}
function fingerprintAction() {
  return signingKeys.fingerprint(model.draft.fingerprint, signerIsSSH())
    ? 'Compare fingerprint'
    : 'Find by fingerprint'
}
function useSigningKey(key, automatic = false) {
  const d = model.draft
  if (!key || key.issue) return
  const ssh = signingKeys.isSSH(key)
  if (
    !automatic &&
    d.fingerprint === key.fingerprint &&
    (ssh ? sshSource() === key.source : !signerIsSSH())
  )
    return
  if (ssh) {
    if (!signerIsSSH()) d.gpgMode = d.mode
    d.mode = key.source
  } else if (signerIsSSH()) d.mode = d.gpgMode || 'auto'
  d.fingerprint = key.fingerprint
  const identity = signingKeys.uid(key, d.email)
  if (
    !d.name &&
    !d.email &&
    !d.dirty &&
    identity &&
    !ssh &&
    !key.label.includes('\n')
  )
    Object.assign(d, identity)
  if (!automatic) markDraftEdited()
  model.proof = ''
}
async function discoverKeys({ automatic = false, picked = false } = {}) {
  const d = model.draft
  if (d.mode === 'select' && !automatic)
    throw new Error(
      'Select a trusted local GnuPG executable or automatic discovery before finding keys.',
    )
  // Never execute a program from repository configuration just by opening
  // this screen. Manual Find can use the selected, trusted configured path.
  const mode =
    automatic || signerIsSSH() || d.mode === 'select' ? 'auto' : d.mode
  let data
  try {
    data = picked ? await api.publicKey() : await api.discover(mode)
  } catch (error) {
    if (!automatic) throw error
    model.keys = { keys: [], gpgIssue: error.message, sshIssue: error.message }
    return
  }
  if (!data) return
  if (picked) {
    const key = data.keys.find(signingKeys.isSSH)
    if (!key || key.issue)
      throw new Error(key?.issue || 'Choose a readable SSH public key.')
    model.proof = ''
    model.keys = {
      ...(model.keys || data),
      sshProgram: data.sshProgram,
      sshIssue: key.source === 'ssh-agent' ? '' : model.keys?.sshIssue || '',
      keys: [
        ...(model.keys?.keys || []).filter(
          (k) =>
            k.fingerprint !== key.fingerprint &&
            (k.source !== 'ssh-pick' || key.source !== 'ssh-pick'),
        ),
        key,
      ],
    }
    useSigningKey(key)
    return
  }
  model.proof = ''
  model.keys = { ...data, discoveredWith: mode }
  if (!model.repo.profile && !d.dirty && !d.importedProgram) {
    d.name ||= data.name || ''
    d.email ||= data.email || ''
    const recommended = signingKeys.suggest(data.keys, d.email, data.format)
    if (!d.fingerprint && recommended) useSigningKey(recommended, true)
    else if (
      !d.fingerprint &&
      (data.format === 'ssh' ||
        (!data.format &&
          !data.keys.some((key) => !signingKeys.isSSH(key) && !key.issue) &&
          data.keys.some(signingKeys.isSSH)))
    )
      d.mode = 'ssh-select'
  }
  if (d.mode === 'ssh-select' && d.fingerprint)
    useSigningKey(currentKey(), true)
}
function signingKeyDetails(key) {
  const labels = key.label.split('\n').length
  return [
    signingKeys.source(key),
    key.algorithm,
    key.preferred ? 'Git default' : '',
    labels > 1 ? labels + ' user IDs' : '',
    signingKeys.byEmail(key, model.draft.email)
      ? signingKeys.isSSH(key)
        ? 'Email in comment'
        : 'Email on key'
      : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
function keyInformation() {
  const d = model.draft,
    key = currentKey(),
    ssh = signerIsSSH()
  const uid = !ssh && !key?.issue && signingKeys.uid(key, d.email)
  const notices = []
  const id = signingKeys.fingerprint(d.fingerprint, ssh)
  const verified = id && model.proof === JSON.stringify(d)
  const warn = (text) =>
    notices.push(`<p class="key-warning">${escape(text)}</p>`)
  const differentSource = ssh && key && key.source !== sshSource()
  if (key)
    notices.push(
      `<p class="key-caption">${differentSource ? 'Also found · ' : ''}${escape(signingKeyDetails(key))}</p>`,
    )
  if (d.mode === 'ssh-keep') {
    notices.push(
      `<p class="hint trusted-program">Saved source · ${escape(model.repo.profile?.program)}</p>`,
    )
  }
  if (
    !d.fingerprint &&
    model.keys?.keys.some((k) => !k.issue && signingKeys.isSSH(k) === ssh)
  ) {
    notices.push(
      `<p class="hint">${ssh ? 'Choose an agent key or a local key pair. Check the full fingerprint before saving.' : 'Choose a key or paste its full primary fingerprint. A signing subkey uses the primary fingerprint too.'}</p>`,
    )
  } else if (d.fingerprint && !id) {
    if (ssh)
      warn('Select a local SSH key with its complete SHA256 fingerprint.')
    else if (d.fingerprint.startsWith('SHA256:'))
      warn(
        'This looks like an SSH fingerprint. Switch to SSH and select the matching public key.',
      )
    else
      warn(
        'Use the full primary fingerprint, with 40 or 64 hexadecimal digits. Spaces and a leading 0x are allowed.',
      )
  } else if (key?.issue) warn(key.issue)
  else if (ssh && id) {
    if (differentSource) {
      if (d.mode !== 'ssh-keep' && d.mode !== 'ssh-select')
        notices.push(
          `<p class="hint">Draft source · ${signingKeys.source({ source: d.mode })}</p>`,
        )
      notices.push(
        `<button class="link" type="button" data-action="useDiscovered">Use the matching ${key.source === 'ssh-agent' ? 'SSH agent key' : 'local key pair'}${d.mode === 'ssh-select' ? '' : ' instead'}</button>`,
      )
    } else if (!verified && !key && model.keys) {
      if (d.mode === 'ssh-select' || sshSource() === 'ssh-agent')
        warn(
          'The matching key was not found. Unlock your SSH agent or choose the matching .pub file.',
        )
      else
        notices.push(
          '<p class="hint">The selected file is outside this list. Test signing to check that the key is still available.</p>',
        )
    }
  } else if (
    !ssh &&
    id &&
    !key &&
    model.keys &&
    !verified &&
    !model.keys.gpgIssue
  ) {
    warn(
      'This primary fingerprint is missing from the list. Check the GnuPG executable or test the key directly.',
    )
  }
  if (
    key &&
    !ssh &&
    !key.issue &&
    d.email &&
    key.label &&
    !signingKeys.byEmail(key, d.email)
  )
    warn(
      'This email is missing from the key’s user IDs. GitHub checks the committer email against the key and your verified account emails.',
    )
  if (
    !ssh &&
    d.email &&
    (!key || !signingKeys.byEmail(key, d.email)) &&
    model.keys?.keys.some(
      (k) =>
        !k.issue && !signingKeys.isSSH(k) && signingKeys.byEmail(k, d.email),
    )
  )
    notices.push(signingSearchButton('keyEmail', 'Find keys for this email'))
  if (!ssh && key?.label.includes('\n') && signingKeys.userIds(key).length)
    notices.push(
      signingSearchButton('userIds', 'Choose a user ID from this key'),
    )
  else if (uid && (d.name !== uid.name || d.email !== uid.email))
    notices.push(
      `<button class="link" type="button" data-action="keyIdentity">Use <bdi>${escape(uid.name)} &lt;${escape(uid.email)}&gt;</bdi></button>`,
    )
  if (id && !['select', 'ssh-select'].includes(d.mode)) {
    if (verified)
      notices.push(
        `<div class="key-proof">${icon('shield-check')} Test signature verified locally</div>`,
      )
    else if (!key?.issue)
      notices.push(
        '<p class="hint">Compare the full fingerprint with a trusted copy. Test signing checks a local message without changing Git.</p>',
      )
    if (ssh)
      notices.push(
        `<p class="hint">${verified ? 'The test skips Git’s SSH revocation check. ' : ''}Register the public key with your Git host for signing.</p>`,
      )
    notices.push(
      `<div class="identity-transfer">
        <button type="button" class="link" data-signing="copyFingerprint">${icon('copy')}Copy fingerprint</button>
        <button type="button" class="link public-copy" data-action="copyPublicKey">${icon('copy')}Copy public key</button></div>`,
    )
  }
  return notices.join('')
}

function signingFields() {
  const d = model.draft,
    ssh = signerIsSSH(),
    data = model.keys
  const keys = (data?.keys || []).filter(
    (key) => signingKeys.isSSH(key) === ssh,
  )
  const available = keys.filter((key) => !key.issue)
  const matching = currentKey()
  const key = !ssh || matching?.source === sshSource() ? matching : undefined
  const oldGpg =
    model.repo.profile && !model.repo.profile.fingerprint.startsWith('SHA256:')
  const options = [
    ...(d.mode === 'select'
      ? [['select', 'Choose a trusted local executable…']]
      : []),
    ...(oldGpg ? [['keep', 'Keep configured executable']] : []),
    ['auto', 'Discover automatically'],
    ...(d.picked ? [['pick', 'Use chosen executable']] : []),
  ]
  const hint = {
    keep: model.repo.profile?.program,
    pick: d.picked,
    select:
      'Choose Discover automatically or browse for a trusted local copy of GnuPG before finding keys or saving.',
    auto:
      data?.program ||
      'Use your global Git settings or a GnuPG installation on PATH.',
  }
  const issue = ssh ? data?.sshIssue : data?.gpgIssue
  const choice = (kind, label) =>
    `<button type="button" aria-pressed="${(kind === 'ssh') === ssh}" data-keytype="${kind}">${icon(kind === 'ssh' ? 'key-round' : 'fingerprint')}${label}<span>${(data?.keys || []).filter((k) => !k.issue && signingKeys.isSSH(k) === (kind === 'ssh')).length}</span></button>`
  const otherProgram =
    ['keep', 'pick'].includes(d.mode) &&
    data?.program &&
    data.discoveredWith !== d.mode &&
    hint[d.mode] !== data.program
  const empty = !data
    ? 'Find local keys to choose a key…'
    : d.mode === 'ssh-keep' && !key
      ? 'Keep the saved SSH source'
      : available.length
        ? 'Select a signing key…'
        : 'No usable keys found'
  const option = (k) => {
    const label = [
      k.preferred ? 'Git default' : '',
      signingKeys.keyLabel(k, d.email),
      ssh ? signingKeys.source(k) : '',
      k.fingerprint.slice(-12),
      k.issue,
    ]
      .filter(Boolean)
      .join(' · ')
    return `<option value="${escape(k.fingerprint)}" ${k.issue ? 'disabled' : ''} ${k === key ? 'selected' : ''}>${escape(label)}</option>`
  }
  return `<div class="pad key-controls">
    <div class="key-bar"><div class="method-switch">${choice('gpg', 'OpenPGP')}${choice('ssh', 'SSH')}</div>
      <button type="button" class="link find-key" data-action="keys">${icon('refresh-cw')}Find local keys</button></div>
    <div class="signing-label"><label for="localKey">Available signing keys</label>${data?.keys.length ? signingSearchButton('keys', 'Search keys') : ''}</div>
    <div class="keyline"><select id="localKey"><option value="" disabled ${!key ? 'selected' : ''}>${empty}</option>${keys.map(option).join('')}</select>${ssh ? button('publicKey', 'Choose .pub…', null) : ''}</div>
    ${data && !available.length ? `<p class="key-warning">${escape(issue || (ssh ? 'Unlock an SSH agent, or choose a .pub file beside its matching private key.' : 'No usable signing keys in this keyring. Check the selected GnuPG installation, expiration and signing subkeys.'))}</p>` : ''}
    ${ssh && data?.sshProgram ? `<details class="agent-hint"><summary>OpenSSH and agent status${issue && available.length ? ' · Check agent' : ''}</summary><p class="hint trusted-program">${escape(data.sshProgram)}</p>${issue && available.length ? `<p class="key-warning">${escape(issue)}</p>` : ''}<p class="hint">Use your agent for passphrases and security keys. After unlocking it, choose Find local keys.</p></details>` : ''}
    <div class="key-meta">
      <div><div class="signing-label"><label for="fingerprint">${ssh ? 'SSH fingerprint' : 'Primary key fingerprint'}</label>
      <button type="button" class="link" data-signing="compare" aria-haspopup="dialog">${fingerprintAction()}</button></div>
      <input class="mono" id="fingerprint" name="fingerprint" required aria-describedby="keyInfo" maxlength="256" ${ssh ? 'readonly' : ''} placeholder="${ssh ? 'Select a public key above' : '40 or 64 hexadecimal characters'}" value="${escape(d.fingerprint)}" autocomplete="off" spellcheck="false"></div>
      ${ssh ? '' : `<div><label for="programMode">GnuPG executable</label><div class="keyline"><select id="programMode" name="mode">${options.map(([value, label]) => `<option value="${value}" ${d.mode === value ? 'selected' : ''}>${escape(label)}</option>`).join('')}</select>${button('program', 'Browse…', null)}</div><p class="hint trusted-program">${escape(hint[d.mode])}</p>${otherProgram ? '<p class="key-warning">The listed GnuPG path differs from this selection. Choose Find local keys to refresh it.</p>' : ''}</div>`}
    </div><div id="keyInfo">${keyInformation()}</div>
  </div>`
}

function rememberSigner() {
  const d = model.draft
  previousSigner.set(d, {
    mode: d.mode,
    fingerprint: d.fingerprint,
    saved: JSON.stringify(model.repo.profile),
  })
  if (!signerIsSSH()) d.gpgMode = d.mode
}

function selectKeyType(method) {
  const d = model.draft
  if ((method === 'ssh') === signerIsSSH()) return
  const previous = previousSigner.get(d)
  rememberSigner()
  d.mode = method === 'ssh' ? 'ssh-select' : d.gpgMode || 'auto'
  d.fingerprint = ''
  if (previous) {
    d.fingerprint = previous.fingerprint
    // A saved binding belongs only to the profile it came from.
    if (previous.mode === 'keep' && d.gpgMode !== 'keep') d.mode = 'select'
    if (
      method === 'ssh' &&
      (previous.mode !== 'ssh-keep' ||
        previous.saved === JSON.stringify(model.repo.profile))
    )
      d.mode = previous.mode
  } else {
    useSigningKey(
      signingKeys.suggest(
        model.keys?.keys || [],
        d.email,
        method === 'ssh' ? 'ssh' : 'openpgp',
      ),
      true,
    )
  }
  markDraftEdited()
  render()
  content.querySelector('[data-keytype="' + method + '"]').focus()
}

// This dialog lives outside the profile form. Searches and comparisons stay
// local and pressing Enter cannot submit the profile or start a signing test.
function signingControl(button) {
  const kind = button.dataset.signing
  if (kind === 'copyIdentity')
    return copyWorkspaceText(copyableIdentity(), 'Identity')
  if (kind === 'copyFingerprint')
    return copyWorkspaceText(
      signingKeys.fingerprint(model.draft.fingerprint, signerIsSSH()),
      'Fingerprint',
    )
  if (kind === 'trim') {
    const d = model.draft
    const trimmed = signingKeys.trimIdentity(d.name, d.email)
    if (!trimmed) return
    const target = trimmed.name !== d.name ? '#identityName' : '#identityEmail'
    Object.assign(d, trimmed)
    markDraftEdited()
    render()
    content.querySelector(target).focus()
    announce('Removed leading and trailing whitespace from the identity.')
    return
  }
  const dialog = document.createElement('dialog')
  dialog.id = 'signingDialog'
  dialog.setAttribute('aria-labelledby', 'signingTitle')
  const key = kind === 'keys' || kind === 'keyEmail'
  const compare = kind === 'compare'
  const title =
    {
      review: model.repo.profile
        ? 'Review profile edits'
        : 'Review identity edits',
      compare: fingerprintAction(),
      similar: 'Compare similar identities',
      matches: 'Loaded identity matches',
      paste: 'Paste identity',
      userIds: 'Choose an OpenPGP user ID',
    }[kind] || (key ? 'Choose a local signing key' : 'Choose a commit identity')
  dialog.innerHTML = `<div class="modal-head"><h2 id="signingTitle">${title}</h2><button type="button" aria-label="Close" class="icon-button">${icon('x')}</button></div>`
  button.form.after(dialog)
  dialog.querySelector('button').addEventListener('click', () => dialog.close())
  dialog.addEventListener('close', () => dialog.remove(), { once: true })
  dialog.addEventListener('keydown', (event) => {
    event.stopPropagation()
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault()
      dialog.close()
    }
  })
  if (compare) compareFingerprint(dialog)
  else if (kind === 'paste') pasteIdentity(dialog)
  else if (kind === 'matches') inspectMatches(dialog)
  else if (kind === 'review') reviewSigningEdits(dialog)
  else signingResults(dialog, kind)
  dialog.showModal()
  dialog.querySelector('input, select, textarea').focus()
  dialog
    .querySelector('[aria-selected="true"]')
    ?.scrollIntoView({ block: 'nearest' })
}

function pasteIdentity(dialog) {
  const draft = model.draft
  const { history } = signingIdentities.get(draft)
  dialog.insertAdjacentHTML(
    'beforeend',
    `<div class="match-review">
      <label for="identityLine">One name and email from Git</label>
      <textarea id="identityLine" rows="2" spellcheck="false" autocomplete="off" placeholder="Name &lt;email@example.com&gt;" aria-describedby="identityPreview" autofocus></textarea>
      <p id="identityPreview" role="status"></p>
      <div class="match-rule-preview"><label for="pasteRule">Match by</label>
        <select id="pasteRule">${htmlOptions(Object.entries(signingRules), draft.match)}</select>
        <strong id="pasteCount" role="status"></strong></div>
      <p>Only the draft identity and match rule will change. Your signing key stays selected.</p>
    </div>
    <div class="signing-pager"><div class="grow"></div>
      <button type="button" class="button quiet" id="cancelPaste">Cancel</button>
      <button type="button" class="button primary" id="useIdentity" disabled>Use identity</button></div>`,
  )
  const input = dialog.querySelector('#identityLine')
  const rule = dialog.querySelector('#pasteRule')
  const use = dialog.querySelector('#useIdentity')
  const preview = dialog.querySelector('#identityPreview')
  const count = dialog.querySelector('#pasteCount')
  function update() {
    const pair = signingKeys.parseIdentity(input.value)
    use.disabled = !pair
    count.textContent = ''
    preview.classList.toggle('match-none', !pair && !!input.value)
    if (!pair) {
      preview.textContent = input.value
        ? 'Enter one complete Name <email> line without extra whitespace or control characters.'
        : 'Check the spelling and capitalization before using this identity.'
      return
    }
    const totals = signingKeys.matchCounts(history, pair.name, pair.email)
    preview.innerHTML = `<bdi>${escape(pair.name)}</bdi> · <bdi>${escape(pair.email)}</bdi>`
    const matches = totals?.[rule.value] || 0
    count.textContent =
      history.length || totals
        ? matches.toLocaleString() +
          ' loaded commit' +
          (matches === 1 ? '' : 's')
        : 'No history loaded'
  }
  input.oninput = rule.onchange = update
  dialog.querySelector('#cancelPaste').onclick = () => dialog.close()
  use.onclick = () => {
    const pair = signingKeys.parseIdentity(input.value)
    if (!dialog.open || !pair || model.busy || model.draft !== draft) return
    dialog.close()
    if (
      draft.name === pair.name &&
      draft.email === pair.email &&
      draft.match === rule.value
    )
      return
    Object.assign(draft, pair, { match: rule.value })
    markDraftEdited()
    render()
    content.querySelector('#identityName').focus()
    announce('Identity updated in this draft.')
  }
  update()
}

function inspectMatches(dialog) {
  const d = model.draft
  const { history } = signingIdentities.get(d)
  const details = signingKeys.matchDetails(history, d.name, d.email)
  const totals = signingKeys.matchCounts(history, d.name, d.email)
  const groups = [
    ['author', 'Author only'],
    ['both', 'Both roles'],
    ['committer', 'Committer only'],
  ]
  dialog.insertAdjacentHTML(
    'beforeend',
    `<div class="match-review">
      <p class="match-person"><bdi>${escape(d.name)} &lt;${escape(d.email)}&gt;</bdi></p>
      <div class="match-rule-preview">
        <label for="matchPreview">Match by</label>
        <select id="matchPreview">${htmlOptions(Object.entries(signingRules), d.match)}</select>
        <strong role="status"></strong>
      </div>
      <p>Each commit counts once. Up to three examples per group.${details.skipped ? ' Skipped ' + details.skipped.toLocaleString() + ' incomplete or damaged records.' : ''}</p>
      ${groups
        .filter(([role]) => details[role].count)
        .map(([role, label]) => {
          const group = details[role]
          return `<section data-role="${role}"><h3>${label} · ${group.count.toLocaleString()}<span></span></h3>
          <ul>${group.examples
            .map(
              (row) =>
                `<li><code title="${escape(row.id)}">${escape(row.id.slice(0, 10))}</code><bdi>${escape(row.message || '(No subject)')}</bdi></li>`,
            )
            .join('')}</ul></section>`
        })
        .join('')}
    </div>
    <div class="signing-pager"><div class="grow"></div>
      <button type="button" class="button quiet" id="cancelMatch">Cancel</button>
      <button type="button" class="button primary" id="useMatch">Use this rule</button>
    </div>`,
  )
  const rule = dialog.querySelector('#matchPreview')
  const use = dialog.querySelector('#useMatch')
  function update() {
    const count = totals[rule.value]
    dialog.querySelector('[role=status]').textContent =
      count.toLocaleString() + ' loaded commit' + (count === 1 ? '' : 's')
    for (const group of dialog.querySelectorAll('[data-role]')) {
      const included =
        rule.value === 'either' ||
        group.dataset.role === 'both' ||
        group.dataset.role === rule.value
      group.querySelector('h3 span').textContent = included
        ? 'Included'
        : 'Excluded'
      group.classList.toggle('included', included)
    }
    use.disabled = rule.value === d.match
  }
  update()
  rule.addEventListener('change', update)
  dialog
    .querySelector('#cancelMatch')
    .addEventListener('click', () => dialog.close())
  use.addEventListener('click', () => {
    if (
      !dialog.open ||
      model.busy ||
      model.draft !== d ||
      rule.value === d.match
    )
      return
    d.match = rule.value
    dialog.close()
    markDraftEdited()
    render()
    content.querySelector('#matchField').focus()
    announce('Draft now matches by ' + signingRules[d.match] + '.')
  })
}

function reviewSigningEdits(dialog) {
  const d = model.draft
  const saved = model.repo.profile
  const original = saved || signingIdentities.get(d).initial
  const changes = signingKeys.profileChanges(d, original)
  const fields = {
    name: ['Name', '#identityName'],
    email: ['Email', '#identityEmail'],
    match: ['Match rule', '#matchField'],
    key: ['Key and source', '#localKey'],
  }
  function value(field, profile) {
    if (field === 'match') return signingRules[profile.match]
    if (field !== 'key')
      return profile[field]
        ? `<bdi>${escape(profile[field])}</bdi>`
        : '<em>Empty</em>'
    const source =
      profile === saved || ['keep', 'ssh-keep'].includes(profile.mode)
        ? saved.program
        : {
            auto: 'Discover GnuPG automatically',
            pick: profile.picked,
            select: 'GnuPG executable needed',
            'ssh-select': 'Local SSH key needed',
          }[profile.mode] || signingKeys.source({ source: profile.mode })
    return `<code>${escape(profile.fingerprint || 'No fingerprint')}</code><bdi>${escape(source)}</bdi>`
  }
  const from = saved ? 'Saved profile' : 'Starting values'
  dialog.setAttribute('aria-describedby', 'reviewIntro')
  dialog.insertAdjacentHTML(
    'beforeend',
    `<p id="reviewIntro">Select fields to restore in this draft. Unchecked fields stay as edited.</p>
    <div class="signing-review"><table>
      <thead><tr><th scope="col">Restore</th><th scope="col">${from}</th><th scope="col">Draft</th></tr></thead>
      <tbody>${changes
        .map(
          (field) => `<tr>
        <th scope="row"><label><input type="checkbox" value="${field}" aria-describedby="original-${field} draft-${field}">${fields[field][0]}</label></th>
        <td id="original-${field}"><span class="sr-only">${from} </span>${value(field, original)}</td>
        <td id="draft-${field}"><span class="sr-only">Draft </span>${value(field, d)}</td>
      </tr>`,
        )
        .join('')}</tbody>
    </table></div>
    <div class="signing-pager"><div class="grow"></div><button type="button" class="button quiet" id="cancelRestore">Cancel</button>
      <button type="button" class="button primary" id="restoreFields" disabled>Restore selected</button></div>`,
  )
  const restore = dialog.querySelector('#restoreFields')
  dialog
    .querySelector('#cancelRestore')
    .addEventListener('click', () => dialog.close())
  dialog.addEventListener('change', () => {
    restore.disabled = !dialog.querySelector('input:checked')
  })
  restore.addEventListener('click', () => {
    if (
      !dialog.open ||
      model.busy ||
      model.draft !== d ||
      model.repo.profile !== saved ||
      d.conflict
    )
      return
    const selected = changes.filter(
      (field) => dialog.querySelector(`input[value="${field}"]`).checked,
    )
    if (!selected.length) return
    for (const field of selected) {
      if (field !== 'key') d[field] = original[field]
      else {
        // Restore both parts of the saved binding together, never a path
        // from an import, an old draft or the displayed program label.
        const ssh = saved.fingerprint.startsWith('SHA256:')
        if (ssh !== signerIsSSH()) rememberSigner()
        d.mode = ssh ? 'ssh-keep' : 'keep'
        d.fingerprint = saved.fingerprint
      }
    }
    dialog.close()
    markDraftEdited()
    render()
    content.querySelector(fields[selected[0]][1]).focus()
    announce(
      'Restored ' +
        selected.map((field) => fields[field][0]).join(', ') +
        ' in this draft.',
    )
  })
}

function chooseLocalKey(dialog, draft, key) {
  if (
    !dialog.open ||
    model.busy ||
    model.draft !== draft ||
    !key ||
    key.issue ||
    !model.keys?.keys.includes(key)
  )
    return
  dialog.close()
  if (signingKeys.isSSH(key) !== signerIsSSH()) rememberSigner()
  useSigningKey(key)
  render()
  content.querySelector('#localKey').focus()
}

function markedFingerprint(id, positions) {
  return [...id]
    .map((digit, i) =>
      positions.includes(i) ? `<mark>${escape(digit)}</mark>` : escape(digit),
    )
    .join('')
}

function compareFingerprint(dialog) {
  const d = model.draft
  const ssh = signerIsSSH()
  const id = signingKeys.fingerprint(d.fingerprint, ssh)
  dialog.insertAdjacentHTML(
    'beforeend',
    `<div class="signing-compare">
    ${
      id
        ? `<div class="compare-label">
      <strong>Fingerprint in this draft</strong>
      <button id="copyDraftFingerprint" type="button" class="link">${icon('copy')}Copy fingerprint</button>
    </div><code id="draftFingerprint">${escape(id)}</code><p id="fingerprintFeedback" role="status"></p>`
        : '<p>Find a local key by its full fingerprint. Choose a match to add it to this draft.</p>'
    }
    <label for="trustedFingerprint">Fingerprint from a trusted source</label>
    <input id="trustedFingerprint" class="mono" autocomplete="off" spellcheck="false" maxlength="256" autofocus placeholder="SSH or OpenPGP primary fingerprint">
    <p id="fingerprintResult" role="status"></p>
    <div id="fingerprintChoice" hidden></div>
    <p>SSH is case-sensitive. OpenPGP accepts spaces and a leading 0x. Closing clears your entry.</p>
  </div>`,
  )
  const input = dialog.querySelector('input')
  const result = dialog.querySelector('#fingerprintResult')
  const choice = dialog.querySelector('#fingerprintChoice')
  const draft = dialog.querySelector('#draftFingerprint')
  const feedback = dialog.querySelector('#fingerprintFeedback')
  dialog
    .querySelector('#copyDraftFingerprint')
    ?.addEventListener('click', async () => {
      try {
        await api.copy(id)
        if (dialog.open) feedback.textContent = 'Fingerprint copied.'
      } catch (error) {
        if (dialog.open) feedback.textContent = error.message
      }
    })
  input.addEventListener('input', () => {
    const value = input.value.trim()
    const expected =
      signingKeys.fingerprint(value, true) ||
      signingKeys.fingerprint(value, false)
    choice.hidden = true
    choice.replaceChildren()
    if (draft) {
      feedback.textContent = ''
      draft.textContent = id
    }
    result.className =
      !value || (!id && expected)
        ? ''
        : expected && expected === id
          ? 'match-some'
          : 'match-none'
    result.textContent = !value
      ? ''
      : !expected
        ? 'Enter the full SSH SHA256 fingerprint or OpenPGP primary fingerprint.'
        : expected === id
          ? 'Full fingerprints match. Use Test signing to check local access.'
          : id
            ? 'Fingerprints differ.'
            : ''
    if (!expected || expected === id) return
    const differences = signingKeys.fingerprintDifferences(id, expected)
    if (differences.length) {
      draft.innerHTML = markedFingerprint(id, differences)
      result.textContent += ` First difference at character ${differences[0] + 1}. ${differences.length} of ${id.length} differ.`
    }
    const matching = model.keys?.keys.find(
      (key) => key.fingerprint === expected,
    )
    if (!matching) {
      result.className = 'match-none'
      result.textContent += expected.startsWith('SHA256:')
        ? ' No matching SSH key in this list. Unlock your agent and refresh, or choose the matching .pub file.'
        : ' No matching OpenPGP key in this list. Check the GnuPG executable and refresh.'
      return
    }
    const method = signingKeys.isSSH(matching) ? 'SSH' : 'OpenPGP'
    result.textContent +=
      ' A local ' + method + ' key matches the trusted fingerprint.'
    choice.hidden = false
    choice.innerHTML = `<strong><bdi>${escape(signingKeys.keyLabel(matching, d.email))}</bdi></strong>
      <code>${escape(matching.fingerprint)}</code><span>${escape(signingKeyDetails(matching))}</span>
      ${
        matching.issue
          ? `<span class="match-none">${escape(matching.issue)}</span>`
          : `<button type="button" class="button mini">Use ${method} key in draft</button>`
      }`
    choice
      .querySelector('button')
      ?.addEventListener('click', () => chooseLocalKey(dialog, d, matching))
  })
}

function signingResults(dialog, kind) {
  const d = model.draft
  const keys = kind === 'keys' || kind === 'keyEmail'
  const { options, history } = signingIdentities.get(d)
  const current = currentKey()
  const draftId = signingKeys.fingerprint(d.fingerprint, signerIsSSH())
  let items = options
  let filters = []
  if (keys) {
    const sameMethod = (key) => signingKeys.isSSH(key) === signerIsSSH()
    items = [
      ...model.keys.keys.filter(sameMethod),
      ...model.keys.keys.filter((key) => !sameMethod(key)),
    ]
    filters = signingKeys
      .keyFilters(items, d.email)
      .map(({ id, label, keys }) => ({ id, label, items: keys }))
  } else if (kind === 'identities') {
    filters = signingKeys.identityFilters(options, current)
  }
  if (kind === 'userIds') {
    const ids = new Set(
      signingKeys
        .userIds(current)
        .map(({ name, email }) => name + '\0' + email),
    )
    items = options.filter(({ name, email }) => ids.has(name + '\0' + email))
  }
  if (kind === 'similar') items = signingKeys.similarIdentities(options, d)
  const prompt = keys
    ? 'Fingerprint, user ID, comment or source'
    : 'Name, email or source'
  const help = keys
    ? 'Check the full fingerprint against a trusted copy.'
    : kind === 'similar'
      ? 'Loaded identities sharing a name or email. Choosing one fills both fields exactly.'
      : kind === 'name' || kind === 'email'
        ? 'Compare spelling and case. Choosing a result fills both fields exactly.'
        : 'Fills both fields exactly. Counts reflect the loaded history and match rule.'
  const scopes =
    filters.length > 1
      ? `<select id="${keys ? 'keyFilter' : 'identityFilter'}" aria-label="${keys ? 'Filter local signing keys' : 'Filter identity sources'}">${filters
          .map(
            (filter) =>
              `<option value="${filter.id}" ${kind === 'keyEmail' && filter.id === 'email' ? 'selected' : ''}>${filter.label} · ${filter.items.length.toLocaleString()}</option>`,
          )
          .join('')}</select>`
      : ''
  dialog.insertAdjacentHTML(
    'beforeend',
    `<div class="signing-filter">
    <div class="signing-query"><input type="search" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls="signingResults" id="signingQuery" aria-label="${prompt}" placeholder="${prompt}…" spellcheck="false" autocomplete="off" maxlength="4096" autofocus>${scopes}</div>
    <div class="signing-count"><span role="status"></span><span>${help}</span>
      ${keys && (draftId || items.some((key) => key.label.includes('\n'))) ? '<label><input type="checkbox" id="keyDetails">Show key details</label>' : ''}</div>
      ${keys && draftId ? `<div id="keyReference" hidden>Draft fingerprint <code>${escape(draftId)}</code></div>` : ''}</div>
    <div id="signingResults" role="listbox" aria-labelledby="signingTitle"></div>
    <div class="signing-pager"><kbd>↑ ↓</kbd> Navigate <kbd>Enter</kbd> Choose <kbd>Esc</kbd> Cancel
    <div class="grow"></div><button type="button" class="button mini" data-step="-1">Previous</button><button type="button" class="button mini" data-step="1">Next</button></div>`,
  )
  const input = dialog.querySelector('input')
  const scope = dialog.querySelector('select')
  const details = dialog.querySelector('#keyDetails')
  const reference = dialog.querySelector('#keyReference')
  const list = dialog.querySelector('#signingResults')
  const pages = dialog.querySelectorAll('[data-step]')
  const size = 40
  let hits, index, start
  if (kind === 'email' || kind === 'name') input.value = d[kind]
  const inDraft = (item) =>
    keys
      ? item === current && (!signerIsSSH() || item.source === sshSource())
      : item.name === d.name && item.email === d.email
  function row(item, i) {
    const selected = inDraft(item)
    let label, subtitle, source
    if (keys) {
      label = signingKeys.keyLabel(item, d.email, input.value)
      subtitle = `<code>${escape(item.fingerprint)}</code>`
      source = signingKeyDetails(item)
      if (details?.checked) {
        if (draftId) {
          const differences = signingKeys.fingerprintDifferences(
            draftId,
            item.fingerprint,
          )
          const summary =
            item.fingerprint === draftId
              ? 'Same fingerprint as draft'
              : differences.length
                ? `${differences.length} of ${draftId.length} characters differ`
                : 'Different fingerprint format or length'
          subtitle = `<code>${markedFingerprint(item.fingerprint, differences)}</code><small>${summary}</small>`
        }
        if (!signingKeys.isSSH(item))
          for (const uid of item.label.split('\n'))
            if (uid !== label)
              subtitle += `<bdi class="key-alias">${escape(uid)}</bdi>`
      }
    } else {
      label = item.name
      subtitle = `<bdi>${escape(item.email)}</bdi>`
      source = item.source
      const counts = signingKeys.matchCounts(history, item.name, item.email)
      if (counts)
        subtitle += `<small class="signing-counts">${signingCounts(counts)}</small>`
      if (
        !selected &&
        item.name.toLowerCase() === d.name.toLowerCase() &&
        item.email.toLowerCase() === d.email.toLowerCase()
      )
        source += ' · Different capitalization'
      else if (kind === 'similar' && !selected)
        source +=
          item.name.toLowerCase() === d.name.toLowerCase()
            ? ' · Different email'
            : ' · Different name'
    }
    return `<div id="signingOption-${i}" data-choice="${i}" role="option" aria-posinset="${i + 1}" aria-setsize="${hits.length}" aria-disabled="${!!item.issue}" aria-selected="${i === index}">
      <div><strong><bdi>${escape(label)}</bdi></strong>${selected ? '<span class="signing-current">In draft</span>' : ''}</div>
      ${subtitle}
      <small>${escape(source)}</small>
      ${item.issue ? `<span class="match-none">${escape(item.issue)}</span>` : ''}</div>`
  }
  function draw() {
    start = Math.floor(Math.max(0, index) / size) * size
    const end = Math.min(hits.length, start + size)
    list.innerHTML =
      hits
        .slice(start, end)
        .map((item, i) => row(item, start + i))
        .join('') ||
      `<p>No matching ${keys ? 'keys' : 'identities'}. ${scope?.selectedIndex ? 'Choose ' + filters[0].label + ' or try another search.' : 'Try another search.'}</p>`
    dialog.querySelector('[role="status"]').textContent =
      (hits.length > size
        ? (start + 1).toLocaleString() + '–' + end.toLocaleString() + ' of '
        : '') +
      hits.length.toLocaleString() +
      (hits.length === 1 ? ' result' : ' results')
    for (const button of pages) {
      button.hidden = hits.length <= size
      button.disabled =
        button.dataset.step === '1' ? end >= hits.length : start === 0
    }
    list.scrollTop = 0
  }
  function move(to, filter = false) {
    index = Math.min(Math.max(0, to), hits.length - 1)
    if (filter || index < start || index >= start + size) draw()
    list
      .querySelector('[aria-selected="true"]')
      ?.setAttribute('aria-selected', 'false')
    const option = list.querySelector(`[data-choice="${index}"]`)
    if (!option) return input.removeAttribute('aria-activedescendant')
    option.setAttribute('aria-selected', 'true')
    input.setAttribute('aria-activedescendant', option.id)
    option.scrollIntoView({ block: 'nearest' })
  }
  function filter() {
    if ((kind === 'email' || kind === 'name') && input.value === d[kind]) {
      hits = signingKeys.relatedIdentities(items, kind, input.value)
    } else {
      const group = scope ? filters[scope.selectedIndex].items : items
      hits = signingKeys.search(group, input.value)
    }
    const selected = input.value
      ? -1
      : hits.findIndex((item) => !item.issue && inDraft(item))
    move(selected < 0 ? hits.findIndex((item) => !item.issue) : selected, true)
  }
  function choose(i) {
    const item = hits[i]
    if (!dialog.open || !item || item.issue || model.busy || model.draft !== d)
      return
    if (keys) return chooseLocalKey(dialog, d, item)
    dialog.close()
    chooseIdentity(options.indexOf(item))
  }
  scope?.addEventListener('change', filter)
  details?.addEventListener('change', () => {
    if (reference) reference.hidden = !details.checked
    move(index, true)
    input.focus()
  })
  input.addEventListener('input', filter)
  input.addEventListener('keydown', (event) => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey)
      return
    const steps = { ArrowUp: -1, ArrowDown: 1, PageUp: -size, PageDown: size }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat) choose(index)
    } else if (Object.hasOwn(steps, event.key)) {
      event.preventDefault()
      move(index + steps[event.key])
    }
  })
  list.addEventListener('click', (event) => {
    const item = event.target.closest('[data-choice]')
    if (item) choose(Number(item.dataset.choice))
  })
  for (const button of pages)
    button.addEventListener('click', () => {
      input.focus()
      move(start + Number(button.dataset.step) * size)
    })
  filter()
}
