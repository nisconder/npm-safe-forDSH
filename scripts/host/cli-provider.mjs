// Use the stock headless / SDK runner, permissions, tools, session store and wire format.
// Only the provider stream and registry responses are deterministic local inputs.
import assert from 'node:assert/strict'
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
  const key = config.web ? 'test.web' : config.sdk ? 'test.sdk' : config.acp ? 'test.acp' : 'test.headless'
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
  if (config.acp || config.web) calls.push(call('read-3', 'settings_get', { key }))
  if (config.web) ctx.on('approval/request', async () => 'rejected')
  // SDK presets come from the Web definitions. Exercise both positive and
  // negative exposure, without opening a Web server or an editor.
  if (config.preset === 'chat') calls.length = 0
  if (config.preset === 'minimal' || config.preset === 'cordis') calls.length = 1
  if (config.preset === 'ptc') {
    calls.length = 0
    calls.push(call('program-1', 'run_code', {
      description: 'Check a synthetic release',
      code: 'const r = await tools.check_package({name:"fixture-worker",version:"1.0.0",localFirst:true}); ' +
        'inspect({level:r.level, files:r.findings.map(f=>f.filePath)})',
    }))
  }
  const adapter = scriptedAdapter(LlmAdapter, calls, [], async options => {
    if (config.preset) {
      const presets = ctx.get('agentPresets')
      assert.ok(presets, 'Missing preset registry')
      assert.equal((await presets.resolve()).id, config.preset)
      if (config.preset === 'chat') {
        const names = options.tools.map(tool => tool.name)
        // Chat restricts even registered tools to the web allowlist. The
        // fixture route cannot authenticate to either external web provider.
        assert.ok(ctx.get('tools').getAll().some(tool => tool.name === 'check_package'))
        assert.ok(names.every(name => name === 'web_search' || name === 'web_fetch'), JSON.stringify(names))
      }
    }
    return resume ? 'State verified' : 'Inspection complete'
  })
  const stop = ctx.llm.registerAdapter(['fixture'], adapter)
  ctx.effect(() => () => {
    globalThis.fetch = original
    stop()
  })
}
