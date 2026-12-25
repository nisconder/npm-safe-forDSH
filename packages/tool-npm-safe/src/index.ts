import { mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { NpmSafeEngine, parseRegistrySpec, SourceReviewBudget } from '#npm-safe/facade'
import type { SecurityLevel, Severity } from '#npm-safe/facade'
import { clip, contextSchema, hasCredentialUrl, STARTUP_PHASES } from './finding-context.js'
import {
  checkOutput, formatBatch, formatCiReport, formatEvidence, formatFinding,
  formatList, formatRules, formatSearch, MAX_ERROR, MAX_LABEL, MAX_NAME,
} from './evidence.js'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { JobOutcome } from '@deepseek-ai/dsh-jobs'
// Loads the Context augmentation for ctx.workingDirectory.
import type {} from '@deepseek-ai/dsh-working-directory'

declare module '@deepseek-ai/dsh-jobs/view' {
  interface JobKindMap {
    'npm-safe': 'npm-safe'
  }
}

export const name = 'tool-npm-safe'
export const inject = ['tools', 'jobs', 'workingDirectory']

const MAX_BATCH_SIZE = 50
const MAX_CONCURRENCY = 10
const MAX_SEARCH_RESULTS = 50
const MAX_SETTING_KEY = 100
const MAX_SETTING_VALUE = 1_000
const SETTING_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9._-]*$/
const SECRET_SETTING = /(?:api[-_.]?key|auth(?:orization)?|credential|password|private[-_.]?key|secret|token)/i

// The host turns thrown errors directly into tool results. Sanitize those
// messages before dispatch returns, preserving cancellation and ordinary errors.
function rethrowScanError(error: unknown): never {
  if (error instanceof Error && error.name === 'AbortError') throw error
  const message = error instanceof Error ? error.message : String(error)
  const safe = clip(message, MAX_ERROR)
  if (safe === message) throw error
  throw new Error(safe)
}

function validateName(name: string): void {
  // A registry identifier here is never a URL, file path or combined name@version spec.
  if (name.length > MAX_NAME || !/^(?:@[a-z0-9._~-]+\/)?[a-z0-9._~-]+$/i.test(name) ||
    name.split('/').some(part => /^@?\.{1,2}$/.test(part))) {
    throw new Error('Expected an npm package name or @scope/name, with the version supplied separately')
  }
}

// Validate every selector before scheduling the batch. Keep the original
// inputs so callers can distinguish two releases of the same package.
function validateBatchTarget(spec: string): void {
  if (spec.length > MAX_NAME) throw new Error('Expected an npm package name and selector of at most ' + MAX_NAME + ' characters')
  try { parseRegistrySpec(spec) }
  catch { throw new Error('Expected an npm package name with an optional version, dist-tag or semver range') }
}

function approvalTarget(exec: ToolExecution): string {
  if (!exec.arguments || typeof exec.arguments !== 'object') return ''
  const args = exec.arguments as Record<string, unknown>
  const target = exec.name.startsWith('rule_') ? args.ruleId
    : exec.name === 'settings_set' ? args.key : args.name
  if (typeof target !== 'string') return ''
  const change = exec.name === 'rule_set_severity' && typeof args.severity === 'string'
    ? ' to ' + clip(args.severity, 10) : ''
  return ' for ' + JSON.stringify(clip(target, MAX_NAME)) + change
}

// Tools that persist changes to the shared scanner configuration. Scan output
// echoes package-controlled text, so a prompt-injected model must not be able
// to silently weaken detection: route these through the host approval seam.
// Deployments without an ApprovalService degrade `ask` to denial.
const MUTATING_TOOLS = new Set([
  'rule_enable',
  'rule_disable',
  'rule_set_severity',
  'settings_set',
  'watch_add',
  'watch_remove',
])

const FOREGROUND_SCANS = new Set(['check_package', 'check_packages', 'search_packages', 'ci_scan', 'watch_add'])

const LOCAL_FIRST = {
  type: 'boolean',
  description: 'Inspect the tarball and local advisory index without model calls. Implies deep. Registry access is still required.',
} as const

function scanMode(args: { deep?: boolean; localFirst?: boolean }) {
  // One zero-call budget covers every worker and supplement, even with saved source review enabled.
  return args.localFirst
    ? { deep: true, localFirst: true, reviewBudget: new SourceReviewBudget({ maxCalls: 0 }) }
    : { deep: args.deep ?? false }
}

