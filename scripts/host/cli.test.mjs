// Opt-in acceptance using the official dsh binary installed in a separate test host.
// No scripts are run by pnpm. Nothing under a developer's DSH home is read or written.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { cachePaths, verifyCandidate } from './installed-candidate.mjs'
import { runSdk } from './sdk-client.mjs'
import { runAcp } from './acp-client.mjs'
import { createIndex } from './registry-fixture.mjs'

const root = process.cwd()
const home = process.env.DSH_HOME
const cache = process.env.TEST_CANDIDATE_CACHE
const upgrade = process.env.TEST_UPGRADE === '1'
assert.equal(realpathSync(homedir()), realpathSync(root), 'Run with pnpm run test:cli')
assert.equal(realpathSync(join(root, 'host')), realpathSync(import.meta.dirname))
assert.equal(home, join(root, '.dsh'))
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const manifest = realpathSync(join(import.meta.dirname, 'node_modules/@deepseek-ai/dsh/package.json'))
const cli = read(manifest)
const bin = join(dirname(manifest), cli.bin.dsh)
const name = '@npm-safe/dsh-tool-npm-safe'
const scanner = cache ? null : realpathSync(join(import.meta.dirname, 'node_modules/@npm-safe/core'))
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

function cliEnvironment() {
  const env = {
    ...process.env, CI: 'true', TEST_NODE: process.execPath, PNPM_HOME: launcher,
    DSH_PERMISSION_MODE: 'read-only', DSH_PRIMARY_RUNTIME: '',
    PATH: launcher + delimiter + process.env.PATH,
  }
  if (cache) Object.assign(env, cachePaths(cache))
  return env
}

