// Run the published entrypoints with the repository's locked host peers and SQLite binding.
// All tests are offline unless --cli <host> --live-registry is explicitly requested.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const pnpm = process.env.npm_execpath
assert.ok(pnpm && /pnpm\.(?:c?js|mjs)$/i.test(pnpm), 'Use pnpm run test:host after building both packages')
// Optionally use a second, already installed testkit + peers without changing the lockfile.
const cli = process.argv[2] === '--cli'
if (cli) assert.ok(process.argv[3], 'Provide the directory containing node_modules/@deepseek-ai/dsh')
const profile = cli || process.argv[2] === '--profile'
const hostDir = resolve(process.argv[profile ? 3 : 2] ?? join(root, 'packages/tool-npm-safe'))
const scratch = mkdtempSync(join(tmpdir(), 'npm-safe-dsh-'))
// A profile has to resolve the actual installation, with no unpacked fallback above it.
const hostRoot = profile ? join(scratch, 'host') : scratch
const modules = join(hostRoot, 'node_modules')
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))

function pack(folder, name) {
  const archive = join(scratch, folder + '.tgz')
  execFileSync(process.execPath, [pnpm, '--dir', 'packages/' + folder, 'pack', '--out', archive], { cwd: root })
  const dest = join(profile ? join(scratch, 'inspect') : modules, name)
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
  const dependencies = {}
  const versions = new Set()
  const peers = [...Object.keys(plugin.peerDependencies), '@deepseek-ai/dsh-agent-loop-testkit',
    '@deepseek-ai/dsh-jobs-local', '@deepseek-ai/dsh-user-approval']
  if (cli) peers.splice(0, peers.length, '@deepseek-ai/dsh')
  else if (profile) peers.push('@deepseek-ai/dsh-app-boot', '@deepseek-ai/dsh-plugin-manager')
  for (const name of peers) {
    link(hostDir, name)
    dependencies[name] = readJson(join(modules, name, 'package.json')).version
    if (name.startsWith('@deepseek-ai/dsh')) versions.add(dependencies[name])
  }
  assert.equal(versions.size, 1, 'DSH testkit and peers must belong to a single release')
  console.log(`DSH ${[...versions][0]}, plugin ${plugin.version}, shared scanner ${release.version}`)
  if (profile) {
    writeFileSync(join(hostRoot, 'package.json'), JSON.stringify({
      name: 'npm-safe-test-host', private: true, version: [...versions][0], dependencies,
    }))
  }
  const suite = cli ? 'cli.test.mjs' : profile ? 'profile.test.mjs' : 'host.test.mjs'
  for (const file of [suite, 'registry-fixture.mjs', 'agent-turn.mjs', ...(cli ? ['cli-probe.mjs'] : [])]) {
    copyFileSync(join(root, 'scripts/host', file), join(hostRoot, file))
  }
  const env = {
    HOME: scratch, USERPROFILE: scratch, TMP: scratch, TEMP: scratch, TMPDIR: scratch,
    NPM_SAFE_NO_UPDATE_CHECK: '1', NPM_SAFE_MALWARE_INDEX: join(scratch, 'index.sqlite'),
    DSH_HOME: join(scratch, '.dsh'), DSH_TELEMETRY_DISABLED: '1', TEST_PNPM: pnpm,
    XDG_CONFIG_HOME: join(scratch, 'config'), XDG_CACHE_HOME: join(scratch, 'cache'),
    LOCALAPPDATA: join(scratch, 'Local'), APPDATA: join(scratch, 'Roaming'),
  }
  if (cli && process.argv[4] === '--live-registry') env.TEST_LIVE_REGISTRY = '1'
  for (const key of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'WINDIR', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  execFileSync(process.execPath, ['--test', '--test-reporter=spec', join(hostRoot, suite)], {
    cwd: scratch, stdio: 'inherit', env, timeout: cli ? 240_000 : 90_000,
  })
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
