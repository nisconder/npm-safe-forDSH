// Shared by the official CLI, plugin manager and package-level DSH host.
// This check runs in a disposable directory, before any adapter is imported.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const read = file => JSON.parse(readFileSync(file, 'utf8'))
const local = (root, file) => {
  const real = realpathSync(file)
  assert.ok(real.startsWith(realpathSync(root) + sep), 'Expected a profile-local installation: ' + file)
  return real
}

// Resolve both hops from their entrypoint directories. A hoisted install can
// retain old nested packages even when every expected file has the right hash.
function verifyImport(from, specifier, target) {
  const resolved = execFileSync(process.execPath, ['--input-type=module', '--eval',
    'process.stdout.write(import.meta.resolve(process.argv[1]))', specifier],
    { cwd: dirname(from), encoding: 'utf8', windowsHide: true, timeout: 10_000 })
  assert.equal(realpathSync(fileURLToPath(resolved)), realpathSync(target), 'Unexpected installed link: ' + specifier)
}

export function verifyCandidate(dir, scratch, announce = false, binding = process.env.TEST_NATIVE_BINDING) {
  const expected = read(join(scratch, 'expected-install.json'))
  const { name, version, scanner, trial, checksums, published } = expected
  const modules = join(dir, 'node_modules')
  const plugin = local(dir, join(modules, name))
  const facade = local(dir, published ? join(modules, '@npm-safe/core-dsh') : join(plugin, 'preview'))
  const core = local(dir, trial ? join(facade, 'scanner') : join(modules, '@npm-safe/core'))
  const sqlite = local(dir, join(modules, 'better-sqlite3'))
  const pkg = read(join(plugin, 'package.json'))
  const facadePkg = read(join(facade, 'package.json'))
  const scannerPkg = read(join(core, 'package.json'))
  assert.equal(pkg.name, name)
  assert.equal(pkg.version, version)
  assert.equal(pkg.private === true, !published)
  assert.equal(scannerPkg.name, '@npm-safe/core')
  assert.equal(scannerPkg.version, scanner)
  assert.equal(facadePkg.name, '@npm-safe/core-dsh')
  assert.equal(facadePkg.version, expected.facade)
  assert.equal(facadePkg.private === true, !published)
  if (published) assert.equal(pkg.dependencies[facadePkg.name], expected.facade)
  assert.equal(facadePkg.dependencies['@npm-safe/core'], scanner)
  if (trial) {
    assert.equal(scannerPkg.private, true)
    assert.deepEqual(scannerPkg.npmSafeTrial, trial)
    assert.deepEqual(pkg.npmSafeTrial, trial)
  }
  for (const [path, hash] of Object.entries(checksums)) {
    const file = local(dir, join(modules, path))
    assert.equal(createHash('sha512').update(readFileSync(file)).digest('hex'), hash, path)
  }
  const pluginEntry = local(dir, join(plugin, pkg.main))
  const facadeEntry = local(dir, join(facade, facadePkg.main))
  const scannerEntry = local(dir, join(core, scannerPkg.main))
  verifyImport(pluginEntry, published ? facadePkg.name : '#npm-safe/facade', facadeEntry)
  verifyImport(facadeEntry, published ? scannerPkg.name : '#npm-safe/scanner', scannerEntry)
  const native = 'build/Release/better_sqlite3.node'
  assert.equal(read(binding).version, read(join(sqlite, 'package.json')).version)
  assert.equal(realpathSync(createRequire(join(core, 'package.json')).resolve('better-sqlite3/package.json')),
    realpathSync(join(sqlite, 'package.json')))
  mkdirSync(dirname(join(sqlite, native)), { recursive: true })
  const source = join(dirname(binding), native)
  const target = join(sqlite, native)
  if (existsSync(target)) {
    assert.ok(readFileSync(local(dir, target)).equals(readFileSync(source)), 'Unexpected native binding on upgrade')
  } else {
    copyFileSync(source, target, constants.COPYFILE_EXCL)
  }
  if (announce) console.log('Verified ' + Object.keys(checksums).length + ' installed candidate files')
}

export function cachePaths(cache) {
  return { PNPM_HOME: join(cache, 'pnpm'), XDG_CACHE_HOME: join(cache, 'cache') }
}
