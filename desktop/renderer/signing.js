'use strict'

// Ranking is deterministic. A suggestion populates a draft only. Saving and
// signing tests still require explicit actions and a fresh native key lookup.
const signingKeys = (() => {
  const isSSH = (key) => key.source.startsWith('ssh-')
  const byEmail = (key, email) =>
    !!email &&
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
  function uid(key, email) {
    const labels = key?.label?.split('\n') || []
    const selected =
      labels.find((label) => email && label.endsWith('<' + email + '>')) ||
      labels[0]
    const match = selected?.match(/^(.+?)\s+<([^<>\s]+@[^<>\s]+)>$/)
    return match ? { name: match[1], email: match[2] } : null
  }
  function identities(rows, match) {
    const byName = new Map()
    for (const row of rows) {
      if (
        row.flags?.some((flag) =>
          ['lossy', 'malformed', 'truncated'].includes(flag),
        )
      )
        continue
      const roles = []
      if (match !== 'committer') roles.push([row.author, row.email])
      if (
        match !== 'author' &&
        (match === 'committer' ||
          row.committer !== row.author ||
          row.committerEmail !== row.email)
      )
        roles.push([row.committer, row.committerEmail])
      for (const [name, email] of roles) {
        if (!name || !email?.includes('@') || /[\p{Cc}<>�]/u.test(name + email))
          continue
        const id = name + '\0' + email
        if (!byName.has(id)) byName.set(id, { name, email, count: 0 })
        byName.get(id).count++
      }
    }
    return [...byName.values()].sort((a, b) => b.count - a.count)
  }
  function sources(keys, history) {
    const options = []
    const add = (item, source) => {
      if (
        !item?.name ||
        !item.email ||
        options.some((o) => o.name === item.name && o.email === item.email)
      )
        return
      options.push({ name: item.name, email: item.email, source })
    }
    add(keys, 'Git identity')
    for (const item of history.slice(0, 150)) add(item, item.count + ' loaded')
    for (const key of keys?.keys || []) {
      if (key.issue || isSSH(key)) continue
      for (const label of key.label.split('\n'))
        add(uid({ label }), 'OpenPGP · ' + key.fingerprint.slice(-8))
    }
    return options
  }
  return { isSSH, byEmail, suggest, uid, identities, sources }
})()

if (typeof module !== 'undefined') module.exports = signingKeys

