// Standard registry packages plus a private, self-contained DSH adapter for pre-release trials.
// Normally only the facade is bundled. --trial-core explicitly embeds an unreleased scanner.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { readEntries } from './core-archive.mjs'
import { parseArgs } from 'node:util'
import { stageTrial, trialCore } from './trial-core.mjs'

const root = resolve(import.meta.dirname, '..')
const pnpm = process.env.npm_execpath
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const sha512 = path => createHash('sha512').update(readFileSync(path)).digest('hex')

function pack(dir, destination) {
  assert.ok(pnpm && /pnpm\.(?:c?js|mjs)$/i.test(pnpm), 'Run with pnpm after building both packages')
  execFileSync(process.execPath, [pnpm, '--dir', dir, 'pack', '--config.ignore-scripts=true',
    '--config.offline=true', '--out', destination], { cwd: root })
}

function unpack(archive, dest, bundles = []) {
  // Validate the complete archive before writing even one file. A packer can
  // otherwise include links or dependencies found outside the staging root.
  const entries = readEntries(gunzipSync(readFileSync(archive), { maxOutputLength: 50 * 1024 * 1024 }))
  for (const path of entries.keys()) {
    if (path.includes('/node_modules/')) {
      assert.ok(bundles.some(name => path.startsWith('package/node_modules/' + name + '/') &&
        path.lastIndexOf('/node_modules/') === 'package'.length), 'Unexpected bundled dependency: ' + path)
    }
  }
  for (const [path, bytes] of entries) {
    const file = join(dest, path.slice('package/'.length))
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, bytes, { flag: 'wx' })
  }
  return read(join(dest, 'package.json'))
}

export function packAdapters(scratch, modules) {
  function build(folder, name) {
    const archive = join(scratch, folder + '.tgz')
    pack(join(root, 'packages', folder), archive)
    const pkg = unpack(archive, join(modules, name))
    assert.equal(pkg.name, name)
    assert.ok(!JSON.stringify(pkg.dependencies).includes('workspace:'))
    return pkg
  }
  const facade = build('core', '@npm-safe/core-dsh')
  const plugin = build('tool-npm-safe', '@npm-safe/dsh-tool-npm-safe')
  const release = read(join(root, 'vendor/core-release.json'))
  assert.equal(plugin.version, facade.version)
  assert.equal(plugin.dependencies[facade.name], facade.version)
  assert.equal(facade.dependencies[release.name], release.version)
  return { facade, plugin, release }
}

export function packCandidate(scratch, { plugin, facade }, trial) {
  // A profile cannot resolve the unpublished facade on npm. Ship the same JS
  // as both standard packs and expose the facade's published dependency at the top level.
  const staging = join(scratch, 'local')
  unpack(join(scratch, 'tool-npm-safe.tgz'), staging)
  unpack(join(scratch, 'core.tgz'), join(staging, 'node_modules', facade.name))
  const { devDependencies, scripts, publishConfig, ...manifest } = plugin
  Object.assign(manifest, {
    version: plugin.version + (trial?.suffix ?? '-local.0'),
    private: true,
    dependencies: { ...plugin.dependencies, ...facade.dependencies },
    bundledDependencies: [facade.name],
  })
  if (trial) stageTrial(staging, trial, manifest, facade)
  writeFileSync(join(staging, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  writeFileSync(join(staging, 'pnpm-workspace.yaml'),
    'packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\nignoreScripts: true\noffline: true\n')
  const archive = join(scratch, 'candidate.tgz')
  pack(staging, archive)
  const extracted = join(scratch, 'inspect-candidate')
  const bundled = unpack(archive, extracted, manifest.bundledDependencies)
  assert.deepEqual(bundled.bundledDependencies, manifest.bundledDependencies)
  if (trial) {
    for (const [file, digest] of Object.entries(trial.checksums)) {
      assert.equal(sha512(join(extracted, 'node_modules', trial.pkg.name, file)), digest, file)
    }
  }
  for (const path of [plugin.main, 'lib/evidence.js', 'lib/finding-context.js', plugin.dsh.bundle.patch,
    join('node_modules', facade.name, facade.main)]) {
    assert.equal(sha512(join(extracted, path)), sha512(join(staging, path)), path)
  }
  return bundled
}

export function archiveNames({ facade, plugin }, local) {
  const filename = pkg => pkg.name.slice(1).replace('/', '-') + '-' + pkg.version + '.tgz'
  if (local?.npmSafeTrial) return [['candidate.tgz', filename(local)]]
  return [
    ['core.tgz', filename(facade)],
    ['tool-npm-safe.tgz', filename(plugin)],
    ...(local ? [['candidate.tgz', filename(local)]] : []),
  ]
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { 'trial-core': { type: 'string' } } })
  assert.ok(positionals.length <= 1, 'Expected a single output directory')
  const trial = await trialCore(values['trial-core'])
  const scratch = mkdtempSync(join(tmpdir(), 'npm-safe-pack-'))
  try {
    const pair = packAdapters(scratch, join(scratch, 'inspect'))
    const local = packCandidate(scratch, pair, trial)
    const folder = trial ? 'adapters-' + local.version : 'adapters-' + pair.plugin.version
    const target = resolve(positionals[0] ?? join(root, 'release-assets', folder))
    mkdirSync(target, { recursive: true })
    const sums = []
    for (const [file, filename] of archiveNames(pair, local)) {
      const out = join(target, filename)
      copyFileSync(join(scratch, file), out)
      sums.push(sha512(out) + '  ' + filename)
      console.log(out)
    }
    writeFileSync(join(target, 'SHA512SUMS'), sums.join('\n') + '\n')
    if (trial) writeFileSync(join(target, 'trial-core.json'), JSON.stringify(trial.source, null, 2) + '\n')
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 })
  }
}
