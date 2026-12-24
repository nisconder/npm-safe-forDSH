// The profile owns native modules. Exit this process before asking the
// plugin manager to remove them, as separate dsh invocations do on Windows.
import assert from 'node:assert/strict'
import { realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { boot, composeEntries, createRuntimeResolution, loadProfileDirectory, PluginPackages,
  readProfilePatches } from '@deepseek-ai/dsh-app-boot'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import Jobs from '@deepseek-ai/dsh-jobs-local'
import { createIndex, createRegistry, verifyScannerControl } from './registry-fixture.mjs'

const root = process.cwd()
assert.equal(realpathSync(homedir()), realpathSync(root))
assert.equal(realpathSync(join(root, 'host')), realpathSync(import.meta.dirname))
const installAnchor = join(import.meta.dirname, 'package.json')
const name = '@npm-safe/dsh-tool-npm-safe'
const home = process.env.DSH_HOME
const dir = join(home, 'profiles', 'isolated')
const profile = loadProfileDirectory('dsh', dir, installAnchor)
const registry = createRegistry()
globalThis.fetch = registry.fetch
createIndex()
const resolution = await createRuntimeResolution({ home, installAnchor, profile })
// Version 0.2 predates per-bundle plugin warnings and tools.getAll().
assert.deepEqual(resolution.bundlePluginWarnings ?? [], [])
assert.ok(resolution.localPackageNames.includes(name))
const context = {
  name: profile.name, dir, installAnchor, cwd: root, home, patchPath: profile.patchPath,
  startedBundles: [name], overlays: [], overlayPaths: [], telemetryDisabledEnv: '1',
}
const patches = readProfilePatches('dsh', context, profile)
assert.deepEqual(composeEntries([patches]), [{ id: 'tool-npm-safe', name }])
const config = join(dir, 'cordis.yml')
writeFileSync(config, '[]\n')
const ctx = await boot('dsh', config, patches, async host => {
  host.provide('profileContext', context)
  await host.plugin(PluginPackages, { resolution })
  await mountAgentLoopTestDependencies(host, { workingDirectory: true })
  await host.plugin(Jobs, {})
})
try {
  assert.equal((ctx.tools.getAll?.() ?? ctx.tools.definitions()).length, 14)
  let count = 0
  async function call(name, args) {
    const { results } = await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: 'profile-' + ++count, name, arguments: JSON.stringify(args) }],
      signal: AbortSignal.timeout(10_000),
    })
    assert.equal(results.length, 1)
    return results[0].result
  }
  const result = await call('check_package', { name: 'fixture-worker', version: '1.0.0', deep: true })
  assert.equal(result.isError, false, result.error?.message)
  assert.equal(result.value.integrityVerified, true)
  assert.match(result.content[0].text, /setup\.cjs/)
  await verifyScannerControl(call)
  assert.deepEqual(registry.unexpected, [])
} finally {
  await ctx.fiber.dispose()
}
console.log('DSH_PROFILE_BOOT_PASSED')
