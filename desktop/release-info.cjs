// Bump the data contract when a build can no longer read or preserve the
// shared settings, worktree profiles, drafts or pending publication records.
const dataMarker = '<!-- git-autopen-data:2 -->'

const highlights = {
  '0.4.0': [
    'Explore branches, compare file changes and trace lines with Blame.',
    'Review edits to commit messages, identities, dates and signatures together. Undo a rewrite from Backups.',
    'Sign with SSH keys and agents as well as OpenPGP.',
  ],
  nightly: [
    'Browse refs and compare a pinned commit across branches. Review proposed changes beside their impact on the branch.',
    'Recover unfinished history edits and signing profiles after an interruption. Review recovered work before saving.',
    'Choose whether to check for releases or download installers in the background. Review changes here before installing.',
  ],
}

function whatsNew(version) {
  const entries =
    highlights[version.includes('-nightly.') ? 'nightly' : version]
  if (!entries) throw new Error('Add What’s New for Git Autopen ' + version)
  return entries.join('\n\n')
}

function releaseInfo(body) {
  const text = typeof body === 'string' ? body.replaceAll('\r\n', '\n') : ''
  const key = 'git-autopen-data:'
  const compatible =
    text.indexOf(key) === text.lastIndexOf(key) &&
    ('\n' + text + '\n').includes('\n' + dataMarker + '\n')
  // Never interpret GitHub Markdown or insert remote markup in the window.
  const heading = /^## What[’']s new[ \t]*$/im.exec(text)
  const section = heading ? text.slice(heading.index + heading[0].length) : text
  const summary = section.split(/^## /m, 1)[0].replaceAll(dataMarker, '').trim()
  const notes =
    summary.length > 16000
      ? summary.slice(0, 16000) + '\n\nSee All releases for the complete notes.'
      : summary || 'No summary was published. See All releases for details.'
  return { compatible, notes }
}

module.exports = { dataMarker, whatsNew, releaseInfo }
