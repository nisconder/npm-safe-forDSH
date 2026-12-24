// Only stdio and a disposable project. No editor, browser, credentials or MCP servers.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'

export async function runAcp(bin, env, acp) {
  const cwd = join(process.cwd(), 'acp project')
  mkdirSync(cwd)
  const child = spawn(process.execPath, [bin, '--profile', 'acp'], {
    env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true, timeout: 35_000,
  })
  const closed = new Promise((resolve, reject) => {
    child.once('close', resolve)
    child.once('error', reject)
  })
  try {
    const updates = []
    const requests = []
    const stream = acp.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout))
    const client = new acp.ClientSideConnection(() => ({
      async sessionUpdate(params) { updates.push(params) },
      async requestPermission(params) {
        const id = params.toolCall.toolCallId
        requests.push({ ...params, prior: updates.find(row => row.update.toolCallId === id)?.update })
        const reject = params.options.find(option => option.kind === 'reject_once')
        assert.ok(reject)
        return { outcome: { outcome: 'selected', optionId: reject.optionId } }
      },
    }), stream)
    const handshake = await client.initialize({ protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
    assert.equal(handshake.protocolVersion, acp.PROTOCOL_VERSION)
    const { sessionId } = await client.newSession({ cwd, mcpServers: [] })
    const answer = await client.prompt({ sessionId, prompt: [{ type: 'text', text: 'Inspect the test release' }] })
    assert.equal(answer.stopReason, 'end_turn', JSON.stringify(answer))
    assert.equal(requests.length, 1)
    assert.equal(requests[0].sessionId, sessionId)
    assert.equal(requests[0].prior?.title, 'settings_set')
    assert.equal(requests[0].prior?.rawInput?.key, 'test.acp')
    const results = updates.filter(row => row.sessionId === sessionId && row.update.sessionUpdate === 'tool_call_update')
      .map(row => row.update)
    assert.deepEqual(results.map(r => r.status), ['completed', 'failed', 'completed'])
    assert.match(JSON.stringify(results[0].content), /suspicious/)
    assert.match(JSON.stringify(results[0].content), /setup\.cjs/)
    assert.match(JSON.stringify(results[2].content), /test\.acp=\(unset\)/)
    await client.closeSession({ sessionId })
    child.stdin.end()
    assert.equal(await closed, 0)
    console.log('DSH ACP v1 verified a complete turn, a rejected permission and an unchanged setting')
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed
  }
}
