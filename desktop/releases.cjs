const { createHash } = require('node:crypto')
const { createReadStream, existsSync, readFileSync } = require('node:fs')
const {
  lstat,
  mkdir,
  mkdtemp,
  open,
  rename,
  rmdir,
  unlink,
} = require('node:fs/promises')
const path = require('node:path')
const { releaseInfo } = require('./release-info.cjs')

const project = 'AlexisSliwak/git-autopen'
const repo = 'https://github.com/' + project
const api = 'https://api.github.com/repos/' + project + '/releases'
class ReleaseError extends Error {}
const maxAsset = 512 * 1024 * 1024
const invalid =
  'GitHub did not return a complete release for this device. Try again later or check the releases page.'
const integrity =
  'This download did not match the published SHA-256 or file size. Retry the download or check the releases page.'
const offline =
  'GitHub could not be reached. Check your connection and try again. Local signing is still available.'

function versionNumbers(version) {
  if (typeof version !== 'string' || version.length > 96) return null
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-nightly\.(\d{8})\.([1-9]\d*))?$/.exec(
      version,
    )
  if (!match) return null
  if (match[4]) {
    const day = match[4].replace(/(....)(..)(..)/, '$1-$2-$3')
    const date = new Date(day + 'T00:00:00Z')
    if (Number.isNaN(date.valueOf()) || !date.toISOString().startsWith(day))
      return null
  }
  return match.slice(1).map((n) => BigInt(n || 0))
}

function newer(a, b) {
  const first = versionNumbers(a)
  const second = versionNumbers(b)
  if (!first || !second) throw new ReleaseError(invalid)
  for (let i = 0; i < first.length; i++) {
    if (first[i] !== second[i]) return first[i] > second[i]
  }
  return false
}

function linuxPackageType(resources) {
  // Only development runs lack an installed package. A machine can have
  // both package managers, so installed builds must use their own marker.
  if (!resources) {
    if (existsSync('/etc/debian_version')) return 'deb'
    if (existsSync('/usr/bin/rpm')) return 'rpm'
    return null
  }
  try {
    const type = readFileSync(path.join(resources, 'package-type'), 'utf8')
    if (type === 'deb' || type === 'rpm') return type
  } catch {
    // Keep the workspace usable even if the installation is incomplete.
  }
  return null
}

function assetSuffix({ platform, arch, packageType }) {
  if (platform === 'win32' && arch === 'x64') return 'win-x64.exe'
  if (['arm64', 'x64'].includes(arch)) {
    if (platform === 'darwin') return 'mac-' + arch + '.pkg'
    if (platform === 'linux') {
      if (packageType === 'deb')
        return arch === 'x64' ? 'linux-amd64.deb' : 'linux-arm64.deb'
      if (packageType === 'rpm')
        return arch === 'x64' ? 'linux-x86_64.rpm' : 'linux-aarch64.rpm'
      throw new ReleaseError(
        'Could not identify the installed Linux package. Choose the correct installer on the releases page.',
      )
    }
  }
  throw new ReleaseError(
    'No package is published for this platform. Check the releases page for supported devices.',
  )
}

function matches(release, channel) {
  return (
    release?.draft === false &&
    release.prerelease === (channel === 'nightly') &&
    typeof release.tag_name === 'string' &&
    release.tag_name.startsWith('v') &&
    versionNumbers(release.tag_name.slice(1)) &&
    release.tag_name.includes('-nightly.') === (channel === 'nightly')
  )
}

function selectRelease(releases, channel, device, installed) {
  let latest
  for (const release of releases) {
    if (!matches(release, channel)) continue
    if (!latest || newer(release.tag_name.slice(1), latest.tag_name.slice(1)))
      latest = release
  }
  if (!latest) throw new ReleaseError(invalid)
  const version = latest.tag_name.slice(1)
  // Earlier releases can have a different installer matrix. A current build
  // needs no asset, and an incompatible switch must explain the data risk.
  if (
    installed &&
    installed.includes('-nightly.') === latest.prerelease &&
    !newer(version, installed)
  )
    return { version }
  const info = releaseInfo(latest.body)
  if (installed && !info.compatible) return { version, ...info }
  if (!Array.isArray(latest.assets)) throw new ReleaseError(invalid)
  const suffix = assetSuffix(device)
  const name = 'git-autopen-' + version + '-' + suffix
  const url = repo + '/releases/download/v' + version + '/' + name
  const files = latest.assets.filter((asset) => asset?.name === name)
  const asset = files[0]
  if (
    files.length !== 1 ||
    asset.state !== 'uploaded' ||
    asset.browser_download_url !== url ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > maxAsset ||
    typeof asset.digest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/.test(asset.digest)
  )
    throw new ReleaseError(invalid)
  return {
    version,
    ...info,
    name,
    size: asset.size,
    sha256: asset.digest.slice(7),
    url,
  }
}

