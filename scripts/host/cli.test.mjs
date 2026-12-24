// Opt-in acceptance using the official dsh binary installed in a separate test host.
// No scripts are run by pnpm. Nothing under a developer's DSH home is read or written.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { delimiter, dirname, join, sep } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { createIndex } from './registry-fixture.mjs'

const root = process.cwd()
const home = process.env.DSH_HOME
const cache = process.env.TEST_CANDIDATE_CACHE
assert.equal(realpathSync(homedir()), realpathSync(root), 'Run with pnpm run test:cli')
assert.equal(realpathSync(join(root, 'host')), realpathSync(import.meta.dirname))
assert.equal(home, join(root, '.dsh'))
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const manifest = realpathSync(join(import.meta.dirname, 'node_modules/@deepseek-ai/dsh/package.json'))
const cli = read(manifest)
const bin = join(dirname(manifest), cli.bin.dsh)
const name = '@npm-safe/dsh-tool-npm-safe'
const scanner = realpathSync(join(import.meta.dirname, 'node_modules/@npm-safe/core'))
const fromCli = async spec => import(pathToFileURL(createRequire(manifest).resolve(spec)))
const { initProfile } = await fromCli('@deepseek-ai/dsh-app-boot')
const spec = value => JSON.stringify(value.replaceAll('\\', '/'))
const launcher = join(root, 'bin')
mkdirSync(launcher)
createIndex()
// dsh plugin looks up pnpm on PATH. Supply this checkout's pnpm to the child only.
const windows = process.platform === 'win32'
writeFileSync(join(launcher, windows ? 'pnpm.cmd' : 'pnpm'), windows
  ? '@echo off\r\n"%TEST_NODE%" "%TEST_PNPM%" %*\r\n'
  : '#!/bin/sh\nexec "$TEST_NODE" "$TEST_PNPM" "$@"\n', { mode: 0o755 })

function dsh(...args) {
  const env = {
    ...process.env, CI: 'true', TEST_NODE: process.execPath, PNPM_HOME: launcher,
    PATH: launcher + delimiter + process.env.PATH,
  }
  if (cache) {
    env.PNPM_HOME = join(cache, 'pnpm')
    env.XDG_CACHE_HOME = join(cache, 'cache')
  }
  return execFileSync(process.execPath, [bin, ...args], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', timeout: 35_000,
  })
}

function install(profile) {
  const dir = join(home, 'profiles', profile)
  initProfile(dir, [])
  if (cache) {
    // Full clean install, including @npm-safe/core, from an audited, populated pnpm cache.
    // Reuse only the exact-version local native binding to keep every install hook disabled.
    appendFileSync(join(dir, 'pnpm-workspace.yaml'), '\noffline: true\nignoreScripts: true\n')
    dsh('plugin', '--profile', profile, 'add', './candidate.tgz', '--offline', '--ignore-scripts')
    const plugin = join(dir, 'node_modules', name)
    const facade = join(plugin, 'node_modules/@npm-safe/core-dsh')
    const core = join(dir, 'node_modules/@npm-safe/core')
    const sqlite = join(dir, 'node_modules/better-sqlite3')
    for (const folder of [plugin, facade, core, sqlite]) {
      assert.ok(realpathSync(folder).startsWith(realpathSync(dir) + sep), 'Expected a profile-local install: ' + folder)
    }
    assert.equal(read(join(core, 'package.json')).version, read(join(scanner, 'package.json')).version)
    assert.equal(read(join(plugin, 'package.json')).private, true)
    assert.equal(read(join(facade, 'package.json')).version, read(join(plugin, 'package.json')).dependencies['@npm-safe/core-dsh'])
    const binding = createRequire(join(scanner, 'package.json')).resolve('better-sqlite3/package.json')
    assert.equal(read(binding).version, read(join(sqlite, 'package.json')).version)
    const native = 'build/Release/better_sqlite3.node'
    mkdirSync(dirname(join(sqlite, native)), { recursive: true })
    copyFileSync(join(dirname(binding), native), join(sqlite, native))
    return dir
  }
  appendFileSync(join(dir, 'pnpm-workspace.yaml'), [
    '', 'offline: true', 'ignoreScripts: true', 'overrides:',
    '  "@npm-safe/core-dsh": ' + spec('file:' + join(root, 'core.tgz')),
    '  "@npm-safe/core": ' + spec('link:' + scanner), '',
  ].join('\n'))
  dsh('plugin', '--profile', profile, 'add', './tool-npm-safe.tgz', '--offline', '--ignore-scripts')
  const target = join(dir, 'node_modules/@npm-safe/core')
  if (!existsSync(target)) symlinkSync(scanner, target, 'junction')
  assert.equal(realpathSync(target), scanner)
  return dir
}

