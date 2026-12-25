// Run the published entrypoints with the repository's locked host peers and SQLite binding.
// All tests are offline unless --cli <host> --live-registry is explicitly requested.
import assert from 'node:assert/strict'
import { archiveNames, packAdapters, packCandidate } from './pack-adapters.mjs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { gunzipSync } from 'node:zlib'
import { readCoreArchive, readEntries } from './core-archive.mjs'
import { verifyCandidate, cachePaths } from './host/installed-candidate.mjs'
import { stagePreviousRelease } from './previous-release.mjs'
import { trialCore } from './trial-core.mjs'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const root = resolve(import.meta.dirname, '..')
const pnpm = process.env.npm_execpath
assert.ok(pnpm && /pnpm\.(?:c?js|mjs)$/i.test(pnpm), 'Use pnpm run test:host after building both packages')
// Optionally use a second, already installed testkit + peers without changing the lockfile.
const flag = { type: 'boolean' }
const path = { type: 'string' }
const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    cli: path, profile: flag, upgrade: flag, 'verify-packs': path, 'previous-packs': path, 'dev-core': path, 'trial-core': path,
    'candidate-cache': path, 'live-registry': flag, ptc: flag, headless: flag, sdk: flag, acp: flag, web: flag,
  },
})
const cli = args.cli !== undefined
assert.ok(cli ? args.cli && !args.profile && !positionals.length : positionals.length <= 1,
  'Choose [--profile] [host-dir] or --cli <host-dir>')
for (const key of ['live-registry', 'ptc', 'headless', 'sdk', 'acp', 'web']) {
  if (args[key] !== undefined) assert.ok(cli && args[key], '--' + key + ' requires --cli <host-dir>')
}
const profile = cli || args.profile
const previous = args['previous-packs']
if (previous !== undefined) assert.ok(args.upgrade && previous.trim(), '--previous-packs <dir> requires --upgrade')
if (args.upgrade) {
  assert.ok(cli && args['trial-core'] && args['candidate-cache'], 'Upgrade needs --cli, --trial-core and --candidate-cache')
  assert.ok(!['headless', 'acp', 'ptc', 'web', 'sdk', 'live-registry'].some(key => args[key]),
    'The offline upgrade check runs its own CLI profile')
}
const cache = args['candidate-cache']
assert.ok(cache !== '' && args['trial-core'] !== '', 'Expected a cache directory and a trial file when specified')
if (args['trial-core'] !== undefined) {
  assert.ok(cache, '--trial-core requires --candidate-cache')
}
const dev = args['dev-core']
if (dev !== undefined) {
  assert.ok(dev && !args['candidate-cache'] && !args['verify-packs'],
    'A development core is only for a separate linked test, never a release verification')
}
const hostDir = resolve(args.cli ?? positionals[0] ?? join(root, 'packages/tool-npm-safe'))
const scratch = mkdtempSync(join(tmpdir(), 'npm-safe-dsh-'))
// A profile has to resolve the actual installation, with no unpacked fallback above it.
const hostRoot = profile ? join(scratch, 'host') : scratch
const modules = join(hostRoot, 'node_modules')
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))

function link(name, source = join(hostDir, 'node_modules', name)) {
  const target = join(modules, name)
  mkdirSync(dirname(target), { recursive: true })
  symlinkSync(realpathSync(source), target, 'junction')
}

async function expectInstall(local, { release, facade }, trial, dir = scratch) {
  const checksums = {}
  const record = (prefix, entries) => {
    for (const [key, bytes] of entries) {
      checksums[prefix + '/' + key.slice('package/'.length)] = createHash('sha512').update(bytes).digest('hex')
    }
  }
  record(local.name, readEntries(gunzipSync(readFileSync(join(dir, 'candidate.tgz')), { maxOutputLength: 50 * 1024 * 1024 })))
  if (!trial) {
    const archive = await readCoreArchive(join(root, 'vendor', release.filename))
    assert.equal(archive.integrity, release.integrity)
    record(release.name, archive.entries)
  }
  writeFileSync(join(dir, 'expected-install.json'), JSON.stringify({
    name: local.name, version: local.version, facade: facade.version, scanner: trial?.pkg.version ?? release.version,
    trial: trial?.source, checksums,
  }))
}

function installInHost(local, env) {
  writeFileSync(join(scratch, 'package.json'), JSON.stringify({
    name: 'npm-safe-test-host', private: true, version: '0.0.0', dependencies: { [local.name]: 'file:./candidate.tgz' },
  }))
  writeFileSync(join(scratch, 'pnpm-workspace.yaml'), [
    'packages:', '  - .', 'nodeLinker: hoisted', 'autoInstallPeers: false', 'ignoreScripts: true', 'offline: true', '',
  ].join('\n'))
  try {
    execFileSync(process.execPath, [pnpm, 'install', '--offline', '--ignore-scripts', '--no-frozen-lockfile'], {
      cwd: scratch, env: { ...env, ...cachePaths(env.TEST_CANDIDATE_CACHE), CI: 'true' },
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true, timeout: 45_000,
    })
  } catch (error) {
    // pnpm writes offline resolution errors to stdout. Keep the useful text
    // without dumping a byte array or silently retrying over the network.
    const detail = error.stdout?.trim() || error.message
    throw new Error('Offline candidate installation failed. Check --candidate-cache.\n' + detail)
  }
  verifyCandidate(scratch, scratch, true, env.TEST_NATIVE_BINDING)
}

