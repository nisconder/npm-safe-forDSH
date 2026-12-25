import { clip, findingContext, formatContext, type FindingContext } from './finding-context.js'
import { summarizeCheck } from '#npm-safe/facade'
import type { BatchPackageResult, CheckResult, CiReport, PackageResult, RuleDescriptor, ScanFinding } from '#npm-safe/facade'

const MAX_FINDINGS = 10
const MAX_BATCH_FINDINGS = 3
const MAX_SNIPPET = 160
const MAX_MESSAGE = 300
const MAX_RECOMMENDATION = 300
const MAX_PATH = 200
export const MAX_LABEL = 100
export const MAX_ERROR = 300
export const MAX_NAME = 214
const MAX_VERSION = 100
const MAX_REPORT = 20_000

interface FindingLike {
  readonly context?: FindingContext
  readonly ruleId: string
  readonly ruleName: string
  readonly severity: string
  readonly category: string
  readonly message: string
  readonly filePath?: string
  readonly lineNumber?: number
  readonly codeSnippet?: string
  readonly recommendation?: string
}

type OutputSeverity = 'low' | 'medium' | 'high' | 'critical'
type OutputCategory =
  | 'install-script'
  | 'code-obfuscation'
  | 'binary-download'
  | 'sensitive-exposure'
  | 'typosquatting'
  | 'suspicious-dependency'
  | 'homograph-attack'
  | 'registry-mismatch'
  | 'known-malicious'
  | 'informational'

// Only the first few findings in each tier can reach the report. Keep ties
// in input order and treat unknown severities like low, as before.
function topFindings<T extends FindingLike>(findings: readonly T[], limit: number): T[] {
  const tiers: T[][] = [[], [], [], []]
  for (const finding of findings) {
    const { severity } = finding
    const tier = tiers[severity === 'critical' ? 0 : severity === 'high' ? 1 : severity === 'medium' ? 2 : 3]
    if (tier.length < limit) tier.push(finding)
    if (tiers[0].length === limit) break
  }
  return tiers.flat().slice(0, limit)
}

export function formatFinding(finding: FindingLike): string {
  const filePath = finding.filePath ? clip(finding.filePath, MAX_PATH) : undefined
  const location = filePath
    ? ` (${filePath}${finding.lineNumber ? `:${finding.lineNumber}` : ''})`
    : finding.lineNumber
      ? ` (line ${finding.lineNumber})`
      : ''
  return `- [${finding.severity}/${finding.category}] ${clip(finding.ruleName, MAX_LABEL)}: ` +
    `${clip(finding.message, MAX_MESSAGE)}${location}${formatContext(finding.context)}`
}

interface OutputFinding extends FindingLike {
  readonly severity: OutputSeverity
  readonly category: OutputCategory
}

function toOutputFinding(finding: ScanFinding): OutputFinding {
  const context = findingContext(finding)
  return {
    ...(context && { context }),
    ruleId: clip(finding.ruleId, MAX_LABEL),
    ruleName: clip(finding.ruleName, MAX_LABEL),
    severity: finding.severity as OutputSeverity,
    category: finding.category as OutputCategory,
    message: clip(finding.message, MAX_MESSAGE),
    ...(finding.filePath ? { filePath: clip(finding.filePath, MAX_PATH) } : {}),
    ...(finding.lineNumber ? { lineNumber: finding.lineNumber } : {}),
    // Excerpts can contain the very credential the rule asks the user to rotate.
    ...(finding.codeSnippet && finding.category !== 'sensitive-exposure' && !finding.startupFlow
      ? { codeSnippet: clip(finding.codeSnippet, MAX_SNIPPET) } : {}),
    ...(finding.recommendation
      ? { recommendation: clip(finding.recommendation, MAX_RECOMMENDATION) }
      : {}),
  }
}

/** A large list must say how many entries it left out, without cutting a line in half. */
export function formatList(lines: readonly string[]): string {
  const result: string[] = []
  let size = 0
  for (const line of lines) {
    if (size + line.length + 1 > MAX_REPORT - 60) break
    result.push(line)
    size += line.length + 1
  }
  if (result.length < lines.length) result.push('(+' + (lines.length - result.length) + ' entries not shown)')
  return result.join('\n')
}

export function formatSearch(rows: readonly { package: { name: string; version: string; description?: string } }[]) {
  return formatList(rows.map(({ package: pkg }) =>
    clip(pkg.name, MAX_NAME) + '@' + clip(pkg.version, MAX_VERSION) + ': ' + clip(pkg.description ?? '', MAX_MESSAGE),
  ))
}

const MAX_ADVISORIES = 8
const MAX_REASONS = 6

