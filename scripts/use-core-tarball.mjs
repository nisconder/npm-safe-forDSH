// Updating the pin is explicit. Check/verify never update tracked inputs or install dependencies.
import assert from 'node:assert/strict'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { filenameFor, readCoreArchive } from './core-archive.mjs'

const root = resolve(import.meta.dirname, '..')
const { values } = parseArgs({
  options: {
    'core-tarball': { type: 'string' },
    check: { type: 'boolean' },
    verify: { type: 'boolean' },
  },
})
const verify = values.verify
const checking = values.check || verify
if (!values['core-tarball'] && !checking) {
  throw new Error('Use --core-tarball <file> to update the pin, --check to inspect it, or --verify to run local tests')
}
const pinPath = join(root, 'vendor/core-release.json')
const wrapperPath = join(root, 'packages/core/package.json')
const workspacePath = join(root, 'pnpm-workspace.yaml')
const pin = JSON.parse(await readFile(pinPath, 'utf8'))
const wrapper = JSON.parse(await readFile(wrapperPath, 'utf8'))
const workspace = await readFile(workspacePath, 'utf8')
const override = /^  '@npm-safe\/core': file:vendor\/[^\r\n]+$/gm
assert.equal(workspace.match(override)?.length, 1, 'Expected one shared core override')
const input = values['core-tarball']
  ? resolve(values['core-tarball']) : join(root, 'vendor', filenameFor(pin.version))
const { manifest, filename, integrity, entries, bytes } = await readCoreArchive(input)
assert.ok(!manifest.private && !manifest.npmSafeTrial,
  'Private scanner builds are for --trial-core only. They cannot be release pins.')
const destination = join(root, 'vendor', filename)
const line = "  '@npm-safe/core': file:vendor/" + filename
const release = {
  name: manifest.name, version: manifest.version, filename, integrity,
  sourceRepository: 'https://github.com/nisconder/npm-safe',
}

if (checking) {
  assert.deepEqual(release, pin, 'The supplied archive does not match vendor/core-release.json')
  assert.ok(bytes.equals(await readFile(destination)), 'Vendored core differs from the supplied tarball')
  assert.equal(wrapper.dependencies[manifest.name], manifest.version, 'The facade must pin this exact release')
  assert.equal(workspace.match(override)[0], line, 'Workspace override disagrees with the pin')
  const lock = (await readFile(join(root, 'pnpm-lock.yaml'), 'utf8')).replaceAll('\r\n', '\n')
  const spec = 'file:vendor/' + filename
  assert.deepEqual(lock.match(override), [line], 'Regenerate the lockfile override')
  assert.ok(lock.includes("  packages/core:\n    dependencies:\n      '@npm-safe/core':\n" +
    '        specifier: file:../../vendor/' + filename + '\n        version: ' + spec + '\n'),
    'Regenerate the facade lockfile importer')
  assert.ok(lock.includes("  '@npm-safe/core@" + spec + "':\n    resolution: {integrity: " +
    integrity + ', tarball: ' + spec + '}\n'), 'Vendored core integrity differs from the lockfile')
  console.log('Verified ' + manifest.name + '@' + manifest.version + ' (' + entries.size + ' files)\n' + integrity)
} else {
  assert.ok(release.version !== pin.version || release.integrity === pin.integrity,
    'The pinned release already has a different digest for this version. Use --trial-core for a local comparison.')
  // Write the bytes that were validated, even if the input path changes while being inspected.
  if (input !== destination) await writeFile(destination, bytes)
  wrapper.dependencies[manifest.name] = manifest.version
  await writeFile(wrapperPath, JSON.stringify(wrapper, null, 2) + '\n')
  await writeFile(workspacePath, workspace.replace(override, line))
  await writeFile(pinPath, JSON.stringify(release, null, 2) + '\n')
  console.log('Pinned ' + manifest.name + '@' + manifest.version + '\n' + integrity)
  console.log('Regenerate pnpm-lock.yaml before a frozen install.')
}

if (verify) {
  const installed = await realpath(join(root, 'packages/core/node_modules/@npm-safe/core'))
  for (const [name, expected] of entries) {
    const actual = await realpath(join(installed, name.slice('package/'.length)))
    assert.ok(actual.startsWith(installed + sep), 'Unexpected installed path for ' + name)
    assert.ok(expected.equals(await readFile(actual)), 'Installed core differs from the pinned archive: ' + name)
  }
  console.log('Verified all installed shared core files')
  for (const pkg of ['core', 'tool-npm-safe']) {
    const cwd = join(root, 'packages', pkg)
    const require = createRequire(join(cwd, 'package.json'))
    const tsc = require.resolve('typescript/bin/tsc')
    const vitest = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs')
    for (const command of [[tsc, '-p', 'tsconfig.json'], [tsc, '-p', 'tsconfig.json', '--noEmit'], [vitest, 'run']]) {
      const result = spawnSync(process.execPath, command, { cwd, stdio: 'inherit' })
      if (result.error) throw result.error
      if (result.status !== 0) process.exit(result.status ?? 1)
    }
  }
}
