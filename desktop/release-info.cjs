// Bump the data contract when a build can no longer read or preserve the
// shared settings, worktree profiles, drafts or pending publication records.
const dataMarker = '<!-- git-autopen-data:3 -->'

const highlights = {
  '0.4.0': [
    'Explore branches, compare file changes and trace lines with Blame.',
    'Review edits to commit messages, identities, dates and signatures together. Undo a rewrite from Backups.',
    'Sign with SSH keys and agents as well as OpenPGP.',
  ],
  '0.5.0': [
    'Switch between Stable and Nightly in Settings → Updates. Update and Restart keeps the same installation and checks that the new version starts.',
    'Resume unfinished work, review individual commit messages and split a commit by selecting changes in the patch.',
    'Find commits, compare files and check signatures faster on large histories.',
    'Customize shortcuts and spelling languages. Press F1 for help with the current task.',
  ],
  nightly: [
    'Update and Restart switches channels in place and checks startup before removing the recovery copy.',
    'Drop a repository folder or open it by path. Inspect tracked changes, and press F1 for help with the current task.',
    'Find older matches, paste commit IDs and Shift-click a diff line number to trace its history.',
    'Undo changes to commit order or split paths. Mark commits viewed as you review edits and signing plans.',
    'Compare saved tips side by side, including changes to messages and identities even when the files match.',
    'Keep unfinished edits when closing or switching repositories. Compare conflicting signing profiles before saving.',
    'Resume a matching history view with your search, selection and comparison pin. Use Go to from any page.',
    'Step through matching lines in a diff. Git Autopen remembers your split or unified layout.',
    'Check spelling in the system language or choose several dictionaries in Settings → Editor.',
    'Import preferences with separate choices for automatic update checks and installer downloads.',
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
