import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { gunzipSync, gzipSync } from 'node:zlib'
import { readEntries } from './core-archive.mjs'

const root = resolve(import.meta.dirname, '..')
const release = JSON.parse(readFileSync(join(root, 'vendor/core-release.json'), 'utf8'))
const archivePath = join('vendor', release.filename)
const archive = readFileSync(join(root, archivePath))
const tar = gunzipSync(archive)

function headerFor(name, type = '0') {
  const block = Buffer.from(tar.subarray(0, 512))
  block.fill(0, 0, 100)
  block.write(name)
  block.write('00000000000 ', 124)
  block[156] = type.charCodeAt(0)
  block.fill(32, 148, 156)
  const checksum = block.reduce((sum, byte) => sum + byte, 0)
  block.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148)
  return block
}

test('the archive reader rejects non-package paths, duplicate names, links and invalid headers', () => {
  const directory = (...headers) => Buffer.concat([...headers, Buffer.alloc(1024)])
  for (const name of ['../outside', 'package/../outside', 'package/a\\b', 'package/./a', 'package/C:stream']) {
    assert.throws(() => readEntries(directory(headerFor(name))), /Unsafe archive/)
  }
  assert.throws(() => readEntries(directory(headerFor('package/A'), headerFor('package/a'))), /Duplicate/)
  assert.throws(() => readEntries(directory(headerFor('package/link', '2'))), /Unsupported/)
  const header = headerFor('package/file')
  header[0] ^= 1
  assert.throws(() => readEntries(directory(header)), /checksum/)
  assert.throws(() => readEntries(tar.subarray(0, tar.length - 1)), /Truncated/)
  assert.throws(() => readEntries(Buffer.concat([tar, header])), /Invalid end/)
})

test('verification is read-only even for a different archive of the same release', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-pin-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  const tracked = ['vendor/core-release.json', archivePath, 'packages/core/package.json',
    'pnpm-workspace.yaml', 'pnpm-lock.yaml']
  for (const file of [...tracked, 'scripts/core-archive.mjs', 'scripts/use-core-tarball.mjs']) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    copyFileSync(join(root, file), join(dir, file))
  }
  const check = (...args) => spawnSync(process.execPath, ['scripts/use-core-tarball.mjs', ...args], {
    cwd: dir, encoding: 'utf8', timeout: 15_000,
  })
  const passed = check('--check')
  assert.equal(passed.status, 0, passed.stderr)
  const other = join(dir, 'different.tgz')
  writeFileSync(other, gzipSync(tar, { level: 1 }))
  assert.ok(!archive.equals(readFileSync(other)))
  for (const option of ['--check', '--verify']) {
    const result = check(option, '--core-tarball', other)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /does not match vendor/)
    for (const file of tracked) {
      assert.ok(readFileSync(join(root, file)).equals(readFileSync(join(dir, file))), file + ' was changed')
    }
  }
  const lockfile = join(dir, 'pnpm-lock.yaml')
  writeFileSync(lockfile, readFileSync(lockfile, 'utf8').replace(release.integrity, 'sha512-mismatch'))
  const drifted = check('--check')
  assert.notEqual(drifted.status, 0)
  assert.match(drifted.stderr, /integrity differs from the lockfile/)
})
