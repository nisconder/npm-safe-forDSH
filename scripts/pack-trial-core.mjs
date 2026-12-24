// Compile a trusted local scanner with its own installed TypeScript, without
// writing its dist directory or running npm lifecycle hooks.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { filenameFor } from './core-archive.mjs'
import { isTrialRuntime, trialCore } from './trial-core.mjs'

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' } } })
assert.ok(positionals.length === 1 && positionals[0] && values.out !== '',
  'Usage: pnpm run pack:trial-core <trusted scanner checkout> [--out DIR]')
const pnpm = process.env.npm_execpath
assert.match(pnpm ?? '', /pnpm\.(?:c?js|mjs)$/i, 'Run through pnpm')
const source = realpathSync(positionals[0])
const { name, version, license, dependencies } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
assert.equal(name, '@npm-safe/core')
filenameFor(version)
const compiler = join(source, 'node_modules/typescript/bin/tsc')
const output = resolve(values.out ?? join(import.meta.dirname, '../release-assets/trial-input'))
const scratch = mkdtempSync(join(tmpdir(), 'npm-safe-input-'))
const stage = join(scratch, 'scanner')
const build = join(scratch, 'dist')
try {
  execFileSync(process.execPath, [compiler, '-p', 'tsconfig.json', '--outDir', build,
    '--newLine', 'lf', '--declarationMap', 'false', '--sourceMap', 'false'], {
    cwd: source, windowsHide: true, stdio: 'inherit',
  })
  mkdirSync(stage)
  const expected = new Set(['LICENSE', 'package.json'])
  for (const entry of readdirSync(build, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    const file = relative(scratch, path).split(sep).join('/')
    if (!isTrialRuntime(file)) continue
    const target = join(stage, file)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(path, target)
    expected.add(file)
  }
  // Git may have checked out the license with CRLF before .gitattributes was added.
  writeFileSync(join(stage, 'LICENSE'), readFileSync(join(source, 'LICENSE'), 'utf8').replaceAll('\r\n', '\n'))
  writeFileSync(join(stage, 'package.json'), JSON.stringify({
    name, version, private: true, type: 'module', license, dependencies, files: ['dist', 'LICENSE'],
  }, null, 2) + '\n')
  writeFileSync(join(stage, 'pnpm-workspace.yaml'), 'packages:\n  - .\nignoreScripts: true\noffline: true\n')
  const tarball = join(scratch, 'input.tgz')
  execFileSync(process.execPath, [pnpm, '--dir', stage, 'pack', '--config.ignore-scripts=true',
    '--config.offline=true', '--out', tarball], { cwd: stage, windowsHide: true })
  const trial = await trialCore(tarball)
  assert.deepEqual(new Set(trial.files.keys()), expected, 'Trial runtime changed during packing')
  mkdirSync(output, { recursive: true })
  const file = join(output, 'npm-safe-core-' + trial.pkg.version + '.input.tgz')
  copyFileSync(tarball, file)
  console.log('Private input for --trial-core (' + expected.size + ' files)')
  console.log(trial.source.integrity)
  console.log(file)
} finally {
  await rm(scratch, { recursive: true, force: true, maxRetries: 3 })
}