try {
  const pair = packAdapters(scratch, profile || cache ? join(scratch, 'inspect') : modules)
  const { plugin, release } = pair
  const trial = await trialCore(args['trial-core'])
  const local = (profile || cache) && packCandidate(scratch, pair, trial)
  if (trial) console.log('PRIVATE TRIAL: ' + trial.pkg.version + ' (not a release verification)')
  if (cache) await expectInstall(local, pair, trial)
  function verifyPacks(dir, candidate, staged) {
    if (staged === undefined) return
    const archives = archiveNames(pair, candidate)
    for (const [file, filename] of archives) {
      const expected = readFileSync(resolve(staged, filename))
      assert.ok(readFileSync(join(dir, file)).equals(expected), 'Package changed since staging: ' + filename)
    }
    console.log('Verified identical bytes for ' + archives.length + ' staged archives')
  }
  const staged = args['verify-packs']
  verifyPacks(scratch, local, args.upgrade && staged ? join(staged, 'trial') : staged)
  if (args.upgrade) {
    const base = join(scratch, 'baseline')
    mkdirSync(base)
    if (previous) {
      assert.equal(plugin.version, '2.2.0', 'Expected the 2.2.0 adapter for the published upgrade test')
      assert.equal(trial.source.version, plugin.version, 'Trial scanner and adapter releases must match')
      verifyPacks(scratch, undefined, staged)
      stagePreviousRelease(resolve(previous), base, release)
    } else {
      for (const pack of ['core.tgz', 'tool-npm-safe.tgz']) copyFileSync(join(scratch, pack), join(base, pack))
      const original = packCandidate(base, pair)
      await expectInstall(original, pair, undefined, base)
      verifyPacks(base, original, staged)
    }
  }
  const source = realpathSync(dev ?? join(root, 'packages/core/node_modules', release.name))
  const scanner = readJson(join(source, 'package.json'))
  assert.equal(scanner.name, release.name)
  if (dev) console.log('DEVELOPMENT CORE (linked only, not a release verification): ' + source)
  else assert.equal(scanner.version, release.version)
  const env = {
    HOME: scratch, USERPROFILE: scratch, TMP: scratch, TEMP: scratch, TMPDIR: scratch,
    NPM_SAFE_NO_UPDATE_CHECK: '1', NPM_SAFE_MALWARE_INDEX: join(scratch, 'index.sqlite'),
    DSH_HOME: join(scratch, '.dsh'), DSH_TELEMETRY_DISABLED: '1', TEST_PNPM: pnpm,
    XDG_CONFIG_HOME: join(scratch, 'config'), XDG_CACHE_HOME: join(scratch, 'cache'),
    LOCALAPPDATA: join(scratch, 'Local'), APPDATA: join(scratch, 'Roaming'),
  }
  for (const key of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'WINDIR', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  if (cache) {
    env.TEST_CANDIDATE_CACHE = realpathSync(cache)
    env.TEST_NATIVE_BINDING = createRequire(join(source, 'package.json')).resolve('better-sqlite3/package.json')
    if (!profile) installInHost(local, env)
  } else {
    link(release.name, source)
  }
  const dependencies = {}
  const versions = new Set()
  const peers = [...Object.keys(plugin.peerDependencies), '@deepseek-ai/dsh-agent-loop-testkit',
    '@deepseek-ai/dsh-jobs-local', '@deepseek-ai/dsh-user-approval']
  if (cli) peers.splice(0, peers.length, '@deepseek-ai/dsh')
  else if (profile) peers.push('@deepseek-ai/dsh-app-boot', '@deepseek-ai/dsh-plugin-manager')
  for (const name of peers) {
    link(name)
    dependencies[name] = readJson(join(modules, name, 'package.json')).version
    if (name.startsWith('@deepseek-ai/dsh')) versions.add(dependencies[name])
  }
  assert.equal(versions.size, 1, 'DSH testkit and peers must belong to a single release')
  const installedVersion = cache ? local.version : plugin.version
  const cordis = cli ? createRequire(realpathSync(join(modules, '@deepseek-ai/dsh/package.json')))
    .resolve('@deepseek-ai/cordis/package.json') : join(modules, '@deepseek-ai/cordis/package.json')
  console.log('Cordis ' + readJson(cordis).version)
  console.log(`DSH ${[...versions][0]}, plugin ${installedVersion}, shared scanner ${trial?.pkg.version ?? scanner.version}`)
  if (profile) {
    writeFileSync(join(hostRoot, 'package.json'), JSON.stringify({
      name: 'npm-safe-test-host', private: true, version: [...versions][0], dependencies,
    }))
  }
  const suite = cli ? 'cli.test.mjs' : profile ? 'profile.test.mjs' : 'host.test.mjs'
  const clients = cli
    ? ['cli-probe.mjs', 'cli-provider.mjs', 'web-probe.mjs', 'sdk-client.mjs', 'acp-client.mjs']
    : profile ? ['profile-boot.mjs'] : []
  for (const file of [suite, 'registry-fixture.mjs', 'agent-turn.mjs', 'installed-candidate.mjs', ...clients]) {
    copyFileSync(join(root, 'scripts/host', file), join(hostRoot, file))
  }
  if (args['live-registry']) env.TEST_LIVE_REGISTRY = '1'
  if (args.ptc) env.TEST_PTC = '1'
  if (args.headless) env.TEST_HEADLESS = '1'
  if (args.sdk) env.TEST_SDK = '1'
  if (args.acp) env.TEST_ACP = '1'
  if (args.web) env.TEST_WEB = '1'
  if (args.upgrade) env.TEST_UPGRADE = '1'
  execFileSync(process.execPath, ['--test', '--test-reporter=spec', join(hostRoot, suite)], {
    cwd: scratch, stdio: 'inherit', env, timeout: cli ? 360_000 : 90_000,
  })
} finally {
  await rm(scratch, { recursive: true, force: true, maxRetries: 3 })
}
