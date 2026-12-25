/**
 * T12 — Plugin tool-level tests (network-free, engine stubbed).
 *
 * The plugin's `apply()` constructs `new NpmSafeEngine()` internally with no
 * injection seam. Keep the real evidence projection and stub only the engine.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'

// ---------------------------------------------------------------------------
// Mock @npm-safe/core — hoisted so vi.mock can reference it.
// ---------------------------------------------------------------------------
const mock = vi.hoisted(() => {
  const instances: any[] = []

  /** Canned CheckResult-shaped object shared across tests. */
  const cannedCheckResult = {
    packageName: 'lodash',
    exists: true,
    latestVersion: '4.17.21',
    security: {
      overallLevel: 'safe',
      overallScore: 90,
      staticScan: {
        packageName: 'lodash',
        version: '4.17.21',
        overallLevel: 'safe',
        score: 90,
        findings: [
          {
            ruleId: 'r',
            ruleName: 'R',
            severity: 'high',
            message: 'm',
            category: 'install-script',
          },
        ],
        contentScan: {
          status: 'complete',
          archiveBytes: 123,
          unpackedBytes: 456,
          filesScanned: 7,
          filesSkipped: 1,
          integrityVerified: true,
          truncated: false,
        },
        scannedAt: '2026-01-01T00:00:00.000Z',
      },
      llmScan: undefined,
    },
    registryInfo: { description: 'x', homepage: '', repository: '' },
    cachedAt: null,
  }

  class FakeNpmSafeEngine {
    checkPackage = vi.fn(async () => ({ ...cannedCheckResult }))
    checkPackages = vi.fn(async (names: readonly string[]) => [
      { name: names[0], ok: true, result: { ...cannedCheckResult } },
      { name: names[1], ok: false, error: 'boom' },
    ])
    searchPackages = vi.fn(async () => [
      {
        package: { name: 'lodash', version: '4.17.21', description: 'x' },
        score: { final: 1 },
      },
    ])
    addToWatchlist = vi.fn(async () => undefined)
    removeFromWatchlist = vi.fn(async () => undefined)
    getWatchlist = vi.fn(async () => ['lodash'])
    listRules = vi.fn(() => [
      {
        id: 'no-install-script',
        name: 'X',
        description: '',
        severity: 'high',
        category: 'install-script',
        enabled: true,
        source: 'builtin',
      },
    ])
    setRuleEnabled = vi.fn()
    setRuleSeverity = vi.fn()
    getSetting = vi.fn(async () => null)
    setSetting = vi.fn(async () => undefined)
    ciScan = vi.fn(async () => ({
      dir: '/x',
      scannedAt: '2026-01-01T00:00:00.000Z',
      dependencyCount: 1,
      failLevel: 'dangerous',
      failed: false,
      summary: { safe: 0, suspicious: 0, dangerous: 0, unknown: 0, errors: 0 },
      packages: [],
    }))
    refreshPackage = vi.fn(async () => true)
    close = vi.fn()

    constructor() {
      instances.push(this)
    }
  }

  return { FakeNpmSafeEngine, instances }
})

vi.mock('@npm-safe/core-dsh', async importOriginal => ({
  ...await importOriginal<typeof import('@npm-safe/core-dsh')>(),
  NpmSafeEngine: mock.FakeNpmSafeEngine,
}))

// Import the plugin AFTER the mock is registered.
import { apply } from '../src/index.js'

