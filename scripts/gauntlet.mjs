// Offline by default. Rebuild the packs for every host and compare them to one staging set.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const root = resolve(import.meta.dirname, '..')
const path = { type: 'string' }
const hosts = { type: 'string', multiple: true, default: [] }
const { values: args } = parseArgs({
  options: {
    rounds: { type: 'string', default: '1' }, host: hosts, 'profile-host': hosts, cli: path,
    'candidate-cache': path, 'live-registry': { type: 'boolean' }, out: path, help: { type: 'boolean' },
  },
})
if (args.help) {
  console.log([
    'pnpm run gauntlet [--rounds N] [--out DIR]',
    '  --host DIR           also exercise this installed testkit + peers (repeatable)',
    '  --profile-host DIR   also exercise this installed profile manager (repeatable)',
    '  --cli DIR            add CLI, stock profiles, headless, SDK and read-only run_code',
    '  --candidate-cache D  use a prepared offline cache for a full single-pack install (requires --cli)',
    '  --live-registry      explicitly fetch is-number@7.0.0 in the CLI (requires --cli)',
    'All host paths must contain node_modules. No host is downloaded or installed.',
  ].join('\n'))
  process.exit(0)
}
const rounds = Number(args.rounds)
assert.ok(/^[1-9]\d*$/.test(args.rounds) && Number.isSafeInteger(rounds), '--rounds must be a positive integer')
assert.ok(!args['live-registry'] || args.cli, '--live-registry requires --cli')
assert.ok(args['candidate-cache'] === undefined || (args.cli && args['candidate-cache']), '--candidate-cache requires --cli and a cache path')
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
const options = ['--verify-packs', artifacts]
const sessions = [
  ['host', []],
  ['profile', ['--profile']],
  ...args.host.map(dir => ['host', [resolve(dir)]]),
  ...args['profile-host'].map(dir => ['profile', ['--profile', resolve(dir)]]),
]
if (args.cli) {
  const cli = ['--cli', resolve(args.cli), '--ptc', '--headless', '--sdk']
  if (args['candidate-cache']) cli.push('--candidate-cache', resolve(args['candidate-cache']))
  if (args['live-registry']) cli.push('--live-registry')
  sessions.push(['cli', cli])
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
    record.pass = suites.reduce((count, match) => count + Number(match[1]), 0)
  }
  if (round) {
    record.dsh = result.stdout.match(/^DSH (\S+), plugin/m)?.[1]
    assert.ok(record.dsh, 'No DSH release identified')
  }
  if (round || argv[0] === '--test') {
    for (const field of ['pass', 'fail', 'skipped', 'cancelled']) {
      const matches = result.stdout.match(new RegExp('\\b' + field + ' (\\d+)\\s*$', 'm'))
      assert.ok(matches, 'Missing test count for ' + field)
      record[field] = Number(matches[1])
    }
    assert.ok(record.pass > 0 && !record.fail && !record.cancelled, 'No successful run')
    if (record.skipped) {
      assert.ok(stage === 'host' && record.skipped === 1 &&
        result.stdout.includes('This DSH release only supports a local working directory'), 'Unexpected skipped test')
    }
  }
  stages.push(record)
}

try {
  run('pin, build, types and unit tests', ['scripts/use-core-tarball.mjs', '--verify'])
  run('archive guardrails', ['--test', 'scripts/core-archive.test.mjs'])
  run('facade', ['scripts/smoke-facade.mjs'])
  run('pack', ['scripts/pack-adapters.mjs', artifacts])
  for (let round = 1; round <= rounds; round++) {
    for (const [stage, args] of sessions) run(stage, ['scripts/test-packed.mjs', ...args, ...options], round)
  }

  const files = {}
  const sums = readFileSync(join(artifacts, 'SHA512SUMS'), 'utf8').trim().split(/\r?\n/)
  for (const line of sums) {
    const match = /^([a-f0-9]{128})  (npm-safe-[\w.-]+\.tgz)$/.exec(line)
    assert.ok(match, 'Malformed SHA512SUMS entry')
    const [, digest, file] = match
    assert.equal(createHash('sha512').update(readFileSync(join(artifacts, file))).digest('hex'), digest)
    files[file] = digest
  }
  assert.equal(Object.keys(files).length, 3)
  const report = {
    completedAt: new Date().toISOString(), platform: process.platform, arch: process.arch, node: process.version,
    version, scanner: manifest('vendor/core-release.json'), rounds, stages, sha512: files,
    cli: args.cli ? {
      install: args['candidate-cache'] ? 'single-pack-offline-existing-native-binding' : 'paired-packs-linked-scanner',
      headless: true, sdk: true, ptc: true, liveRegistry: !!args['live-registry'], provider: 'scripted',
    } : null,
  }
  mkdirSync(out, { recursive: true })
  for (const file of [...Object.keys(files), 'SHA512SUMS']) copyFileSync(join(artifacts, file), join(out, file))
  writeFileSync(join(out, 'gauntlet-report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('\nPassed ' + stages.length + ' stages. Verified packages and report in ' + out)
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
