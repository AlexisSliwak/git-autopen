const { spawnSync } = require('node:child_process')
const { mkdirSync, copyFileSync } = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const result = spawnSync(
  'cargo',
  [
    'build',
    '--bin',
    'autopen-engine',
    '--release',
    '--locked',
    '--message-format=json-render-diagnostics',
  ],
  { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
)
if (result.error) throw result.error
if (result.status !== 0) process.exit(result.status ?? 1)
const artifact = result.stdout
  .trim()
  .split('\n')
  .map(JSON.parse)
  .find(
    (record) => record.target?.name === 'autopen-engine' && record.executable,
  )
if (!artifact)
  throw new Error('Cargo did not report the signing engine executable.')
const destination = path.join(root, 'build', 'engine')
mkdirSync(destination, { recursive: true })
copyFileSync(
  artifact.executable,
  path.join(destination, path.basename(artifact.executable)),
)
