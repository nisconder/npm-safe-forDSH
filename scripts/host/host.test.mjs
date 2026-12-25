// Copied beside the two unpacked tarballs by scripts/test-packed.mjs.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import Jobs from '@deepseek-ai/dsh-jobs-local'
import Approval from '@deepseek-ai/dsh-user-approval'
import { createIndex, createRegistry, verifyScannerControl } from './registry-fixture.mjs'
import { exerciseAgentTurn } from './agent-turn.mjs'

assert.equal(realpathSync(homedir()), realpathSync(import.meta.dirname), 'Run with pnpm run test:host')
const registry = createRegistry()
globalThis.fetch = registry.fetch
createIndex()
const manifestUrl = new URL(import.meta.resolve('@npm-safe/dsh-tool-npm-safe/package.json'))
const manifest = JSON.parse(readFileSync(manifestUrl, 'utf8'))
const patch = readFileSync(new URL(manifest.dsh.bundle.patch, manifestUrl), 'utf8')
const specifier = patch.match(/^\s*name:\s*['"]?([@\w./-]+)['"]?\s*$/m)?.[1]
assert.equal(specifier, manifest.name)
const plugin = await import(specifier)
const ctx = new Context()
const project = join(process.cwd(), 'agent-project')
const approvals = []
let answer = 'allowed-once'
let agent, fiber, callId = 0

function invoke(name, args, signal) {
  return dispatch(ctx, agent, name, args, signal)
}

async function dispatch(context, owner, name, args = {}, signal = AbortSignal.timeout(15_000)) {
  const id = 'call-' + ++callId
  const batch = await context.tools.execute({
    calls: [{ type: 'tool-call', id, name, arguments: JSON.stringify(args) }],
    agent: owner, signal,
  })
  assert.equal(batch.results.length, 1)
  assert.equal(batch.results[0].callId, id)
  return batch.results[0].result
}
async function success(name, args) {
  const result = await invoke(name, args)
  assert.equal(result.isError, false, name + ': ' + result.error?.message)
  assert.ok(result.content[0].text.length)
  return result.value
}
const definitions = (context = ctx) => context.tools.getAll?.() ?? context.tools.definitions()

before(async () => {
  mkdirSync(project)
  writeFileSync(join(project, 'package.json'), JSON.stringify({
    name: 'agent-project', dependencies: { 'fixture-worker': '^2.0.0' },
  }))
  writeFileSync(join(project, 'package-lock.json'), JSON.stringify({
    lockfileVersion: 3, packages: {
      '': { dependencies: { 'fixture-worker': '1.0.0' }, devDependencies: { 'fixture-corrupt': '1.0.0' } },
      'node_modules/fixture-worker': { version: '1.0.0', dependencies: { '@example/fixture': '3.0.0' } },
      'node_modules/@example/fixture': { version: '3.0.0' },
      'node_modules/fixture-corrupt': { version: '1.0.0', dev: true },
    },
  }))
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(Jobs, {})
  fiber = await ctx.plugin(plugin)
  ctx.jobs.attachController('host-test')
  await ctx.plugin(Approval, {})
  ctx.on('approval/request', async req => {
    approvals.push({ name: req.toolName, reason: req.reason })
    return answer
  })
  const harness = await mountAgentLoopTestHarness(ctx)
  agent = await harness.create('paper-session', {}, { cwd: project })
  agent.session.append('turn/start', { turn: 1 })
})

after(async () => {
  try {
    agent?.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  } finally {
    await ctx.fiber.dispose()
  }
  assert.deepEqual(registry.unexpected, [])
})

test('the packed Cordis patch registers all tools and fails closed without optional host services', async () => {
  const minimal = new Context()
  const call = (name, args) => dispatch(minimal, undefined, name, args)
  try {
    await mountAgentLoopTestDependencies(minimal, { workingDirectory: true })
    await minimal.plugin(Jobs, {})
    await minimal.plugin(plugin)
    assert.equal(definitions(minimal).length, 14)
    assert.equal((await call('watch_add', { name: 'fixture-paper' })).error.info.code, 'APPROVAL_UNAVAILABLE')
    assert.equal((await call('refresh_all')).error.info.code, 'JOB_CONTROLLER_UNAVAILABLE')
    assert.deepEqual(registry.requests, [])
    assert.equal((await call('watch_list')).value, '(empty)')
  } finally {
    await minimal.fiber.dispose()
  }
})

test('the production AgentLoop supplies a working directory and audited approval service', async () => {
  answer = 'rejected'
  assert.equal(await ctx.workingDirectory.ensure(agent), project)
  for (const [name, args] of [
    ['settings_set', { key: 'locale', value: 'secret-test-value' }],
    ['watch_add', { name: 'fixture-paper' }], ['watch_remove', { name: 'fixture-paper' }],
    ['rule_enable', { ruleId: 'install-script' }], ['rule_disable', { ruleId: 'install-script' }],
    ['rule_set_severity', { ruleId: 'install-script', severity: 'low' }],
  ]) {
    const denied = await invoke(name, args)
    assert.equal(denied.error?.info?.code, 'APPROVAL_REJECTED', name)
    assert.equal(approvals.at(-1).name, name)
    assert.doesNotMatch(approvals.at(-1).reason, /secret-test-value/)
  }
  assert.equal(await success('settings_get', { key: 'locale' }), 'locale=(unset)')
  assert.deepEqual(registry.requests, [])
  answer = 'allowed-once'
})

test('a new watch target is checked first, then actually refreshed even while fresh', async () => {
  const name = 'fixture-paper'
  assert.equal(await success('watch_add', { name }), 'Watched ' + name)
  assert.equal(await success('watch_list'), name)
  assert.ok(registry.requests.includes(name))
  const start = registry.requests.length
  const { jobId } = await success('refresh_all')
  const job = await ctx.jobs.wait(jobId, 5000, agent.id)
  assert.equal(job.owner, agent.id)
  assert.equal(job.status, 'completed')
  assert.throws(() => ctx.jobs.get(jobId, 'different-session'))
  assert.deepEqual(registry.requests.slice(start), [name])
  await success('watch_remove', { name })
  assert.equal(await success('watch_list'), '(empty)')
})

test('the host can veto a mutation even when the user approval channel would allow it', async () => {
  const before = approvals.length
  const stop = ctx.on('tools/pre-execute', async (exec, next) => exec.name === 'settings_set'
    ? { kind: 'deny', reason: 'profile is read-only' } : next())
  try {
    const result = await invoke('settings_set', { key: 'locale', value: 'blocked' })
    assert.equal(result.isError, true)
    assert.match(result.error.message, /profile is read-only/)
    assert.equal(approvals.length, before)
    assert.equal(await success('settings_get', { key: 'locale' }), 'locale=(unset)')
  } finally {
    stop()
  }
})

test('approvals identify their target, unknown rules fail, and settings are not echoed', async () => {
  const before = await success('rules_list')
  const result = await invoke('rule_disable', { ruleId: 'no-such-rule' })
  assert.equal(result.isError, true)
  assert.match(result.error.message, /Unknown rule/)
  assert.equal(await success('rules_list'), before)
  await success('settings_set', { key: 'test.display', value: 'not-in-reason' })
  assert.match(approvals.at(-1).reason, /test\.display/)
  assert.doesNotMatch(approvals.at(-1).reason, /not-in-reason/)
  assert.equal(await success('settings_get', { key: 'test.display' }), 'test.display=not-in-reason')
  await success('settings_set', { key: 'test.mirror', value: 'https://fixture.invalid/pkg?access_token=PRIVATE_FIXTURE' })
  assert.doesNotMatch(approvals.at(-1).reason, /PRIVATE_FIXTURE/)
  assert.equal(await success('settings_get', { key: 'test.mirror' }), 'test.mirror=(redacted)')
})

// Block at a known request boundary. Timers can cancel the test but never decide its outcome.
function pauseFetch(name) {
  const started = Promise.withResolvers()
  registry.faults.set(name, signal => new Promise((_, reject) => {
    signal.throwIfAborted()
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    started.resolve(signal)
  }))
  return started.promise
}

test('cancelling a foreground call reaches the real scanner and keeps DSH usable', { timeout: 5000 }, async () => {
  const name = 'fixture-paper'
  const controller = new AbortController()
  const started = pauseFetch(name)
  try {
    const check = invoke('check_package', { name, forceRefresh: true }, controller.signal)
    const request = await started
    controller.abort()
    const result = await check
    assert.equal(result.isError, true)
    assert.match(result.error.info.code, /^ABORTED/)
    assert.equal(request.aborted, true)
  } finally {
    controller.abort()
    registry.faults.delete(name)
  }
  assert.equal((await success('check_package', { name })).version, '2.0.0')
})

test('the job survives dispatch, then its owner can cancel the registry request', { timeout: 5000 }, async () => {
  const name = 'fixture-paper'
  await success('watch_add', { name })
  const started = pauseFetch(name)
  const call = new AbortController()
  try {
    const { value: { jobId } } = await invoke('refresh_all', {}, call.signal)
    call.abort()
    const request = await started
    assert.equal(request.aborted, false)
    assert.throws(() => ctx.jobs.kill(jobId, 'different-session'))
    ctx.jobs.kill(jobId, agent.id)
    assert.equal((await ctx.jobs.wait(jobId, 3000, agent.id)).status, 'killed')
    assert.equal(request.aborted, true)
  } finally {
    registry.faults.delete(name)
    await success('watch_remove', { name })
  }
})

test('plugin unload stops a pending foreground scan and background job before reopening SQLite', { timeout: 8000 }, async () => {
  const name = 'fixture-paper'
  const other = 'fixture-worker'
  await success('watch_add', { name })
  const waitingJob = pauseFetch(name)
  const waitingScan = pauseFetch(other)
  const caller = new AbortController()
  const rescue = AbortSignal.timeout(4000)
  const scan = invoke('check_package', { name: other, forceRefresh: true }, AbortSignal.any([caller.signal, rescue]))
  const { jobId } = await success('refresh_all')
  const [jobSignal, scanSignal] = await Promise.all([waitingJob, waitingScan])
  try {
    await fiber.dispose()
    assert.equal(caller.signal.aborted, false)
    assert.equal(rescue.aborted, false)
    assert.equal(jobSignal.aborted, true, 'refresh request still running')
    assert.equal(scanSignal.aborted, true, 'scan request still running')
    assert.equal((await scan).isError, true)
    assert.equal((await ctx.jobs.wait(jobId, 3000, agent.id)).status, 'killed')
  } finally {
    caller.abort()
    await scan
    registry.faults.delete(name)
    registry.faults.delete(other)
    fiber = await ctx.plugin(plugin)
    await success('watch_remove', { name })
  }
  assert.equal(await success('watch_list'), '(empty)')
})

test('deep selection, schema validation, integrity, evidence and rendering survive packing', async () => {
  const name = 'fixture-worker'
  const latest = await success('check_package', { name })
  assert.equal(latest.version, '2.0.0')
  assert.equal(latest.deepScanStatus, undefined)
  const deep = await invoke('check_package', { name, version: '1.0.0', deep: true })
  assert.equal(deep.isError, false, deep.error?.message)
  assert.equal(deep.value.version, '1.0.0')
  assert.equal(deep.value.deepScanStatus, 'complete')
  assert.equal(deep.value.integrityVerified, true)
  assert.equal(deep.value.level, 'suspicious')
  assert.ok(deep.value.findings.some(f => f.ruleId === 'content-install-background-worker'))
  assert.match(deep.content[0].text, /setup\.cjs/)
  assert.equal((await invoke('check_package', { name, deep: 'yes' })).isError, true)
  assert.equal((await success('check_package', { name: 'fixture-corrupt', deep: true })).integrityVerified, false)
})

test('structural findings are tied to the loaded scanner and survive the DSH schema', async () => {
  await verifyScannerControl(invoke)
})

test('search and batch use DSH JSON dispatch and preserve the order of scoped inputs', async () => {
  assert.match(await success('search_packages', { query: 'paper', limit: 2 }), /fixture-paper@2\.0\.0/)
  assert.ok(registry.requests.includes('search:2'))
  const rows = await success('check_packages', { names: ['@example/fixture', 'fixture-paper'], concurrency: 2, deep: true })
  assert.ok(rows.startsWith('@example/fixture:'))
  assert.match(rows, /fixture-paper:/)
  const releases = await success('check_packages', {
    names: ['fixture-paper@^1', '@example/fixture@3.0.0', 'fixture-paper@latest'], concurrency: 2,
  })
  assert.match(releases, /^fixture-paper@\^1: .* v1\.0\.0/m)
  assert.match(releases, /^@example\/fixture@3\.0\.0: .* v3\.0\.0/m)
  assert.match(releases, /^fixture-paper@latest: .* v2\.0\.0/m)
  assert.ok(releases.indexOf('fixture-paper@^1:') < releases.indexOf('fixture-paper@latest:'))
  assert.equal((await invoke('check_packages', { names: ['fixture-paper@file:../local'] })).isError, true)
  assert.equal((await invoke('check_packages', { names: [] })).isError, true)
})

test('CI reads the Agent directory, selects production transitives and blocks incomplete deep scans', async () => {
  const basic = await success('ci_scan')
  assert.ok(basic.includes(project))
  assert.match(basic, /dependencies: 1\b/)
  assert.match(basic, /failed: false/)
  const production = await success('ci_scan', { lockfile: true, prod: true, deep: true, failLevel: 'suspicious' })
  assert.match(production, /dependencies: 2\b/)
  assert.match(production, /failed: true/)
  assert.match(production, /fixture-worker@1\.0\.0/)
  assert.doesNotMatch(production, /fixture-corrupt/)
  const all = await success('ci_scan', { lockfile: true, deep: true, failLevel: 'unknown' })
  assert.match(all, /dependencies: 3\b/)
  assert.match(all, /failed: true/)
  assert.match(all, /fixture-corrupt@1\.0\.0/)
})

test('CI rejects an unsupported archive without disclosing credentials from the lockfile', async () => {
  const path = join(project, 'package-lock.json')
  const saved = readFileSync(path)
  const start = registry.requests.length
  try {
    const lock = JSON.parse(saved.toString())
    lock.packages['node_modules/fixture-worker'].resolved = 'https://fixture.invalid/worker.tgz?token=PRIVATE_FIXTURE'
    writeFileSync(path, JSON.stringify(lock))
    const result = await invoke('ci_scan', { lockfile: true })
    assert.equal(result.isError, true)
    assert.match(result.error.message, /fixture-worker/)
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_FIXTURE/)
    assert.equal(registry.requests.length, start)
  } finally {
    writeFileSync(path, saved)
  }
})

test('CI preserves non-blocking alerts alongside an unknown startup path that fails closed', async () => {
  const path = join(project, 'package.json')
  const saved = readFileSync(path)
  try {
    const scan = async dependencies => {
      writeFileSync(path, JSON.stringify({ dependencies }))
      return success('ci_scan', { localFirst: true, failLevel: 'dangerous' })
    }
    const alert = await scan({ 'fixture-worker': '1.0.0' })
    assert.match(alert, /failed: false/)
    assert.match(alert, /non-blocking review: 1/)
    assert.match(alert, /fixture-worker@1\.0\.0: suspicious/)
    assert.doesNotMatch(alert, /failed packages:/)
    const mixed = await scan({ 'fixture-worker': '1.0.0', 'fixture-gap': '1.0.0' })
    assert.match(mixed, /failed: true/)
    assert.match(mixed, /failed packages:\n- fixture-gap@1\.0\.0: unknown/)
    assert.match(mixed, /route manual-review.*missing-entry/)
    assert.match(mixed, /review packages:\n- fixture-worker@1\.0\.0: suspicious/)
  } finally {
    writeFileSync(path, saved)
  }
})

test('local-first keeps advisory identity for a withdrawn version and blocks CI even at unknown', async () => {
  const name = 'fixture-retired'
  const args = { name, version: '1.0.0', localFirst: true }
  const result = await invoke('check_package', args)
  assert.equal(result.isError, false, result.error?.message)
  assert.equal(result.value.exists, false)
  assert.equal(result.value.version, '1.0.0')
  assert.equal(result.value.level, 'dangerous')
  assert.equal(result.value.reviewRoute, 'advisory')
  assert.equal(result.value.advisoryStatus, 'matched')
  assert.deepEqual(result.value.advisoryIds, ['MAL-2099-1234'])
  assert.match(result.content[0].text, /release unavailable/)
  assert.match(result.content[0].text, /MAL-2099-1234/)
  const path = join(project, 'package.json')
  const saved = readFileSync(path)
  try {
    writeFileSync(path, JSON.stringify({ dependencies: { [name]: '1.0.0' } }))
    const report = await success('ci_scan', { localFirst: true, failLevel: 'unknown' })
    assert.match(report, /failed: true/)
    assert.match(report, /fixture-retired@1\.0\.0: dangerous/)
    assert.match(report, /MAL-2099-1234/)
  } finally {
    writeFileSync(path, saved)
  }
  const latest = await success('check_package', { name, localFirst: true })
  assert.equal(latest.exists, true)
  assert.equal(latest.version, '2.0.0')
  assert.equal(latest.advisoryStatus, 'no-match')
  assert.equal(latest.integrityVerified, true)
})

test('CI refuses a remote selection before reading the local project on hosts with remote workspaces', async t => {
  if (!ctx.workingDirectory.host) return t.skip('This DSH release only supports a local working directory')
  const start = registry.requests.length
  agent.session.append('workspace-root/change', { cwd: project, host: { id: 'test-remote', cwd: '/remote' } })
  try {
    assert.equal(ctx.workingDirectory.host(agent.session)?.id, 'test-remote')
    const report = await invoke('ci_scan', { lockfile: true })
    assert.equal(report.isError, true)
    assert.match(report.error.message, /local DSH workspace|remote|execution host/i)
    assert.equal(registry.requests.length, start)
  } finally {
    agent.session.append('workspace-root/change', { cwd: project })
  }
  assert.equal(ctx.workingDirectory.host(agent.session), undefined)
})

test('local-first reports startup gaps separately from byte coverage and carries batch failures', async () => {
  const gap = await success('check_package', { name: 'fixture-gap', localFirst: true })
  assert.equal(gap.deepScanStatus, 'complete')
  assert.ok(gap.startupReviewCount > 0)
  assert.ok(gap.startupReviewReasons.includes('missing-entry'))
  assert.ok(gap.startupReviewDetails.some(item => item.phase === 'postinstall' && item.reason === 'missing-entry'))
  const batch = await success('check_packages', { names: ['fixture-gap', 'fixture-corrupt'], localFirst: true })
  assert.match(batch, /missing-entry/)
  assert.match(batch, /deep failed/)
  assert.match(batch, /advisories no-match/)
})

test('the real AgentLoop returns evidence and a denied mutation to subsequent provider steps', { timeout: 9000 }, async () => {
  answer = 'rejected'
  try {
    const fromKit = createRequire(import.meta.resolve('@deepseek-ai/dsh-agent-loop-testkit'))
    await exerciseAgentTurn(ctx, project, await import(pathToFileURL(fromKit.resolve('@deepseek-ai/dsh-llm'))))
    assert.equal(await success('settings_get', { key: 'test.nochange' }), 'test.nochange=(unset)')
  } finally {
    answer = 'allowed-once'
  }
})

test('two profile state directories isolate watches and rules but retain the shared advisory index', async () => {
  const a = join(process.cwd(), 'profile data', '一')
  const b = join(process.cwd(), 'profile data', '二')
  const ruleId = 'install-script'
  const select = async stateDir => {
    await fiber.dispose()
    fiber = await ctx.plugin(plugin, { stateDir })
  }
  try {
    await select(a)
    await success('settings_set', { key: 'test.scope', value: 'A' })
    await success('rule_disable', { ruleId })
    await success('watch_add', { name: 'fixture-paper' })
    assert.equal(existsSync(join(a, 'npm-safe.db')), true)
    assert.equal(existsSync(join(a, 'rules.json')), true)
    await select(b)
    assert.equal(await success('settings_get', { key: 'test.scope' }), 'test.scope=(unset)')
    assert.match(await success('rules_list'), /^install-script \[enabled\]/m)
    assert.equal(await success('watch_list'), '(empty)')
    const retired = await success('check_package', { name: 'fixture-retired', version: '1.0.0', localFirst: true })
    assert.equal(retired.advisoryStatus, 'matched')
    await select(a)
    assert.equal(await success('settings_get', { key: 'test.scope' }), 'test.scope=A')
    assert.match(await success('rules_list'), /^install-script \[disabled\]/m)
    assert.match(await success('watch_list'), /fixture-paper/)
  } finally {
    await select(undefined)
  }
  assert.equal(await success('settings_get', { key: 'test.scope' }), 'test.scope=(unset)')
  assert.equal(await success('watch_list'), '(empty)')
  assert.match(await success('rules_list'), /^install-script \[enabled\]/m)
})

test('approved configuration updates persist across plugin unload and reload', async () => {
  const ruleId = 'install-script'
  await success('settings_set', { key: 'locale', value: 'zh' })
  await success('rule_disable', { ruleId })
  await success('rule_set_severity', { ruleId, severity: 'medium' })
  assert.match(await success('rules_list'), /^install-script \[disabled\] medium:/m)
  await fiber.dispose()
  assert.equal(definitions().length, 0)
  fiber = await ctx.plugin(plugin)
  assert.equal(await success('settings_get', { key: 'locale' }), 'locale=zh')
  assert.match(await success('rules_list'), /^install-script \[disabled\] medium:/m)
  await success('rule_enable', { ruleId })
  assert.match(await success('rules_list'), /^install-script \[enabled\] medium:/m)
})
