// Offline by default. Rebuild the packs for every host and compare them to one staging set.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { publishedBaseline } from './previous-release.mjs'

const root = resolve(import.meta.dirname, '..')
const path = { type: 'string' }
const hosts = { type: 'string', multiple: true, default: [] }
const { values: args } = parseArgs({
  options: {
    rounds: { type: 'string', default: '1' }, host: hosts, 'profile-host': hosts, cli: path,
    'candidate-cache': path, 'trial-core': path, 'previous-packs': path, 'live-registry': { type: 'boolean' },
    web: { type: 'boolean' }, out: path, help: { type: 'boolean' },
  },
})
if (args.help) {
  console.log([
    'pnpm run gauntlet [--rounds N] [--out DIR]',
    '  --host DIR           also exercise this installed testkit + peers (repeatable)',
    '  --profile-host DIR   also exercise this installed profile manager (repeatable)',
    '  --cli DIR            add CLI, stock profiles, ACP, headless, SDKs and read-only run_code',
    '  --web                serve an authenticated Web session on loopback only (requires --cli)',
    '  --candidate-cache D  install single packs in each host from a prepared offline cache',
    '  --trial-core FILE    also stage and install a private scanner trial on all hosts (requires --candidate-cache)',
    '  --previous-packs D   also round-trip the pinned npm 2.2.0 archives (requires --cli and --trial-core)',
    '  --live-registry      explicitly fetch is-number@7.0.0 in the CLI (requires --cli)',
    'All host paths must contain node_modules. No host is downloaded or installed.',
  ].join('\n'))
  process.exit(0)
}
const rounds = Number(args.rounds)
assert.ok(/^[1-9]\d*$/.test(args.rounds) && Number.isSafeInteger(rounds), '--rounds must be a positive integer')
assert.ok(!args['live-registry'] || args.cli, '--live-registry requires --cli')
assert.ok(!args.web || args.cli, '--web requires --cli')
assert.ok(args['candidate-cache'] !== '', '--candidate-cache requires a cache path')
const trialPath = args['trial-core']
const previous = args['previous-packs']
assert.ok(previous === undefined || (previous.trim() && args.cli && trialPath),
  '--previous-packs requires an archive directory, --cli and --trial-core')
assert.ok(trialPath === undefined || (trialPath && args['candidate-cache']), '--trial-core requires --candidate-cache')
assert.ok(args.cli !== '' && args.out !== '' && [...args.host, ...args['profile-host']].every(Boolean), 'Expected a directory')
assert.match(process.env.npm_execpath ?? '', /pnpm\.(?:c?js|mjs)$/i, 'Use pnpm run gauntlet')
const manifest = file => JSON.parse(readFileSync(join(root, file), 'utf8'))
const version = manifest('packages/tool-npm-safe/package.json').version
const out = resolve(args.out ?? join(root, 'release-assets', 'adapters-' + version))
const stages = []
const env = { ...process.env, NO_COLOR: '1', NPM_SAFE_NO_UPDATE_CHECK: '1' }
delete env.FORCE_COLOR
const scratch = mkdtempSync(join(tmpdir(), 'npm-safe-gauntlet-'))
const artifacts = join(scratch, 'staged')
const trials = join(artifacts, 'trial')
const hostsToTest = [
  ['host', []],
  ['profile', ['--profile']],
  ...args.host.map(dir => ['host', [resolve(dir)]]),
  ...args['profile-host'].map(dir => ['profile', ['--profile', resolve(dir)]]),
]
if (args.cli) {
  const cli = ['--cli', resolve(args.cli), '--ptc', '--headless', '--sdk', '--acp']
  if (args['live-registry']) cli.push('--live-registry')
  if (args.web) cli.push('--web')
  hostsToTest.push(['cli', cli])
}
const install = args['candidate-cache'] ? ['--candidate-cache', resolve(args['candidate-cache'])] : []
const sessions = hostsToTest.flatMap(([stage, flags]) => {
  const base = [...flags, ...install]
  const both = [[stage, base]]
  if (trialPath) both.push([stage + '-trial', [...base, '--trial-core', resolve(trialPath)]])
  return both
})
if (args.cli && trialPath) {
  const upgrade = ['--upgrade', '--cli', resolve(args.cli), ...install, '--trial-core', resolve(trialPath)]
  sessions.push(['upgrade', upgrade])
  if (previous) sessions.push(['published-upgrade', [...upgrade, '--previous-packs', resolve(previous)]])
}

