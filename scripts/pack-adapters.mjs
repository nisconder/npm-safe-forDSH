// Standard registry packages plus a private, self-contained DSH adapter for pre-release trials.
// Private packages carry the original JS in a separate preview directory.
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

function assertScopedDeclarations(path, data) {
  if (path.endsWith('.d.ts')) {
    // Inferred references to the registry package bypass preview imports.
    assert.doesNotMatch(data.toString('utf8'), /['"]@npm-safe\/core(?:-dsh)?(?:\/[^'"]*)?['"]/,
      'Use package-local imports for public adapter types in ' + path)
  }
}

function unpack(archive, dest) {
  // Validate the complete archive before writing even one file. A packer can
  // otherwise include links or dependencies found outside the staging root.
  const entries = readEntries(gunzipSync(readFileSync(archive), { maxOutputLength: 50 * 1024 * 1024 }))
  for (const path of entries.keys()) {
    assert.ok(!path.includes('/node_modules/'), 'Unexpected bundled dependency: ' + path)
  }
  for (const [path, bytes] of entries) {
    if (!path.startsWith('package/preview/scanner/')) assertScopedDeclarations(path, bytes)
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
  assert.equal(plugin.imports['#npm-safe/facade'], facade.name)
  assert.equal(facade.imports['#npm-safe/scanner'], release.name)
  assert.equal(plugin.version, facade.version)
  assert.equal(plugin.dependencies[facade.name], facade.version)
  assert.equal(facade.dependencies[release.name], release.version)
  return { facade, plugin, release }
}

function privateManifest(pkg) {
  const { devDependencies, scripts, publishConfig, ...runtime } = pkg
  return { ...runtime, private: true }
}

// An unchanged scanner can ship in multiple adapter builds. Bind the
// private plugin's cache identity to both standard packs and this layout.
function adapterSuffix(scratch) {
  const digest = createHash('sha512').update('npm-safe:preview-v1\0')
  for (const name of ['core.tgz', 'tool-npm-safe.tgz']) digest.update(sha512(join(scratch, name)))
  return '.a' + digest.digest('hex').slice(0, 12)
}

export function packCandidate(scratch, { plugin, facade }, trial) {
  // A hoisted in-place downgrade can leave bundled node_modules behind.
  // Keep these files outside Node's package search path. Only the preview
  // manifest knows how to reach them, and both adapters keep their exact JS.
  const staging = join(scratch, 'local')
  const preview = join(staging, 'preview')
  unpack(join(scratch, 'tool-npm-safe.tgz'), staging)
  unpack(join(scratch, 'core.tgz'), preview)
  const manifest = privateManifest(plugin)
  const adapter = privateManifest(facade)
  manifest.version += trial ? trial.suffix + adapterSuffix(scratch) : '-local.0'
  manifest.files = [...manifest.files, 'preview']
  manifest.imports = {
    '#npm-safe/facade': { types: './preview/dist/index.d.ts', default: './preview/dist/index.js' },
  }
  manifest.dependencies = adapter.dependencies
  if (trial) stageTrial(preview, trial, manifest, adapter)
  writeFileSync(join(preview, 'package.json'), JSON.stringify(adapter, null, 2) + '\n')
  writeFileSync(join(staging, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  writeFileSync(join(staging, 'pnpm-workspace.yaml'),
    'packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\nignoreScripts: true\noffline: true\n')
  const archive = join(scratch, 'candidate.tgz')
  pack(staging, archive)
  const extracted = join(scratch, 'inspect-candidate')
  const bundled = unpack(archive, extracted)
  assert.equal(bundled.version, manifest.version)
  assert.deepEqual(bundled.imports, manifest.imports)
  assert.deepEqual(read(join(extracted, 'preview/package.json')), adapter)
  if (trial) {
    for (const [file, digest] of Object.entries(trial.checksums)) {
      assert.equal(sha512(join(extracted, 'preview/scanner', file)), digest, file)
    }
  }
  for (const path of [plugin.main, 'lib/evidence.js', 'lib/finding-context.js', plugin.dsh.bundle.patch,
    join('preview', facade.main), join('preview', facade.types)]) {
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
