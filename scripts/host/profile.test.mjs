// Runs in an isolated child process, with the official manager, loader and host peers.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, realpathSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { initProfile, loadProfileDirectory } from '@deepseek-ai/dsh-app-boot'
import { runPluginCommand } from '@deepseek-ai/dsh-plugin-manager/operations'
import { cachePaths, verifyCandidate } from './installed-candidate.mjs'

const root = process.cwd()
assert.equal(realpathSync(homedir()), realpathSync(root), 'Run with pnpm run test:profile')
assert.equal(realpathSync(join(root, 'host')), realpathSync(import.meta.dirname))
const installAnchor = join(import.meta.dirname, 'package.json')
const name = '@npm-safe/dsh-tool-npm-safe'
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const { version } = read(join(root, 'inspect', name, 'package.json'))
const home = process.env.DSH_HOME
const cache = process.env.TEST_CANDIDATE_CACHE
const candidate = cache ? read(join(root, 'expected-install.json')) : null
const scanner = cache ? null : realpathSync(join(import.meta.dirname, 'node_modules/@npm-safe/core'))
const spec = value => JSON.stringify(value.replaceAll('\\', '/'))

function prepare(profile) {
  const dir = join(home, 'profiles', profile)
  initProfile(dir, [])
  // Keep DSH's hoisted linker and peer policy. No registry, remote scripts or user configuration.
  appendFileSync(join(dir, 'pnpm-workspace.yaml'), cache ? '\noffline: true\nignoreScripts: true\n' : [
    '', 'offline: true', 'ignoreScripts: true', 'overrides:',
    '  "@npm-safe/core-dsh": ' + spec('file:' + join(root, 'core.tgz')),
    '  "@npm-safe/core": ' + spec('link:' + scanner), '',
  ].join('\n'))
  const options = {
    command: process.execPath, args: [process.env.TEST_PNPM], execution: 'service',
    idleTimeoutMs: 25_000, lookupTimeoutMs: 1500, outputBytes: 8192,
    env: { CI: 'true', PNPM_HOME: join(root, 'pnpm'), DSH_HOME: home, HOME: root, USERPROFILE: root },
  }
  if (cache) Object.assign(options.env, cachePaths(cache))
  const context = { profile, dir, cwd: root, home, installAnchor }
  const run = (args, extra) => runPluginCommand(context, args, { ...options, ...extra })
  const add = (expected, archive = cache ? './candidate.tgz' : './tool-npm-safe.tgz') => run(['add', archive, '--offline', '--ignore-scripts'], {
    expected: { name, version: expected },
  })
  const load = () => loadProfileDirectory('dsh', dir, installAnchor)
  return { dir, run, add, load }
}

test('DSH restores the profile when the packed version does not match the requested version', async () => {
  const { dir, add, load } = prepare('rollback')
  const before = readFileSync(join(dir, 'package.json'), 'utf8')
  const result = await add('0.0.0-unexpected')
  assert.notEqual(result.exitCode, 0, result.output)
  assert.equal(result.unmet, 'unexpected-package', result.output)
  assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), before)
  assert.equal(existsSync(join(dir, 'pnpm-lock.yaml')), false)
  assert.deepEqual(load().layers, [])
})

test('the single-file package installs the matching facade inside the plugin', async () => {
  const { dir, add, run, load } = prepare('candidate')
  const result = await add(candidate?.version ?? version + '-local.0', './candidate.tgz')
  assert.equal(result.exitCode, 0, result.output)
  const plugin = join(dir, 'node_modules', name)
  assert.equal(read(join(plugin, 'package.json')).private, true)
  assert.equal(read(join(plugin, 'preview/package.json')).version, version)
  assert.ok(!existsSync(join(plugin, 'node_modules/@npm-safe/core-dsh')))
  assert.deepEqual(load().layers.map(layer => layer.packageName), [name])
  assert.equal((await run(['remove', name])).exitCode, 0)
  assert.deepEqual(load().layers, [])
})

test('DSH installs, selects, boots, scans and removes the packed bundle without an exemption', async () => {
  const { dir, run, add, load } = prepare('isolated')
  const installed = await add(candidate?.version ?? version)
  assert.equal(installed.exitCode, 0, installed.output)
  assert.equal(installed.incompatible, undefined)
  const profile = load()
  assert.deepEqual(profile.skippedBundles, [])
  assert.deepEqual(profile.layers.map(layer => layer.packageName), [name])
  assert.equal(read(join(dir, 'node_modules', name, 'package.json')).version, candidate?.version ?? version)
  if (cache) {
    verifyCandidate(dir, root, true)
  } else {
    assert.equal(read(join(dir, 'node_modules/@npm-safe/core-dsh/package.json')).version, version)
    // A hoisted install may omit transitive link: overrides. Only the pinned scanner is shared.
    const target = join(dir, 'node_modules/@npm-safe/core')
    if (!existsSync(target)) symlinkSync(scanner, target, 'junction')
    assert.equal(realpathSync(target), scanner)
  }
  // A native SQLite module remains loaded after disposing Cordis. Let its
  // owning process exit before DSH runs pnpm remove.
  const output = execFileSync(process.execPath, [join(import.meta.dirname, 'profile-boot.mjs')], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true, timeout: 30_000,
  })
  assert.match(output, /DSH_PROFILE_BOOT_PASSED/)
  const marker = output.match(/^DSH_STRUCTURAL_CONTROL (absent|filler-log 2)/m)
  assert.ok(marker)
  console.log(marker[0])
  const holding = output.match(/^DSH_HOLDING_CONTROL (absent|present)/m)
  assert.ok(holding)
  console.log(holding[0])
  const removed = await run(['remove', name])
  assert.equal(removed.exitCode, 0, removed.output)
  assert.deepEqual(load().layers, [])
  assert.deepEqual(load().skippedBundles, [])
  assert.equal(Object.hasOwn(read(join(dir, 'package.json')).dependencies ?? {}, name), false)
  assert.equal(existsSync(join(dir, 'node_modules', name, 'package.json')), false)
})
