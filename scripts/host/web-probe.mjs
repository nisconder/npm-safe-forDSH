// Loaded only in the disposable stock Web CLI profile. Exercise the same
// SessionController the Web client calls. Keep authentication on, never print
// a bootstrap URL and never open a system browser.
import assert from 'node:assert/strict'
import { get } from 'node:http'

export const name = 'npm-safe-web-probe'
export const inject = ['appReady', 'appExit', 'webServer', 'webStartup', 'sessionController', 'tools', 'credentials']

export function apply(ctx) {
  ctx.appReady.onReady(() => {
    check(ctx).then(() => ctx.appExit(0), error => {
      console.error(error)
      ctx.appExit(1)
    })
  })
}

async function check(ctx) {
  const { port, host, protocol } = ctx.webServer
  assert.equal(ctx.webStartup.openBrowser, false)
  assert.equal(ctx.webStartup.port, 0)
  assert.equal(host, '127.0.0.1')
  assert.equal(protocol, 'http:')
  assert.ok(port > 0)
  const signal = AbortSignal.timeout(15_000)
  const status = await new Promise((resolve, reject) => {
    get({ host, port, path: '/', signal, agent: false }, res => {
      res.on('error', reject)
      res.on('end', () => resolve(res.statusCode))
      res.resume()
    }).on('error', reject)
  })
  // No bootstrap URL, cookie or personal login is available to the HTTP client.
  assert.equal(status, 401, 'The Web entrypoint must require authentication')
  assert.equal(ctx.tools.getAll().filter(t => t.name === 'check_package').length, 1)
  const session = ctx.sessionController
  const { sessionId, agentPreset } = await session.create({ cwd: process.cwd(), agentPreset: 'standard' })
  assert.equal(agentPreset, 'standard')
  const events = []
  const stop = ctx.on('session/event', (current, event) => {
    if (current.id === sessionId) events.push(event)
  })
  try {
    const prompt = await session.prompt({ sessionId, requestId: 'verify-1', mode: 'queue',
      content: [{ type: 'text', text: 'Inspect the test release' }] }, signal)
    assert.equal(prompt.accepted, true)
    const result = await session.wait({ sessionId, timeoutMs: 10_000, afterSeq: 0 }, signal)
    assert.equal(result.reason, 'idle')
    assert.ok(JSON.stringify(result.output.records).includes('Inspection complete'))
    const history = await session.events({ address: { kind: 'session', sessionId } }, signal)
    const results = history.records.filter(r => r.event?.type === 'tool/result')
    const recorded = results.map(r => r.event.seq)
    assert.equal(recorded.length, 3, JSON.stringify(history.records.map(r => r.event?.type ?? r.type)))
    assert.deepEqual(recorded, events.filter(e => e.type === 'tool/result').map(e => e.seq))
    const messages = results.map(r => r.event.data.message)
    assert.deepEqual(messages.map(m => m.toolCallId), ['scan-1', 'write-2', 'read-3'])
    assert.deepEqual(messages.map(m => !!m.isError), [false, true, false])
    const [scan, denied, unchanged] = messages.map(m => JSON.stringify(m.content))
    assert.match(scan, /suspicious/)
    assert.match(scan, /setup\.cjs/)
    assert.match(denied, /rejected|denied/i)
    assert.match(unchanged, /test\.web=\(unset\)/)
    assert.equal(events.find(e => e.type === 'turn/end')?.data.reason.kind, 'completed')
    console.log('DSH_WEB_SESSION_PASSED')
  } finally {
    stop()
  }
}