test('the real CLI selects the packed layer, dispatches through the booted profile and removes it', () => {
  assert.equal(dsh('--version').trim(), cli.version)
  const profile = 'npm-safe-e2e'
  const dir = install(profile)
  assert.deepEqual(read(join(dir, 'package.json')).dsh.profile.bundles, [name])
  assert.match(dsh('--profile', profile, '--dump-config'), /@npm-safe\/dsh-tool-npm-safe/)
  const services = ['llm', 'session-store', 'session-data-persisted', 'session-projection', 'system-prompt',
    'fs-local', 'working-directory', 'working-directory-context', 'tools', 'tool-registry-native',
    'agent', 'jobs-local', 'agent-loop', 'user-approval']
  const insert = services.map(service => ({ id: 'e2e-' + service, name: '@deepseek-ai/dsh-' + service }))
  for (const file of ['cli-probe.mjs', 'registry-fixture.mjs', 'agent-turn.mjs']) {
    copyFileSync(join(import.meta.dirname, file), join(dir, file))
  }
  insert.push({ id: 'e2e-probe', name: './cli-probe.mjs' })
  writeFileSync(join(dir, 'cordis.patch.yml'), JSON.stringify([{ insert }]))
  const output = dsh('--profile', profile)
  assert.match(output, /DSH_NATIVE_SCAN_PASSED/)
  if (process.env.TEST_LIVE_REGISTRY) {
    assert.match(output, /LIVE_PACKAGE is-number@7\.0\.0 complete verified/)
    console.log(output.split('\n').find(line => line.includes('LIVE_PACKAGE')))
  }
  if (process.env.TEST_PTC) {
    const bindings = insert.filter(row => row.id !== 'e2e-tool-registry-native')
    const extra = [
      ['subprocess-local'], ['sandbox-local'], ['sandbox-policy', { mode: 'read-only' }],
      ['ptc-runtime-node', { disableNodeApi: true, timeoutMs: 7500 }], ['tool-registry-ptc'],
    ]
    for (const [service, config] of extra) {
      bindings.push({ id: 'e2e-' + service, name: '@deepseek-ai/dsh-' + service, config })
    }
    writeFileSync(join(dir, 'cordis.patch.yml'), JSON.stringify([{ insert: bindings }]))
    assert.match(dsh('--profile', profile, 'ptc'), /DSH_PROGRAM_SCAN_PASSED/)
    console.log('DSH run_code returned structured scan evidence and enforced nested approval')
  }
  writeFileSync(join(dir, 'cordis.patch.yml'), '[]\n')
  dsh('plugin', '--profile', profile, 'remove', name)
  assert.doesNotMatch(dsh('--profile', profile, '--dump-config'), /@npm-safe\/dsh-tool-npm-safe/)
  assert.equal(existsSync(join(dir, 'node_modules', name, 'package.json')), false)
})

const { PROFILE_TEMPLATES } = await fromCli('@deepseek-ai/dsh-official-bundles')
const stock = Object.keys(PROFILE_TEMPLATES).filter(p => PROFILE_TEMPLATES[p].bundles.includes('@deepseek-ai/dsh-base'))
assert.ok(stock.includes('web') && stock.includes('headless'))
for (const profile of stock) test('stock profile composes and removes the bundle without launching its UI: ' + profile, () => {
  const baseline = dsh('--profile', profile, '--dump-config')
  for (const id of ['dsh-tools', 'dsh-working-directory', 'dsh-jobs-local']) {
    assert.ok(baseline.includes('@deepseek-ai/' + id), profile + ' must provide ' + id)
  }
  assert.ok(!baseline.includes(name))
  const dir = install(profile)
  const loaded = dsh('--profile', profile, '--dump-config')
  assert.ok(loaded.includes(name))
  assert.ok(loaded.includes('@deepseek-ai/dsh-tools'))
  assert.equal(read(join(dir, 'package.json')).dsh.profile.bundles.filter(id => id === name).length, 1)
  dsh('plugin', '--profile', profile, 'remove', name)
  assert.ok(dsh('--profile', profile, '--dump-config') === baseline, profile + ' must recover its original configuration')
})
