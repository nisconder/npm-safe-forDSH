// Synthetic package bytes. Only the HTTP boundary is substituted. Never install a fixture.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

function archive(root, manifest, files) {
  // The same synthetic registry release must serve identical bytes across
  // DSH restarts. Re-running tar would embed a new mtime and invalidate SRI.
  const key = createHash('sha256').update(JSON.stringify([manifest, files])).digest('hex')
  const snapshot = join(root, 'fixture-' + key + '.tgz')
  if (existsSync(snapshot)) return readFileSync(snapshot)
  const dir = mkdtempSync(join(root, 'archive-'))
  mkdirSync(join(dir, 'package'))
  writeFileSync(join(dir, 'package/package.json'), JSON.stringify(manifest))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, 'package', name), text)
  // npm packs regular files. Do not synthesize an extra package/ directory member.
  const entries = ['package.json', ...Object.keys(files)].map(name => 'package/' + name)
  const bytes = execFileSync('tar', ['-czf', '-', '-C', dir, ...entries])
  writeFileSync(snapshot, bytes, { flag: 'wx' })
  return bytes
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

// Compare the public DSH output with the rule inventory in the same process.
// Neither a source version nor an archive name can prove which code ran.
export async function verifyScannerControl(call) {
  const id = 'content-dependency-padding'
  const rules = await call('rules_list', {})
  assert.equal(rules.isError, false, rules.error?.message)
  const enabled = rules.value.includes(id + ' [enabled]')
  const result = await call('check_package', { name: 'fixture-placeholder', localFirst: true })
  assert.equal(result.isError, false, result.error?.message)
  assert.equal(result.value.deepScanStatus, 'complete', JSON.stringify(result.value))
  assert.equal(result.value.integrityVerified, true)
  const finding = result.value.findings.find(row => row.ruleId === id)
  if (enabled) {
    assert.deepEqual(finding?.context, { dependencyShape: 'filler-log', dependencyCount: 2 })
    assert.match(result.content[0].text, /filler-log, 2 dependencies/)
    assert.equal(result.value.level, 'suspicious')
  } else {
    assert.equal(finding, undefined)
    assert.equal(result.value.level, 'safe')
  }
  console.log('DSH_STRUCTURAL_CONTROL ' + (enabled ? 'filler-log 2' : 'absent'))

  // Both 2.2 and 2.3 flag the placeholder above. This independent metadata
  // example must change across an upgrade even when the packument is cached.
  const holding = 'security-holding-package'
  const listed = rules.value.includes(holding + ' [enabled]')
  const notice = await call('check_package', { name: 'fixture-holding', localFirst: true })
  assert.equal(notice.isError, false, notice.error?.message)
  assert.equal(notice.value.version, '0.0.1-security')
  assert.equal(notice.value.deepScanStatus, 'complete')
  assert.equal(notice.value.integrityVerified, true)
  const hits = notice.value.findings.filter(row => row.ruleId === holding)
  assert.equal(hits.length, listed ? 1 : 0)
  assert.equal(notice.value.level, listed ? 'suspicious' : 'safe')
  console.log('DSH_HOLDING_CONTROL ' + (hits.length ? 'present' : 'absent'))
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
  publish('fixture-holding', '0.0.1-security', {
    manifest: { description: 'security holding package', repository: 'github:npm/security-holder' },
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
