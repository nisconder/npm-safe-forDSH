// Run the published entrypoints with the repository's locked host peers and SQLite binding.
// No registry access, installation, credentials or user's DSH profile are needed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const pnpm = process.env.npm_execpath
assert.ok(pnpm && /pnpm\.(?:c?js|mjs)$/i.test(pnpm), 'Use pnpm run test:host after building both packages')
// Optionally use a second, already installed testkit + peers without changing the lockfile.
const hostDir = resolve(process.argv[2] ?? join(root, 'packages/tool-npm-safe'))
const scratch = mkdtempSync(join(tmpdir(), 'npm-safe-dsh-'))
const modules = join(scratch, 'node_modules')
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))

function pack(folder, name) {
  const archive = join(scratch, folder + '.tgz')
  execFileSync(process.execPath, [pnpm, '--dir', 'packages/' + folder, 'pack', '--out', archive], { cwd: root })
  const dest = join(modules, name)
  mkdirSync(dest, { recursive: true })
  execFileSync('tar', ['-xzf', archive, '-C', dest, '--strip-components=1'])
  const pkg = readJson(join(dest, 'package.json'))
  assert.equal(pkg.name, name)
  assert.ok(!JSON.stringify(pkg.dependencies).includes('workspace:'))
  return pkg
}

function link(directory, name) {
  const target = join(modules, name)
  mkdirSync(dirname(target), { recursive: true })
  symlinkSync(realpathSync(join(directory, 'node_modules', name)), target, 'junction')
}

try {
  const facade = pack('core', '@npm-safe/core-dsh')
  const plugin = pack('tool-npm-safe', '@npm-safe/dsh-tool-npm-safe')
  const release = readJson(join(root, 'vendor/core-release.json'))
  assert.equal(plugin.version, facade.version)
  assert.equal(plugin.dependencies[facade.name], facade.version)
  assert.equal(facade.dependencies[release.name], release.version)
  link(join(root, 'packages/core'), release.name)
  assert.equal(readJson(join(modules, release.name, 'package.json')).version, release.version)
  const host = readJson(join(root, 'packages/tool-npm-safe/package.json')).devDependencies
  const versions = new Set()
  for (const name of Object.keys(host).filter(name => name.startsWith('@deepseek-ai/'))) {
    link(hostDir, name)
    if (name.startsWith('@deepseek-ai/dsh-')) versions.add(readJson(join(modules, name, 'package.json')).version)
  }
  assert.equal(versions.size, 1, 'DSH testkit and peers must belong to a single release')
  console.log(`DSH ${[...versions][0]}, plugin ${plugin.version}, shared scanner ${release.version}`)
  for (const file of ['host.test.mjs', 'registry-fixture.mjs']) {
    copyFileSync(join(root, 'scripts/host', file), join(scratch, file))
  }
  const env = {
    HOME: scratch, USERPROFILE: scratch, TMP: scratch, TEMP: scratch, TMPDIR: scratch,
    NPM_SAFE_NO_UPDATE_CHECK: '1', NPM_SAFE_MALWARE_INDEX: join(scratch, 'index.sqlite'),
  }
  for (const key of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'WINDIR', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  execFileSync(process.execPath, ['--test', '--test-reporter=spec', 'host.test.mjs'], {
    cwd: scratch, stdio: 'inherit', env, timeout: 90_000,
  })
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
