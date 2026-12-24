// Optional live metadata query. Run `node scripts/smoke.mjs is-number 7.0.0`.
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NpmSafeEngine, summarizeCheck } from '@npm-safe/core-dsh'

export async function withSmokeEngine(run) {
  const scratch = mkdtempSync(join(tmpdir(), 'npm-safe-smoke-'))
  let engine
  try {
    engine = new NpmSafeEngine({
      dbPath: ':memory:',
      llmConfigPath: join(scratch, 'llm.json'),
      rulesConfigPath: join(scratch, 'rules.json'),
      rulesDir: join(scratch, 'rules'),
      malwareIndexPath: join(scratch, 'index.sqlite'),
    })
    await run(engine, scratch)
  } finally {
    try {
      engine?.close()
    } finally {
      await rm(scratch, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}

if (import.meta.main) await withSmokeEngine(async engine => {
  const [name = 'lodash', version] = process.argv.slice(2)
  const result = await engine.checkPackage(name, { version, signal: AbortSignal.timeout(20_000) })
  const { packageName, exists, latestVersion } = result
  const { level, score, findingCount } = summarizeCheck(result)
  console.log(JSON.stringify({ packageName, exists, latestVersion, level, score, findingCount }, null, 2))
})
