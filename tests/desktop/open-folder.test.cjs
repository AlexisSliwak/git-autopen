const assert = require('node:assert/strict')
const { test } = require('node:test')
const { folderPath } = require('../../desktop/workspace.cjs')

test('paste and drop preserve native absolute paths, including spaces and Unicode', () => {
  for (const [platform, dir] of [
    ['linux', '/tmp/图书馆/$(literal) '],
    ['darwin', "/Users/a folder/a'b"],
    ['win32', 'C:\\Projects\\тест folder'],
    ['win32', 'D:/git/test'],
    ['win32', '\\\\server\\share\\Repo A'],
  ]) {
    assert.equal(folderPath(dir, platform), dir)
    assert.equal(folderPath('"' + dir + '"', platform), dir)
    assert.equal(folderPath("'" + dir + "'", platform), dir)
  }
})

test('ambiguous path input cannot reach confirmation, Git or a filesystem lookup', () => {
  for (const platform of ['win32', 'linux']) {
    const root = platform === 'win32' ? 'C:\\' : '/'
    for (const input of [
      null,
      5,
      {},
      ['x'],
      '',
      '.',
      '../other',
      '~',
      'file:///tmp/repo',
      'https://example.org/repo',
      '--help',
      'some/dir',
      root + 'one\ntwo',
      root + 'one\r',
      root + '\0',
      root + '\u202eabc',
      root + '\uD800',
      root + 'a'.repeat(32768),
      '"' + root + 'one',
    ]) {
      assert.throws(() => folderPath(input, platform), /folder path/)
    }
  }
  for (const dir of [
    'C:local',
    '\\one',
    '/one',
    '\\\\.\\device',
    '\\\\?\\C:\\folder',
    '\\\\host',
  ]) {
    assert.throws(() => folderPath(dir, 'win32'), /folder path/)
  }
})
