const { readFileSync, writeFileSync } = require('node:fs')
const { createHash } = require('node:crypto')
const path = require('node:path')
const { build } = require('electron-builder')
const { extractFile, listPackage } = require('@electron/asar')
const manifest = require('../package.json')
const { packageIdentity } = require('./release.cjs')

const { appId, ...metadata } = packageIdentity(
  process.env.AUTOPEN_RELEASE_VERSION,
)
// GitHub represents missing secrets as empty strings. The macOS packager
// otherwise tries to import an empty certificate path into its keychain.
const mac = {}
if (process.platform === 'darwin' && process.env.GITHUB_ACTIONS) {
  if (!process.env.CSC_INSTALLER_LINK) delete process.env.CSC_INSTALLER_LINK
  if (!process.env.CSC_LINK) {
    delete process.env.CSC_LINK
    mac.identity = '-'
  }
}

// Check the actual payload before it is signed or wrapped in an installer.
// Installer extensions alone cannot tell us which engine or channel shipped.
async function afterPack({ appOutDir, packager }) {
  const resources =
    process.platform === 'darwin'
      ? path.join(
          appOutDir,
          packager.appInfo.productFilename + '.app',
          'Contents',
          'Resources',
        )
      : path.join(appOutDir, 'resources')
  for (const name of ['autopen-engine', 'autopen-update']) {
    const binary = name + (process.platform === 'win32' ? '.exe' : '')
    const bundled = readFileSync(path.join(resources, 'engine', binary))
    if (
      !bundled.length ||
      !bundled.equals(readFileSync(path.join('build', 'engine', binary)))
    )
      throw new Error(
        'The bundled ' + name + ' differs from the native release build.',
      )
  }

  const archive = path.join(resources, 'app.asar')
  // The supervisor can identify a completed replacement even if the native
  // installer exits without reporting its result.
  const digest = createHash('sha256')
    .update(readFileSync(archive))
    .digest('hex')
  writeFileSync(
    path.join(resources, 'update-version'),
    metadata.version + '\n' + digest + '\n',
  )
  const packed = JSON.parse(extractFile(archive, 'package.json').toString())
  for (const [key, value] of Object.entries(metadata)) {
    if (packed[key] !== value)
      throw new Error(
        'Incorrect packaged ' + key + ' for ' + metadata.productName,
      )
  }
  const files = listPackage(archive).map((file) =>
    file.replaceAll('\\', '/').replace(/^\//, ''),
  )
  for (const file of files) {
    if (!['LICENSE', 'package.json', 'desktop'].includes(file.split('/')[0]))
      throw new Error('Unexpected application file ' + file)
  }
  for (const file of [
    'LICENSE',
    'desktop/main.cjs',
    'desktop/window.cjs',
    'desktop/dialogs.cjs',
    'desktop/preload.cjs',
    'desktop/workspace.cjs',
    'desktop/history.cjs',
    'desktop/controls.cjs',
    'desktop/preferences.cjs',
    'desktop/spellcheck.cjs',
    'desktop/profile-transfer.cjs',
    'desktop/session.cjs',
    'desktop/storage.cjs',
    'desktop/diagnostics.cjs',
    'desktop/drafts.cjs',
    'desktop/updater.cjs',
    'desktop/installation.cjs',
    'desktop/releases.cjs',
    'desktop/release-info.cjs',
    'desktop/renderer/index.html',
    'desktop/renderer/style.css',
    'desktop/renderer/icons.css',
    'desktop/renderer/assets/ink.svg',
    'desktop/renderer/app.js',
    'desktop/renderer/window.js',
    'desktop/renderer/navigation.js',
    'desktop/renderer/tracked-files.js',
    'desktop/renderer/backups.js',
    'desktop/renderer/commit-comparison.js',
    'desktop/renderer/commit-comparison.css',
    'desktop/renderer/draft-preview.js',
    'desktop/renderer/draft-preview.css',
    'desktop/renderer/guide.js',
    'desktop/renderer/editor.css',
    'desktop/renderer/diff.css',
    'desktop/renderer/finder.css',
    'desktop/renderer/signing.css',
    'desktop/renderer/graph.js',
    'desktop/renderer/history.js',
    'desktop/renderer/finder.js',
    'desktop/renderer/commit-menu.js',
    'desktop/renderer/history.css',
    'desktop/renderer/signing.js',
    'desktop/renderer/review-list.js',
    'desktop/renderer/signing-review.js',
    'desktop/renderer/signing-review.css',
    'desktop/renderer/diff.js',
    'desktop/renderer/split-patch.js',
    'desktop/renderer/editor-controls.js',
    'desktop/renderer/editor.js',
    'desktop/renderer/settings.js',
    'desktop/renderer/spelling.js',
    'desktop/renderer/settings.css',
    'desktop/renderer/assets/icons/sliders.svg',
    'desktop/renderer/assets/icons/download.svg',
    'desktop/renderer/assets/icons/keyboard.svg',
  ]) {
    if (!files.includes(file))
      throw new Error('Missing application file ' + file)
  }
  console.log(
    'Verified ' +
      metadata.productName +
      ' ' +
      metadata.version +
      ' and its native engine.',
  )
}

build({
  dir: process.argv.includes('--dir'),
  publish: 'never',
  config: {
    appId,
    // FPM uses productName for the /opt directory. Chromium's setuid
    // sandbox splits that path at spaces. Keep the human name in the
    // desktop entry and Electron metadata (including the user data path).
    productName:
      process.platform === 'linux' ? metadata.name : metadata.productName,
    linux: { desktop: { entry: { Name: metadata.productName } } },
    // Scope RPM directory ownership to this installation. The package manager
    // can then remove empty folders without deleting unexpected files.
    rpm: {
      fpm: [...manifest.build.rpm.fpm, '--directories=/opt/' + metadata.name],
    },
    extraMetadata: metadata,
    mac,
    pkg: { ...manifest.build.pkg, mustClose: [appId] },
    afterPack,
  },
}).catch((error) => {
  console.error(error)
  process.exitCode = 1
  // Builder cleanup can call process.exit(0) after a rejected build.
  // Let cleanup finish and preserve the failure at exit.
  process.once('exit', () => {
    process.exitCode = 1
  })
})
