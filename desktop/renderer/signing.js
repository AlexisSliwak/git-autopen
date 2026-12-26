'use strict'

// Ranking is deterministic. A suggestion populates a draft only. Saving and
// signing tests still require explicit actions and a fresh native key lookup.
const signingKeys = (() => {
  const isSSH = (key) => key.source.startsWith('ssh-')
  const byEmail = (key, email) =>
    !!email?.includes('@') &&
    key.label
      .split('\n')
      .some((uid) => uid === email || uid.endsWith('<' + email + '>'))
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
  // History replaces its row array on refresh or pagination. Reuse the
  // current tally while the same profile is edited, tested or redisplayed.
  const tallies = new WeakMap()
  function identities(rows, match) {
    const cached = tallies.get(rows)
    if (cached && cached.match === match && cached.length === rows.length)
      return cached.values
    const byName = new Map()
    function add(name, email) {
      if (!name || !email) return
      const id = name + '\0' + email
      const existing = byName.get(id)
      if (existing) existing.count++
      else if (usableIdentity(name, email))
        byName.set(id, { name, email, count: 1 })
    }
    for (const row of rows) {
      if (
        row.flags?.some((flag) =>
          ['lossy', 'malformed', 'truncated'].includes(flag),
        )
      )
        continue
      if (match !== 'committer') add(row.author, row.email)
      if (
        match !== 'author' &&
        (match === 'committer' ||
          row.committer !== row.author ||
          row.committerEmail !== row.email)
      )
        add(row.committer, row.committerEmail)
    }
    const values = [...byName.values()].sort((a, b) => b.count - a.count)
    tallies.set(rows, { length: rows.length, match, values })
    return values
  }
  function sources(keys, history) {
    const options = new Map()
    function add({ name, email, count }, source) {
      const id = name + '\0' + email
      const option = options.get(id)
      if (!option) options.set(id, { name, email, count, source })
      else if (count) {
        option.count = count
        option.source += ' · ' + source
      } else if (!option.source.includes('OpenPGP'))
        option.source += ' · OpenPGP'
    }
    if (usableIdentity(keys?.name, keys?.email)) add(keys, 'Git identity')
    for (const item of history) add(item, item.count + ' loaded')
    for (const key of keys?.keys || []) {
      for (const identity of userIds(key))
        add(identity, 'OpenPGP · ' + key.fingerprint.slice(-8))
    }
    return [...options.values()]
  }

  // Mirror native OpenPGP input syntax for display and comparison only.
  // Keep the draft as typed, and never fold the case of SSH fingerprints.
  function fingerprint(value, ssh) {
    if (ssh) return /^SHA256:[A-Za-z0-9+/]{43}$/.test(value) ? value : ''
    const hex = value.replace(/[\t\n\f\r ]/g, '').replace(/^0x/i, '')
    return /^(?:[A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$/.test(hex)
      ? hex.toUpperCase()
      : ''
  }
  function source(key) {
    return {
      'ssh-agent': 'SSH agent',
      'ssh-file': key.issue ? 'Public file' : 'Local key pair',
      'ssh-pick': 'Chosen .pub file',
      gpg: 'GnuPG keyring',
    }[key.source]
  }
  function search(items, query) {
    const term = query.trim()
    if (!term) return items
    const complete = fingerprint(term, false)
    const sshQuery = /^sha256:/i.test(term)
    const lower = term.toLowerCase()
    return items.filter((item) => {
      if (!item.fingerprint)
        return (
          item.name.toLowerCase().includes(lower) ||
          item.email.toLowerCase().includes(lower) ||
          item.source.toLowerCase().includes(lower) ||
          (lower.includes('<') &&
            (item.name + ' <' + item.email + '>').toLowerCase().includes(lower))
        )
      // A pasted fingerprint must not match a different key's label or comment.
      if (sshQuery) return item.fingerprint.startsWith(term)
      if (complete) return item.fingerprint === complete
      return (
        item.fingerprint.includes(isSSH(item) ? term : term.toUpperCase()) ||
        [
          item.label,
          item.algorithm,
          source(item),
          item.issue,
          item.preferred ? 'Git default' : '',
        ].some((value) => value?.toLowerCase().includes(lower))
      )
    })
  }
  return {
    isSSH,
    byEmail,
    suggest,
    uid,
    userIds,
    identities,
    sources,
    identityIssue,
    fingerprint,
    source,
    search,
  }
})()

if (typeof module !== 'undefined') module.exports = signingKeys

const signerIsSSH = () => model.draft?.mode?.startsWith('ssh-')
// Keep UI-only choices out of the profile, proof and recovery snapshot. A new
// draft or repository starts with no previous choices.
const signingIdentities = new WeakMap()
const previousSigner = new WeakMap()

function signingSearchButton(kind, label) {
  return `<button type="button" class="link signing-search" data-signing="${kind}" aria-haspopup="dialog">${glyph('search')}${label}</button>`
}
function identityPicker() {
  const history = historyWorkspace.identities(model.draft.match)
  let list = signingIdentities.get(model.draft)
  if (!list || list.history !== history || list.keys !== model.keys) {
    const counts = new Map(),
      names = new Set(),
      emails = new Set()
    for (const { name, email, count } of history) {
      counts.set(name + '\0' + email, count)
      names.add(name)
      emails.add(email)
    }
    list = {
      options: signingKeys.sources(model.keys, history),
      history,
      keys: model.keys,
      counts,
      names,
      emails,
    }
    signingIdentities.set(model.draft, list)
  }
  const { options } = list
  if (!options.length) return ''
  // Keep the native menu short. Search includes every loaded identity.
  return `<div class="identity-choices">
    <div class="signing-label"><label for="identityPicker">Fill identity from…</label>${signingSearchButton('identities', options.length > 150 ? 'Search all ' + options.length.toLocaleString() : 'Search identities')}</div>
    <select id="identityPicker" aria-label="Use an identity from Git, loaded history or your OpenPGP keys"><option value="">Choose a name and email…</option>${options
      .slice(0, 150)
      .map(
        ({ source, name, email }, i) =>
          `<option value="${i}">${escape(name)} &lt;${escape(email)}&gt; · ${escape(source)}</option>`,
      )
      .join('')}</select></div>`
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
  const issue = signingKeys.identityIssue(d.name, d.email)
  if (issue)
    return `<span class="${!d.name || !d.email ? '' : 'match-none'}">${issue}</span>`
  const { counts, names, emails } = signingIdentities.get(d)
  if (!counts.size)
    return 'Name and email must both match exactly. Load commits in History to see a count.'
  const count = counts.get(d.name + '\0' + d.email) || 0
  const sameEmail = !count && emails.has(d.email)
  const sameName = !count && !sameEmail && names.has(d.name)
  const nearby =
    sameEmail || sameName
      ? `<button type="button" class="link" data-signing="${sameEmail ? 'email' : 'name'}" aria-haspopup="dialog">See other ${sameEmail ? 'names for this email' : 'emails for this name'}</button>`
      : ''
  return `<strong class="${count ? 'match-some' : 'match-none'}">${count.toLocaleString()} loaded commit${count === 1 ? '' : 's'} match${count === 1 ? 'es' : ''}</strong>
  <span>Both fields must match exactly. Preview checks the full branch.</span>${nearby}`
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
  if (field.id === 'fingerprint') {
    form.querySelector('#localKey').value = currentKey()?.fingerprint || ''
    form.querySelector('[data-signing=compare]').hidden =
      !signingKeys.fingerprint(field.value, signerIsSSH())
  }
  form.querySelector('#keyInfo').innerHTML = keyInformation()
  if (field.name === 'name' || field.name === 'email')
    form.querySelector('#identityMatches').innerHTML = identityMatches()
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
      `<button type="button" class="link public-copy" data-action="copyPublicKey">${icon('copy')}Copy public key</button>`,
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
      k.label.split('\n')[0] || k.algorithm,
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
    <div class="signing-label"><label for="localKey">Available signing keys</label>${keys.length ? signingSearchButton('keys', 'Search keys') : ''}</div>
    <div class="keyline"><select id="localKey"><option value="" disabled ${!key ? 'selected' : ''}>${empty}</option>${keys.map(option).join('')}</select>${ssh ? button('publicKey', 'Choose .pub…', null) : ''}</div>
    ${data && !available.length ? `<p class="key-warning">${escape(issue || (ssh ? 'Unlock an SSH agent, or choose a .pub file beside its matching private key.' : 'No usable signing keys in this keyring. Check the selected GnuPG installation, expiration and signing subkeys.'))}</p>` : ''}
    ${ssh && data?.sshProgram ? `<details class="agent-hint"><summary>OpenSSH and agent status${issue && available.length ? ' · Check agent' : ''}</summary><p class="hint trusted-program">${escape(data.sshProgram)}</p>${issue && available.length ? `<p class="key-warning">${escape(issue)}</p>` : ''}<p class="hint">Use your agent for passphrases and security keys. After unlocking it, choose Find local keys.</p></details>` : ''}
    <div class="key-meta">
      <div><div class="signing-label"><label for="fingerprint">${ssh ? 'SSH fingerprint' : 'Primary key fingerprint'}</label>
      <button type="button" class="link" data-signing="compare" aria-haspopup="dialog" ${signingKeys.fingerprint(d.fingerprint, ssh) ? '' : 'hidden'}>Compare fingerprint</button></div>
      <input class="mono" id="fingerprint" name="fingerprint" required aria-describedby="keyInfo" maxlength="256" ${ssh ? 'readonly' : ''} placeholder="${ssh ? 'Select a public key above' : '40 or 64 hexadecimal characters'}" value="${escape(d.fingerprint)}" autocomplete="off" spellcheck="false"></div>
      ${ssh ? '' : `<div><label for="programMode">GnuPG executable</label><div class="keyline"><select id="programMode" name="mode">${options.map(([value, label]) => `<option value="${value}" ${d.mode === value ? 'selected' : ''}>${escape(label)}</option>`).join('')}</select>${button('program', 'Browse…', null)}</div><p class="hint trusted-program">${escape(hint[d.mode])}</p>${otherProgram ? '<p class="key-warning">The listed GnuPG path differs from this selection. Choose Find local keys to refresh it.</p>' : ''}</div>`}
    </div><div id="keyInfo">${keyInformation()}</div>
  </div>`
}

function selectKeyType(method) {
  const d = model.draft
  if ((method === 'ssh') === signerIsSSH()) return
  const previous = previousSigner.get(d)
  const saved = JSON.stringify(model.repo.profile)
  previousSigner.set(d, {
    mode: d.mode,
    fingerprint: d.fingerprint,
    saved,
  })
  if (!signerIsSSH()) d.gpgMode = d.mode
  d.mode = method === 'ssh' ? 'ssh-select' : d.gpgMode || 'auto'
  d.fingerprint = ''
  if (previous) {
    d.fingerprint = previous.fingerprint
    // A saved binding belongs only to the profile it came from.
    if (previous.mode === 'keep' && d.gpgMode !== 'keep') d.mode = 'select'
    if (
      method === 'ssh' &&
      (previous.mode !== 'ssh-keep' || previous.saved === saved)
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
  const dialog = document.createElement('dialog')
  dialog.id = 'signingDialog'
  dialog.setAttribute('aria-labelledby', 'signingTitle')
  const key = kind === 'keys' || kind === 'keyEmail'
  const compare = kind === 'compare'
  const method = signerIsSSH() ? 'SSH' : 'OpenPGP'
  const title = compare
    ? 'Compare fingerprint'
    : key
      ? 'Choose an ' + method + ' key'
      : kind === 'userIds'
        ? 'Choose an OpenPGP user ID'
        : 'Choose a commit identity'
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
  else signingResults(dialog, kind)
  dialog.showModal()
  dialog.querySelector('input').focus()
  dialog
    .querySelector('[aria-selected="true"]')
    ?.scrollIntoView({ block: 'nearest' })
}

function compareFingerprint(dialog) {
  const ssh = signerIsSSH()
  const id = signingKeys.fingerprint(model.draft.fingerprint, ssh)
  dialog.insertAdjacentHTML(
    'beforeend',
    `<div class="signing-compare">
    <p class="compare-label">Fingerprint in this draft</p><code>${escape(id)}</code>
    <label for="trustedFingerprint">Fingerprint from a trusted source</label>
    <input id="trustedFingerprint" class="mono" autocomplete="off" spellcheck="false" maxlength="256" autofocus placeholder="${ssh ? 'SHA256:…' : '40 or 64 hexadecimal digits'}">
    <p id="fingerprintResult" role="status"></p>
    <p>${ssh ? 'SSH fingerprints are case-sensitive.' : 'OpenPGP accepts grouped digits and a leading 0x.'} Closing this comparison clears your entry.</p>
  </div>`,
  )
  const input = dialog.querySelector('input')
  const result = dialog.querySelector('#fingerprintResult')
  input.addEventListener('input', () => {
    const value = input.value.trim()
    const expected = signingKeys.fingerprint(value, ssh)
    result.className = !value
      ? ''
      : expected && expected === id
        ? 'match-some'
        : 'match-none'
    result.textContent = !value
      ? ''
      : !expected
        ? 'Enter the complete ' +
          (ssh ? 'SHA256: fingerprint.' : 'primary fingerprint.')
        : expected === id
          ? 'Full fingerprints match. Use Test signing to check local access.'
          : 'Fingerprints differ. Check your key selection before signing.'
  })
}

function signingResults(dialog, kind) {
  const d = model.draft
  const keys = kind === 'keys' || kind === 'keyEmail'
  const options = signingIdentities.get(d).options
  const current = currentKey()
  let items = options
  if (keys)
    items = model.keys.keys.filter(
      (key) => signingKeys.isSSH(key) === signerIsSSH(),
    )
  if (kind === 'userIds') {
    const ids = new Set(
      signingKeys
        .userIds(current)
        .map(({ name, email }) => name + '\0' + email),
    )
    items = options.filter(({ name, email }) => ids.has(name + '\0' + email))
  }
  const prompt = keys
    ? 'Search by fingerprint, user ID, comment or source'
    : 'Search by name, email or source'
  const help = keys
    ? 'Check the full fingerprint against a trusted copy.'
    : 'Fills both fields exactly. Counts reflect the loaded history and match rule.'
  dialog.insertAdjacentHTML(
    'beforeend',
    `<div class="signing-filter">
    <input type="search" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls="signingResults" id="signingQuery" aria-label="${prompt}" placeholder="${prompt}…" spellcheck="false" autocomplete="off" maxlength="4096" autofocus>
    <div class="signing-count"><span role="status"></span><span>${help}</span></div></div>
    <div id="signingResults" role="listbox" aria-labelledby="signingTitle"></div>
    <div class="signing-pager"><kbd>↑ ↓</kbd> Navigate <kbd>Enter</kbd> Choose <kbd>Esc</kbd> Cancel
    <div class="grow"></div><button type="button" class="button mini" data-step="-1">Previous</button><button type="button" class="button mini" data-step="1">Next</button></div>`,
  )
  const input = dialog.querySelector('input')
  const list = dialog.querySelector('#signingResults')
  const pages = dialog.querySelectorAll('[data-step]')
  const size = 40
  let hits, index, start
  if (kind === 'email' || kind === 'name') input.value = d[kind]
  if (kind === 'keyEmail') input.value = d.email
  const inDraft = (item) =>
    keys
      ? item === current && (!signerIsSSH() || item.source === sshSource())
      : item.name === d.name && item.email === d.email
  function row(item, i) {
    const selected = inDraft(item)
    let label, subtitle, source
    if (keys) {
      const labels = item.label.split('\n')
      const term = input.value.trim().toLowerCase()
      label =
        labels.find((value) => term && value.toLowerCase().includes(term)) ||
        labels[0] ||
        item.algorithm
      subtitle = `<code>${escape(item.fingerprint)}</code>`
      source = signingKeyDetails(item)
    } else {
      label = item.name
      subtitle = `<bdi>${escape(item.email)}</bdi>`
      source = item.source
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
      `<p>No matching ${keys ? 'keys' : 'identities'}. Try another search.</p>`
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
      hits = items.filter((item) => item.count && item[kind] === input.value)
    } else if (kind === 'keyEmail' && input.value === d.email) {
      hits = items.filter(
        (item) => !item.issue && signingKeys.byEmail(item, d.email),
      )
    } else hits = signingKeys.search(items, input.value)
    const selected = input.value
      ? -1
      : hits.findIndex((item) => !item.issue && inDraft(item))
    move(selected < 0 ? hits.findIndex((item) => !item.issue) : selected, true)
  }
  function choose(i) {
    const item = hits[i]
    if (!item || item.issue || model.busy || model.draft !== d) return
    dialog.close()
    if (!keys) return chooseIdentity(options.indexOf(item))
    useSigningKey(item)
    render()
    content.querySelector('#localKey').focus()
  }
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
