import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { gunzipSync, gzipSync } from 'node:zlib'
import { readEntries } from './core-archive.mjs'
import { isTrialRuntime, trialCore, trialDependencies } from './trial-core.mjs'

const root = resolve(import.meta.dirname, '..')
const release = JSON.parse(readFileSync(join(root, 'vendor/core-release.json'), 'utf8'))
const archivePath = join('vendor', release.filename)
const archive = readFileSync(join(root, archivePath))
const tar = gunzipSync(archive)

test('a failed pack cleans its staging directory under a Unicode temp path', t => {
  // On Windows with Node 24.9.0, recursive rmSync({ force: true }) could
  // return successfully without removing the staging directory here.
  const dir = mkdtempSync(join(tmpdir(), 'DSH 清理-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  const env = { ...process.env, TEMP: dir, TMP: dir, TMPDIR: dir }
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'npm_execpath') delete env[key]
  const result = spawnSync(process.execPath, ['scripts/pack-adapters.mjs', join(dir, 'out')], {
    cwd: root, encoding: 'utf8', timeout: 15_000, env,
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Run with pnpm/)
  assert.deepEqual(readdirSync(dir).filter(name => name.startsWith('npm-safe-pack-')), [])
})

function headerFor(name, type = '0', size = 0) {
  const block = Buffer.from(tar.subarray(0, 512))
  block.fill(0, 0, 100)
  block.write(name)
  block.write(size.toString(8).padStart(11, '0') + ' ', 124)
  block[156] = type.charCodeAt(0)
  block.fill(32, 148, 156)
  const checksum = block.reduce((sum, byte) => sum + byte, 0)
  block.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148)
  return block
}

test('the archive reader rejects non-package paths, duplicate names, links and invalid headers', () => {
  const directory = (...headers) => Buffer.concat([...headers, Buffer.alloc(1024)])
  for (const name of ['../outside', 'package/../outside', 'package/a\\b', 'package/./a', 'package/C:stream',
    'package/NUL', 'package/aux.js', 'package/docs/COM1.txt']) {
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

test('the trial input selects runtime assets and excludes build files and installers', () => {
  for (const file of ['LICENSE', 'dist/index.d.ts', 'dist/runtime/engine.js', 'dist/data/index.json']) {
    assert.ok(isTrialRuntime(file), file)
  }
  for (const file of ['dist/cli/cli.js', 'dist/index.js.map', 'dist/../index.js', 'dist/./value.json',
    'dist/node_modules/a/main.js', 'dist/private.key', 'src/scanner.ts', 'postinstall.js', 'package.json']) {
    assert.ok(!isTrialRuntime(file), file)
  }
})

test('only the reviewed SQLite type pin may augment a 2.1.0 to 2.2.0 trial', () => {
  const old = { version: '2.1.0', dependencies: { scanner: '^1' } }
  const reviewed = { ...old.dependencies, '@types/better-sqlite3': '7.6.13' }
  const next = { version: '2.2.0', dependencies: reviewed }
  assert.deepEqual(trialDependencies(old, old), old.dependencies)
  assert.deepEqual(trialDependencies(old, next), reviewed)
  assert.deepEqual(trialDependencies(next, next), reviewed)
  const reject = (from, to) => assert.throws(() => trialDependencies(from, to), /same production dependencies/)
  reject({ ...old, version: '2.0.0' }, next)
  reject(old, { ...next, version: '2.2.1' })
  reject(next, { ...next, dependencies: old.dependencies })
  for (const dependencies of [
    { ...reviewed, scanner: '^2' }, { '@types/better-sqlite3': '7.6.13' },
    { ...reviewed, '@types/extra': '1.0.0' }, { ...reviewed, '@types/better-sqlite3': '^7.6.13' },
    { ...reviewed, '@types/better-sqlite3': '7.6.14' },
  ]) reject(old, { ...next, dependencies })
})

test('an explicit trial has its own identity, excludes CLI files and rejects production dependency drift', async t => {
  const trial = await trialCore(join(root, archivePath))
  assert.equal(trial.source.integrity, release.integrity)
  assert.equal(trial.pkg.private, true)
  assert.match(trial.pkg.version, /-trial\.r[a-f0-9]{12}$/)
  for (const key of ['bin', 'scripts', 'publishConfig', 'devDependencies', 'dependencies']) {
    assert.ok(!Object.hasOwn(trial.pkg, key))
  }
  assert.ok(trial.files.has('dist/index.js') && trial.files.has('LICENSE'))
  assert.ok(![...trial.files.keys()].some(file => /^(dist\/cli\/|scripts\/|skill\/)|\.map$/.test(file)))
  const copy = Buffer.from(tar)
  const manifest = readEntries(copy).get('package/package.json')
  const start = manifest.indexOf('"better-sqlite3"')
  assert.ok(start >= 0)
  manifest[start + 1] = 'z'.charCodeAt(0)
  const dir = mkdtempSync(join(tmpdir(), 'dsh-trial-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  const path = join(dir, 'changed.tgz')
  writeFileSync(path, gzipSync(copy))
  await assert.rejects(trialCore(path), /same production dependencies/)
})

test('verification is read-only even for a different archive of the same release', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-pin-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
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
  // Even the explicit pin-update command must keep trial inputs out of release artifacts.
  const repacked = check('--core-tarball', other)
  assert.notEqual(repacked.status, 0)
  assert.match(repacked.stderr, /different digest for this version/)
  const blocks = []
  const files = {
    'package.json': JSON.stringify({ name: release.name, private: true, version: '9.9.0' }),
    'dist/index.js': 'export {}', 'dist/index.d.ts': 'export {}',
  }
  for (const [path, text] of Object.entries(files)) {
    const chunk = Buffer.from(text)
    blocks.push(headerFor('package/' + path, '0', chunk.length), chunk, Buffer.alloc(512 - chunk.length))
  }
  const input = join(dir, 'private.tgz')
  writeFileSync(input, gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)])))
  const rejected = check('--core-tarball', input)
  assert.notEqual(rejected.status, 0)
  assert.match(rejected.stderr, /Private scanner builds/)
  for (const file of tracked) {
    assert.ok(readFileSync(join(root, file)).equals(readFileSync(join(dir, file))), file + ' was changed')
  }
  writeFileSync(lockfile, readFileSync(lockfile, 'utf8').replace(release.integrity, 'sha512-mismatch'))
  const drifted = check('--check')
  assert.notEqual(drifted.status, 0)
  assert.match(drifted.stderr, /integrity differs from the lockfile/)
})