function dsh(...args) {
  const env = cliEnvironment()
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
    verifyCandidate(dir, root, profile === 'npm-safe-e2e')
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

function probeServices(dir) {
  const services = ['llm', 'session-store', 'session-data-persisted', 'session-projection', 'system-prompt',
    'fs-local', 'working-directory', 'working-directory-context', 'tools', 'tool-registry-native',
    'agent', 'jobs-local', 'agent-loop', 'user-approval']
  const insert = services.map(service => ({ id: 'e2e-' + service, name: '@deepseek-ai/dsh-' + service }))
  for (const file of ['cli-probe.mjs', 'registry-fixture.mjs', 'agent-turn.mjs']) {
    copyFileSync(join(import.meta.dirname, file), join(dir, file))
  }
  insert.push({ id: 'e2e-probe', name: './cli-probe.mjs' })
  return insert
}

if (upgrade) test('DSH replaces the plugin twice and preserves a profile across restarts', () => {
  assert.ok(cache)
  const profile = 'npm-safe-upgrade'
  const dir = join(home, 'profiles', profile)
  const old = join(root, 'baseline')
  const previous = read(join(old, 'expected-install.json'))
  initProfile(dir, [])
  appendFileSync(join(dir, 'pnpm-workspace.yaml'), '\noffline: true\nignoreScripts: true\n')
  if (previous.published) {
    // Only the old public plugin needs a separately installed facade.
    appendFileSync(join(dir, 'pnpm-workspace.yaml'), [
      'overrides:', '  "@npm-safe/core-dsh@' + previous.facade + '": "file:../../../baseline/facade.tgz"', '',
    ].join('\n'))
  }
  const config = () => dsh('--profile', profile, '--dump-config')
  const before = config()
  const stateDir = join(root, 'profile state', 'shared')
  const db = join(stateDir, 'npm-safe.db')
  assert.equal(existsSync(db), false)
  const folder = join(root, 'candidate files')
  mkdirSync(folder)
  const patch = join(dir, 'cordis.patch.yml')
  const original = readFileSync(patch)
  const observed = []
  for (const [index, source] of [old, root, old].entries()) {
    const { version } = read(join(source, 'expected-install.json'))
    const file = 'npm-safe-dsh-tool-npm-safe-' + version + '.tgz'
    if (index < 2) copyFileSync(join(source, 'candidate.tgz'), join(folder, file))
    assert.ok(readFileSync(join(folder, file)).equals(readFileSync(join(source, 'candidate.tgz'))))
    dsh('plugin', '--profile', profile, 'add', './candidate files/' + file, '--offline', '--ignore-scripts')
    verifyCandidate(dir, source, true)
    assert.deepEqual(read(join(dir, 'package.json')).dsh.profile.bundles, [name])
    assert.ok(config().includes(name))
    writeFileSync(patch, JSON.stringify([
      { id: 'tool-npm-safe', config: { stateDir } }, { insert: probeServices(dir) },
    ]))
    const step = 'switch-' + index
    const output = dsh('--profile', profile, step)
    const evidence = JSON.parse(output.match(/^DSH_SWITCH_PASSED (.+)$/m)?.[1] ?? '{}')
    assert.equal(evidence.step, step)
    const control = output.match(/^DSH_STRUCTURAL_CONTROL (absent|filler-log 2)/m)?.[1]
    assert.ok(control)
    const holdingControl = output.match(/^DSH_HOLDING_CONTROL (absent|present)/m)?.[1]
    assert.ok(holdingControl)
    observed.push({ control, holdingControl })
    assert.ok(existsSync(db))
    console.log('DSH_SWITCH ' + JSON.stringify({ ...evidence, version, control, holdingControl, setting: 'persisted', watch: 'fixture-paper' }))
    writeFileSync(patch, original)
  }
  assert.deepEqual(observed[0], observed[2])
  if (previous.published) {
    assert.deepEqual(observed.map(row => row.control), ['filler-log 2', 'filler-log 2', 'filler-log 2'])
    assert.deepEqual(observed.map(row => row.holdingControl), ['absent', 'present', 'absent'])
  }
  dsh('plugin', '--profile', profile, 'remove', name)
  assert.equal(config(), before)
  assert.ok(!existsSync(join(dir, 'node_modules', name, 'package.json')))
  assert.ok(existsSync(db), 'Removal must not delete user data')
  console.log('DSH_SWITCH_REMOVED profile restored, scanner state retained')
})

if (!upgrade) test('the real CLI selects the packed layer, dispatches through the booted profile and removes it', () => {
  assert.equal(dsh('--version').trim(), cli.version)
  const profile = 'npm-safe-e2e'
  const dir = install(profile)
  assert.deepEqual(read(join(dir, 'package.json')).dsh.profile.bundles, [name])
  assert.match(dsh('--profile', profile, '--dump-config'), /@npm-safe\/dsh-tool-npm-safe/)
  const insert = probeServices(dir)
  writeFileSync(join(dir, 'cordis.patch.yml'), JSON.stringify([{ insert }]))
  const output = dsh('--profile', profile)
  assert.match(output, /DSH_NATIVE_SCAN_PASSED/)
  assert.match(output, /DSH_STRUCTURAL_CONTROL (filler-log 2|absent)/)
  console.log(output.split('\n').find(line => line.includes('DSH_STRUCTURAL_CONTROL')))
  const holding = output.match(/^DSH_HOLDING_CONTROL (absent|present)/m)
  assert.ok(holding)
  console.log(holding[0])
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

function webPresetList() {
  const body = (bundle, preset) => {
    const main = createRequire(manifest).resolve('@deepseek-ai/dsh-' + bundle + '/package.json')
    return readFileSync(join(dirname(main), 'presets', preset + '.patch.yml'), 'utf8')
      .replace(/\r\n/g, '\n').split('\n').filter(line => !/^\s*#/.test(line)).join('\n').trim()
  }
  const presets = ['standard', 'chat', 'minimal', 'cordis', 'ptc']
  for (const preset of presets) {
    assert.equal(body('sdk-preset', preset), body('web-app', preset), 'Web preset differs from SDK: ' + preset)
  }
  return presets.filter(preset => preset !== 'ptc' || process.env.TEST_PTC)
}

async function exerciseProfile(dir, profile, preset) {
  const sdk = profile === 'sdk' || profile === 'sdk-preset'
  const acp = profile === 'acp'
  const web = profile === 'web'
  const stateDir = join(root, 'profile state', profile, preset ?? 'default')
  assert.equal(existsSync(stateDir), false)
  for (const file of ['cli-provider.mjs', 'agent-turn.mjs', 'registry-fixture.mjs']) {
    copyFileSync(join(import.meta.dirname, file), join(dir, file))
  }
  const patch = join(dir, 'cordis.patch.yml')
  if (web) copyFileSync(join(import.meta.dirname, 'web-probe.mjs'), join(dir, 'web-probe.mjs'))
  const original = readFileSync(patch)
  try {
    writeFileSync(patch, JSON.stringify([
      { id: 'tool-npm-safe', config: { stateDir } },
      { id: 'agent-default-model', config: { provider: 'fixture', model: 'offline' } },
      ...['session-title-llm', 'session-telemetry-otel', 'llm-deepseek', 'llm-deepseek-account',
        'llm-pi-ai', 'upstream-skills'].map(id => ({ id, disabled: true })),
      ...[...(web ? [] : ['credentials']), 'authorization', 'deepseek-account', 'hmr',
        ...(sdk ? ['mcp-manager', 'schedule', 'tool-schedule'] : [])].map(id => ({ id, disabled: true })),
      ...(acp ? [{ id: 'acp', config: { provider: 'fixture', model: 'offline' } }] : []),
      ...(web ? [
        { id: 'web-runtime', config: { openBrowser: false, printUrl: false, surfaceContext: true } },
        { id: 'credentials', config: { path: join(home, '.credentials.yaml') } },
        ...['mcp-manager', 'mcp-account', 'schedule', 'client-hmr', 'open-in-app'].map(id => ({ id, disabled: true })),
      ] : []),
      ...(preset ? [{ id: 'agent-preset-registry', config: { default: preset } }] : []),
      ...(preset === 'ptc' ? [{ id: 'ptc-runtime', config: { disableNodeApi: true, timeoutMs: 7500 } }] : []),
      { insert: [
        { id: 'e2e-provider', name: './cli-provider.mjs', config: { sdk, acp, web, preset } },
        ...(web ? [{ id: 'web-probe', name: './web-probe.mjs' }] : []),
      ] },
    ]))
    if (web) {
      const output = dsh('--profile', 'web', '--no-open', '--host', '127.0.0.1', '--port', '0')
      assert.ok(output.includes('DSH_WEB_SESSION_PASSED'), 'Web session did not complete')
      assert.ok(existsSync(join(stateDir, 'npm-safe.db')))
      console.log('DSH Web verified HTTP authentication requirement and SessionController turn')
      return
    }
    if (sdk || acp) {
      if (sdk) await runSdk(bin, cliEnvironment(), await fromCli('@deepseek-ai/dsh-sdk-protocol'), profile, preset)
      else await runAcp(bin, cliEnvironment(), await fromCli('@agentclientprotocol/sdk'))
      assert.ok(existsSync(join(stateDir, 'npm-safe.db')))
      return
    }
    const run = (...args) => dsh('--profile', 'headless', '--json', ...args).trim().split(/\r?\n/).map(line => JSON.parse(line))
    const events = run('Inspect the test release')
    assert.ok(existsSync(join(stateDir, 'npm-safe.db')))
    assert.equal(events[0].type, 'session')
    const { sessionId } = events[0]
    assert.ok(sessionId)
    assert.deepEqual(events.filter(e => e.type === 'tool_call').map(e => e.tool), ['check_package', 'settings_set'])
    const results = events.filter(e => e.type === 'tool_result')
    assert.equal(results[0].status, 'completed', JSON.stringify(results[0]))
    assert.match(results[0].result, /suspicious/)
    assert.match(results[0].result, /setup\.cjs/)
    assert.equal(results[1].status, 'error', JSON.stringify(results[1]))
    assert.match(results[1].result, /approv|deni|reject/i)
    assert.equal(events.at(-1).type, 'final')
    assert.equal(events.at(-1).reason.kind, 'completed')
    assert.equal(events.at(-1).text, 'Inspection complete')
    const resume = run('--session-id', sessionId, 'Check persisted state')
    assert.equal(resume[0].sessionId, sessionId)
    assert.deepEqual(resume.filter(e => e.type === 'tool_call').map(e => e.tool), ['settings_get'])
    assert.match(resume.find(e => e.type === 'tool_result').result, /test\.headless=\(unset\)/)
    assert.equal(resume.at(-1).text, 'State verified')
    console.log('DSH headless JSON verified scan, write denial and resume in a second process')
  } finally {
    writeFileSync(patch, original)
  }
}

const { PROFILE_TEMPLATES } = await fromCli('@deepseek-ai/dsh-official-bundles')
const stock = Object.keys(PROFILE_TEMPLATES).filter(p => PROFILE_TEMPLATES[p].bundles.includes('@deepseek-ai/dsh-base'))
assert.ok(stock.includes('web') && stock.includes('headless'))
if (process.env.TEST_SDK) assert.ok(stock.includes('sdk') && stock.includes('sdk-preset'), 'Both SDK profiles are required')
if (process.env.TEST_ACP) assert.ok(stock.includes('acp'), 'This CLI has no ACP profile')
for (const profile of upgrade ? [] : stock) test('stock profile loads the bundle and restores its original configuration: ' + profile, async () => {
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
  if ((profile === 'web' && process.env.TEST_WEB) ||
    (profile === 'headless' && process.env.TEST_HEADLESS) || (profile === 'acp' && process.env.TEST_ACP) ||
    ((profile === 'sdk' || profile === 'sdk-preset') && process.env.TEST_SDK)) {
    const presets = profile === 'sdk-preset' ? webPresetList() : [undefined]
    for (const preset of presets) await exerciseProfile(dir, profile, preset)
  }
  dsh('plugin', '--profile', profile, 'remove', name)
  assert.ok(dsh('--profile', profile, '--dump-config') === baseline, profile + ' must recover its original configuration')
})
