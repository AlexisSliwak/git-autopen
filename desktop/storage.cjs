const { randomUUID } = require('node:crypto')
const { constants } = require('node:fs')
const {
  lstat,
  open,
  opendir,
  rename,
  unlink,
  mkdir,
} = require('node:fs/promises')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

// A Windows reader can block replacement even in this process. Queue only
// access to the same destination, leaving temporary writes independent.
const pending = new Map()
async function withFileAccess(file, work) {
  if (process.platform !== 'win32') return work()
  const previous = pending.get(file)
  const current = previous ? previous.then(work, work) : work()
  pending.set(file, current)
  try {
    return await current
  } finally {
    if (pending.get(file) === current) pending.delete(file)
  }
}

function readJSON(file, limit = 256 * 1024) {
  return withFileAccess(file, () => readFileJSON(file, limit))
}

// Imports and app state are small, regular UTF-8 files. Limit reads even if a
// selected file grows after the picker closes.
async function readFileJSON(file, limit) {
  // Reject devices, links and pipes before opening. On Unix also guard
  // against a replacement between the type check and the open.
  if (!(await lstat(file)).isFile()) throw new Error('Invalid file.')
  const input = await open(
    file,
    constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
  )
  try {
    const info = await input.stat()
    if (!info.isFile() || info.size > limit) throw new Error('Invalid file.')
    const bytes = Buffer.alloc(info.size + 1)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await input.read(
        bytes,
        offset,
        bytes.length - offset,
      )
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset !== info.size) throw new Error('File changed during read.')
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        bytes.subarray(0, offset),
      ),
    )
  } finally {
    await input.close()
  }
}

// Only the channel's single-instance owner may sweep its private directory,
// before starting any writes. Shared settings and export folders can be live.
async function cleanInterruptedWrites(directory) {
  if (!(await lstat(directory)).isDirectory())
    throw new Error('Invalid data directory.')
  let failure
  const temporary =
    /^\.autopen-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp$/
  for await (const entry of await opendir(directory)) {
    if (!entry.isFile() || !temporary.test(entry.name)) continue
    try {
      await unlink(path.join(directory, entry.name))
    } catch (error) {
      if (error.code !== 'ENOENT') failure ||= error
    }
  }
  if (failure) throw failure
}

// Windows can deny atomic replacement while another channel reads the file.
// Retry the rename briefly. Never unlink the user's original to make room.
async function replaceFile(temp, file) {
  for (let wait = 10; ; wait *= 2) {
    try {
      await rename(temp, file)
      return
    } catch (error) {
      if (
        process.platform !== 'win32' ||
        !['EPERM', 'EBUSY'].includes(error.code) ||
        wait > 160
      )
        throw error
      await delay(wait)
    }
  }
}

async function writeJSON(file, data, limit = 256 * 1024) {
  const body = JSON.stringify(data, null, 2) + '\n'
  if (Buffer.byteLength(body) > limit)
    throw new Error('This file is too large.')
  const dir = path.dirname(file)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const temp = path.join(dir, '.autopen-' + randomUUID() + '.tmp')
  const output = await open(temp, 'wx', 0o600)
  try {
    try {
      await output.writeFile(body)
      await output.sync()
    } finally {
      await output.close()
    }
    await withFileAccess(file, () => replaceFile(temp, file))
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

module.exports = { readJSON, writeJSON, cleanInterruptedWrites }