const signerIsSSH = () => model.draft?.mode?.startsWith('ssh-')
function identityOptions() {
  return signingKeys.sources(
    model.keys,
    historyWorkspace.identities(model.draft.match),
  )
}
function identityPicker() {
  const options = identityOptions()
  if (!options.length) return ''
  return `<select id="identityPicker" aria-label="Use an identity from Git, loaded history or your OpenPGP keys"><option value="">Fill identity from…</option>${options.map(({ source, name, email }, i) => `<option value="${i}">${escape(name)} &lt;${escape(email)}&gt; · ${escape(source)}</option>`).join('')}</select>`
}
function chooseIdentity(index) {
  const option = identityOptions()[index]
  if (!option) return
  const d = model.draft
  d.name = option.name
  d.email = option.email
  if (!d.fingerprint && model.keys) {
    const candidates = model.keys.keys.filter(
      (k) => signingKeys.isSSH(k) === signerIsSSH(),
    )
    useSigningKey(
      signingKeys.suggest(
        candidates,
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
  const history = historyWorkspace.identities(d.match)
  if (!history.length || !d.name || !d.email)
    return 'Match the exact historical name and email.'
  const count =
    history.find((item) => item.name === d.name && item.email === d.email)
      ?.count || 0
  return `<strong class="${count ? 'match-some' : 'match-none'}">${count.toLocaleString()} loaded commit${count === 1 ? '' : 's'} match${count === 1 ? 'es' : ''}</strong> · Preview checks the full branch.`
}
function currentKey() {
  const d = model.draft
  return model.keys?.keys.find(
    (key) =>
      key.fingerprint === d.fingerprint &&
      signingKeys.isSSH(key) === signerIsSSH(),
  )
}
function useSigningKey(key, automatic = false) {
  const d = model.draft
  if (!key || key.issue) return
  const ssh = signingKeys.isSSH(key)
  if (ssh) {
    if (!signerIsSSH()) d.gpgMode = d.mode
    d.mode = key.source
  } else if (signerIsSSH()) d.mode = d.gpgMode || 'auto'
  d.fingerprint = key.fingerprint
  const identity = signingKeys.uid(key, d.email)
  if (!d.name && !d.email && identity && !ssh) Object.assign(d, identity)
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
  model.proof = ''
  if (picked) {
    const key = data.keys.find(signingKeys.isSSH)
    if (!key || key.issue)
      throw new Error(key?.issue || 'Choose a readable SSH public key.')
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
  model.keys = data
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
function keyInformation() {
  const d = model.draft,
    key = currentKey(),
    ssh = signerIsSSH()
  const uid = signingKeys.uid(key, d.email)
  const notices = []
  if (model.proof === JSON.stringify(d))
    notices.push(
      `<div class="key-proof">${icon('shield-check')} Test signature verified locally</div>`,
    )
  if (d.mode === 'ssh-keep') {
    const agent = model.repo.profile?.encodedProgram === 'ssh:agent'
    notices.push(
      `<p class="hint trusted-program">Saved source · ${escape(model.repo.profile?.program)}</p>`,
    )
    if (key && !key.issue && (key.source === 'ssh-agent') !== agent)
      notices.push(
        `<button class="link" type="button" data-action="useDiscovered">Use the matching ${agent ? 'local key pair' : 'SSH agent key'} instead</button>`,
      )
  }
  if (ssh && model.keys && d.mode === 'ssh-select' && d.fingerprint && !key)
    notices.push(
      '<p class="key-warning">The matching key was not found. Unlock your SSH agent or choose the matching .pub file.</p>',
    )
  if (key && !ssh && d.email && uid && !signingKeys.byEmail(key, d.email))
    notices.push(
      `<p class="key-warning">This email is missing from the key’s user IDs. GitHub checks the commit’s committer email against the GPG key and your verified account emails.</p>`,
    )
  if (key && !ssh && uid && (d.name !== uid.name || d.email !== uid.email))
    notices.push(
      `<button class="link" type="button" data-action="keyIdentity">Use ${escape(uid.name)} &lt;${escape(uid.email)}&gt;</button>`,
    )
  if (ssh)
    notices.push(
      `<p class="hint">Register the public key as a signing key with your Git host. Use your SSH agent for passphrases and security keys.</p>`,
    )
  if (d.fingerprint && !['select', 'ssh-select'].includes(d.mode))
    notices.push(
      `<button type="button" class="link public-copy" data-action="copyPublicKey">${icon('copy')}Copy public key</button>`,
    )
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
  const key = currentKey()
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
  const source =
    key?.source === 'ssh-agent'
      ? 'Agent'
      : ssh
        ? key?.issue
          ? 'Public file'
          : 'Key pair'
        : 'Keyring'
  const issue = ssh ? data?.sshIssue : data?.gpgIssue
  const choice = (kind, label) =>
    `<button type="button" aria-pressed="${(kind === 'ssh') === ssh}" data-keytype="${kind}">${icon(kind === 'ssh' ? 'key-round' : 'fingerprint')}${label}<span>${(data?.keys || []).filter((k) => !k.issue && signingKeys.isSSH(k) === (kind === 'ssh')).length}</span></button>`
  return `<div class="pad key-controls">
    <div class="key-bar"><div class="method-switch">${choice('gpg', 'OpenPGP')}${choice('ssh', 'SSH')}</div>
      <button type="button" class="link find-key" data-action="keys">${icon('refresh-cw')}Find local keys</button></div>
    <label for="localKey">Available signing keys</label>
    <div class="keyline"><select id="localKey"><option value="">${!data ? 'Find local keys to choose a key…' : available.length ? 'Select a signing key…' : 'No usable keys found'}</option>${keys.map((k) => `<option value="${escape(k.fingerprint)}" ${k.issue ? 'disabled' : ''} ${d.fingerprint === k.fingerprint ? 'selected' : ''}>${escape([k.preferred ? 'Git default' : '', k.label.split('\n')[0] || k.algorithm, k.source === 'ssh-agent' ? 'SSH agent' : '', k.fingerprint.slice(-12), k.issue].filter(Boolean).join(' · '))}</option>`).join('')}</select>${ssh ? button('publicKey', 'Choose .pub…', null) : ''}</div>
    ${key ? `<p class="key-caption">${escape([source, key.algorithm, key.preferred ? 'Git default' : '', key.issue].filter(Boolean).join(' · '))}</p>` : ''}
    ${data && !available.length ? `<p class="key-warning">${escape(issue || (ssh ? 'Unlock an SSH agent, or choose a .pub file beside its matching private key.' : 'No usable signing keys in this keyring. Check the selected GnuPG installation, expiration and signing subkeys.'))}</p>` : ''}
    ${ssh && data?.sshProgram ? `<details class="agent-hint"><summary>OpenSSH and agent status</summary><p class="hint trusted-program">${escape(data.sshProgram)}</p>${issue && available.length ? `<p class="hint">${escape(issue)}</p>` : ''}</details>` : ''}
    <div class="key-meta">
      <div><label for="fingerprint">${ssh ? 'SSH fingerprint' : 'Primary key fingerprint'}</label>
      <input class="mono" id="fingerprint" name="fingerprint" required maxlength="256" ${ssh ? 'readonly' : ''} placeholder="${ssh ? 'Select a public key above' : '40 or 64 hexadecimal characters'}" value="${escape(d.fingerprint)}"></div>
      ${ssh ? '' : `<div><label for="programMode">GnuPG executable</label><div class="keyline"><select id="programMode" name="mode">${options.map(([value, label]) => `<option value="${value}" ${d.mode === value ? 'selected' : ''}>${escape(label)}</option>`).join('')}</select>${button('program', 'Browse…', null)}</div><p class="hint trusted-program">${escape(hint[d.mode])}</p></div>`}
    </div><div id="keyInfo">${keyInformation()}</div>
  </div>`
}
function selectKeyType(method) {
  const d = model.draft
  if ((method === 'ssh') === signerIsSSH()) return
  if (!signerIsSSH()) d.gpgMode = d.mode
  d.mode = method === 'ssh' ? 'ssh-select' : d.gpgMode || 'auto'
  d.fingerprint = ''
  const options =
    model.keys?.keys.filter(
      (key) => signingKeys.isSSH(key) === signerIsSSH(),
    ) || []
  useSigningKey(
    signingKeys.suggest(options, d.email, method === 'ssh' ? 'ssh' : 'openpgp'),
    true,
  )
  markDraftEdited()
  render()
  content.querySelector('[data-keytype="' + method + '"]').focus()
}
