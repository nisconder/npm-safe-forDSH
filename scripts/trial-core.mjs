// Explicit local trials only. Release verification and publishing never select this path.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readCoreArchive } from './core-archive.mjs'

const digest = bytes => createHash('sha512').update(bytes).digest('hex')
const vendor = join(import.meta.dirname, '..', 'vendor')

// Use exactly the same file set when preparing an input and wrapping a third-party tarball.
export function isTrialRuntime(file) {
  return file === 'LICENSE' || (/^dist\/(?!cli\/)(?:[\w.-]+\/)*[\w.-]+\.(?:js|d\.ts|json)$/.test(file) &&
    !file.split('/').some(part => ['.', '..', 'node_modules'].includes(part)))
}

// The 2.2 SDK publishes the SQLite declarations used by DatabaseManager.getDb().
// Allow only that reviewed addition while trials still use the 2.1 release pin.
export function trialDependencies(reference, candidate) {
  const sqlite = '@types/better-sqlite3'
  const addsTypes = reference.version === '2.1.0' && candidate.version === '2.2.0' &&
    !Object.hasOwn(reference.dependencies, sqlite) && candidate.dependencies?.[sqlite] === '7.6.13'
  const expected = addsTypes ? { ...reference.dependencies, [sqlite]: '7.6.13' } : reference.dependencies
  assert.deepEqual(candidate.dependencies, expected, 'Trial requires the same production dependencies as the reviewed set')
  return candidate.dependencies
}

export async function trialCore(path) {
  if (path === undefined) return
  const pin = JSON.parse(readFileSync(join(vendor, 'core-release.json'), 'utf8'))
  const reference = await readCoreArchive(join(vendor, pin.filename))
  assert.equal(reference.integrity, pin.integrity)
  const { manifest, integrity, entries, bytes } = await readCoreArchive(path)
  const dependencies = trialDependencies(reference.manifest, manifest)
  assert.equal(manifest.license, reference.manifest.license)
  assert.ok(entries.has('package/LICENSE'), 'Include the scanner license')
  const suffix = '-trial.r' + digest(bytes).slice(0, 12)
  const source = { name: manifest.name, version: manifest.version, integrity }
  const files = new Map()
  for (const [name, data] of entries) {
    const file = name.slice('package/'.length)
    // No bins, installers, source maps, shell integration, test data or personal configuration.
    if (isTrialRuntime(file)) files.set(file, data)
  }
  const { name, type, license, main, types, exports, engines } = reference.manifest
  const pkg = { name, version: manifest.version + suffix, private: true, type, license,
    main, types, exports, engines, npmSafeTrial: source }
  files.set('package.json', Buffer.from(JSON.stringify(pkg, null, 2) + '\n'))
  return {
    suffix, source, pkg, files, dependencies,
    checksums: Object.fromEntries([...files].map(([file, bytes]) => [file, digest(bytes)])),
  }
}

export function stageTrial(preview, trial, manifest, facade) {
  for (const [path, bytes] of trial.files) {
    const file = join(preview, 'scanner', path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, bytes, { flag: 'wx' })
  }
  // Only the outer package resolves production dependencies through pnpm.
  manifest.npmSafeTrial = trial.source
  manifest.dependencies = trial.dependencies
  facade.dependencies = { [trial.pkg.name]: trial.pkg.version }
  facade.imports = {
    '#npm-safe/scanner': { types: './scanner/dist/index.d.ts', default: './scanner/dist/index.js' },
  }
}
