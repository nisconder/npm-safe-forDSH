import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { verifyCandidate } from './host/installed-candidate.mjs'

const plugin = '@npm-safe/dsh-tool-npm-safe'
const facade = '@npm-safe/core-dsh'
const scanner = '@npm-safe/core'
const version = '2.1.0'

// Reproduce a stale nested install without downloading or executing any package.
for (const [parent, stale] of [[plugin, facade], [facade, scanner]]) {
  test('detects a shadowed ' + stale + ' even with the same version and intact hoisted files', t => {
    const dir = mkdtempSync(join(tmpdir(), 'DSH rollback-'))
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
    const modules = join(dir, 'node_modules')
    function writeModule(root, name, dependency) {
      const folder = join(root, name)
      mkdirSync(join(folder, 'dist'), { recursive: true })
      writeFileSync(join(folder, 'package.json'), JSON.stringify({
        name, version, type: 'module', main: './dist/index.js', exports: './dist/index.js',
        dependencies: dependency ? { [dependency]: version } : {},
      }))
      writeFileSync(join(folder, 'dist/index.js'), 'throw Error("Resolution must not execute code")')
    }
    writeModule(modules, plugin, facade)
    writeModule(modules, facade, scanner)
    writeModule(modules, scanner)
    const sqlite = join(modules, 'better-sqlite3')
    const binding = join(sqlite, 'package.json')
    mkdirSync(join(sqlite, 'build/Release'), { recursive: true })
    writeFileSync(binding, JSON.stringify({ name: 'better-sqlite3', version: '0.0.0' }))
    writeFileSync(join(sqlite, 'build/Release/better_sqlite3.node'), 'inert')
    writeFileSync(join(dir, 'expected-install.json'), JSON.stringify({
      name: plugin, version, published: true, scanner: version, facade: version, checksums: {},
    }))
    verifyCandidate(dir, dir, false, binding)
    writeModule(join(modules, parent, 'node_modules'), stale)
    assert.throws(() => verifyCandidate(dir, dir, false, binding), /Unexpected installed link/)
  })
}
