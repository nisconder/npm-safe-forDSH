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

export async function trialCore(path) {
  if (path === undefined) return
  const pin = JSON.parse(readFileSync(join(vendor, 'core-release.json'), 'utf8'))
  const reference = await readCoreArchive(join(vendor, pin.filename))
  assert.equal(reference.integrity, pin.integrity)
  const { manifest, integrity, entries, bytes } = await readCoreArchive(path)
  // The offline host may reuse the reviewed production dependencies of the pinned core.
  assert.deepEqual(manifest.dependencies, reference.manifest.dependencies, 'Trial requires the same production dependencies')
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
  const { name, type, license, main, types, exports, engines, dependencies } = reference.manifest
  const pkg = { name, version: manifest.version + suffix, private: true, type, license,
    main, types, exports, engines, npmSafeTrial: source }
  files.set('package.json', Buffer.from(JSON.stringify(pkg, null, 2) + '\n'))
  return {
    suffix, source, pkg, files, dependencies,
    checksums: Object.fromEntries([...files].map(([file, bytes]) => [file, digest(bytes)])),
  }
}

export function stageTrial(staging, trial, manifest, facade) {
  const { name, version } = trial.pkg
  const modules = join(staging, 'node_modules')
  for (const [path, bytes] of trial.files) {
    const file = join(modules, name, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, bytes)
  }
  // Declare platform dependencies only at the root. A bundled dependency list
  // would let the packer pull unrelated modules out of parent node_modules.
  manifest.npmSafeTrial = trial.source
  manifest.dependencies = { ...manifest.dependencies, ...trial.dependencies, [name]: version }
  manifest.bundledDependencies.push(name)
  const localFacade = { ...facade, private: true, dependencies: { ...facade.dependencies, [name]: version } }
  writeFileSync(join(modules, facade.name, 'package.json'), JSON.stringify(localFacade, null, 2) + '\n')
}
