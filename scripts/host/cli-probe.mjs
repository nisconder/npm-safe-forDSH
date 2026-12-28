// One-shot app in the disposable CLI test profile. No interactive surface or provider.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRegistry, verifyScannerControl } from './registry-fixture.mjs'
import { exerciseAgentTurn } from './agent-turn.mjs'

export const name = 'npm-safe-cli-test'
export const inject = ['tools', 'jobs', 'llm', 'agentLoop', 'workingDirectory', 'appReady', 'appExit', 'cmdlineArgs']
export function apply(ctx) {
  ctx.appReady.onReady(() => {
    run(ctx).then(() => ctx.appExit(0), error => {
      console.error(error)
      ctx.appExit(1)
    })
  })
}

async function run(ctx) {
  const registry = createRegistry()
  const fetch = globalThis.fetch
  globalThis.fetch = registry.fetch
  const project = join(process.cwd(), 'cli-project')
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, 'package.json'), JSON.stringify({ dependencies: { 'fixture-worker': '1.0.0' } }))
  const program = ctx.cmdlineArgs.get().includes('ptc')
  if (!program) assert.equal(ctx.tools.getAll().length, 14)
  ctx.jobs.attachController('cli-test')
  const step = ctx.cmdlineArgs.get().find(arg => /^switch-[012]$/.test(arg))
  const agent = await ctx.agentLoop.create(step ?? 'profile-test', {}, { cwd: project })
  let count = 0
  async function call(name, args = {}) {
    const batch = await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: 'cli-' + ++count, name, arguments: JSON.stringify(args) }],
      agent, signal: AbortSignal.timeout(10_000),
    })
    return batch.results[0].result
  }
  let answer = 'rejected'
  ctx.on('approval/request', async () => answer)
  agent.session.append('turn/start', { turn: 1 })
  try {
    if (step) {
      const watch = { name: 'fixture-paper' }
      const setting = { key: 'test.upgrade' }
      if (step === 'switch-0') {
        assert.equal((await call('watch_list')).value, '(empty)')
        assert.equal((await call('settings_get', setting)).value, 'test.upgrade=(unset)')
        answer = 'allowed-once'
        assert.equal((await call('settings_set', { ...setting, value: 'persisted' })).isError, false)
        assert.equal((await call('watch_add', watch)).value, 'Watched fixture-paper')
        answer = 'rejected'
      }
      assert.equal((await call('settings_get', setting)).value, 'test.upgrade=persisted')
      assert.match((await call('watch_list')).value, /fixture-paper/)
      const start = registry.requests.length
      await verifyScannerControl(call)
      const requests = registry.requests.slice(start)
      for (const name of ['fixture-placeholder', 'fixture-holding']) {
        assert.equal(requests.includes(name), step === 'switch-0', 'Expected shared metadata cache for ' + name)
      }
      assert.deepEqual(registry.unexpected, [])
      console.log('DSH_SWITCH_PASSED ' + JSON.stringify({ step, requests }))
      return
    }
    if (program) {
      const nested = await call('run_code', { description: 'Verify local scan and approval handling', code: [
        'const r = await tools.check_package({name: "fixture-worker", version: "1.0.0", localFirst: true})',
        'inspect({release: r.version, risk: r.level, proof: r.findings.map(f => f.ruleId)})',
        'try { await tools.settings_set({key: "test.ptc", value: "blocked"}) } catch (error) { inspect(error.message) }',
        'inspect(await tools.settings_get({key: "test.ptc"}))',
      ].join('\n') })
      assert.equal(nested.isError, false, nested.error?.message)
      const content = JSON.stringify(nested.content)
      assert.match(content, /1\.0\.0/)
      assert.match(content, /suspicious/)
      assert.match(content, /content-install-background-worker/)
      assert.match(content, /rejected/i)
      assert.match(content, /test\.ptc=\(unset\)/)
      assert.deepEqual(registry.unexpected, [])
      console.log('DSH_PROGRAM_SCAN_PASSED')
      return
    }
    if (process.env.TEST_LIVE_REGISTRY) {
      const paths = new Set(['/is-number', '/is-number/-/is-number-7.0.0.tgz'])
      globalThis.fetch = async (url, init) => {
        const target = new URL(url)
        assert.equal(target.origin, 'https://registry.npmjs.org')
        assert.ok(paths.has(target.pathname))
        return fetch(url, { ...init, redirect: 'error' })
      }
      try {
        const real = await call('check_package', { name: 'is-number', version: '7.0.0', deep: true })
        assert.equal(real.isError, false, real.error?.message)
        assert.equal(real.value.package, 'is-number')
        assert.equal(real.value.version, '7.0.0')
        assert.equal(real.value.deepScanStatus, 'complete')
        assert.equal(real.value.integrityVerified, true)
        assert.ok(real.value.filesScanned > 0)
        console.log('LIVE_PACKAGE is-number@7.0.0 complete verified', real.value.filesScanned, 'files')
      } finally {
        globalThis.fetch = registry.fetch
      }
    }
    const scanned = await call('check_package', { name: 'fixture-worker', version: '1.0.0', deep: true })
    assert.equal(scanned.isError, false, scanned.error?.message)
    assert.equal(scanned.value.integrityVerified, true)
    assert.match(scanned.content[0].text, /setup\.cjs/)
    await verifyScannerControl(call)
    const report = await call('ci_scan', { failLevel: 'suspicious', deep: true })
    assert.equal(report.isError, false, report.error?.message)
    assert.match(report.value, /failed: true/)
    assert.ok(report.value.includes(project))
    const watch = { name: 'fixture-paper' }
    assert.equal((await call('watch_add', watch)).error?.info.code, 'APPROVAL_REJECTED')
    answer = 'allowed-once'
    assert.equal((await call('watch_add', watch)).value, 'Watched fixture-paper')
    const job = await call('refresh_all')
    assert.equal(job.isError, false, job.error?.message)
    assert.equal((await ctx.jobs.wait(job.value.jobId, 5000, agent.id)).status, 'completed')
    assert.equal((await call('watch_remove', watch)).value, 'Unwatched fixture-paper')
    answer = 'rejected'
    await exerciseAgentTurn(ctx, project, await import('@deepseek-ai/dsh-llm'))
    assert.equal((await call('settings_get', { key: 'test.nochange' })).value, 'test.nochange=(unset)')
    assert.deepEqual(registry.unexpected, [])
    console.log('DSH_NATIVE_SCAN_PASSED')
  } finally {
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  }
}