// ---------------------------------------------------------------------------
// Stub Cordis-style context
// ---------------------------------------------------------------------------
function createStubContext() {
  const capturedTools: any[] = []
  const capturedJobSpecs: any[] = []
  const capturedCleanups: Array<() => void> = []
  const capturedListeners: Array<{ event: string; listener: (...args: any[]) => any }> = []
  const workingDirectory = {
    ensure: vi.fn(async () => '/workspace'),
  }

  const ctx: any = {
    tools: {
      register(def: any) {
        capturedTools.push(def)
        return () => {}
      },
    },
    workingDirectory,
    jobs: {
      start(spec: any) {
        capturedJobSpecs.push(spec)
        return 'npm-safe-1'
      },
    },
    effect(fn: () => () => void) {
      const cleanup = fn()
      capturedCleanups.push(cleanup)
      return () => cleanup()
    },
    on(event: string, listener: (...args: any[]) => any) {
      capturedListeners.push({ event, listener })
      return () => {}
    },
  }

  return { ctx, capturedTools, capturedJobSpecs, capturedCleanups, capturedListeners, workingDirectory }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe('profile configuration', () => {
  it.each(['', 'project/data', '../data', './data', 'profile\0path', null, 42])('rejects invalid stateDir %j before registration', stateDir => {
    const { ctx, capturedTools } = createStubContext()
    expect(() => apply(ctx, { stateDir: stateDir as string })).toThrow('absolute local path')
    expect(capturedTools).toHaveLength(0)
  })
})

describe('tool-npm-safe plugin', () => {
  let capturedTools: any[]
  let capturedJobSpecs: any[]
  let engine: any
  let capturedCleanups: Array<() => void>
  let capturedListeners: Array<{ event: string; listener: (...args: any[]) => any }>
  let workingDirectory: { ensure: ReturnType<typeof vi.fn> }

  beforeEach(() => {
    mock.instances.length = 0
    const stub = createStubContext()
    apply(stub.ctx)
    capturedTools = stub.capturedTools
    capturedJobSpecs = stub.capturedJobSpecs
    capturedCleanups = stub.capturedCleanups
    capturedListeners = stub.capturedListeners
    workingDirectory = stub.workingDirectory
    engine = mock.instances[0]
  })

  // (a) apply registers exactly 14 tools with all required fields
  it('registers exactly 14 tools, each with name/description/parameters/output.schema/output.render/execute', () => {
    expect(capturedTools).toHaveLength(14)
    for (const def of capturedTools) {
      expect(typeof def.name).toBe('string')
      expect(typeof def.description).toBe('string')
      expect(def.parameters).toBeDefined()
      expect(def.output).toBeDefined()
      expect(def.output.schema).toBeDefined()
      expect(typeof def.output.render).toBe('function')
      expect(typeof def.execute).toBe('function')
    }
  })

  // (b) check_package happy path
  it('check_package maps the canned CheckResult to {package, version, level, score, findingCount}', async () => {
    const tool = capturedTools.find((t) => t.name === 'check_package')
    const signal = new AbortController().signal
    const result = await tool.execute(
      { name: 'lodash', version: '4.17.21', forceRefresh: true, deep: true },
      { signal } as any,
    )
    expect(result).toEqual({
      package: 'lodash',
      exists: true,
      version: '4.17.21',
      level: 'safe',
      score: 90,
      findingCount: 1,
      deepScanStatus: 'complete',
      filesScanned: 7,
      integrityVerified: true,
      findings: [
        {
          ruleId: 'r',
          ruleName: 'R',
          severity: 'high',
          category: 'install-script',
          message: 'm',
        },
      ],
      findingsTruncated: false,
    })
    expect(engine.checkPackage).toHaveBeenCalledWith('lodash', {
      version: '4.17.21',
      forceRefresh: true,
      deep: true,
      signal,
    })
    expect(validateJsonSchemaValue(tool.output.schema, result)).toEqual([])
    const blocks = tool.output.render({}, result)
    expect(blocks[0].text).toContain('[high/install-script] R: m')
  })

  it('exposes version selection in the tool schema', () => {
    const tool = capturedTools.find((t) => t.name === 'check_package')
    expect(tool.parameters.properties.version.type).toBe('string')
  })

  it.each([
    ['check_package', { name: 'a' }, 'checkPackage'],
    ['check_packages', { names: ['a', 'b'] }, 'checkPackages'],
    ['ci_scan', { lockfile: true }, 'ciScan'],
  ])('%s enables tarball inspection and denies model dispatch in local-first mode', async (name, args, method) => {
    const tool = capturedTools.find(t => t.name === name)
    expect(tool.parameters.properties.localFirst.type).toBe('boolean')
    const signal = new AbortController().signal
    await tool.execute({ ...args, localFirst: true, deep: false }, { signal })
    const options = engine[method].mock.calls[0].at(-1)
    expect(options).toMatchObject({ localFirst: true, deep: true, signal })
    expect(options.reviewBudget.reserve(1)).toBe(false)
  })

  it('preserves bounded advisory and startup evidence in the native schema and text', async () => {
    const tool = capturedTools.find(t => t.name === 'check_package')
    const result = await engine.checkPackage('a')
    engine.checkPackage.mockResolvedValueOnce({
      ...result, security: {
        ...result.security, overallLevel: 'dangerous', reviewRoute: 'advisory',
        malwareAdvisories: {
          status: 'matched', advisories: Array.from({ length: 20 }, (_, i) => 'MAL-2099-' + i),
          datadog: { scope: 'exact-version' },
        },
        staticScan: {
          findings: [], contentScan: {
            status: 'partial', integrityVerified: true, filesScanned: 3, reason: 'partial\nforged-row',
            startupAnalysis: {
              deferredRuntimePaths: 4, reviews: [{ reason: 'analysis-limit' }, { reason: 'analysis-limit' }],
            },
          },
        },
      },
    })
    const value = await tool.execute({ name: 'a' }, { signal: new AbortController().signal })
    expect(validateJsonSchemaValue(tool.output.schema, value)).toEqual([])
    expect(value).toMatchObject({
      advisoryCount: 20, advisoryScope: 'exact-version', startupReviewCount: 2,
      startupReviewReasons: ['analysis-limit'], deferredRuntimePaths: 4,
    })
    expect(value.advisoryIds).toHaveLength(8)
    expect(value.deepScanReason).not.toContain('\n')
    const text = tool.output.render({}, value)[0].text
    expect(text).toContain('(+12 more)')
    expect(text).toContain('analysis-limit')
    expect(text).toContain('deferred paths 4')
  })

  it('keeps activation uncertainty and emits only bounded, recognized context in every tool format', async () => {
    const base = await engine.checkPackage('a')
    const row = base.security.staticScan.findings[0]
    const findings = [
      { ...row, privatePublication: { activation: 'unverified', access: 'public', raw: 'PRIVATE_FIXTURE' } },
      { ...row, companionChannel: { activation: 'conditional', target: 'package/child\npath' } },
      { ...row, dependencyPadding: { shape: 'constant-export', dependencies: 2 } },
    ]
    const result = { ...base, security: { ...base.security, staticScan: { findings } } }
    engine.checkPackage.mockResolvedValueOnce(result)
    engine.checkPackages.mockResolvedValueOnce([{ name: 'a', ok: true, result }])
    engine.ciScan.mockResolvedValueOnce({
      dir: '/ws', dependencyCount: 1, failLevel: 'dangerous', failed: true, summary: { dangerous: 1 },
      packages: [{ name: 'a', version: '1.0.0', level: 'dangerous', score: 20, failed: true, findingCount: 3, findings }],
    })
    const single = capturedTools.find(t => t.name === 'check_package')
    const exec = { signal: new AbortController().signal }
    const value = await single.execute({ name: 'a' }, exec)
    expect(validateJsonSchemaValue(single.output.schema, value)).toEqual([])
    expect(value.findings.map((f: any) => f.context)).toEqual([
      { activation: 'unverified' }, { activation: 'conditional', relatedFile: 'package/child path' },
      { dependencyShape: 'constant-export', dependencyCount: 2 },
    ])
    for (const output of [
      single.output.render({}, value)[0].text,
      await capturedTools.find(t => t.name === 'check_packages').execute({ names: ['a'] }, exec),
      await capturedTools.find(t => t.name === 'ci_scan').execute({}, exec),
    ]) {
      expect(output).toContain('activation unverified')
      expect(output).toContain('activation conditional, related file package/child path')
      expect(output).toContain('constant-export, 2 dependencies')
      expect(output).not.toContain('PRIVATE_FIXTURE')
    }
  })

  it('projects startup categories, bounded paths and reference labels without raw input values', async () => {
    const base = await engine.checkPackage('a')
    const row = base.security.staticScan.findings[0]
    const flow = {
      phase: 'module', moduleLoad: 'import', destination: 'unresolved', sink: { kind: 'http', url: 'PRIVATE_FIXTURE' },
      inputs: [{ kind: 'hostname', value: 'PRIVATE_FIXTURE' }, { kind: 'hostname' }, { kind: 'directory' }],
      responseStatus: { code: 200 }, startupPath: ['index.js', 'a'.repeat(500), 'b', 'c', 'd', 'end.js'],
    }
    const findings = [
      { ...row, startupFlow: flow, publication: { activation: 'startup', nameSource: 'randomized' } },
      { ...row, sourceReference: { advisory: 'MAL-2099-1234', release: 'fixture@1.0.0', exactFile: true } },
    ]
    engine.checkPackage.mockResolvedValueOnce({ ...base, security: { ...base.security, staticScan: { findings } } })
    const tool = capturedTools.find(t => t.name === 'check_package')
    const value = await tool.execute({ name: 'a' }, { signal: new AbortController().signal })
    expect(validateJsonSchemaValue(tool.output.schema, value)).toEqual([])
    const context = value.findings[0].context
    expect(context).toMatchObject({
      phase: 'module', moduleLoad: 'import', activation: 'startup', inputKinds: ['hostname', 'directory'],
      destination: 'unresolved', sink: 'http', condition: 'HTTP 200', omittedSteps: 2,
    })
    expect(context.startupPath).toEqual(['index.js', 'a'.repeat(90) + '...', 'b', 'end.js'])
    expect(JSON.stringify(value)).not.toContain('PRIVATE_FIXTURE')
    const text = tool.output.render({}, value)[0].text
    expect(text).toContain('(+2 steps) -> end.js')
    expect(text).toContain('reference MAL-2099-1234 fixture@1.0.0 (exact file)')
  })

  it('distinguishes chunk evidence and uncertain reviews in single, batch and CI results', async () => {
    const base = await engine.checkPackage('a')
    const privateLocation = { filePath: 'PRIVATE_FIXTURE', line: 3 }
    const flow = {
      phase: 'install', startupPath: ['entry.js'], destination: 'external', sink: { kind: 'http' },
      inputs: [{ kind: 'environment', value: 'PRIVATE_FIXTURE' }],
      chunks: { split: privateLocation, loop: privateLocation, client: 'node:https', encoding: 'form' },
    }
    const findings = [{ ...base.security.staticScan.findings[0], startupFlow: flow, codeSnippet: 'PRIVATE_FIXTURE' }]
    const reviews = [
      { phase: 'install', reason: 'truncated-payload', truncated: { cut: privateLocation, sources: flow.inputs } },
      { phase: 'bin', reason: 'truncated-payload', truncated: { cut: privateLocation, secondCut: privateLocation } },
      { phase: 'module', reason: 'unresolved-destination', fallback: privateLocation, flow },
    ]
    const contentScan = { ...base.security.staticScan.contentScan, startupAnalysis: { deferredRuntimePaths: 0, reviews } }
    const result = {
      ...base, security: { ...base.security, overallLevel: 'suspicious', staticScan: { findings, contentScan } },
    }
    engine.checkPackage.mockResolvedValueOnce(result)
    engine.checkPackages.mockResolvedValueOnce([{ name: 'a', ok: true, result }])
    const { summarizeCheck } = await import('@npm-safe/core-dsh')
    engine.ciScan.mockResolvedValueOnce({
      dir: '/project', dependencyCount: 1, failed: false, failLevel: 'dangerous', summary: { suspicious: 1 },
      packages: [{ ...summarizeCheck(result), failed: false }],
    })
    const single = capturedTools.find(t => t.name === 'check_package')
    const exec = { signal: new AbortController().signal }
    const value = await single.execute({ name: 'a' }, exec)
    expect(validateJsonSchemaValue(single.output.schema, value)).toEqual([])
    expect(value.findings[0].context).toMatchObject({ chunkClient: 'node:https', chunkEncoding: 'form' })
    expect(value.startupReviewDetails).toEqual([
      { phase: 'install', reason: 'truncated-payload', truncatedFields: 1 },
      { phase: 'bin', reason: 'truncated-payload', truncatedFields: 2 },
      { phase: 'module', reason: 'unresolved-destination', destinationCondition: 'environment-unset' },
    ])
    expect(value.findingCount).toBe(1)
    expect(value.startupReviewCount).toBe(3)
    expect(JSON.stringify(value)).not.toContain('PRIVATE_FIXTURE')
    for (const output of [
      single.output.render({}, value)[0].text,
      await capturedTools.find(t => t.name === 'check_packages').execute({ names: ['a'] }, exec),
      await capturedTools.find(t => t.name === 'ci_scan').execute({}, exec),
    ]) {
      expect(output).toContain('chunks via node:https (form)')
      expect(output).toContain('install: 1 truncated field')
      expect(output).toContain('bin: 2 truncated fields')
      expect(output).toContain('input inclusion uncertain')
      expect(output).toContain('module: external target only if environment setting is unset')
      expect(output).not.toContain('PRIVATE_FIXTURE')
    }
  })

  it('does not pass unknown flow labels or unbounded review extensions through the wire schema', async () => {
    const base = await engine.checkPackage('a')
    const unknown = 'PRIVATE_FIXTURE'.repeat(2_000)
    const startupFlow = {
      phase: 'install', destination: 'external', sink: { kind: 'http' }, startupPath: [],
      inputs: [{ kind: 'account' }, { kind: unknown }], guard: { kind: unknown },
      chunks: { encoding: unknown, client: 'fetch' },
    }
    const reviews = [
      { phase: 'module', reason: unknown }, { phase: unknown, reason: 'truncated-payload' },
      ...Array.from({ length: 80 }, () => ({ phase: 'bin', reason: 'truncated-payload', truncated: {} })),
    ]
    const contentScan = { ...base.security.staticScan.contentScan, startupAnalysis: { deferredRuntimePaths: 0, reviews } }
    const findings = [{ ...base.security.staticScan.findings[0], startupFlow }]
    engine.checkPackage.mockResolvedValueOnce({ ...base, security: { ...base.security, staticScan: { findings, contentScan } } })
    const tool = capturedTools.find(t => t.name === 'check_package')
    const value = await tool.execute({ name: 'a' }, { signal: new AbortController().signal })
    expect(validateJsonSchemaValue(tool.output.schema, value)).toEqual([])
    expect(value.findings[0].context.inputKinds).toEqual(['account'])
    expect(value.findings[0].context).not.toHaveProperty('chunkClient')
    expect(value.startupReviewCount).toBe(82)
    expect(value.startupReviewDetails).toHaveLength(8)
    expect(JSON.stringify(value)).not.toContain('PRIVATE_FIXTURE')
    expect(tool.output.render({}, value)[0].text).toContain('74 review details omitted')
  })

  it('lists the shared install rules and preserves their findings in DSH structured output', async () => {
    const { CONTENT_SCAN_RULES } = await vi.importActual<typeof import('@npm-safe/core-dsh')>('@npm-safe/core-dsh')
    const ruleIds = ['content-install-background-worker', 'content-install-user-service']
    const rules = CONTENT_SCAN_RULES.filter(rule => ruleIds.includes(rule.id))
    expect(rules).toHaveLength(2)
    engine.listRules.mockReturnValueOnce(rules.map(rule => ({ ...rule, enabled: true })))
    const listing = await capturedTools.find(tool => tool.name === 'rules_list').execute({})
    const findings = rules.map(rule => ({
      ruleId: rule.id, ruleName: rule.name, severity: rule.severity, category: rule.category,
      message: 'Fixture install hook', filePath: 'package/setup.cjs', lineNumber: 2,
    }))
    engine.checkPackage.mockResolvedValueOnce({
      packageName: 'fixture', exists: true, latestVersion: '1.0.0',
      security: { overallLevel: 'suspicious', overallScore: 70, staticScan: { findings } },
    })
    const tool = capturedTools.find(tool => tool.name === 'check_package')
    const result = await tool.execute({ name: 'fixture', deep: true }, {})
    expect(validateJsonSchemaValue(tool.output.schema, result)).toEqual([])
    expect(result.findings).toEqual(findings)
    for (const rule of rules) {
      expect(listing).toContain(`${rule.id} [enabled] high`)
      expect(tool.output.render({}, result)[0].text).toContain(rule.name)
    }
  })

  // (c) check_package render
  it('check_package output.render returns a text block containing level and score', () => {
    const tool = capturedTools.find((t) => t.name === 'check_package')
    const blocks = tool.output.render(
      {},
      { package: 'lodash', version: '4.17.21', level: 'safe', score: 90, findingCount: 1 },
    )
    expect(blocks).toHaveLength(1)
    expect(blocks[0].type).toBe('text')
    expect(blocks[0].text).toContain('safe')
    expect(blocks[0].text).toContain('90')
  })

  // (d) check_packages batch formatting
  it('check_packages returns a string with a summary line for ok and an ERROR line for failure', async () => {
    const tool = capturedTools.find((t) => t.name === 'check_packages')
    const signal = new AbortController().signal
    const result = await tool.execute(
      { names: ['a', 'b'], deep: true },
      { signal } as any,
    )
    expect(typeof result).toBe('string')
    // ok entry: "a: safe (90/100, 1 findings)"
    expect(result).toContain('a: safe')
    expect(result).toContain('90/100')
    // failing entry: "b: ERROR boom"
    expect(result).toContain('b: ERROR boom')
    expect(engine.checkPackages).toHaveBeenCalledWith(['a', 'b'], {
      concurrency: undefined,
      deep: true,
      signal,
    })
  })

  // (e) refresh_all background job
  it('refresh_all starts a background job via ctx.jobs.start and the run hook completes', async () => {
    const tool = capturedTools.find((t) => t.name === 'refresh_all')
    const agent = { id: 'agent-1' }
    const execResult = await tool.execute({}, { agent } as any)
    expect(execResult).toEqual({ kind: 'background', jobId: 'npm-safe-1' })
    expect(validateJsonSchemaValue(tool.output.schema, execResult)).toEqual([])

    // ctx.jobs.start was called with the expected spec shape
    expect(capturedJobSpecs).toHaveLength(1)
    const spec = capturedJobSpecs[0]
    expect(spec.kind).toBe('npm-safe')
    expect(spec.label).toBe('Refresh all watched packages')
    expect(spec.owner).toBe(agent.id)
    expect(typeof spec.run).toBe('function')

    // Invoke the captured run() and await its done promise
    const hooks = spec.run()
    expect(typeof hooks.cancel).toBe('function')
    const outcome = await hooks.done
    expect(outcome.status).toBe('completed')
    expect(engine.refreshPackage).toHaveBeenCalledWith('lodash', { signal: expect.any(AbortSignal) })
  })

  it('refresh_all propagates background job cancellation to the shared engine signal', async () => {
    engine.refreshPackage.mockImplementation((_name: string, { signal }: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => signal.addEventListener('abort', () => {
        reject(new DOMException('Cancelled', 'AbortError'))
      }, { once: true })),
    )
    const tool = capturedTools.find((t) => t.name === 'refresh_all')
    await tool.execute({}, { agent: { id: 'agent' } })
    const hooks = capturedJobSpecs[0].run()
    await vi.waitFor(() => expect(engine.refreshPackage).toHaveBeenCalledOnce())
    hooks.cancel('user cancelled')
    expect(await hooks.done).toEqual({ status: 'killed', detail: 'Cancelled' })
    expect(engine.refreshPackage.mock.calls[0][1].signal.aborted).toBe(true)
  })

  it('refreshes exactly the watchlist and surfaces partial refresh failure', async () => {
    engine.getWatchlist.mockResolvedValueOnce(['first', 'second', 'third'])
    engine.refreshPackage.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const tool = capturedTools.find((t) => t.name === 'refresh_all')
    await tool.execute({}, { callId: 'inner', rootCallId: 'outer', agent: { id: 'session' } })
    const spec = capturedJobSpecs[0]
    expect(spec.toolCall).toEqual({ callId: 'inner', rootCallId: 'outer' })
    const hooks = spec.run()
    expect(await hooks.done).toEqual({ status: 'failed', detail: '1 of 3 refreshes failed' })
    expect(engine.refreshPackage.mock.calls.map(([name]: string[]) => name)).toEqual(['first', 'second', 'third'])
  })

  it('drains in-flight jobs on unload before closing SQLite', async () => {
    let settle!: () => void
    engine.refreshPackage.mockImplementation(() => new Promise<boolean>(resolve => {
      settle = () => resolve(true)
    }))
    const tool = capturedTools.find((t) => t.name === 'refresh_all')
    await tool.execute({}, { agent: { id: 'session' } })
    const hooks = capturedJobSpecs[0].run()
    await vi.waitFor(() => expect(engine.refreshPackage).toHaveBeenCalledOnce())
    const draining = Promise.all(capturedCleanups.map(cleanup => cleanup()))
    expect(engine.refreshPackage.mock.calls[0][1].signal.aborted).toBe(true)
    expect(engine.close).not.toHaveBeenCalled()
    settle()
    expect((await hooks.done).status).toBe('killed')
    await draining
    expect(engine.close).toHaveBeenCalledOnce()
  })

  it('closes the shared engine when Cordis unloads the plugin', () => {
    for (const cleanup of capturedCleanups) cleanup()
    expect(engine.close).toHaveBeenCalledOnce()
  })

  // (f) settings_get renders null as unset
  it('settings_get renders a null setting value as (unset)', async () => {
    const tool = capturedTools.find((t) => t.name === 'settings_get')
    const result = await tool.execute({ key: 'k' })
    expect(result).toBe('k=(unset)')
  })

  // (g) ci_scan formats the CI report and forwards options
  it('ci_scan returns a formatCiReport string starting with dir: and forwards options to the engine', async () => {
    const tool = capturedTools.find((t) => t.name === 'ci_scan')
    const signal = new AbortController().signal
    const result = await tool.execute(
      { failLevel: 'dangerous', deep: true },
      { signal } as any,
    )
    expect(typeof result).toBe('string')
    expect(result.startsWith('dir:')).toBe(true)
    expect(engine.ciScan).toHaveBeenCalledWith({
      failLevel: 'dangerous',
      lockfile: false,
      prod: false,
      deep: true,
      signal,
    })
  })

  it('ci_scan scans the agent working directory and lists failed package evidence', async () => {
    engine.ciScan.mockResolvedValueOnce({
      dir: '/workspace',
      scannedAt: '2026-01-01T00:00:00.000Z',
      dependencyCount: 1,
      failLevel: 'dangerous',
      failed: true,
      summary: { safe: 0, suspicious: 0, dangerous: 1, unknown: 0, errors: 0, deepIncomplete: 0 },
      packages: [
        {
          name: 'bad-pkg',
          exists: true,
          version: '1.0.0',
          level: 'dangerous',
          score: 12,
          findingCount: 1,
          failed: true,
          findings: [
            {
              ruleId: 'install-script',
              ruleName: 'Install script',
              severity: 'high',
              category: 'install-script',
              message: 'runs curl at install time',
              filePath: 'package.json',
            },
          ],
        },
      ],
    })
    const tool = capturedTools.find((t) => t.name === 'ci_scan')
    const agent = { id: 'agent-1' }
    const signal = new AbortController().signal
    const result = await tool.execute({ failLevel: 'dangerous' }, { agent, signal } as any)

    expect(workingDirectory.ensure).toHaveBeenCalledWith(agent, signal)
    expect(engine.ciScan).toHaveBeenCalledWith(expect.objectContaining({ dir: '/workspace' }))
    expect(result).toContain('failed packages:')
    expect(result).toContain('bad-pkg@1.0.0')
    expect(result).toContain('Install script')
    expect(result).toContain('package.json')
    expect(result).not.toContain('report output limit reached')
  })

  it('ci_scan distinguishes non-blocking review gaps from the failure threshold', async () => {
    const base = { exists: true, version: '1.0.0', level: 'safe', score: 100, findingCount: 0, failed: false }
    engine.ciScan.mockResolvedValueOnce({
      dir: '/project', dependencyCount: 4, failLevel: 'dangerous', failed: false, summary: { safe: 3, suspicious: 1 },
      packages: [
        { ...base, name: 'all-clear', reviewRoute: 'local-complete' },
        { ...base, name: 'gap', reviewRoute: 'manual-review', startupReviewCount: 1, startupReviewReasons: ['missing-entry'] },
        { ...base, name: 'index', reviewRoute: 'unresolved', advisoryStatus: 'unavailable' },
        { ...base, name: 'signal', level: 'suspicious', findingCount: 1 },
      ],
    })
    const output = await capturedTools.find(t => t.name === 'ci_scan').execute({}, { signal: new AbortController().signal })
    expect(output).toContain('failed: false')
    expect(output).not.toContain('failed packages:')
    expect(output).toContain('non-blocking review: 3')
    expect(output).toContain('gap@1.0.0')
    expect(output).toContain('missing-entry')
    expect(output).toContain('advisories unavailable')
    expect(output).toContain('signal@1.0.0: suspicious')
    expect(output).not.toContain('all-clear@')
  })

  it('retains deferred runtime coverage below the CI threshold without changing the verdict', async () => {
    const base = {
      exists: true, version: '1.0.0', level: 'safe', score: 100, findingCount: 0, failed: false,
      reviewRoute: 'local-complete', deepScanStatus: 'complete', startupReviewCount: 0,
    }
    engine.ciScan.mockResolvedValueOnce({
      dir: '/project', dependencyCount: 2, failLevel: 'dangerous', failed: false, summary: { safe: 2 },
      packages: [
        { ...base, name: 'clean', deferredRuntimePaths: 0 },
        { ...base, name: 'partially-parsed', deferredRuntimePaths: 3 },
      ],
    })
    const output = await capturedTools.find(t => t.name === 'ci_scan').execute({}, { signal: new AbortController().signal })
    expect(output).toContain('failed: false')
    expect(output).toContain('non-blocking review: 1')
    expect(output).toContain('partially-parsed@1.0.0: safe')
    expect(output).toContain('deferred paths 3')
    expect(output).not.toContain('clean@')
  })

  // (h) package-controlled text must not bypass the output budget
  describe('output text bounds', () => {
    it('keeps late critical findings and the original order within each severity', async () => {
      const result = await engine.checkPackage('a')
      const sample = result.security.staticScan.findings[0]
      const findings = [...Array(24).fill('medium'), 'high', 'critical', 'high', 'critical']
        .map((severity, i) => ({ ...sample, ruleId: 'rule-' + i, severity }))
      const scan = { ...result.security.staticScan, findings: Object.freeze(findings) }
      engine.checkPackage.mockResolvedValueOnce({ ...result, security: { ...result.security, staticScan: scan } })
      const tool = capturedTools.find(t => t.name === 'check_package')
      const output = await tool.execute({ name: 'a' }, { signal: new AbortController().signal })
      expect(output.findings.map((f: { ruleId: string }) => f.ruleId)).toEqual(
        [25, 27, 24, 26, 0, 1, 2, 3, 4, 5].map(i => 'rule-' + i),
      )
      expect(output.findingsTruncated).toBe(true)
    })

    it('preserves the last verdict in a maximum batch while bounding all evidence', async () => {
      const names = Array.from({ length: 50 }, (_, i) => 'n'.repeat(210) + i)
      const result = await engine.checkPackage('a')
      const finding = result.security.staticScan.findings[0]
      const details = Array.from({ length: 15 }, () => ({ ...finding, message: 'X'.repeat(300) }))
      engine.checkPackages.mockResolvedValueOnce(names.map((name, i) => i === 49
        ? { name, ok: false, error: 'last error\n\u202eend' }
        : { name, ok: true, result: { ...result, security: { ...result.security, staticScan: { findings: details } } } }))
      const tool = capturedTools.find(t => t.name === 'check_packages')
      const output = await tool.execute({ names }, { signal: new AbortController().signal })
      expect(output.length).toBeLessThanOrEqual(20_000)
      expect(output).toContain(names[49] + ': ERROR last error')
      expect(output).not.toContain('\u202e')
      expect(output).toContain('evidence omitted')
      for (const name of names) expect(output).toContain(name + ': ')
    })

    it('shows an honest omission count for long watchlists', async () => {
      engine.getWatchlist.mockResolvedValueOnce(Array.from({ length: 400 }, (_, i) => 'a'.repeat(200) + i))
      const output = await capturedTools.find(t => t.name === 'watch_list').execute({})
      expect(output.length).toBeLessThanOrEqual(20_000)
      const lines = output.split('\n')
      expect(Number(lines.at(-1).match(/\d+/)[0]) + lines.length - 1).toBe(400)
    })
    const hugeText = 'https://example.invalid/' + 'x'.repeat(1_000_000)
    const hugeName = 'n'.repeat(1_000_000)
    const hugeVersion = `9.${'9'.repeat(1_000_000)}`

    it('ci_scan bounds a large report while preserving totals and complete package evidence', async () => {
      const findings = Array.from({ length: 3 }, (_, index) => ({
        ruleId: `rule-${index}`,
        ruleName: `Install rule ${index}`,
        severity: 'high',
        category: 'install-script',
        message: 'Install-script evidence. '.repeat(12),
        filePath: 'package.json',
      }))
      const packages = Array.from({ length: 1000 }, (_, index) => ({
        name: `package-${index}`,
        exists: true,
        version: '1.0.0',
        level: 'dangerous',
        score: 0,
        findingCount: findings.length,
        failed: true,
        findings,
      }))
      engine.ciScan.mockResolvedValueOnce({
        dir: '/workspace',
        scannedAt: '2026-01-01T00:00:00.000Z',
        dependencyCount: packages.length,
        failLevel: 'dangerous',
        failed: true,
        summary: { safe: 0, suspicious: 0, dangerous: 1000, unknown: 0, errors: 0, deepIncomplete: 0 },
        packages,
      })
      const tool = capturedTools.find((t) => t.name === 'ci_scan')
      const result = await tool.execute(
        { lockfile: true },
        { agent: { id: 'agent-1' }, signal: new AbortController().signal } as any,
      )
      expect(validateJsonSchemaValue(tool.output.schema, result)).toEqual([])
      expect(result.length).toBeLessThanOrEqual(20_000)
      expect(result).toContain('dependencies: 1000')
      expect(result).toContain('dangerous: 1000')
      expect(result).toContain('failed: true')
      const shown = (result.match(/^- package-\d+@1\.0\.0:/gm) ?? []).length
      const omitted = result.match(/\(\+(\d+) failed packages not shown; report output limit reached\)$/)
      expect(shown).toBeGreaterThan(0)
      expect(omitted).not.toBeNull()
      expect(shown + Number(omitted![1])).toBe(packages.length)
      expect((result.match(/\[high\/install-script\]/g) ?? []).length).toBe(shown * 3)
    })
    it('reserves an omission notice for later CI reviews when failures exhaust the report', async () => {
      const base = { exists: true, version: '1.0.0', score: 0, findingCount: 0 }
      const failures = Array.from({ length: 1000 }, (_, index) => ({
        ...base, name: 'pkg-' + index, level: 'dangerous', failed: true,
      }))
      engine.ciScan.mockResolvedValueOnce({
        dir: '/ws', dependencyCount: 1001, failLevel: 'dangerous', failed: true, summary: { dangerous: 1000, suspicious: 1 },
        packages: [...failures, { ...base, name: 'follow-up', level: 'suspicious', failed: false }],
      })
      const output = await capturedTools.find(t => t.name === 'ci_scan').execute({}, { signal: new AbortController().signal })
      expect(output.length).toBeLessThanOrEqual(20_000)
      expect(output).toContain('non-blocking review: 1')
      expect(output).toContain('failed packages not shown')
      expect(output).toMatch(/review packages:\n(?:- follow-up@|\(\+1 review packages not shown)/)
    })

    const hugeFinding = () => ({
      ruleId: 'registry-mismatch',
      ruleName: 'Registry mismatch',
      severity: 'high',
      category: 'registry-mismatch',
      message: `publishConfig.registry is set to a non-standard registry: ${hugeText}`,
      filePath: `dist/${'p'.repeat(60_000)}/package.json`,
      lineNumber: 1,
      codeSnippet: hugeText,
      recommendation: hugeText,
    })
    const hugeCheckResult = () => ({
      packageName: 'evil',
      exists: true,
      latestVersion: '1.0.0',
      security: {
        overallLevel: 'dangerous',
        overallScore: 0,
        staticScan: {
          packageName: 'evil',
          version: '1.0.0',
          overallLevel: 'dangerous',
          score: 0,
          findings: [hugeFinding()],
          contentScan: {
            status: 'complete',
            archiveBytes: 1,
            unpackedBytes: 1,
            filesScanned: 1,
            filesSkipped: 0,
            integrityVerified: true,
            truncated: false,
          },
          scannedAt: '2026-01-01T00:00:00.000Z',
        },
        llmScan: undefined,
      },
      registryInfo: { description: '', homepage: '', repository: '' },
      cachedAt: null,
    })

    it('omits sensitive excerpts from both wire formats and replaces unpaired surrogates', async () => {
      const result = hugeCheckResult()
      const finding = result.security.staticScan.findings[0]
      Object.assign(finding, {
        category: 'sensitive-exposure', ruleId: 'secret-exposure', ruleName: 'Exposed secret',
        message: 'Sensitive data\ud800 found \udc00 here 🔍', codeSnippet: 'PRIVATE_FIXTURE',
      })
      engine.checkPackage.mockResolvedValueOnce(result)
      const tool = capturedTools.find(t => t.name === 'check_package')
      const output = await tool.execute({ name: 'evil' }, { signal: new AbortController().signal })
      expect(output.findings[0].message).toBe('Sensitive data� found � here 🔍')
      expect(output.findings[0]).not.toHaveProperty('codeSnippet')
      expect(tool.output.render({}, output)[0].text).not.toContain('PRIVATE_FIXTURE')
      expect(validateJsonSchemaValue(tool.output.schema, output)).toEqual([])
    })

    it('check_package clamps message, recommendation, path and snippet in schema and render', async () => {
      engine.checkPackage.mockResolvedValueOnce(hugeCheckResult())
      const tool = capturedTools.find((t) => t.name === 'check_package')
      const result = await tool.execute(
        { name: 'evil' },
        { signal: new AbortController().signal } as any,
      )
      expect(validateJsonSchemaValue(tool.output.schema, result)).toEqual([])
      const [finding] = result.findings
      expect(finding.message.length).toBeLessThanOrEqual(303)
      expect(finding.message.endsWith('...')).toBe(true)
      expect(finding.recommendation.length).toBeLessThanOrEqual(303)
      expect(finding.filePath.length).toBeLessThanOrEqual(203)
      expect(finding.codeSnippet.length).toBeLessThanOrEqual(163)
      const text = tool.output.render({}, result)[0].text
      expect(text.length).toBeLessThan(1500)
      expect(text).not.toContain('x'.repeat(1000))
    })

    it('check_packages clamps finding text and error text', async () => {
      engine.checkPackages.mockResolvedValueOnce([
        { name: 'evil', ok: true, result: hugeCheckResult() },
        { name: 'dead', ok: false, error: hugeText },
      ])
      const tool = capturedTools.find((t) => t.name === 'check_packages')
      const result = await tool.execute(
        { names: ['evil', 'dead'] },
        { signal: new AbortController().signal } as any,
      )
      expect(result.length).toBeLessThan(1500)
      expect(result).not.toContain('x'.repeat(1000))
      expect(result).not.toContain('p'.repeat(1000))
    })

    it('ci_scan clamps finding text and package error text', async () => {
      engine.ciScan.mockResolvedValueOnce({
        dir: '/workspace',
        scannedAt: '2026-01-01T00:00:00.000Z',
        dependencyCount: 1,
        failLevel: 'dangerous',
        failed: true,
        summary: { safe: 0, suspicious: 0, dangerous: 1, unknown: 0, errors: 1, deepIncomplete: 0 },
        packages: [
          {
            name: 'evil',
            exists: true,
            version: '1.0.0',
            level: 'dangerous',
            score: 0,
            findingCount: 1,
            failed: true,
            findings: [hugeFinding()],
            error: hugeText,
          },
        ],
      })
      const tool = capturedTools.find((t) => t.name === 'ci_scan')
      const result = await tool.execute(
        { failLevel: 'dangerous' },
        { agent: { id: 'agent-1' }, signal: new AbortController().signal } as any,
      )
      expect(result.length).toBeLessThan(2000)
      expect(result).not.toContain('x'.repeat(1000))
      expect(result).not.toContain('p'.repeat(1000))
    })

    it('check_package clamps the echoed package name and version', async () => {
      engine.checkPackage.mockResolvedValueOnce({
        ...hugeCheckResult(),
        packageName: hugeName,
        latestVersion: hugeVersion,
      })
      const tool = capturedTools.find((t) => t.name === 'check_package')
      const result = await tool.execute(
        { name: 'evil' },
        { signal: new AbortController().signal } as any,
      )
      expect(validateJsonSchemaValue(tool.output.schema, result)).toEqual([])
      expect(result.package.length).toBeLessThanOrEqual(217)
      expect(result.version.length).toBeLessThanOrEqual(103)
      const text = tool.output.render({}, result)[0].text
      expect(text.length).toBeLessThan(1500)
      expect(text).not.toContain('n'.repeat(1000))
      expect(text).not.toContain('9'.repeat(1000))
    })

    it('check_packages clamps a package name echoed into the report', async () => {
      engine.checkPackages.mockResolvedValueOnce([
        { name: hugeName, ok: true, result: hugeCheckResult() },
      ])
      const tool = capturedTools.find((t) => t.name === 'check_packages')
      const result = await tool.execute(
        { names: ['evil'] },
        { signal: new AbortController().signal } as any,
      )
      expect(result.length).toBeLessThan(1500)
      expect(result).not.toContain('n'.repeat(1000))
    })

    it('ci_scan clamps the package name and version listed in the report', async () => {
      engine.ciScan.mockResolvedValueOnce({
        dir: '/workspace',
        scannedAt: '2026-01-01T00:00:00.000Z',
        dependencyCount: 1,
        failLevel: 'dangerous',
        failed: true,
        summary: { safe: 0, suspicious: 0, dangerous: 1, unknown: 0, errors: 0, deepIncomplete: 0 },
        packages: [
          {
            name: hugeName,
            exists: true,
            version: hugeVersion,
            level: 'dangerous',
            score: 0,
            findingCount: 0,
            failed: true,
          },
        ],
      })
      const tool = capturedTools.find((t) => t.name === 'ci_scan')
      const result = await tool.execute(
        { failLevel: 'dangerous' },
        { agent: { id: 'agent-1' }, signal: new AbortController().signal } as any,
      )
      expect(result.length).toBeLessThan(1500)
      expect(result).not.toContain('n'.repeat(1000))
      expect(result).not.toContain('9'.repeat(1000))
    })

    it('search_packages clamps name, version and description from registry metadata', async () => {
      engine.searchPackages.mockResolvedValueOnce([
        {
          package: { name: hugeName, version: hugeVersion, description: hugeText },
          score: { final: 1 },
        },
      ])
      const tool = capturedTools.find((t) => t.name === 'search_packages')
      const result = await tool.execute(
        { query: 'evil', limit: 1 },
        { signal: new AbortController().signal } as any,
      )
      expect(result.length).toBeLessThan(1500)
      expect(result).not.toContain('n'.repeat(1000))
      expect(result).not.toContain('x'.repeat(1000))
    })
  })

  describe('source review evidence', () => {
    const sourceFinding = {
      ruleId: 'source-review-critical',
      ruleName: 'Source review',
      severity: 'critical',
      category: 'known-malicious',
      message: 'Source review flagged credential exfiltration.',
    }
    const sourceReviewedResult = () => ({
      packageName: 'evil',
      exists: true,
      latestVersion: '1.0.0',
      security: {
        overallLevel: 'dangerous',
        overallScore: 0,
        staticScan: null,
        sourceReview: {
          enabled: true,
          status: 'complete',
          verdict: 'malicious',
          findings: [sourceFinding],
        },
      },
      registryInfo: { description: '', homepage: '', repository: '' },
      cachedAt: null,
    })

    it('check_package surfaces critical source review findings', async () => {
      engine.checkPackage.mockResolvedValueOnce(sourceReviewedResult())
      const tool = capturedTools.find((t) => t.name === 'check_package')
      const result = await tool.execute(
        { name: 'evil' },
        { signal: new AbortController().signal } as any,
      )
      expect(validateJsonSchemaValue(tool.output.schema, result)).toEqual([])
      expect(result.findingCount).toBe(1)
      expect(result.findings[0]).toMatchObject({
        ruleId: 'source-review-critical',
        severity: 'critical',
        category: 'known-malicious',
      })
      expect(tool.output.render({}, result)[0].text).toContain('Source review')
    })

    it('check_packages surfaces source review findings in batch output', async () => {
      engine.checkPackages.mockResolvedValueOnce([
        { name: 'evil', ok: true, result: sourceReviewedResult() },
      ])
      const tool = capturedTools.find((t) => t.name === 'check_packages')
      const result = await tool.execute(
        { names: ['evil'] },
        { signal: new AbortController().signal } as any,
      )
      expect(result).toContain('Source review')
      expect(result).toContain('1 findings')
    })
  })

  describe('security hardening', () => {
    it('never falls back to a process directory for remote or empty DSH workspaces', async () => {
      const tool = capturedTools.find(t => t.name === 'ci_scan')
      const exec = { agent: { id: 'a', session: {} }, signal: new AbortController().signal }
      await expect(tool.execute({}, { ...exec, host: { id: 'other' } })).rejects.toThrow('local DSH workspace')
      workingDirectory.ensure.mockResolvedValueOnce('  ')
      await expect(tool.execute({}, exec)).rejects.toThrow('working directory')
      expect(engine.ciScan).not.toHaveBeenCalled()
    })
    it('registers a tools/pre-execute approval gate for mutating tools', async () => {
      const gate = capturedListeners.find((l) => l.event === 'tools/pre-execute')
      expect(gate).toBeDefined()
      const next = vi.fn(async () => ({ kind: 'allow' as const }))
      const decision = await gate!.listener({ name: 'rule_disable', arguments: { ruleId: 'install-script' } }, next)
      expect(decision).toEqual({
        kind: 'ask',
        reason: expect.stringContaining('rule_disable'),
      })
      expect(decision.reason).toContain('install-script')
      expect(next).toHaveBeenCalledOnce()
    })

    it.each([{ kind: 'deny', reason: 'blocked' }, { kind: 'cancel' }, { kind: 'ask', reason: 'host' }])(
      'preserves a downstream $kind decision unchanged', async decision => {
        const gate = capturedListeners.find(l => l.event === 'tools/pre-execute')!
        expect(await gate.listener({ name: 'rule_disable' }, async () => decision)).toBe(decision)
      },
    )

    it('identifies the requested severity without echoing control characters', async () => {
      const gate = capturedListeners.find(l => l.event === 'tools/pre-execute')!
      const decision = await gate.listener({
        name: 'rule_set_severity', arguments: { ruleId: 'install\nscript\u202e', severity: 'critical' },
      }, async () => ({ kind: 'allow' }))
      expect(decision.kind).toBe('ask')
      expect(decision.reason).toContain('critical')
      expect(decision.reason).not.toMatch(/[\r\n\u202e]/)
    })

    it.each(['rule_enable', 'rule_disable', 'rule_set_severity'])('rejects unknown rules in %s', async name => {
      const tool = capturedTools.find(t => t.name === name)
      const args = { ruleId: 'unknown', ...(name === 'rule_set_severity' && { severity: 'critical' }) }
      await expect(tool.execute(args)).rejects.toThrow('Unknown rule')
      expect(engine.setRuleEnabled).not.toHaveBeenCalled()
      expect(engine.setRuleSeverity).not.toHaveBeenCalled()
    })

    it.each([
      ['api_key', 'test'], ['custom.accessToken', 'value'], ['proxy', 'https://test:abc@proxy.invalid/'],
      ['mirror', 'https://mirror.invalid/path?access_token=PRIVATE_FIXTURE'],
      ['mirror', 'https://mirror.invalid/path?lang=en&X-Amz-Signature=PRIVATE_FIXTURE'],
    ])('redacts credential-like setting %s', async (key, value) => {
      engine.getSetting.mockResolvedValueOnce(value)
      expect(await capturedTools.find(t => t.name === 'settings_get').execute({ key })).toBe(key + '=(redacted)')
    })

    it('keeps authenticated registry URLs out of errors, evidence and approval reasons', async () => {
      const signed = 'https://registry.invalid/archive.tgz?token=PRIVATE_FIXTURE'
      const long = 'https://user:PRIVATE_FIXTURE' + 'x'.repeat(2000) + '@registry.invalid/'
      const exec = { signal: new AbortController().signal }
      const ci = capturedTools.find(t => t.name === 'ci_scan')
      engine.ciScan.mockRejectedValueOnce(new Error('Cannot scan locked dependency a: non-npm registry archive ' + signed))
      await expect(ci.execute({ lockfile: true }, exec)).rejects.toThrow('non-npm registry archive (redacted)')
      const single = capturedTools.find(t => t.name === 'check_package')
      const result = await engine.checkPackage('a')
      const finding = { ...result.security.staticScan.findings[0], message: 'Registry mismatch: ' + long, codeSnippet: signed }
      engine.checkPackage.mockResolvedValueOnce({
        ...result, security: { ...result.security, staticScan: { findings: [finding] } },
      })
      const value = await single.execute({ name: 'a' }, exec)
      expect(value.findings[0].message).toContain('Registry mismatch: (redacted)')
      expect(JSON.stringify(value)).not.toContain('PRIVATE_FIXTURE')
      engine.checkPackages.mockResolvedValueOnce([{ name: 'a', ok: false, error: 'Registry error: ' + signed }])
      const batch = await capturedTools.find(t => t.name === 'check_packages').execute({ names: ['a'] }, exec)
      expect(batch).toContain('Registry error: (redacted)')
      const gate = capturedListeners.find(l => l.event === 'tools/pre-execute')!
      const decision = await gate.listener({ name: 'watch_remove', arguments: { name: long } }, async () => ({ kind: 'allow' }))
      expect(decision.kind).toBe('ask')
      expect(decision.reason).not.toContain('PRIVATE_FIXTURE')
    })

    it('keeps cancellation identity across registry errors and ordinary URLs readable', async () => {
      const cancelled = new DOMException('Cancelled', 'AbortError')
      engine.checkPackage.mockRejectedValueOnce(cancelled)
      const tool = capturedTools.find(t => t.name === 'check_package')
      await expect(tool.execute({ name: 'a' }, { signal: new AbortController().signal })).rejects.toBe(cancelled)
      const ordinary = 'https://registry.invalid/archive.tgz?version=1.0.0'
      engine.getSetting.mockResolvedValueOnce(ordinary)
      expect(await capturedTools.find(t => t.name === 'settings_get').execute({ key: 'mirror' })).toBe('mirror=' + ordinary)
    })

    it('approval gate passes read-only tools through to next()', async () => {
      const gate = capturedListeners.find((l) => l.event === 'tools/pre-execute')
      const next = vi.fn(async () => ({ kind: 'allow' as const }))
      const decision = await gate!.listener({ name: 'check_package' } as any, next)
      expect(decision).toEqual({ kind: 'allow' })
      expect(next).toHaveBeenCalledOnce()
    })

    it('check_packages rejects batches exceeding the size limit', async () => {
      const tool = capturedTools.find((t) => t.name === 'check_packages')
      const names = Array.from({ length: 51 }, (_, i) => `pkg-${i}`)
      await expect(
        tool.execute({ names }, { signal: new AbortController().signal } as any),
      ).rejects.toThrow('Too many packages')
      expect(engine.checkPackages).not.toHaveBeenCalled()
    })

    it('check_packages rejects an empty batch', async () => {
      const tool = capturedTools.find((t) => t.name === 'check_packages')
      await expect(
        tool.execute({ names: [] }, { signal: new AbortController().signal } as any),
      ).rejects.toThrow('at least one')
    })

    it('check_packages clamps concurrency to the allowed range', async () => {
      engine.checkPackages.mockResolvedValueOnce([
        { name: 'a', ok: true, result: { exists: true, security: { overallLevel: 'safe', overallScore: 90, staticScan: { findings: [] } } } },
      ])
      const tool = capturedTools.find((t) => t.name === 'check_packages')
      await tool.execute(
        { names: ['a'], concurrency: 999 },
        { signal: new AbortController().signal } as any,
      )
      expect(engine.checkPackages).toHaveBeenCalledWith(['a'], expect.objectContaining({ concurrency: 10 }))
    })

    it('search_packages clamps limit to the allowed range', async () => {
      const tool = capturedTools.find((t) => t.name === 'search_packages')
      await tool.execute(
        { query: 'test', limit: 999 },
        { signal: new AbortController().signal } as any,
      )
      expect(engine.searchPackages).toHaveBeenCalledWith('test', expect.objectContaining({ size: 50 }))
    })

    it('settings_set rejects keys with invalid characters', async () => {
      const tool = capturedTools.find((t) => t.name === 'settings_set')
      await expect(tool.execute({ key: '../etc/passwd', value: 'x' })).rejects.toThrow('Invalid setting key')
      expect(engine.setSetting).not.toHaveBeenCalled()
    })

    it('settings_set rejects values exceeding the length limit', async () => {
      const tool = capturedTools.find((t) => t.name === 'settings_set')
      await expect(
        tool.execute({ key: 'validKey', value: 'x'.repeat(1001) }),
      ).rejects.toThrow('too long')
      expect(engine.setSetting).not.toHaveBeenCalled()
    })

    it('settings_get rejects invalid keys', async () => {
      const tool = capturedTools.find((t) => t.name === 'settings_get')
      await expect(tool.execute({ key: 'bad key!' })).rejects.toThrow('Invalid setting key')
    })

    it('keeps selectors and order in batches while single-package and watch tools take bare names', async () => {
      const batch = capturedTools.find(t => t.name === 'check_packages')
      const exec = { signal: new AbortController().signal }
      const names = ['a@1.0.0', '@team/b@^2', 'a@previous', 'a@>=2 <3']
      await batch.execute({ names }, exec)
      expect(engine.checkPackages.mock.calls[0][0]).toEqual(names)
      for (const operation of ['watch_add', 'watch_remove', 'check_package']) {
        const tool = capturedTools.find(t => t.name === operation)
        await expect(tool.execute({ name: names[0] }, exec)).rejects.toThrow('npm package name')
      }
      for (const name of ['a@', 'a@@latest', 'bad_name@', 'a@1\n2', 'b@file:../x', 'a@npm:b', 'a@https://redacted.invalid/x', 'a@' + '1'.repeat(214)]) {
        await expect(batch.execute({ names: ['a', name] }, exec)).rejects.toThrow('npm package name')
      }
      const single = capturedTools.find(t => t.name === 'check_package')
      await expect(single.execute({ name: 'a', version: 'file:../x' }, exec)).rejects.toThrow('Invalid registry version')
      expect(engine.checkPackage).not.toHaveBeenCalled()
      expect(engine.checkPackages).toHaveBeenCalledTimes(1)
    })

    it.each(['..', 'x'.repeat(215), '@scope/', 'repo/project', 'file:../x', 'bad\nname', ''])(
      'refuses invalid registry identifiers before any network call (%s)', async name => {
        for (const operation of ['watch_add', 'watch_remove', 'check_package', 'check_packages']) {
          const tool = capturedTools.find(t => t.name === operation)
          const args = operation === 'check_packages' ? { names: ['a', name] } : { name }
          await expect(tool.execute(args, { signal: new AbortController().signal })).rejects.toThrow('npm package name')
        }
        expect(engine.checkPackage).not.toHaveBeenCalled()
        expect(engine.checkPackages).not.toHaveBeenCalled()
        expect(engine.addToWatchlist).not.toHaveBeenCalled()
        expect(engine.removeFromWatchlist).not.toHaveBeenCalled()
      },
    )

    it('does not add an unavailable package or persist after cancellation', async () => {
      const tool = capturedTools.find((t) => t.name === 'watch_add')
      const controller = new AbortController()
      const args = { name: 'absent' }
      engine.checkPackage.mockResolvedValueOnce({ exists: false })
      await expect(tool.execute(args, controller)).rejects.toThrow('Package not found')
      engine.checkPackage.mockImplementationOnce(async () => {
        controller.abort()
        return { exists: true }
      })
      await expect(tool.execute(args, controller)).rejects.toMatchObject({ name: 'AbortError' })
      expect(engine.addToWatchlist).not.toHaveBeenCalled()
    })
  })
})
