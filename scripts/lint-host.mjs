import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const peers = ['@deepseek-ai/dsh-jobs', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-working-directory']
function check(plugin) {
  const range = plugin.engines?.dsh
  assert.ok(typeof range === 'string' && range.trim(), 'missing engines.dsh')
  for (const name of peers) {
    assert.equal(plugin.peerDependencies?.[name], range, name + ' must track engines.dsh')
  }
}

test('the host and runtime DSH packages advertise the same supported releases', () => {
  check(JSON.parse(readFileSync(new URL('../packages/tool-npm-safe/package.json', import.meta.url), 'utf8')))
})

test('allow independently versioned Cordis and test hosts, reject a stale or missing runtime peer', () => {
  const range = '0.3.0-rc.4 || 0.4.0-rc.1'
  const plugin = { engines: { dsh: range }, devDependencies: { [peers[0]]: '0.3.0-rc.4' },
    peerDependencies: { ...Object.fromEntries(peers.map(name => [name, range])), '@deepseek-ai/cordis': '~4.1.0' } }
  check(plugin)
  for (const name of peers) {
    const edited = structuredClone(plugin)
    edited.peerDependencies[name] = '0.3.0-rc.4'
    assert.throws(() => check(edited), /must track engines.dsh/)
    delete edited.peerDependencies[name]
    assert.throws(() => check(edited), /must track engines.dsh/)
  }
})
