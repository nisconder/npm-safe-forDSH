// One complete turn through DSH's native model/tool loop. Only the provider stream is scripted.
import assert from 'node:assert/strict'

export function scriptedAdapter(LlmAdapter, calls, requests, answer = 'Inspection complete') {
  class ScriptedAdapter extends LlmAdapter {
    async *stream(options) {
      options.signal?.throwIfAborted()
      const step = requests.push({ tools: options.tools, messages: options.messages }) - 1
      const call = calls[step]
      if (call) assert.ok(options.tools?.some(tool => tool.name === call.name), 'Undeclared DSH tool ' + call.name)
      const block = call ? { type: 'tool-call', ...call } : {
        type: 'text', text: typeof answer === 'function' ? await answer(options) : answer,
      }
      yield { type: 'block-start', index: 0, blockType: block.type }
      if (call) {
        yield { type: 'tool-call-delta', index: 0, id: call.id, name: call.name, argumentsDelta: call.arguments }
      } else {
        yield { type: 'text-delta', index: 0, text: block.text }
      }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'finish', reason: { kind: call ? 'tool-calls' : 'stop' } }
    }
  }
  return new ScriptedAdapter()
}

export async function exerciseAgentTurn(ctx, project, { LlmAdapter, createUserMessage }) {
  const requests = []
  const events = []
  const id = 'npm-safe-loop'
  const calls = [
    { id: 'scan-1', name: 'check_package', arguments: JSON.stringify({
      name: 'fixture-worker', version: '1.0.0', localFirst: true,
    }) },
    { id: 'denied-2', name: 'settings_set', arguments: JSON.stringify({ key: 'test.nochange', value: 'blocked' }) },
  ]
  const stop = ctx.llm.registerAdapter(['fixture'], scriptedAdapter(LlmAdapter, calls, requests))
  const unsubscribe = ctx.on('session/event', (session, event) => {
    if (session.id === id) events.push(event)
  })
  try {
    const agent = await ctx.agentLoop.create(id, { provider: 'fixture', model: 'offline' }, { cwd: project })
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Review a package' }] }))
    await agent.whenIdle()
    const end = events.find(e => e.type === 'turn/end')
    assert.equal(requests.length, 3, JSON.stringify({ events: events.map(e => e.type), end }))
    const declared = requests[0].tools.map(tool => tool.name)
    for (const call of calls) assert.ok(declared.includes(call.name), 'Missing native declaration ' + call.name)
    const results = requests[2].messages.filter(message => message.role === 'tool')
    assert.deepEqual(results.map(r => r.toolCallId), calls.map(c => c.id))
    assert.match(JSON.stringify(results[0].content), /setup\.cjs/)
    assert.match(JSON.stringify(results[0].content), /suspicious/)
    assert.equal(results[1].isError, true)
    assert.match(JSON.stringify(results[1].content), /rejected/i)
    assert.equal(events.filter(e => e.type === 'tool/result').length, 2)
    assert.equal(end?.data.reason.kind, 'completed')
  } finally {
    unsubscribe()
    stop()
  }
}
