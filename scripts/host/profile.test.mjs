// Runs in an isolated child process, with the official manager, loader and host peers.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  boot, composeEntries, createRuntimeResolution, initProfile, loadProfileDirectory,
  PluginPackages, readProfilePatches,
} from '@deepseek-ai/dsh-app-boot'
import { runPluginCommand } from '@deepseek-ai/dsh-plugin-manager/operations'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import Jobs from '@deepseek-ai/dsh-jobs-local'
import { createIndex, createRegistry } from './registry-fixture.mjs'

const root = process.cwd()
assert.equal(realpathSync(homedir()), realpathSync(root), 'Run with pnpm run test:profile')
assert.equal(realpathSync(join(root, 'host')), realpathSync(import.meta.dirname))
const installAnchor = join(import.meta.dirname, 'package.json')
const name = '@npm-safe/dsh-tool-npm-safe'
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const { version } = read(join(root, 'inspect', name, 'package.json'))
const home = process.env.DSH_HOME
const scanner = realpathSync(join(import.meta.dirname, 'node_modules/@npm-safe/core'))
const spec = value => JSON.stringify(value.replaceAll('\\', '/'))
const registry = createRegistry()
globalThis.fetch = registry.fetch
createIndex()

function prepare(profile) {
  const dir = join(home, 'profiles', profile)
  initProfile(dir, [])
  // Keep DSH's hoisted linker and peer policy. No registry, remote scripts or user configuration.
  appendFileSync(join(dir, 'pnpm-workspace.yaml'), [
    '', 'offline: true', 'ignoreScripts: true', 'overrides:',
    '  "@npm-safe/core-dsh": ' + spec('file:' + join(root, 'core.tgz')),
    '  "@npm-safe/core": ' + spec('link:' + scanner), '',
  ].join('\n'))
  const options = {
    command: process.execPath, args: [process.env.TEST_PNPM], execution: 'service',
    idleTimeoutMs: 25_000, lookupTimeoutMs: 1500, outputBytes: 8192,
    env: { CI: 'true', PNPM_HOME: join(root, 'pnpm'), DSH_HOME: home, HOME: root, USERPROFILE: root },
  }
  const context = { profile, dir, cwd: root, home, installAnchor }
  const run = (args, extra) => runPluginCommand(context, args, { ...options, ...extra })
  const add = (expected, archive = './tool-npm-safe.tgz') => run(['add', archive, '--offline', '--ignore-scripts'], {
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

test('the single-file trial installs the matching facade inside the plugin', async () => {
  const { dir, add, run, load } = prepare('candidate')
  const result = await add(version + '-local.0', './candidate.tgz')
  assert.equal(result.exitCode, 0, result.output)
  const plugin = join(dir, 'node_modules', name)
  assert.equal(read(join(plugin, 'package.json')).private, true)
  assert.equal(read(join(plugin, 'node_modules/@npm-safe/core-dsh/package.json')).version, version)
  assert.deepEqual(load().layers.map(layer => layer.packageName), [name])
  assert.equal((await run(['remove', name])).exitCode, 0)
  assert.deepEqual(load().layers, [])
})

test('DSH installs, selects, boots, scans and removes the packed bundle without an exemption', async () => {
  const { dir, run, add, load } = prepare('isolated')
  const installed = await add(version)
  assert.equal(installed.exitCode, 0, installed.output)
  assert.equal(installed.incompatible, undefined)
  const profile = load()
  assert.deepEqual(profile.skippedBundles, [])
  assert.deepEqual(profile.layers.map(layer => layer.packageName), [name])
  assert.equal(read(join(dir, 'node_modules', name, 'package.json')).version, version)
  assert.equal(read(join(dir, 'node_modules/@npm-safe/core-dsh/package.json')).version, version)
  // pnpm hoisted installations can omit transitive link: overrides. Share only the
  // already verified scanner and its native binding, never a workspace adapter.
  const target = join(dir, 'node_modules/@npm-safe/core')
  if (!existsSync(target)) symlinkSync(scanner, target, 'junction')
  assert.equal(realpathSync(target), scanner)
  const resolution = await createRuntimeResolution({ home, installAnchor, profile })
  // Version 0.2 predates per-bundle plugin warnings and tools.getAll().
  assert.deepEqual(resolution.bundlePluginWarnings ?? [], [])
  assert.ok(resolution.localPackageNames.includes(name))
  const context = {
    name: profile.name, dir, installAnchor, cwd: root, home, patchPath: profile.patchPath,
    startedBundles: [name], overlays: [], overlayPaths: [], telemetryDisabledEnv: '1',
  }
  const patches = readProfilePatches('dsh', context, profile)
  assert.deepEqual(composeEntries([patches]), [{ id: 'tool-npm-safe', name }])
  const config = join(dir, 'cordis.yml')
  writeFileSync(config, '[]\n')
  const ctx = await boot('dsh', config, patches, async host => {
    host.provide('profileContext', context)
    await host.plugin(PluginPackages, { resolution })
    await mountAgentLoopTestDependencies(host, { workingDirectory: true })
    await host.plugin(Jobs, {})
  })
  try {
    assert.equal((ctx.tools.getAll?.() ?? ctx.tools.definitions()).length, 14)
    const { results } = await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: 'profile-scan', name: 'check_package',
        arguments: JSON.stringify({ name: 'fixture-worker', version: '1.0.0', deep: true }) }],
      signal: AbortSignal.timeout(10_000),
    })
    const { result } = results[0]
    assert.equal(result.isError, false, result.error?.message)
    assert.equal(result.value.integrityVerified, true)
    assert.match(result.content[0].text, /setup\.cjs/)
    assert.deepEqual(registry.unexpected, [])
  } finally {
    await ctx.fiber.dispose()
  }
  const removed = await run(['remove', name])
  assert.equal(removed.exitCode, 0, removed.output)
  assert.deepEqual(load().layers, [])
  assert.deepEqual(load().skippedBundles, [])
  assert.equal(Object.hasOwn(read(join(dir, 'package.json')).dependencies ?? {}, name), false)
  assert.equal(existsSync(join(dir, 'node_modules', name, 'package.json')), false)
})
