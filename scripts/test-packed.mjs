// Run the published entrypoints with the repository's locked host peers and SQLite binding.
// All tests are offline unless --cli <host> --live-registry is explicitly requested.
import assert from 'node:assert/strict'
import { archiveNames, packAdapters, packCandidate } from './pack-adapters.mjs'
import { trialCore } from './trial-core.mjs'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
    cli: path, profile: flag, 'verify-packs': path, 'dev-core': path, 'trial-core': path,
    'candidate-cache': path, 'live-registry': flag, ptc: flag, headless: flag, sdk: flag, acp: flag, web: flag,
  },
})
const cli = args.cli !== undefined
assert.ok(cli ? args.cli && !args.profile && !positionals.length : positionals.length <= 1,
  'Choose [--profile] [host-dir] or --cli <host-dir>')
for (const key of ['live-registry', 'candidate-cache', 'ptc', 'headless', 'sdk', 'acp', 'web']) {
  if (args[key] !== undefined) assert.ok(cli && args[key], '--' + key + ' requires --cli <host-dir>')
}
const profile = cli || args.profile
if (args['trial-core'] !== undefined) {
  assert.ok(cli && args['candidate-cache'], '--trial-core requires an isolated --cli and --candidate-cache')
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

function link(directory, name, source = join(directory, 'node_modules', name)) {
  const target = join(modules, name)
  mkdirSync(dirname(target), { recursive: true })
  symlinkSync(realpathSync(source), target, 'junction')
}

try {
  const pair = packAdapters(scratch, profile ? join(scratch, 'inspect') : modules)
  const { plugin, release } = pair
  const trial = await trialCore(args['trial-core'])
  const local = profile && packCandidate(scratch, pair, trial)
  if (trial) {
    console.log('PRIVATE TRIAL: ' + trial.pkg.version + ' (not a release verification)')
    writeFileSync(join(scratch, 'trial-core.json'), JSON.stringify({
      source: trial.source, version: trial.pkg.version, checksums: trial.checksums,
    }))
  }
  if (args['verify-packs'] !== undefined) {
    const archives = archiveNames(pair, local)
    for (const [file, filename] of archives) {
      const expected = readFileSync(resolve(args['verify-packs'], filename))
      assert.ok(readFileSync(join(scratch, file)).equals(expected), 'Package changed since staging: ' + filename)
    }
    console.log('Verified identical bytes for ' + archives.length + ' staged archives')
  }
  link(join(root, 'packages/core'), release.name, dev)
  const scanner = readJson(join(modules, release.name, 'package.json'))
  assert.equal(scanner.name, release.name)
  if (dev) console.log('DEVELOPMENT CORE (linked only, not a release verification): ' + realpathSync(dev))
  else assert.equal(scanner.version, release.version)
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
  const installedVersion = args['candidate-cache'] ? local.version : plugin.version
  console.log(`DSH ${[...versions][0]}, plugin ${installedVersion}, shared scanner ${trial?.pkg.version ?? scanner.version}`)
  if (profile) {
    writeFileSync(join(hostRoot, 'package.json'), JSON.stringify({
      name: 'npm-safe-test-host', private: true, version: [...versions][0], dependencies,
    }))
  }
  const suite = cli ? 'cli.test.mjs' : profile ? 'profile.test.mjs' : 'host.test.mjs'
  const clients = cli ? ['cli-probe.mjs', 'cli-provider.mjs', 'web-probe.mjs', 'sdk-client.mjs', 'acp-client.mjs'] : []
  for (const file of [suite, 'registry-fixture.mjs', 'agent-turn.mjs', ...clients]) {
    copyFileSync(join(root, 'scripts/host', file), join(hostRoot, file))
  }
  const env = {
    HOME: scratch, USERPROFILE: scratch, TMP: scratch, TEMP: scratch, TMPDIR: scratch,
    NPM_SAFE_NO_UPDATE_CHECK: '1', NPM_SAFE_MALWARE_INDEX: join(scratch, 'index.sqlite'),
    DSH_HOME: join(scratch, '.dsh'), DSH_TELEMETRY_DISABLED: '1', TEST_PNPM: pnpm,
    XDG_CONFIG_HOME: join(scratch, 'config'), XDG_CACHE_HOME: join(scratch, 'cache'),
    LOCALAPPDATA: join(scratch, 'Local'), APPDATA: join(scratch, 'Roaming'),
  }
  if (args['live-registry']) env.TEST_LIVE_REGISTRY = '1'
  if (args.ptc) env.TEST_PTC = '1'
  if (args.headless) env.TEST_HEADLESS = '1'
  if (args.sdk) env.TEST_SDK = '1'
  if (args.acp) env.TEST_ACP = '1'
  if (args.web) env.TEST_WEB = '1'
  if (args['candidate-cache']) env.TEST_CANDIDATE_CACHE = realpathSync(args['candidate-cache'])
  for (const key of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'WINDIR', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  execFileSync(process.execPath, ['--test', '--test-reporter=spec', join(hostRoot, suite)], {
    cwd: scratch, stdio: 'inherit', env, timeout: cli ? 360_000 : 90_000,
  })
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