// Preserve the facade's types without expanding them into scanner package imports.
type CheckOutput = Omit<ReturnType<typeof summarizeCheck>, 'name' | 'findings' | 'advisoryIds'> & {
  package: string
  advisoryIds?: string[]
  advisoryCount?: number
  findings: OutputFinding[]
  findingsTruncated: boolean
}

export function checkOutput(result: CheckResult): CheckOutput {
  const { name, version, findings, deepScanReason, advisoryIds, startupReviewReasons, ...summary } = summarizeCheck(result)
  const shown = topFindings(findings, MAX_FINDINGS)
  return {
    ...summary,
    package: clip(name, MAX_NAME),
    version: clip(version, MAX_VERSION),
    ...(deepScanReason && { deepScanReason: clip(deepScanReason, MAX_MESSAGE) }),
    ...(advisoryIds && {
      advisoryCount: advisoryIds.length,
      advisoryIds: advisoryIds.slice(0, MAX_ADVISORIES).map(id => clip(id, MAX_LABEL)),
    }),
    ...(startupReviewReasons && {
      startupReviewReasons: startupReviewReasons.slice(0, MAX_REASONS).map(reason => clip(reason, MAX_LABEL)),
    }),
    findings: shown.map(toOutputFinding),
    findingsTruncated: findings.length > shown.length,
  }
}

type Evidence = Partial<Omit<PackageResult, 'findings' | 'level' | 'reviewRoute' | 'sourceVerdict' |
  'sourceReviewStatus' | 'advisoryStatus' | 'advisoryScope'>> & {
  advisoryCount?: number
  advisoryStatus?: string
  advisoryScope?: string
  reviewRoute?: string
  sourceReviewStatus?: string
  sourceVerdict?: string
}

export function formatEvidence(pkg: Evidence): string {
  const parts: string[] = []
  if (pkg.exists === false) parts.push('release unavailable')
  if (pkg.deepScanReason) parts.push(clip(pkg.deepScanReason, MAX_MESSAGE))
  if (pkg.advisoryStatus) {
    const ids = (pkg.advisoryIds ?? []).slice(0, MAX_ADVISORIES).map(id => clip(id, MAX_LABEL))
    const omitted = (pkg.advisoryCount ?? pkg.advisoryIds?.length ?? 0) - ids.length
    parts.push('advisories ' + pkg.advisoryStatus + (ids.length ? ' ' + ids.join(', ') : '') +
      (omitted > 0 ? ' (+' + omitted + ' more)' : '') + (pkg.advisoryScope ? ' ' + pkg.advisoryScope : ''))
  }
  if (pkg.reviewRoute) parts.push('route ' + pkg.reviewRoute)
  if (pkg.startupReviewCount) {
    const reasons = pkg.startupReviewReasons?.slice(0, MAX_REASONS).map(s => clip(s, MAX_LABEL)).join(', ')
    parts.push('startup reviews ' + pkg.startupReviewCount + (reasons ? ' (' + reasons + ')' : ''))
    const details = pkg.startupReviewDetails
    if (details) {
      for (const detail of details) {
        if (detail.truncatedFields) {
          parts.push(detail.phase + ': ' + detail.truncatedFields +
            (detail.truncatedFields === 1 ? ' truncated field' : ' truncated fields') + ', input inclusion uncertain')
        } else if (detail.destinationCondition === 'environment-unset') {
          parts.push(detail.phase + ': external target only if environment setting is unset')
        }
      }
      const omitted = pkg.startupReviewCount - details.length
      if (omitted > 0) parts.push(omitted + ' review details omitted')
    }
  }
  if (pkg.deferredRuntimePaths) parts.push('deferred paths ' + pkg.deferredRuntimePaths)
  if (pkg.sourceReviewStatus) {
    parts.push('source review ' + pkg.sourceReviewStatus + ' / ' + (pkg.sourceVerdict ?? 'unknown') +
      ' (' + (pkg.sourceReviewCalls ?? 0) + ' calls)')
  }
  return parts.length ? '; ' + parts.join('; ') : ''
}

