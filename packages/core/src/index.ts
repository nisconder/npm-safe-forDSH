/**
 * Compatibility facade for existing DSH consumers. Detection, caching, version
 * resolution, lockfile traversal and failure policy belong to @npm-safe/core.
 */
import {
  NpmSafeEngine as SharedNpmSafeEngine,
  SecurityLevel,
  SECURITY_LEVEL_RANK,
  readProjectDependencies,
  shouldFailCi,
} from '#npm-safe/scanner'
// Keep inferred declaration types on the same package import as the runtime.
import type {
  CheckResult, LocalReviewRoute, ProjectDependency, ScanFinding, SourceReviewBudget, StartupAnalysis, StartupPhase,
} from '#npm-safe/scanner'
type SearchResult = Awaited<ReturnType<SharedNpmSafeEngine['searchPackages']>>[number]

export * from '#npm-safe/scanner'
export type { PackageCheckOptions as CheckPackageOptions } from '#npm-safe/scanner'
export type { ProjectDependency as Dependency } from '#npm-safe/scanner'
export { SECURITY_LEVEL_RANK as LEVEL_RANK } from '#npm-safe/scanner'

export function readDependencies(dir: string, includeDev: boolean): ProjectDependency[] {
  return readProjectDependencies(dir, { prod: !includeDev })
}

export function readLockfileDependencies(dir: string, includeDev: boolean): ProjectDependency[] {
  return readProjectDependencies(dir, { lockfile: true, prod: !includeDev })
}

export interface CiScanOptions {
  readonly dir?: string
  readonly failLevel?: SecurityLevel
  readonly lockfile?: boolean
  readonly prod?: boolean
  readonly deep?: boolean
  readonly localFirst?: boolean
  readonly reviewBudget?: SourceReviewBudget
  readonly signal?: AbortSignal
}

// Source review can be enabled by a saved engine setting, so its evidence must
// participate in CI policy even when the facade did not opt in explicitly.
function collectFindings(result: CheckResult): ScanFinding[] {
  const { staticScan, llmScan, sourceReview } = result.security
  return [
    ...(staticScan?.findings ?? []),
    ...(llmScan?.enabled ? llmScan.findings ?? [] : []),
    ...(sourceReview?.findings ?? []),
  ]
}

type Assessment = CheckResult['security']

// R33 adds optional review evidence. Keep the facade usable with 2.1 reports
// and never copy a flow, raw source, destination or environment key here.
const REVIEW_REASONS = new Set([
  'unresolved-destination', 'single-identifier', 'truncated-payload', 'analysis-limit', 'unparsed-entry', 'missing-entry',
])
const PHASES = new Set<StartupPhase>(['preinstall', 'install', 'postinstall', 'module', 'bin'])
const MAX_REVIEW_DETAILS = 8

export interface StartupReviewDetail {
  readonly phase: StartupPhase
  readonly reason: string
  readonly truncatedFields?: 1 | 2
  readonly destinationCondition?: 'environment-unset'
}

function summarizeStartup(startup: StartupAnalysis) {
  const reasons = new Set<string>()
  const details: StartupReviewDetail[] = []
  for (const review of startup.reviews) {
    const { phase, reason, truncated, fallback }: {
      phase: StartupPhase, reason: string, truncated?: { secondCut?: unknown }, fallback?: unknown
    } = review
    if (!REVIEW_REASONS.has(reason)) continue
    reasons.add(reason)
    if (details.length === MAX_REVIEW_DETAILS || !PHASES.has(phase)) continue
    details.push({
      phase, reason,
      ...(reason === 'truncated-payload' && truncated && { truncatedFields: truncated.secondCut ? 2 : 1 }),
      ...(reason === 'unresolved-destination' && !!fallback && { destinationCondition: 'environment-unset' }),
    })
  }
  return {
    startupReviewCount: startup.reviews.length,
    startupReviewReasons: [...reasons],
    ...(details.length && { startupReviewDetails: details }),
    deferredRuntimePaths: startup.deferredRuntimePaths,
  }
}

export interface PackageResult {
  readonly name: string
  readonly exists: boolean
  readonly version: string
  readonly level: SecurityLevel
  readonly score: number
  readonly findingCount: number
  readonly deepScanStatus?: 'complete' | 'partial' | 'failed'
  readonly deepScanReason?: string
  readonly filesScanned?: number
  readonly integrityVerified?: boolean
  readonly reviewRoute?: LocalReviewRoute
  readonly advisoryStatus?: NonNullable<Assessment['malwareAdvisories']>['status']
  readonly advisoryIds?: readonly string[]
  readonly advisoryScope?: 'all-versions' | 'exact-version'
  readonly startupReviewCount?: number
  readonly startupReviewReasons?: readonly string[]
  readonly startupReviewDetails?: readonly StartupReviewDetail[]
  readonly deferredRuntimePaths?: number
  readonly sourceReviewStatus?: NonNullable<Assessment['sourceReview']>['status']
  readonly sourceVerdict?: NonNullable<Assessment['sourceReview']>['verdict']
  readonly sourceReviewCalls?: number
  readonly error?: string
  readonly failed?: boolean
  readonly findings?: readonly ScanFinding[]
}