async function request(fetch, url, signal, asset = false) {
  for (let redirects = 0; redirects < 4; redirects++) {
    const response = await fetch(url, {
      signal,
      redirect: 'manual',
      credentials: 'omit',
      headers: {
        'User-Agent': 'Git-Autopen-Desktop',
        Accept: asset
          ? 'application/octet-stream'
          : 'application/vnd.github+json',
      },
    })
    if (response.status === 200 && response.body) return response.body
    await response.body?.cancel()
    if (response.status === 403 || response.status === 429)
      throw new ReleaseError(
        'GitHub limited update requests. Wait an hour and check again.',
      )
    if (!asset || ![301, 302, 303, 307, 308].includes(response.status))
      throw new ReleaseError(offline)
    const target = new URL(response.headers.get('location'))
    if (
      target.protocol !== 'https:' ||
      target.username ||
      target.password ||
      target.port ||
      ![
        'release-assets.githubusercontent.com',
        'objects.githubusercontent.com',
      ].includes(target.hostname)
    )
      throw new ReleaseError(invalid)
    url = target.href
  }
  throw new ReleaseError(invalid)
}

async function metadata(fetch, url, signal) {
  const input = await request(fetch, url, signal)
  const chunks = []
  let size = 0
  for await (const chunk of input) {
    size += chunk.length
    if (size > 8 * 1024 * 1024) throw new ReleaseError(invalid)
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new ReleaseError(invalid)
  }
}

async function installedRelease(fetch, version, device, signal) {
  if (!versionNumbers(version)) throw new ReleaseError(invalid)
  const release = await metadata(fetch, api + '/tags/v' + version, signal)
  const channel = version.includes('-nightly.') ? 'nightly' : 'stable'
  const asset = selectRelease([release], channel, device)
  if (!asset.compatible || asset.version !== version)
    throw new ReleaseError(
      'The running build has no compatible recovery package. Keep this version and try again later.',
    )
  return asset
}

async function findRelease(fetch, channel, device, signal, installed) {
  if (channel === 'stable') {
    const release = await metadata(fetch, api + '/latest', signal)
    return selectRelease([release], channel, device, installed)
  }
  if (channel !== 'nightly') throw new ReleaseError(invalid)
  // Stable releases may outnumber nightlies. Only a page with a published
  // nightly can satisfy this request. Never fall back to the other channel.
  for (let page = 1; page <= 10; page++) {
    const releases = await metadata(
      fetch,
      api + '?per_page=100&page=' + page,
      signal,
    )
    if (!Array.isArray(releases)) throw new ReleaseError(invalid)
    if (releases.some((r) => matches(r, channel)))
      return selectRelease(releases, channel, device, installed)
    if (releases.length < 100) break
  }
  throw new ReleaseError(
    'No published nightly was found. Try later or select Stable.',
  )
}

async function hashBytes(input, asset, write) {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of input) {
    bytes += chunk.length
    if (bytes > asset.size) throw new ReleaseError(integrity)
    hash.update(chunk)
    if (write) await write(chunk, bytes)
  }
  if (bytes !== asset.size || hash.digest('hex') !== asset.sha256)
    throw new ReleaseError(integrity)
}

async function downloadRelease(fetch, asset, downloads, signal, progress) {
  const body = await request(fetch, asset.url, signal, true)
  await mkdir(downloads, { recursive: true })
  // A fresh private directory avoids clobbering an existing installer or
  // accidentally granting a partial download an executable file extension.
  const dir = await mkdtemp(
    path.join(downloads, 'Git Autopen ' + asset.version + '-'),
  )
  const temp = path.join(dir, 'download.part')
  const destination = path.join(dir, asset.name)
  try {
    const output = await open(temp, 'wx', 0o600)
    try {
      let last = -1
      await hashBytes(body, asset, async (chunk, bytes) => {
        signal.throwIfAborted()
        await output.writeFile(chunk)
        const percent = Math.floor((100 * bytes) / asset.size)
        if (percent !== last) progress(percent)
        last = percent
      })
      await output.sync()
      signal.throwIfAborted()
    } finally {
      await output.close()
    }
    signal.throwIfAborted()
    await rename(temp, destination)
    return destination
  } catch (error) {
    await unlink(temp).catch(() => {})
    await rmdir(dir).catch(() => {})
    throw error
  }
}

async function verifyDownload(file, asset) {
  const info = await lstat(file)
  if (
    !info.isFile() ||
    info.size !== asset.size ||
    path.basename(file) !== asset.name
  )
    throw new ReleaseError(integrity)
  await hashBytes(createReadStream(file), asset)
}

module.exports = {
  ReleaseError,
  repo,
  linuxPackageType,
  installedRelease,
  findRelease,
  downloadRelease,
  verifyDownload,
  versionNumbers,
  newer,
  selectRelease,
  offline,
  integrity,
}
