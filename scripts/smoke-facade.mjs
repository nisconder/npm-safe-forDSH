// A disposable consumer of the built facade. No shared .smoke-project or saved provider.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRegistry } from './host/registry-fixture.mjs'
import { withSmokeEngine } from './smoke.mjs'

await withSmokeEngine(async (engine, dir) => {
  const registry = createRegistry(dir)
  const original = globalThis.fetch
  globalThis.fetch = registry.fetch
  try {
    const name = 'fixture-worker'
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { [name]: '1.0.0' } }))
    assert.deepEqual(await engine.getWatchlist(), [])
    await engine.checkPackage(name)
    await engine.addToWatchlist(name)
    assert.deepEqual(await engine.getWatchlist(), [name])
    assert.equal(await engine.getSetting('smoke-key'), null)
    const report = await engine.ciScan({ dir, deep: true, failLevel: 'suspicious' })
    assert.equal(report.dependencyCount, 1)
    assert.equal(report.failed, true)
    assert.equal(report.packages[0].version, '1.0.0')
    assert.equal(report.packages[0].integrityVerified, true)
    assert.equal(report.packages[0].level, 'suspicious')
    assert.deepEqual(registry.unexpected, [])
    console.log('Offline facade smoke passed (watchlist, settings, selected release and CI)')
  } finally {
    globalThis.fetch = original
  }
})
