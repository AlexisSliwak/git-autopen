// Pure release decisions are shared by the Actions planner and local packages.
const { execFileSync } = require('node:child_process')
const { appendFileSync, readdirSync, statSync } = require('node:fs')
const path = require('node:path')
const manifest = require('../package.json')
const { dataMarker, whatsNew } = require('../desktop/release-info.cjs')

function nextPatch(version) {
  const parts = version.split('.')
  if (parts.length !== 3 || parts.some((part) => !/^(0|[1-9]\d*)$/.test(part)))
    throw new Error('Use a stable major.minor.patch manifest version.')
  const [major, minor, patch] = parts
  return [major, minor, BigInt(patch) + 1n].join('.')
}

function nightlyVersion(base, date, number) {
  if (!/^[1-9]\d*$/.test(number)) throw new Error('Invalid nightly run number.')
  const day = date.toISOString().slice(0, 10).replaceAll('-', '')
  return [nextPatch(base) + '-nightly', day, number].join('.')
}

function packageIdentity(version = manifest.version) {
  if (version === manifest.version)
    return {
      name: manifest.name,
      productName: manifest.productName,
      appId: manifest.build.appId,
      desktopName: manifest.desktopName,
      version,
    }
  const match =
    /^(\d+\.\d+\.\d+)-nightly\.(\d{4})(\d\d)(\d\d)\.([1-9]\d*)$/.exec(version)
  if (!match)
    throw new Error('Expected the manifest version or a dated nightly version.')
  const [, , year, month, day, number] = match
  const date = new Date(year + '-' + month + '-' + day + 'T00:00:00Z')
  if (
    Number.isNaN(date.valueOf()) ||
    nightlyVersion(manifest.version, date, number) !== version
  )
    throw new Error(
      'Nightly version does not match the next patch and a valid UTC date.',
    )
  const appId = manifest.build.appId + '.nightly'
  return {
    name: 'git-autopen-nightly',
    productName: manifest.productName + ' Nightly',
    appId,
    desktopName: appId + '.desktop',
    version,
  }
}

function releasePlan({ event, ref, run, date, versions, published }) {
  const [base] = versions
  if (versions.some((version) => version !== base))
    throw new Error('The Rust, desktop and lockfile versions must match.')
  nextPatch(base)
  if (event === 'push') {
    if (ref !== 'refs/tags/v' + base)
      throw new Error('Stable tag does not match v' + base)
    return { channel: 'stable', version: base, publish: true }
  }
  if (
    !['workflow_dispatch', 'schedule'].includes(event) ||
    ref !== 'refs/heads/main'
  )
    throw new Error('Only main can publish a nightly.')
  return {
    channel: 'nightly',
    version: nightlyVersion(base, date, run),
    publish: event === 'workflow_dispatch' || !published,
  }
}

const installers = {
  'win-x64.exe': 'Windows x64 (.exe)',
  'mac-arm64.pkg': 'macOS Apple silicon (.pkg)',
  'mac-x64.pkg': 'macOS Intel (.pkg)',
  'linux-amd64.deb': 'Debian / Ubuntu x64 (.deb)',
  'linux-arm64.deb': 'Debian / Ubuntu ARM64 (.deb)',
  'linux-x86_64.rpm': 'Fedora x64 (.rpm)',
  'linux-aarch64.rpm': 'Fedora ARM64 (.rpm)',
}

function installerFiles(version) {
  return Object.entries(installers).map(([suffix, label]) => ({
    name: `git-autopen-${version}-${suffix}`,
    label,
  }))
}

function expectedAssets(version) {
  return installerFiles(version).map(({ name }) => name)
}

function installerNotes(version, repository) {
  packageIdentity(version)
  const base = repository + '/releases/download/v' + version + '/'
  const links = installerFiles(version).map(
    ({ name, label }) => `- [${label}](${base}${name})`,
  )
  return [
    '## Install Git Autopen',
    '',
    'Choose your installer below. GitHub’s source archives are for developers.',
    '',
    ...links,
    '',
    'Verify your download with [SHA256SUMS](' +
      base +
      'SHA256SUMS) before opening it.',
    '',
    dataMarker,
    '## What’s new',
    '',
    whatsNew(version),
    '',
    '## Release details',
    '',
  ].join('\n')
}

function verifyAssets(directory, version) {
  packageIdentity(version)
  const expected = expectedAssets(version)
  const found = readdirSync(directory)
  if (
    found.length !== expected.length ||
    expected.some((name) => !found.includes(name))
  )
    throw new Error(
      'Incomplete or unexpected release assets. Expected ' +
        expected.join(', ') +
        '. Found ' +
        found.join(', '),
    )
  for (const name of found) {
    const file = statSync(path.join(directory, name))
    if (!file.isFile() || file.size === 0)
      throw new Error('Empty or invalid asset ' + name)
  }
}

function plan(env) {
  const lock = require('../package-lock.json')
  const metadata = JSON.parse(
    execFileSync(
      'cargo',
      ['metadata', '--locked', '--format-version', '1', '--no-deps'],
      { encoding: 'utf8' },
    ),
  )
  const rust = metadata.packages.find((pkg) => pkg.name === 'git-autopen')
  const result = releasePlan({
    event: env.GITHUB_EVENT_NAME,
    ref: env.GITHUB_REF,
    date: new Date(),
    run: env.GITHUB_RUN_NUMBER,
    versions: [
      manifest.version,
      lock.version,
      lock.packages[''].version,
      rust?.version,
    ],
    published: env.NIGHTLY_PUBLISHED === 'true',
  })
  const outputs = { ...result, tag: 'v' + result.version }
  if (result.channel === 'stable') {
    const notes = 'docs/releases/' + outputs.tag + '.md'
    if (!statSync(notes).size)
      throw new Error('Missing release notes for ' + outputs.tag)
  }
  for (const [key, value] of Object.entries(outputs))
    appendFileSync(env.GITHUB_OUTPUT, key + '=' + value + '\n')
  console.log(
    result.publish
      ? 'Building ' + outputs.tag
      : 'A published nightly already covers this commit.',
  )
}

if (require.main === module) {
  if (process.argv[2] === 'plan') plan(process.env)
  else if (process.argv[2] === 'verify' && process.argv[3])
    verifyAssets('dist', process.argv[3])
  else if (
    process.argv[2] === 'installers' &&
    process.argv[3] &&
    process.argv[4]
  )
    console.log(installerNotes(process.argv[3], process.argv[4]))
  else
    throw new Error(
      'Specify plan, verify <version> or installers <version> <repository URL>.',
    )
}

module.exports = {
  releasePlan,
  packageIdentity,
  expectedAssets,
  installerNotes,
  verifyAssets,
}
