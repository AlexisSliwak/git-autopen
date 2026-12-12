const { spawnSync } = require('node:child_process')
const electron = require('electron')
const path = require('node:path')
const child = spawnSync(
  electron,
  [path.join(__dirname, 'window-fixture.cjs')],
  {
    stdio: 'inherit',
    timeout: 90000,
    env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' },
  },
)
if (child.error) throw child.error
process.exitCode = child.status ?? 1
