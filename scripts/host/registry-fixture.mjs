// Synthetic package bytes. Only the HTTP boundary is substituted. Never install a fixture.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

function archive(root, manifest, files) {
  const dir = mkdtempSync(join(root, 'archive-'))
  mkdirSync(join(dir, 'package'))
  writeFileSync(join(dir, 'package/package.json'), JSON.stringify(manifest))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, 'package', name), text)
  // npm packs regular files. Do not synthesize an extra package/ directory member.
  const entries = ['package.json', ...Object.keys(files)].map(name => 'package/' + name)
  return execFileSync('tar', ['-czf', '-', '-C', dir, ...entries])
}

export function createIndex() {
  // Seed independently of the scanner. A private trial deliberately has no
  // top-level @npm-safe/core for test code to resolve.
  const db = new DatabaseSync(process.env.NPM_SAFE_MALWARE_INDEX)
  try {
    db.exec(`
      PRAGMA application_id = 0x4E534D49;
      PRAGMA user_version = 1;
      CREATE TABLE metadata (key TEXT, value TEXT);
      CREATE TABLE versions (name TEXT, version TEXT, id TEXT);
      CREATE TABLE ranges (name TEXT, events TEXT, id TEXT);
      INSERT INTO versions VALUES ('fixture-retired', '1.0.0', 'MAL-2099-1234');
    `)
    db.prepare('INSERT INTO metadata VALUES (?, ?)').run('sha256', '0'.repeat(64))
  } finally {
    db.close()
  }
}

export function createRegistry(root = process.cwd()) {
  const metadata = new Map()
  const tarballs = new Map()
  const requests = []
  const unexpected = []
  const faults = new Map()
  const origin = 'https://registry.npmjs.org'

  function publish(name, version = '1.0.0', options = {}) {
    const manifest = { name, version, main: 'index.js', scripts: {}, ...options.manifest }
    const bytes = archive(root, manifest, { 'index.js': 'module.exports = 42', ...options.files })
    const tarball = origin + '/-/fixture-' + tarballs.size + '.tgz'
    const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
    tarballs.set(tarball, bytes)
    const pkg = metadata.get(name) ?? { name, readme: '', versions: {}, 'dist-tags': {} }
    pkg.versions[version] = { ...manifest, dist: { tarball, integrity: options.corrupt ? 'sha512-' + 'A'.repeat(86) + '==' : integrity } }
    pkg['dist-tags'].latest = version
    metadata.set(name, pkg)
  }

  publish('fixture-paper')
  publish('fixture-paper', '2.0.0')
  publish('@example/fixture', '3.0.0')
  publish('fixture-retired', '2.0.0')
  // Inert version-skew control. Newer scanners describe the unused dependencies
  // as structural evidence without claiming any runtime action.
  const filler = 'Lorem ipsum dolor sit amet consectetur adipiscing elit sed eiusmod tempor incididunt labore ' +
    'dolore magna aliqua enim minim veniam quis nostrud exercitation ullamco laboris nisi aliquip commodo consequat'
  publish('fixture-placeholder', '1.0.0', {
    manifest: {
      repository: 'https://example.invalid/placeholder', scripts: { test: 'echo "Error: no test specified" && exit 1' },
      dependencies: { 'fixture-paper': '1.0.0', 'fixture-worker': '2.0.0' },
    },
    files: { 'index.js': 'console.info(' + JSON.stringify(filler) + ')', 'README.md': 'npm publish\n' + filler },
  })
  publish('fixture-gap', '1.0.0', { manifest: { scripts: { postinstall: 'node absent.cjs' } } })
  publish('fixture-corrupt', '1.0.0', { corrupt: true })
  publish('fixture-worker', '1.0.0', {
    manifest: { scripts: { postinstall: 'node setup.cjs' } },
    files: {
      'worker.cjs': '// Inert fixture',
      'setup.cjs': [
        "const { spawn } = require('node:child_process')",
        "const child = spawn(process.execPath, ['worker.cjs'], { detached: true, stdio: 'ignore' })",
        'child.unref()',
      ].join('\n'),
    },
  })
  publish('fixture-worker', '2.0.0')

  async function fetch(url, init) {
    const { origin: host, pathname, searchParams } = new URL(url)
    if (host === origin && init?.method === 'GET') {
      if (tarballs.has(url)) {
        requests.push('tarball')
        return new Response(tarballs.get(url))
      }
      if (pathname === '/-/v1/search' && searchParams.get('text') === 'paper') {
        requests.push('search:' + searchParams.get('size'))
        return Response.json({ objects: [{ package: { name: 'fixture-paper', version: '2.0.0', description: 'Paper' }, score: { final: 1 } }] })
      }
      const name = decodeURIComponent(pathname.slice(1))
      requests.push(name)
      const fault = faults.get(name)
      if (fault) return fault(init.signal)
      if (metadata.has(name)) return Response.json(metadata.get(name))
      if (name === 'fixture-absent') return new Response(null, { status: 404 })
    }
    unexpected.push(String(url))
    throw new Error('Unexpected request outside the registry fixture')
  }
  return { fetch, requests, unexpected, faults }
}
