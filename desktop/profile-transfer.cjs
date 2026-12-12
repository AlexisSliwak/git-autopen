const format = 'git-autopen-signing-profile-v1'
const sshFormat = 'git-autopen-ssh-profile-v1'
const invalid =
  'Invalid signing profile. Choose a Git Autopen profile export and try again.'

function profileExport(profile) {
  if (!profile) throw new Error('Save a signing profile before exporting it.')
  const { name, email, fingerprint, match, encodedProgram } = profile
  const result = fingerprint.startsWith('SHA256:')
    ? { format: sshFormat, name, email, fingerprint, match }
    : { format, name, email, fingerprint, match, encodedProgram }
  profileDraft(result, profile)
  return result
}

// The saved native path is a hint only. It cannot authorize execution. A
// matching, already configured local path can be kept by the Rust engine.
function profileDraft(data, local) {
  const ssh = data?.format === sshFormat
  if (
    ssh
      ? Object.keys(data).length !== 5
      : data?.format !== format || Object.keys(data).length !== 6
  )
    throw new Error(invalid)
  const { name, email, fingerprint, match, encodedProgram } = data
  if (
    ![name, email].every(
      (text) =>
        typeof text === 'string' &&
        text.length <= 4096 &&
        text.length &&
        !/^\p{White_Space}|\p{White_Space}$/u.test(text) &&
        text.isWellFormed() &&
        !/[\p{Cc}<>]/u.test(text),
    ) ||
    !email.includes('@') ||
    !['author', 'committer', 'either'].includes(match) ||
    typeof fingerprint !== 'string'
  )
    throw new Error(invalid)
  if (ssh) {
    if (!/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint))
      throw new Error(invalid)
    return {
      name,
      email,
      fingerprint,
      match,
      mode: local?.fingerprint === fingerprint ? 'ssh-keep' : 'ssh-select',
      importedProgram: 'OpenSSH',
    }
  }
  if (
    !/^(?:[A-F0-9]{40}|[A-F0-9]{64})$/.test(fingerprint) ||
    typeof encodedProgram !== 'string' ||
    !/^(?:unix|windows|utf8):(?:[0-9A-F]{2})+$/.test(encodedProgram)
  )
    throw new Error(invalid)
  const [platform, hex] = encodedProgram.split(':')
  const bytes = Buffer.from(hex, 'hex')
  if (platform === 'windows' && bytes.length % 2) throw new Error(invalid)
  const hint = bytes.toString(platform === 'windows' ? 'utf16le' : 'utf8')
  if (hint.includes('\0')) throw new Error(invalid)
  return {
    name,
    email,
    fingerprint,
    match,
    mode: encodedProgram === local?.encodedProgram ? 'keep' : 'select',
    importedProgram: hint,
  }
}

module.exports = { profileExport, profileDraft }