export interface Config {
  /** Trusted, host-selected directory for this profile's database, settings and rule plugins. */
  readonly stateDir?: string
}

function openEngine({ stateDir }: Config) {
  if (stateDir === undefined) return new NpmSafeEngine()
  // A profile is long-lived. Never resolve its writable state against a changing
  // agent workspace or accept a state path from a tool argument.
  if (typeof stateDir !== 'string' || !isAbsolute(stateDir) || stateDir.includes('\0') ||
    (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(stateDir))) {
    throw new Error('npm-safe stateDir must be an absolute local path')
  }
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  return new NpmSafeEngine({
    dbPath: join(stateDir, 'npm-safe.db'),
    rulesConfigPath: join(stateDir, 'rules.json'),
    llmConfigPath: join(stateDir, 'llm.json'),
    rulesDir: join(stateDir, 'rules'),
    // Keep using the shared, read-only malware index (or NPM_SAFE_MALWARE_INDEX).
  })
}

export function apply(ctx: Context, config: Config = {}) {
  const engine = openEngine(config)
  function requireRule(ruleId: string) {
    if (!engine.listRules().some(rule => rule.id === ruleId)) {
      throw new Error('Unknown rule: ' + clip(ruleId, MAX_LABEL))
    }
  }
  // The host can unload a plugin while dispatch and jobs continue. Keep the
  // engine open until both kinds of work have observed cancellation.
  const lifetime = new AbortController()
  const foreground = new Set<Promise<void>>()
  const refreshes = new Map<AbortController, Promise<JobOutcome>>()
  ctx.effect(() => () => {
    lifetime.abort()
    for (const controller of refreshes.keys()) controller.abort()
    if (!foreground.size && !refreshes.size) return engine.close()
    return Promise.allSettled([...foreground, ...refreshes.values()]).then(() => engine.close())
  })

  ctx.on('tools/execute', async (exec, next) => {
    if (!FOREGROUND_SCANS.has(exec.name)) return next()
    const caller = exec.signal
    const done = Promise.withResolvers<void>()
    foreground.add(done.promise)
    try {
      exec.signal = AbortSignal.any([caller, lifetime.signal])
      exec.signal.throwIfAborted()
      return await next()
    } finally {
      exec.signal = caller
      foreground.delete(done.promise)
      done.resolve()
    }
  })

  // Approval gate: mutating tools require explicit user confirmation before
  // dispatch. The host ApprovalService resolves `ask`; without one the call is
  // denied, so a prompt-injected model cannot silently disable rules or rewrite
  // persisted settings.
  ctx.on('tools/pre-execute', async (exec: ToolExecution, next) => {
    const decision = await next()
    // Retain the host's own denial, cancellation or existing approval request.
    if (decision.kind !== 'allow' || !MUTATING_TOOLS.has(exec.name)) return decision
    return {
      kind: 'ask' as const,
      reason: `npm-safe: ${exec.name} persists a change${approvalTarget(exec)}`,
    }
  }, { prepend: true })

  // 1. check_package：前台工具，转发 exec.signal。
  ctx.tools.register(defineTool({
    name: 'check_package',
    description: 'Check an npm package for supply-chain security risks.',
    parameters: {
      name: { type: 'string', required: true, description: 'npm package name' },
      version: { type: 'string', description: 'Exact version, dist-tag or semver range (defaults to latest)' },
      forceRefresh: { type: 'boolean', description: 'Ignore cache and re-fetch' },
      deep: { type: 'boolean', description: 'Download and inspect the published tarball' },
      localFirst: LOCAL_FIRST,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          package: { type: 'string', required: true },
          exists: { type: 'boolean', required: true },
          version: { type: 'string', required: true },
          level: {
            type: 'string',
            required: true,
            enum: ['safe', 'suspicious', 'dangerous', 'unknown'],
          },
          score: { type: 'integer', required: true },
          findingCount: { type: 'integer', required: true },
          deepScanStatus: {
            type: 'string',
            enum: ['complete', 'partial', 'failed'],
          },
          deepScanReason: { type: 'string' },
          filesScanned: { type: 'integer' },
          reviewRoute: { type: 'string' },
          advisoryStatus: { type: 'string', enum: ['matched', 'no-match', 'unavailable', 'not-applicable'] },
          advisoryCount: { type: 'integer' },
          advisoryIds: { type: 'array', items: { type: 'string' } },
          advisoryScope: { type: 'string', enum: ['exact-version', 'all-versions'] },
          startupReviewCount: { type: 'integer' },
          startupReviewReasons: { type: 'array', items: { type: 'string' } },
          startupReviewDetails: {
            type: 'array',
            description: 'Up to eight static review gaps. Truncated fields may omit the original inputs.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                phase: { type: 'string', enum: STARTUP_PHASES, required: true },
                reason: { type: 'string', required: true },
                truncatedFields: { type: 'integer', enum: [1, 2] },
                destinationCondition: { type: 'string', enum: ['environment-unset'] },
              },
            },
          },
          deferredRuntimePaths: { type: 'integer' },
          sourceReviewStatus: { type: 'string', enum: ['complete', 'skipped', 'failed'] },
          sourceVerdict: { type: 'string', enum: ['malicious', 'benign', 'unknown'] },
          sourceReviewCalls: { type: 'integer' },
          integrityVerified: { type: 'boolean' },
          findings: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                ruleId: { type: 'string', required: true },
                ruleName: { type: 'string', required: true },
                severity: {
                  type: 'string',
                  required: true,
                  enum: ['low', 'medium', 'high', 'critical'],
                },
                category: {
                  type: 'string',
                  required: true,
                  enum: [
                    'install-script',
                    'code-obfuscation',
                    'binary-download',
                    'sensitive-exposure',
                    'typosquatting',
                    'suspicious-dependency',
                    'homograph-attack',
                    'registry-mismatch',
                    'known-malicious',
                    'informational',
                  ],
                },
                message: { type: 'string', required: true },
                context: contextSchema,
                filePath: { type: 'string' },
                lineNumber: { type: 'integer' },
                codeSnippet: {
                  type: 'string',
                  description: 'Truncated excerpt, omitted for sensitive-exposure and startup-flow findings',
                },
                recommendation: { type: 'string' },
              },
            },
          },
          findingsTruncated: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => {
        const findings = value.findings ?? []
        const lines = [
          `${value.package}${value.version ? '@' + value.version : ''}: ${value.level} ` +
            `(${value.score}/100, ${value.findingCount} findings)` +
            (value.deepScanStatus
              ? `; deep scan ${value.deepScanStatus}, ${value.filesScanned ?? 0} files, integrity ${value.integrityVerified ? 'verified' : 'unverified'}`
              : '') + formatEvidence(value),
        ]
        for (const finding of findings) {
          lines.push(formatFinding(finding))
          if (finding.codeSnippet) {
            lines.push(`    ${finding.codeSnippet.replace(/\s+/g, ' ')}`)
          }
        }
        if (value.findingsTruncated) {
          lines.push(`(+${value.findingCount - findings.length} more findings not shown)`)
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      validateName(args.name)
      if (args.version !== undefined) parseRegistrySpec(args.name + '@' + args.version)
      const result = await engine.checkPackage(args.name, {
        version: args.version,
        forceRefresh: args.forceRefresh ?? false,
        ...scanMode(args),
        signal: exec.signal,
      }).catch(rethrowScanError)
      return checkOutput(result)
    },
  }))

  // 2. check_packages：批量检查，引擎内部 TokenBucket 负责限流。
  ctx.tools.register(defineTool({
    name: 'check_packages',
    description: 'Check multiple npm packages for supply-chain security risks.',
    parameters: {
      names: {
        type: 'array',
        required: true,
        items: { type: 'string' },
        description: `npm names or name@selector (version, range or tag), up to ${MAX_BATCH_SIZE} entries of ${MAX_NAME} characters`,
      },
      concurrency: {
        type: 'integer',
        description: `Max concurrent registry requests (1–${MAX_CONCURRENCY})`,
      },
      deep: { type: 'boolean', description: 'Download and inspect every published tarball' },
      localFirst: LOCAL_FIRST,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      if (args.names.length === 0) {
        throw new Error('names must contain at least one package')
      }
      if (args.names.length > MAX_BATCH_SIZE) {
        throw new Error(`Too many packages: ${args.names.length} (max ${MAX_BATCH_SIZE})`)
      }
      args.names.forEach(validateBatchTarget)
      const concurrency = args.concurrency === undefined
        ? undefined
        : Math.max(1, Math.min(MAX_CONCURRENCY, Math.floor(args.concurrency)))
      const results = await engine.checkPackages(args.names, {
        concurrency,
        ...scanMode(args),
        signal: exec.signal,
      }).catch(rethrowScanError)
      return formatBatch(results)
    },
  }))

  // 3. search_packages：关键词搜索 npm 注册表。
  ctx.tools.register(defineTool({
    name: 'search_packages',
    description: 'Search the npm registry for packages by keyword.',
    parameters: {
      query: { type: 'string', required: true, description: 'Search keyword' },
      limit: { type: 'integer', description: `Max result count (1–${MAX_SEARCH_RESULTS})` },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const size = args.limit === undefined
        ? undefined
        : Math.max(1, Math.min(MAX_SEARCH_RESULTS, Math.floor(args.limit)))
      const rows = await engine.searchPackages(args.query, {
        size,
        signal: exec.signal,
      }).catch(rethrowScanError)
      return formatSearch(rows)
    },
  }))

  // 4. 监视列表：watch_add / watch_remove / watch_list。
  ctx.tools.register(defineTool({
    name: 'watch_add',
    description: 'Check that a package exists and add it to the watchlist.',
    parameters: {
      name: { type: 'string', required: true, description: 'npm package name' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      // The watchlist references a cached package. Match the CLI's first-use
      // behavior, including a clear failure for a missing package.
      validateName(args.name)
      const checked = await engine.checkPackage(args.name, { signal: exec.signal }).catch(rethrowScanError)
      exec.signal.throwIfAborted()
      if (!checked.exists) throw new Error(`Package not found: ${clip(args.name, MAX_NAME)}`)
      await engine.addToWatchlist(args.name)
      return `Watched ${clip(args.name, MAX_NAME)}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'watch_remove',
    description: 'Remove a package from the watchlist.',
    parameters: {
      name: { type: 'string', required: true, description: 'npm package name' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      validateName(args.name)
      await engine.removeFromWatchlist(args.name)
      return `Unwatched ${clip(args.name, MAX_NAME)}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'watch_list',
    description: 'List all watched packages.',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute() {
      const list = await engine.getWatchlist()
      return list.length > 0 ? formatList(list.map(n => clip(n, MAX_NAME))) : '(empty)'
    },
  }))

  // 5. 规则管理：rules_list / rule_enable / rule_disable / rule_set_severity。
  ctx.tools.register(defineTool({
    name: 'rules_list',
    description: 'List all scan rules with effective status.',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute() {
      return formatRules(engine.listRules())
    },
  }))

  ctx.tools.register(defineTool({
    name: 'rule_enable',
    description: 'Enable a scan rule (persisted).',
    parameters: {
      ruleId: { type: 'string', required: true, description: 'Rule identifier' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      requireRule(args.ruleId)
      engine.setRuleEnabled(args.ruleId, true)
      return `Enabled rule ${clip(args.ruleId, MAX_LABEL)}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'rule_disable',
    description: 'Disable a scan rule (persisted).',
    parameters: {
      ruleId: { type: 'string', required: true, description: 'Rule identifier' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      requireRule(args.ruleId)
      engine.setRuleEnabled(args.ruleId, false)
      return `Disabled rule ${clip(args.ruleId, MAX_LABEL)}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'rule_set_severity',
    description: 'Override a scan rule severity (persisted).',
    parameters: {
      ruleId: { type: 'string', required: true, description: 'Rule identifier' },
      severity: {
        type: 'string',
        required: true,
        enum: ['low', 'medium', 'high', 'critical'],
        description: 'New severity level',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      requireRule(args.ruleId)
      engine.setRuleSeverity(args.ruleId, args.severity as Severity)
      return `Rule ${clip(args.ruleId, MAX_LABEL)} severity set to ${args.severity}`
    },
  }))

  // 6. 设置：settings_get / settings_set。
  ctx.tools.register(defineTool({
    name: 'settings_get',
    description: 'Read an engine setting. Credential fields and authenticated URLs are redacted.',
    parameters: {
      key: { type: 'string', required: true, description: 'Setting key' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      if (!SETTING_KEY_PATTERN.test(args.key) || args.key.length > MAX_SETTING_KEY) {
        throw new Error(`Invalid setting key: ${clip(args.key, MAX_LABEL)}`)
      }
      const value = await engine.getSetting(args.key)
      if (value !== null && (SECRET_SETTING.test(args.key) || hasCredentialUrl(value))) {
        return args.key + '=(redacted)'
      }
      return `${args.key}=${value === null ? '(unset)' : clip(value, MAX_SETTING_VALUE)}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'settings_set',
    description: 'Write an engine setting (persisted).',
    parameters: {
      key: { type: 'string', required: true, description: 'Setting key' },
      value: { type: 'string', required: true, description: 'Setting value' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      if (!SETTING_KEY_PATTERN.test(args.key) || args.key.length > MAX_SETTING_KEY) {
        throw new Error(`Invalid setting key: ${clip(args.key, MAX_LABEL)}`)
      }
      if (args.value.length > MAX_SETTING_VALUE) {
        throw new Error(`Setting value too long (max ${MAX_SETTING_VALUE} characters)`)
      }
      await engine.setSetting(args.key, args.value)
      return `Setting ${args.key} written`
    },
  }))

  // 7. ci_scan：依赖门禁扫描（前台，转发 exec.signal）。
  ctx.tools.register(defineTool({
    name: 'ci_scan',
    description: 'Scan this local project. Read failed, failed packages and non-blocking review in the returned report.',
    parameters: {
      failLevel: {
        type: 'string',
        enum: ['safe', 'suspicious', 'dangerous', 'unknown'],
        description: 'Failure threshold for the report (defaults to dangerous). Unknown checks always fail.',
      },
      lockfile: { type: 'boolean', description: 'Scan every lockfile dependency' },
      prod: { type: 'boolean', description: 'Skip devDependencies' },
      deep: { type: 'boolean', description: 'Download and inspect every published tarball' },
      localFirst: LOCAL_FIRST,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      if (exec.host || (exec.agent && ctx.workingDirectory.host?.(exec.agent.session))) {
        throw new Error('ci_scan requires a local DSH workspace')
      }
      const dir = exec.agent ? await ctx.workingDirectory.ensure(exec.agent, exec.signal) : undefined
      exec.signal.throwIfAborted()
      if (exec.agent && !dir?.trim()) throw new Error('DSH did not supply a working directory')
      const report = await engine.ciScan({
        ...(dir ? { dir } : {}),
        failLevel: (args.failLevel ?? 'dangerous') as SecurityLevel,
        lockfile: args.lockfile ?? false,
        prod: args.prod ?? false,
        ...scanMode(args),
        signal: exec.signal,
      }).catch(rethrowScanError)
      return formatCiReport(report)
    },
  }))

  // 8. refresh_all：长耗时操作，按迁移文档 4.5 节走后台任务路径。
  //    一旦 ctx.jobs.start 发布 job id，取消改用任务自有信号（不再使用 exec.signal）。
  ctx.tools.register(defineTool({
    name: 'refresh_all',
    description: 'Refresh all watched packages in a background job.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: {
            type: 'string',
            required: true,
            const: 'background',
            description: 'Background job marker',
          },
          jobId: {
            type: 'string',
            required: true,
            description: 'Background job id',
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Background refresh job started: ${value.jobId}`,
      }],
    },
    async execute(_args, exec) {
      exec.signal?.throwIfAborted()
      const jobId = ctx.jobs.start({
        kind: 'npm-safe',
        label: 'Refresh all watched packages',
        ...(exec.agent ? { owner: exec.agent.id } : {}),
        toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
        run: () => {
          const controller = new AbortController()
          const { signal } = controller
          const done = (async (): Promise<JobOutcome> => {
            try {
              if (lifetime.signal.aborted) return { status: 'killed', detail: 'Plugin unloaded' }
              // The shared refreshAll polls stale cache entries, which can
              // include unwatched packages and omit recently watched ones.
              const names = await engine.getWatchlist()
              signal.throwIfAborted()
              let failed = 0
              for (const name of names) {
                if (!await engine.refreshPackage(name, { signal })) failed++
                signal.throwIfAborted()
              }
              if (failed) return { status: 'failed', detail: `${failed} of ${names.length} refreshes failed` }
              return {
                status: 'completed',
                detail: `Refreshed ${names.length} watched packages`,
                result: `Refreshed ${names.length} watched packages`,
              }
            } catch (error) {
              if (controller.signal.aborted) {
                return { status: 'killed', detail: 'Cancelled' }
              }
              return {
                status: 'failed',
                detail: clip(error instanceof Error ? error.message : String(error), MAX_ERROR),
              }
            }
          })().finally(() => refreshes.delete(controller))
          refreshes.set(controller, done)
          return {
            cancel: (reason?: string) => controller.abort(reason),
            done,
          }
        },
      })
      return { kind: 'background' as const, jobId }
    },
  }))
}
