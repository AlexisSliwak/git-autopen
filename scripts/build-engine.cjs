const { spawnSync } = require('node:child_process')
const { mkdirSync, copyFileSync } = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const result = spawnSync(
  'cargo',
  [
    'build',
    '--bins',
    '--release',
    '--locked',
    '--message-format=json-render-diagnostics',
  ],
  { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
)
if (result.error) throw result.error
if (result.status !== 0) process.exit(result.status ?? 1)
const artifacts = result.stdout
  .trim()
  .split('\n')
  .map(JSON.parse)
  .filter((record) => record.executable)
const destination = path.join(root, 'build', 'engine')
mkdirSync(destination, { recursive: true })
for (const name of ['autopen-engine', 'autopen-update']) {
  const artifact = artifacts.find((record) => record.target?.name === name)
  if (!artifact)
    throw new Error('Cargo did not report the ' + name + ' executable.')
  copyFileSync(
    artifact.executable,
    path.join(destination, path.basename(artifact.executable)),
  )
}