export function formatBatch(results: readonly BatchPackageResult[]): string {
  // Reserve a verdict for *every* input first. Late failures must survive early verbose packages.
  const entries = results.map(({ name, ok, result, error }) => {
    const prefix = clip(name, MAX_NAME) + ': '
    if (!ok || !result) return { header: prefix + 'ERROR ' + clip(error ?? 'unknown error', 140), details: '' }
    const row = summarizeCheck(result)
    const shown = topFindings(row.findings, MAX_BATCH_FINDINGS)
    const header = prefix + row.level + ' (' + row.score + '/100, ' + row.findingCount + ' findings)' +
      (row.version ? ' v' + clip(row.version, 48) : '') + (row.exists === false ? ' unavailable' : '') +
      (row.deepScanStatus ? ' deep ' + row.deepScanStatus : '') +
      (row.advisoryStatus === 'matched' ? ' advisory matched' : '')
    const lines = shown.map(finding => '  ' + formatFinding(toOutputFinding(finding)))
    if (row.findingCount > shown.length) lines.push('  (+' + (row.findingCount - shown.length) + ' more)')
    return { header, details: formatEvidence({ ...row, exists: undefined }) + (lines.length ? '\n' + lines.join('\n') : '') }
  })
  let left = MAX_REPORT - 80 - entries.reduce((size, entry) => size + entry.header.length + 1, 0)
  let omitted = 0
  const lines = entries.map(({ header, details }) => {
    if (details.length > left) {
      if (details) omitted++
      return header
    }
    left -= details.length
    return header + details
  })
  if (omitted) lines.push('(Additional evidence omitted for ' + omitted + ' packages)')
  return lines.join('\n')
}

export function formatRules(rules: readonly RuleDescriptor[]): string {
  return formatList(rules.map(r => clip(r.id, MAX_LABEL) + ' [' + (r.enabled ? 'enabled' : 'disabled') +
    '] ' + r.severity + ': ' + clip(r.name, MAX_MESSAGE)))
}

export function formatCiReport(report: CiReport): string {
  const parts = [
    `dir: ${clip(report.dir, MAX_PATH)}`,
    `dependencies: ${report.dependencyCount}`,
    `fail level: ${report.failLevel}`,
    `failed: ${report.failed}`,
  ]
  for (const [level, count] of Object.entries(report.summary)) {
    parts.push(`${level}: ${count}`)
  }
  const failedPackages = report.packages.filter((pkg) => pkg.failed || pkg.error)
  // A passing threshold does not certify that a startup path or advisory lookup was resolved.
  const review = report.packages.filter(pkg => !pkg.failed && !pkg.error && (
    pkg.level !== 'safe' || pkg.reviewRoute === 'manual-review' || pkg.reviewRoute === 'unresolved' ||
    pkg.advisoryStatus === 'unavailable' || pkg.sourceReviewStatus === 'failed' || (pkg.deferredRuntimePaths ?? 0) > 0 ||
    ((pkg.startupReviewCount || pkg.reviewRoute === 'source-fallback') && pkg.sourceVerdict !== 'benign')
  ))
  if (review.length) parts.push('non-blocking review: ' + review.length)
  const heading = (label: string) => label + ' packages:'
  const omittedNotice = (label: string, count: number) =>
    `(+${count} ${label} packages not shown; report output limit reached)`
  function appendPackages(label: string, packages: readonly PackageResult[], budget: number) {
    if (packages.length === 0) return
    parts.push(heading(label))
    let outputLength = parts.join('\n').length
    let shownPackages = 0
    for (const pkg of packages) {
      const findings = pkg.findings ?? []
      const shown = topFindings(findings, MAX_BATCH_FINDINGS)
      const packageLines = [
        `- ${clip(pkg.name, MAX_NAME)}@${clip(pkg.version, MAX_VERSION)}: ${pkg.level} ` +
          `(${pkg.score}/100, ${pkg.findingCount} findings)` +
          (pkg.deepScanStatus ? `; deep scan ${pkg.deepScanStatus}` : '') +
          formatEvidence(pkg) +
          (pkg.error ? `; ${clip(pkg.error, MAX_ERROR)}` : ''),
      ]
      for (const finding of shown) {
        packageLines.push(`  ${formatFinding(toOutputFinding(finding))}`)
      }
      if (findings.length > shown.length) {
        packageLines.push(`  (+${findings.length - shown.length} more)`)
      }
      const packageText = packageLines.join('\n')
      const remaining = packages.length - shownPackages - 1
      // Reserve the omission notice while keeping each package's evidence whole.
      const noticeLength = remaining > 0 ? omittedNotice(label, remaining).length + 1 : 0
      if (outputLength + packageText.length + 1 + noticeLength > budget) break
      parts.push(packageText)
      outputLength += packageText.length + 1
      shownPackages++
    }
    if (shownPackages < packages.length) {
      parts.push(omittedNotice(label, packages.length - shownPackages))
    }
  }
  // A full page of failures must leave room to account for the review section.
  const reserve = review.length ? heading('review').length + omittedNotice('review', review.length).length + 2 : 0
  appendPackages('failed', failedPackages, MAX_REPORT - reserve)
  appendPackages('review', review, MAX_REPORT)
  return parts.join('\n')
}