// The regular baseline uses this round's adapter with the pinned scanner.
// The published baseline uses all three original, integrity-pinned 2.2.0 packages.
function upgradeSummary(output, round, published) {
  const cli = stages.find(row => row.stage === 'cli' && row.round === round)
  const trial = stages.find(row => row.stage === 'cli-trial' && row.round === round)
  assert.ok(cli && trial)
  assert.match(output, /^DSH_SWITCH_REMOVED profile restored, scanner state retained/m)
  const path = [...output.matchAll(/^DSH_SWITCH (.+)$/gm)].map(([, json]) => JSON.parse(json))
  const files = [...output.matchAll(/^Verified (\d+) installed candidate files/gm)].map(m => Number(m[1]))
  assert.equal(path.length, 3)
  assert.equal(files.length, 3)
  const baseline = published ? publishedBaseline : cli
  for (const [index, expected] of [baseline, trial, baseline].entries()) {
    const step = path[index]
    assert.equal(step.step, 'switch-' + index)
    assert.equal(step.version, expected.plugin)
    assert.equal(step.control, expected.structuralControl, 'Cached result differs from a clean installation')
    assert.equal(step.holdingControl, expected.holdingControl, 'Cached holding notice differs from a clean installation')
    assert.equal(files[index], expected.installedFiles)
    step.installedFiles = files[index]
    step.scanner = expected.scanner
  }
  return { dsh: cli.dsh, cordis: cli.cordis, transitions: path, profileRestored: true, stateRetained: true }
}

function run(stage, argv, round) {
  console.log('\n== ' + stage + (round ? ' (' + round + '/' + rounds + ')' : '') + ' ==')
  const start = Date.now()
  const result = spawnSync(process.execPath, argv, {
    cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024,
    env,
  })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.error) throw result.error
  assert.equal(result.status, 0, stage + ' failed. No new artifacts were delivered.')
  const record = { stage, round, elapsedMs: Date.now() - start }
  if (argv[0] === 'scripts/use-core-tarball.mjs') {
    const suites = [...result.stdout.matchAll(/\bTests\s+(\d+) passed\s+\((\d+)\)/g)]
    // The pinned Vitest version prints one summary per workspace package.
    assert.equal(suites.length, 2, 'Expected both unit suites with no skipped tests')
    assert.ok(suites.every(([, passed, total]) => Number(passed) > 0 && passed === total), 'Incomplete unit suite')
    record.pass = suites.reduce((count, match) => count + Number(match[1]), 0)
  }
  if (stage === 'upgrade' || stage === 'published-upgrade') {
    Object.assign(record, upgradeSummary(result.stdout, round, stage === 'published-upgrade'))
  } else if (round) {
    const versions = result.stdout.match(/^DSH (\S+), plugin (\S+), shared scanner (\S+)/m)
    record.dsh = versions?.[1]
    record.plugin = versions?.[2]
    record.scanner = versions?.[3]
    assert.ok(record.dsh, 'No DSH release identified')
    record.cordis = result.stdout.match(/^Cordis (\S+)/m)?.[1]
    assert.ok(record.cordis, 'Missing Cordis version')
    record.structuralControl = result.stdout.match(/^DSH_STRUCTURAL_CONTROL (absent|filler-log 2)/m)?.[1]
    assert.ok(record.structuralControl, 'Missing scanner comparison')
    record.holdingControl = result.stdout.match(/^DSH_HOLDING_CONTROL (absent|present)/m)?.[1]
    assert.ok(record.holdingControl, 'Missing holding notice comparison')
    if (record.scanner === '2.3.0') assert.equal(record.holdingControl, 'present')
    const previous = stages.find(row => row.round && row.scanner === record.scanner)
    if (previous) {
      assert.equal(record.structuralControl, previous.structuralControl, 'Inconsistent control across hosts')
      assert.equal(record.holdingControl, previous.holdingControl, 'Inconsistent holding notice across hosts')
    }
    if (args['candidate-cache']) {
      const match = result.stdout.match(/^Verified (\d+) installed candidate files/m)
      assert.ok(Number(match?.[1]) > 0, 'No package-level file verification')
      record.installedFiles = Number(match[1])
      assert.equal(record.plugin.includes('-trial.'), stage.endsWith('-trial'))
      assert.equal(record.scanner.includes('-trial.'), stage.endsWith('-trial'))
    }
  }
  if (stage === 'cli' || stage === 'cli-trial') {
    const output = result.stdout
    assert.match(output, /^DSH headless JSON verified/m)
    assert.match(output, /^DSH ACP v1 verified/m)
    if (args.web) assert.match(output, /^DSH Web verified HTTP authentication requirement and SessionController turn/m)
    assert.match(output, /^DSH run_code returned structured scan evidence/m)
    record.rpc = Object.fromEntries([...output.matchAll(/^DSH (sdk[\w-]*) JSON-RPC verified (\d+) calls and (\d+) approvals/gm)]
      .map(([, id, calls, approvals]) => [id, { calls: Number(calls), approvals: Number(approvals) }]))
    assert.equal(Object.keys(record.rpc).length, 6, 'Expected SDK and five presets')
    if (args['live-registry']) {
      const match = output.match(/^LIVE_PACKAGE is-number@7\.0\.0 complete verified (\d+) files/m)
      assert.ok(Number(match?.[1]) > 0, 'No verified registry sample')
      record.registrySample = { release: 'is-number@7.0.0', status: 'complete', integrityVerified: true, filesScanned: Number(match[1]) }
    }
  }
  if (round || argv[0] === '--test') {
    for (const field of ['tests', 'pass', 'fail', 'skipped', 'cancelled', 'todo']) {
      const matches = result.stdout.match(new RegExp('\\b' + field + ' (\\d+)\\s*$', 'm'))
      assert.ok(matches, 'Missing test count for ' + field)
      record[field] = Number(matches[1])
    }
    assert.ok(record.pass > 0 && !record.fail && !record.cancelled && !record.todo, 'Incomplete test run')
    assert.equal(record.tests, record.pass + record.skipped, 'Inconsistent test counts')
    if (record.skipped) {
      assert.ok((stage === 'host' || stage === 'host-trial') && record.dsh === '0.2.2-rc.3' && record.skipped === 1 &&
        result.stdout.includes('This DSH release only supports a local working directory'), 'Unexpected skipped test')
      record.skipReason = 'Remote working directory selection is unavailable in this DSH release'
    }
  }
  stages.push(record)
}

