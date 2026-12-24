// Use the stock headless / SDK runner, permissions, tools, session store and wire format.
// Only the provider stream and registry responses are deterministic local inputs.
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { scriptedAdapter } from './agent-turn.mjs'
import { createRegistry } from './registry-fixture.mjs'

export const name = 'npm-safe-cli-provider'
export const inject = ['llm', 'cmdlineArgs']

export function apply(ctx, config) {
  const registry = createRegistry()
  const original = globalThis.fetch
  globalThis.fetch = registry.fetch
  const resume = ctx.cmdlineArgs.get().includes('--session-id')
  const key = config.sdk ? 'test.sdk' : 'test.headless'
  const call = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) })
  const calls = resume ? [call('read-3', 'settings_get', { key })] : [
    call('scan-1', 'check_package', {
      name: 'fixture-worker', version: '1.0.0', forceRefresh: true, localFirst: true,
    }),
    call('write-2', 'settings_set', { key, value: 'fixture-denied' }),
  ]
  if (config.sdk) calls.push(
    call('read-3', 'settings_get', { key }),
    call('write-4', 'settings_set', { key, value: 'fixture-granted' }),
    call('write-5', 'settings_set', { key, value: 'fixture-denied-again' }),
    call('read-6', 'settings_get', { key }),
    call('ci-7', 'ci_scan', { localFirst: true, failLevel: 'suspicious' }),
  )
  const adapter = scriptedAdapter(LlmAdapter, calls, [], resume ? 'State verified' : 'Inspection complete')
  const stop = ctx.llm.registerAdapter(['fixture'], adapter)
  ctx.effect(() => () => {
    globalThis.fetch = original
    stop()
  })
}
