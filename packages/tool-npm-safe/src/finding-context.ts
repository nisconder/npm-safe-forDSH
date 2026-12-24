import type { ScanFinding } from '@npm-safe/core-dsh'

// Scan results echo package-controlled text (names, versions, descriptions,
// registry URLs, archive paths, LLM output); every rendered field must be
// bounded or a single package can exhaust the model's context window.
export function clip(text: string, max: number): string {
  // Each untrusted field stays on one line, including terminal escapes and direction controls.
  const head = text.slice(0, max).replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, ' ')
  return (text.length > max ? head.replace(/[\ud800-\udbff]$/, '') + '...' : head).toWellFormed()
}

// Extra facts are optional across scanner releases. Never copy a raw flow, source
// excerpt, host identifier or an unrecognized extension into a DSH tool result.
type ExtendedFinding = ScanFinding & {
  readonly privatePublication?: { readonly activation: 'unverified' }
  readonly companionChannel?: { readonly activation: 'conditional'; readonly target: string }
  readonly dependencyPadding?: { readonly shape: string; readonly dependencies: number }
}

export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  description: 'Static evidence. Conditional and unverified paths do not establish execution.',
  properties: {
    activation: { type: 'string', enum: ['startup', 'conditional', 'unverified'] },
    phase: { type: 'string' },
    moduleLoad: { type: 'string' },
    startupPath: { type: 'array', items: { type: 'string' } },
    omittedSteps: { type: 'integer' },
    inputKinds: { type: 'array', items: { type: 'string' } },
    sink: { type: 'string' },
    destination: { type: 'string' },
    condition: { type: 'string' },
    relatedFile: { type: 'string' },
    dependencyShape: { type: 'string' },
    dependencyCount: { type: 'integer' },
    advisory: { type: 'string' },
    referenceRelease: { type: 'string' },
    exactFile: { type: 'boolean' },
  },
} as const

export function findingContext(finding: ExtendedFinding) {
  const { publication, privatePublication, companionChannel, dependencyPadding, sourceReference } = finding
  const flow = finding.startupFlow as (ScanFinding['startupFlow'] & { responseStatus?: { code: number } }) | undefined
  const path = finding.startupPath ?? flow?.startupPath
  const activation = privatePublication?.activation ?? companionChannel?.activation ?? publication?.activation
  const condition = flow?.guard?.kind ?? (flow?.responseStatus?.code === 200 ? 'HTTP 200' : undefined)
  const context = {
    ...(activation && { activation }),
    ...(companionChannel && { relatedFile: clip(companionChannel.target, 120) }),
    ...(path?.length && {
      startupPath: (path.length > 4 ? [...path.slice(0, 3), path.at(-1)!] : path).map(item => clip(item, 90)),
      ...(path.length > 4 && { omittedSteps: path.length - 4 }),
    }),
    ...(flow && {
      phase: clip(flow.phase, 32),
      ...(flow.moduleLoad && { moduleLoad: clip(flow.moduleLoad, 16) }),
      inputKinds: [...new Set(flow.inputs.map(input => clip(input.kind, 32)))].slice(0, 12),
      sink: clip(flow.sink.kind, 32),
      destination: clip(flow.destination, 32),
      ...(condition && { condition }),
    }),
    ...(dependencyPadding && {
      dependencyShape: clip(dependencyPadding.shape, 40),
      dependencyCount: dependencyPadding.dependencies,
    }),
    ...(sourceReference && {
      advisory: clip(sourceReference.advisory, 80),
      referenceRelease: clip(sourceReference.release, 80),
      ...(sourceReference.exactFile !== undefined && { exactFile: sourceReference.exactFile }),
    }),
  }
  return Object.keys(context).length ? context : undefined
}

export type FindingContext = NonNullable<ReturnType<typeof findingContext>>

export function formatContext(context?: FindingContext) {
  if (!context) return ''
  const parts = []
  if (context.activation) parts.push('activation ' + context.activation)
  if (context.condition) parts.push('requires ' + context.condition)
  if (context.phase) parts.push(context.phase + (context.moduleLoad ? ' via ' + context.moduleLoad : ''))
  if (context.sink) parts.push([context.inputKinds?.join(' + '), context.sink, context.destination].filter(Boolean).join(' -> '))
  if (context.relatedFile) parts.push('related file ' + context.relatedFile)
  if (context.dependencyShape) parts.push(context.dependencyShape + ', ' + context.dependencyCount + ' dependencies')
  if (context.advisory) parts.push('reference ' + context.advisory + ' ' + context.referenceRelease +
    (context.exactFile === undefined ? '' : context.exactFile ? ' (exact file)' : ' (partial match)'))
  if (context.startupPath) {
    const path = [...context.startupPath]
    if (context.omittedSteps) path.splice(-1, 0, '(+' + context.omittedSteps + ' steps)')
    parts.push(path.join(' -> '))
  }
  return parts.length ? ' [' + clip(parts.join(', '), 600) + ']' : ''
}
