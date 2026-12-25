// Drive a second DSH process through the official newline-delimited SDK transport.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export async function runSdk(bin, env, { JsonRpcLineTransport }, profile, preset) {
  const label = preset ? profile + '-' + preset : profile
  const cwd = join(process.cwd(), label + ' project')
  mkdirSync(cwd)
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ dependencies: { 'fixture-worker': '1.0.0' } }))
  const child = spawn(process.execPath, [bin, '--profile', profile], {
    env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true, timeout: 35_000,
  })
  const closed = new Promise((resolve, reject) => {
    child.once('close', resolve)
    child.once('error', reject)
  })
  const transport = new JsonRpcLineTransport(child.stdout, child.stdin)
  const sessionId = 'npm-safe-' + label + '-test'
  const approvals = []
  const events = []
  transport.onNotification((method, params) => {
    if (method === 'session.event' && params.sessionId === sessionId) events.push(params.event)
  })
  transport.onRequest(async (method, params) => {
    approvals.push({ method, ...params })
    const allow = method === 'approval/request' && params.sessionId === sessionId &&
      params.toolName === 'settings_set' && params.callId === 'write-4' && params.reason?.includes('"test.sdk"')
    return { outcome: allow ? 'allowed-once' : 'rejected' }
  })
  transport.start()
  try {
    await transport.request('initialize', { cwd, approvalRequests: true, provider: 'fixture', model: 'offline' })
    await transport.request('session/prompt', {
      sessionId, contentBlocks: [{ type: 'text', text: 'Exercise the isolated test scanner' }],
    })
    await transport.request('session/wait', { sessionId })
    const results = events.filter(e => e.type === 'tool/result').map(e => e.data.message)
    const end = events.findLast(e => e.type === 'turn/end')
    assert.equal(end?.data.reason.kind, 'completed', JSON.stringify(end))
    assert.match(JSON.stringify(events.filter(e => e.type === 'assistant/message')), /Inspection complete/)
    if (preset && preset !== 'standard') {
      const ids = preset === 'chat' ? [] : [preset === 'ptc' ? 'program-1' : 'scan-1']
      assert.deepEqual(results.map(m => m.toolCallId), ids)
      assert.equal(approvals.length, 0)
      if (results.length) {
        const result = JSON.stringify(results[0].content)
        assert.ok(!results[0].isError, result)
        assert.match(result, /suspicious/)
        assert.match(result, /setup\.cjs/)
      }
    } else {
      verifyDecisions(sessionId, events, results, approvals, cwd)
    }
    await transport.request('shutdown', {})
    child.stdin.end()
    assert.equal(await closed, 0)
    console.log('DSH ' + label + ' JSON-RPC verified ' + results.length + ' calls and ' + approvals.length + ' approvals')
  } finally {
    transport.close()
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed
  }
}

function verifyDecisions(sessionId, events, results, approvals, cwd) {
  assert.deepEqual(results.map(m => m.toolCallId),
    ['scan-1', 'write-2', 'read-3', 'write-4', 'write-5', 'read-6', 'ci-7'],
    JSON.stringify(events.filter(e => e.type === 'turn/end')))
  assert.deepEqual(approvals.map(a => a.callId), ['write-2', 'write-4', 'write-5'])
  for (const approval of approvals) {
    assert.equal(approval.method, 'approval/request')
    assert.equal(approval.toolName, 'settings_set')
    assert.equal(approval.sessionId, sessionId)
    assert.match(approval.reason, /"test\.sdk"/)
    assert.doesNotMatch(approval.reason, /fixture-/)
  }
  const texts = results.map(r => r.content.map(b => b.text).join('\n'))
  assert.deepEqual(results.map(r => !!r.isError), [false, true, false, false, true, false, false], JSON.stringify(texts))
  assert.match(texts[0], /suspicious/)
  assert.match(texts[0], /setup\.cjs/)
  assert.match(texts[2], /test\.sdk=\(unset\)/)
  assert.match(texts[5], /test\.sdk=fixture-granted/)
  // The SDK can expand Windows 8.3 aliases in TEMP when it resolves the
  // active working directory. Require the directory field itself to match.
  const reported = /^dir: ([^\r\n]+)\r?\n/.exec(texts[6])?.[1]
  assert.ok(reported, texts[6])
  assert.equal(realpathSync.native(reported), realpathSync.native(cwd), texts[6])
  assert.match(texts[6], /failed: true/)
  assert.match(texts[6], /fixture-worker@1\.0\.0: suspicious/)
}
