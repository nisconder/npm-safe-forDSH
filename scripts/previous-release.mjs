// The published baseline is independent of locally packed adapters and their version labels.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { filenameFor, readEntries } from './core-archive.mjs'

const version = '2.2.0'
export const publishedBaseline = Object.freeze({
  plugin: version, scanner: version, structuralControl: 'filler-log 2', holdingControl: 'absent', installedFiles: 841,
})
const plugin = '@npm-safe/dsh-tool-npm-safe'
const facade = '@npm-safe/core-dsh'
const scanner = '@npm-safe/core'
// npm dist.integrity pins. The input directory cannot supply its own expected checksums.
const pins = {
  [plugin]: 'sha512-tWrRoWEtYLtUPT3+WbfeSsp2RakvYBxsEKR4cnhfgyE53tTiO0doYnI5Lg3q+r052HV1oQ8pHJe2o9Z9yWXMtQ==',
  [facade]: 'sha512-SWz4avWaV9SUhyxH0fshtQUiCmpZlycf2sUHOxrVMXcp1DTKqQPlspOSfQsIn2wEU2CCfui81w9CLUZbJlowQQ==',
  [scanner]: 'sha512-VsdvTdYyyiOPeOkuFnM46Z1rSSRGk9Y3VJE9A9HX/noRT743L9B/jfO6VPmZPuOc6meF8S2cBe3mS16Se51AVw==',
}

export function stagePreviousRelease(input, dest, release) {
  assert.equal(release.name, scanner)
  assert.equal(release.filename, filenameFor(release.version))
  const pinned = release.version === version
  if (pinned) assert.equal(release.integrity, pins[scanner], 'Unexpected vendor scanner integrity')
  const checksums = {}
  const packs = new Map()
  for (const [name, integrity] of Object.entries(pins)) {
    const filename = name.slice(1).replace('/', '-') + '-' + version + '.tgz'
    const archive = name === scanner && pinned
      ? join(import.meta.dirname, '..', 'vendor', filename) : join(input, filename)
    const info = statSync(archive)
    assert.ok(info.isFile() && info.size <= 20 * 1024 * 1024, 'Invalid previous archive: ' + filename)
    const bytes = readFileSync(archive)
    assert.equal('sha512-' + createHash('sha512').update(bytes).digest('base64'), integrity,
      'Previous release integrity mismatch: ' + filename)
    const entries = readEntries(gunzipSync(bytes, { maxOutputLength: 50 * 1024 * 1024 }))
    const pkg = JSON.parse(entries.get('package/package.json').toString('utf8'))
    assert.equal(pkg.name, name)
    assert.equal(pkg.version, version)
    assert.ok(!pkg.private)
    if (name !== scanner) assert.equal(pkg.dependencies[name === plugin ? facade : scanner], version)
    for (const [path, body] of entries) {
      checksums[name + '/' + path.slice('package/'.length)] = createHash('sha512').update(body).digest('hex')
    }
    packs.set(name, bytes)
  }
  assert.equal(Object.keys(checksums).length, publishedBaseline.installedFiles)
  writeFileSync(join(dest, 'candidate.tgz'), packs.get(plugin), { flag: 'wx' })
  writeFileSync(join(dest, 'facade.tgz'), packs.get(facade), { flag: 'wx' })
  writeFileSync(join(dest, 'expected-install.json'), JSON.stringify({
    published: true, name: plugin, version, facade: version, scanner: version, checksums,
  }), { flag: 'wx' })
}