/** Keep release identity and evidence consistent across individual, batch and CI results. */
export function summarizeCheck(result: CheckResult) {
  const { staticScan, malwareAdvisories, reviewRoute, sourceReview } = result.security
  const content = staticScan?.contentScan
  const startup = content?.startupAnalysis
  const findings = collectFindings(result)
  return {
    name: result.packageName,
    exists: result.exists,
    version: result.unavailableRelease?.version ?? result.latestVersion,
    level: result.security.overallLevel,
    score: result.security.overallScore,
    findingCount: findings.length,
    findings,
    ...(content && {
      deepScanStatus: content.status,
      filesScanned: content.filesScanned,
      integrityVerified: content.integrityVerified,
      ...(content.reason && { deepScanReason: content.reason }),
    }),
    ...(reviewRoute && { reviewRoute }),
    ...(malwareAdvisories && {
      advisoryStatus: malwareAdvisories.status,
      advisoryIds: malwareAdvisories.advisories,
      ...(malwareAdvisories.datadog && { advisoryScope: malwareAdvisories.datadog.scope }),
    }),
    ...(startup && summarizeStartup(startup)),
    ...(sourceReview && {
      sourceReviewStatus: sourceReview.status,
      sourceVerdict: sourceReview.verdict,
      ...(sourceReview.calls !== undefined && { sourceReviewCalls: sourceReview.calls }),
    }),
  } satisfies PackageResult
}

export interface CiReport {
  readonly dir: string
  readonly scannedAt: string
  readonly dependencyCount: number
  readonly failLevel: SecurityLevel
  readonly failed: boolean
  readonly summary: Readonly<Record<string, number>>
  readonly packages: readonly PackageResult[]
}

export class NpmSafeEngine extends SharedNpmSafeEngine {
  /** Retain the DSH options form while accepting the shared positional API. */
  override searchPackages(
    query: string,
    options?: number | { readonly size?: number; readonly signal?: AbortSignal },
    signal?: AbortSignal,
  ): Promise<SearchResult[]> {
    return super.searchPackages(
      query,
      typeof options === 'number' ? options : options?.size,
      typeof options === 'number' ? signal : options?.signal ?? signal,
    )
  }

  /** Format shared dependency parsing and risk policy for the DSH CI tool. */
  async ciScan(options: CiScanOptions = {}): Promise<CiReport> {
    throwIfAborted(options.signal)
    const dir = options.dir ?? process.cwd()
    const failLevel = options.failLevel ?? SecurityLevel.Dangerous
    const deep = options.deep === true || options.localFirst === true
    if (options.reviewBudget && !options.localFirst) throw new Error('reviewBudget requires localFirst')
    if (!Object.hasOwn(SECURITY_LEVEL_RANK, failLevel)) {
      throw new Error(`Unknown CI failure level: ${failLevel}`)
    }
    const deps = readProjectDependencies(dir, {
      lockfile: options.lockfile,
      prod: options.prod,
    })
    const packages: PackageResult[] = []
    const summary: Record<string, number> = {
      safe: 0, suspicious: 0, dangerous: 0, unknown: 0, errors: 0, deepIncomplete: 0,
    }
    let failed = false
    for (const dep of deps) {
      throwIfAborted(options.signal)
      try {
        const result = await this.checkPackage(dep.name, {
          version: dep.version,
          deep,
          localFirst: options.localFirst,
          reviewBudget: options.reviewBudget,
          signal: options.signal,
        })
        throwIfAborted(options.signal)
        const row = summarizeCheck(result)
        // Manifest versions can be ranges or dist-tags; only lockfiles require
        // an exact match with the resolved version returned by the shared core.
        if ((result.unavailableRelease || (options.lockfile && dep.version && row.exists)) && row.version !== dep.version) {
          throw new Error(`Requested ${dep.name}@${dep.version} but checked ${row.version}`)
        }
        // A metadata pass may reuse a previous deep result. Its incomplete
        // coverage remains relevant even if this invocation did not request it.
        const coverage = result.security.staticScan?.contentScan
        const missingCoverage = deep && !coverage
        let historyError = false
        if (row.exists) {
          try {
            await this.recordCheckHistory(result)
          } catch {
            throwIfAborted(options.signal)
            historyError = true
            summary.errors++
          }
        }
        const packageFailed = !row.exists || row.advisoryStatus === 'matched'
          || shouldFailCi(row.level, failLevel, row.findings, coverage)
          || missingCoverage || historyError
        if (missingCoverage || (coverage && coverage.status !== 'complete')) summary.deepIncomplete++
        failed ||= packageFailed
        packages.push({
          ...row,
          name: dep.name,
          version: row.version || dep.version || '',
          failed: packageFailed,
          ...(historyError && { error: 'Could not record scan history' }),
        })
        summary[row.level]++
      } catch (error) {
        throwIfAborted(options.signal)
        packages.push({
          name: dep.name,
          exists: false,
          version: dep.version ?? '',
          level: SecurityLevel.Unknown,
          score: 0,
          findingCount: 0,
          error: error instanceof Error ? error.message : String(error),
          failed: true,
        })
        summary.errors++
        failed = true
      }
    }
    throwIfAborted(options.signal)
    return {
      dir, scannedAt: new Date().toISOString(), dependencyCount: deps.length,
      failLevel, failed, summary, packages,
    }
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError')
  }
}
