// Standard registry packages plus a private, self-contained DSH adapter for pre-release trials.
// Only the small facade is bundled. @npm-safe/core and its native dependencies stay platform-specific.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const pnpm = process.env.npm_execpath
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const sha512 = path => createHash('sha512').update(readFileSync(path)).digest('hex')

function pack(dir, destination) {
  assert.ok(pnpm && /pnpm\.(?:c?js|mjs)$/i.test(pnpm), 'Run with pnpm after building both packages')
  execFileSync(process.execPath, [pnpm, '--dir', dir, 'pack', '--out', destination], { cwd: root })
}

function unpack(archive, dest) {
  mkdirSync(dest, { recursive: true })
  execFileSync('tar', ['-xzf', archive, '-C', dest, '--strip-components=1'])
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

export function packCandidate(scratch, { plugin, facade }) {
  // A profile cannot resolve the unpublished facade on npm. Ship the same JS
  // as both standard packs and expose the facade's published dependency at the top level.
  const staging = join(scratch, 'local')
  unpack(join(scratch, 'tool-npm-safe.tgz'), staging)
  unpack(join(scratch, 'core.tgz'), join(staging, 'node_modules', facade.name))
  const { devDependencies, scripts, publishConfig, ...manifest } = plugin
  Object.assign(manifest, {
    version: plugin.version + '-local.0',
    private: true,
    dependencies: { ...plugin.dependencies, ...facade.dependencies },
    bundledDependencies: [facade.name],
  })
  writeFileSync(join(staging, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  writeFileSync(join(staging, 'pnpm-workspace.yaml'),
    'packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\nignoreScripts: true\noffline: true\n')
  const archive = join(scratch, 'candidate.tgz')
  pack(staging, archive)
  const extracted = join(scratch, 'inspect-candidate')
  const bundled = unpack(archive, extracted)
  assert.deepEqual(bundled.bundledDependencies, [facade.name])
  for (const path of [plugin.main, 'lib/evidence.js', 'lib/finding-context.js', plugin.dsh.bundle.patch,
    join('node_modules', facade.name, facade.main)]) {
    assert.equal(sha512(join(extracted, path)), sha512(join(staging, path)), path)
  }
  return bundled
}

export function archiveNames({ facade, plugin }, local) {
  const filename = pkg => pkg.name.slice(1).replace('/', '-') + '-' + pkg.version + '.tgz'
  return [
    ['core.tgz', filename(facade)],
    ['tool-npm-safe.tgz', filename(plugin)],
    ...(local ? [['candidate.tgz', filename(local)]] : []),
  ]
}

if (import.meta.main) {
  const scratch = mkdtempSync(join(tmpdir(), 'npm-safe-pack-'))
  try {
    const pair = packAdapters(scratch, join(scratch, 'inspect'))
    const local = packCandidate(scratch, pair)
    const target = resolve(process.argv[2] ?? join(root, 'release-assets', 'adapters-' + pair.plugin.version))
    mkdirSync(target, { recursive: true })
    const sums = []
    for (const [file, filename] of archiveNames(pair, local)) {
      const out = join(target, filename)
      copyFileSync(join(scratch, file), out)
      sums.push(sha512(out) + '  ' + filename)
      console.log(out)
    }
    writeFileSync(join(target, 'SHA512SUMS'), sums.join('\n') + '\n')
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
  }
}
