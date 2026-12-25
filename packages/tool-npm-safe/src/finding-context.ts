import type { ScanFinding, StartupPhase } from '#npm-safe/facade'

// Registry errors and settings can include credentials in either userinfo or a signed URL.
const AUTH_QUERY = /[?&#](?:_?auth(?:orization|[-_.]?token)?|(?:access[-_.]?|refresh[-_.]?|id[-_.]?)?token|api[-_.]?key|key|secret|password|sig(?:nature)?|x-(?:amz|goog)-(?:signature|credential|security-token))=/i
export function hasCredentialUrl(value: string): boolean {
  return /\/\/[^/\s?#]*@/.test(value) || AUTH_QUERY.test(value)
}

// Scan results echo package-controlled text (names, versions, descriptions,
// registry URLs, archive paths, LLM output); every rendered field must be
// bounded or a single package can exhaust the model's context window.
export function clip(text: string, max: number): string {
  // Each untrusted field stays on one line, including terminal escapes and direction controls.
  // An unfinished URL authority can hide its '@' beyond the limit, so
  // withhold that token too. Never inspect more than the display budget.
  const prefix = text.slice(0, max)
  const cut = prefix.length < text.length
  const safe = prefix.replace(/\S+/g, (token, offset: number) =>
    hasCredentialUrl(token) || (cut && offset + token.length === prefix.length && /\/\/[^/?#]*$/.test(token))
      ? '(redacted)' : token)
  const head = safe.slice(0, max).replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, ' ')
  return (cut || safe.length > max ? head.replace(/[\ud800-\udbff]$/, '') + '...' : head).toWellFormed()
}

// Extra facts are optional across scanner releases. Never copy a raw flow, source
// excerpt, host identifier or an unrecognized extension into a DSH tool result.
type ExtendedFinding = ScanFinding & {
  readonly privatePublication?: { readonly activation: 'unverified' }
  readonly companionChannel?: { readonly activation: 'conditional'; readonly target: string }
  readonly dependencyPadding?: { readonly shape: string; readonly dependencies: number }
}

const INPUT_KINDS = new Set([
  'hostname', 'account', 'directory', 'interfaces', 'environment', 'credential', 'remote-response',
  'request-input', 'encoded-config', 'host-file', 'encoded-literal', 'browser-cookie',
])
const CHUNK_CLIENTS = ['fetch', 'node:http', 'node:https'] as const
const CHUNK_ENCODINGS = ['text', 'form', 'json'] as const
const DEPENDENCY_SHAPES = ['filler-log', 'test-only', 'constant-export'] as const
const SINKS = ['http', 'dns', 'dynamic-code', 'command', 'script-file'] as const
const DESTINATIONS = ['external', 'unresolved', 'runtime'] as const
export const STARTUP_PHASES = ['preinstall', 'install', 'postinstall', 'module', 'bin'] as const satisfies readonly StartupPhase[]

export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  description: 'Static evidence. Conditional and unverified paths do not establish execution.',
  properties: {
    activation: { type: 'string', enum: ['startup', 'conditional', 'unverified'] },
    phase: { type: 'string', enum: STARTUP_PHASES },
    moduleLoad: { type: 'string', enum: ['import', 'require'] },
    startupPath: { type: 'array', items: { type: 'string' } },
    omittedSteps: { type: 'integer' },
    inputKinds: { type: 'array', items: { type: 'string' } },
    sink: { type: 'string', enum: SINKS },
    destination: { type: 'string', enum: DESTINATIONS },
    condition: { type: 'string' },
    chunkClient: { type: 'string', enum: CHUNK_CLIENTS },
    chunkEncoding: { type: 'string', enum: CHUNK_ENCODINGS },
    relatedFile: { type: 'string' },
    dependencyShape: { type: 'string', enum: DEPENDENCY_SHAPES },
    dependencyCount: { type: 'integer' },
    advisory: { type: 'string' },
    referenceRelease: { type: 'string' },
    exactFile: { type: 'boolean' },
  },
} as const

export function findingContext(finding: ExtendedFinding) {
  const { publication, privatePublication, companionChannel, dependencyPadding, sourceReference } = finding
  const flow = finding.startupFlow as (ScanFinding['startupFlow'] & {
    responseStatus?: { code: number }, chunks?: { client: string, encoding: string }
  }) | undefined
  const path = finding.startupPath ?? flow?.startupPath
  const activation = privatePublication?.activation ?? companionChannel?.activation ?? publication?.activation
  const guard = flow?.guard?.kind
  const condition = guard === 'nonempty-file' || guard === 'nonempty-response'
    ? guard : flow?.responseStatus?.code === 200 ? 'HTTP 200' : undefined
  const chunkClient = CHUNK_CLIENTS.find(client => client === flow?.chunks?.client)
  const chunkEncoding = CHUNK_ENCODINGS.find(encoding => encoding === flow?.chunks?.encoding)
  const dependencyShape = DEPENDENCY_SHAPES.find(shape => shape === dependencyPadding?.shape)
  const inputKinds = new Set<string>()
  for (const input of flow?.inputs ?? []) {
    if (INPUT_KINDS.has(input.kind)) inputKinds.add(input.kind)
    if (inputKinds.size === INPUT_KINDS.size) break
  }
  const context = {
    ...((activation === 'startup' || activation === 'conditional' || activation === 'unverified') && { activation }),
    ...(companionChannel && { relatedFile: clip(companionChannel.target, 120) }),
    ...(path?.length && {
      startupPath: (path.length > 4 ? [...path.slice(0, 3), path.at(-1)!] : path).map(item => clip(item, 90)),
      ...(path.length > 4 && { omittedSteps: path.length - 4 }),
    }),
    ...(flow && STARTUP_PHASES.includes(flow.phase) && {
      phase: flow.phase,
      ...((flow.moduleLoad === 'import' || flow.moduleLoad === 'require') && { moduleLoad: flow.moduleLoad }),
      inputKinds: [...inputKinds],
      ...(SINKS.includes(flow.sink.kind) && { sink: flow.sink.kind }),
      ...(DESTINATIONS.includes(flow.destination) && { destination: flow.destination }),
      ...(condition && { condition }),
      ...(chunkClient && chunkEncoding && { chunkClient, chunkEncoding }),
    }),
    ...(dependencyPadding && dependencyShape
      && Number.isSafeInteger(dependencyPadding.dependencies) && dependencyPadding.dependencies >= 0 && {
      dependencyShape,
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
  if (context.chunkClient && context.chunkEncoding) parts.push('chunks via ' + context.chunkClient + ' (' + context.chunkEncoding + ')')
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