function verifiedArchives(dir, count) {
  const files = {}
  const sums = readFileSync(join(dir, 'SHA512SUMS'), 'utf8').trim().split(/\r?\n/)
  for (const line of sums) {
    const match = /^([a-f0-9]{128})  (npm-safe-[\w.-]+\.tgz)$/.exec(line)
    assert.ok(match, 'Malformed SHA512SUMS entry')
    const [, digest, file] = match
    assert.equal(createHash('sha512').update(readFileSync(join(dir, file))).digest('hex'), digest)
    files[file] = digest
  }
  assert.equal(Object.keys(files).length, count)
  return files
}

try {
  run('DSH compatibility declarations', ['--test', 'scripts/lint-host.mjs'])
  run('pin, build, types and unit tests', ['scripts/use-core-tarball.mjs', '--verify'])
  run('archive guardrails', ['--test', 'scripts/core-archive.test.mjs', 'scripts/installed-candidate.test.mjs'])
  run('facade', ['scripts/smoke-facade.mjs'])
  run('pack', ['scripts/pack-adapters.mjs', artifacts])
  if (trialPath) run('pack private trial', ['scripts/pack-adapters.mjs', '--trial-core', resolve(trialPath), trials])
  for (let round = 1; round <= rounds; round++) {
    for (const [stage, flags] of sessions) {
      const dir = stage.endsWith('-trial') ? trials : artifacts
      run(stage, ['scripts/test-packed.mjs', ...flags, '--verify-packs', dir], round)
    }
  }

  const files = verifiedArchives(artifacts, 3)
  const trial = trialPath ? {
    scanner: JSON.parse(readFileSync(join(trials, 'trial-core.json'), 'utf8')),
    sha512: verifiedArchives(trials, 1),
  } : null
  const report = {
    completedAt: new Date().toISOString(), platform: process.platform, arch: process.arch, node: process.version,
    version, scanner: manifest('vendor/core-release.json'), rounds, stages, sha512: files, trial,
    hostInstall: args['candidate-cache'] ? 'single-pack-offline-existing-native-binding' : 'paired-packs-linked-scanner',
    cli: args.cli ? {
      install: args['candidate-cache'] ? 'single-pack-offline-existing-native-binding' : 'paired-packs-linked-scanner',
      headless: true, sdk: true, sdkPreset: true, acp: true, ptc: true,
      web: args.web ? 'loopback-http-auth-and-session-controller' : 'configuration-only',
      upgrade: !!trialPath, publishedUpgrade: !!previous,
      liveRegistry: !!args['live-registry'], provider: 'scripted',
    } : null,
  }
  mkdirSync(out, { recursive: true })
  for (const file of [...Object.keys(files), 'SHA512SUMS']) copyFileSync(join(artifacts, file), join(out, file))
  if (trial) {
    mkdirSync(join(out, 'trial'), { recursive: true })
    for (const file of [...Object.keys(trial.sha512), 'SHA512SUMS', 'trial-core.json']) {
      copyFileSync(join(trials, file), join(out, 'trial', file))
    }
  }
  writeFileSync(join(out, 'gauntlet-report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('\nPassed ' + stages.length + ' stages. Verified packages and report in ' + out)
} finally {
  await rm(scratch, { recursive: true, force: true, maxRetries: 3 })
}
