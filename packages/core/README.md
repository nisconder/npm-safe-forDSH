# @npm-safe/core-dsh

The DeepSeek Harness compatibility layer re-exports the shared scanner.
Version `2.1.0` pins `@npm-safe/core@2.1.0`. Private trial bundles carry a
separate scanner identity and source digest.

```ts
import { NpmSafeEngine, SourceReviewBudget, summarizeCheck } from '@npm-safe/core-dsh'

const engine = new NpmSafeEngine()
try {
  const result = await engine.checkPackage('is-number', {
    version: '7.0.0',
    localFirst: true,
    reviewBudget: new SourceReviewBudget({ maxCalls: 0 }),
    signal: AbortSignal.timeout(30_000),
  })
  const row = summarizeCheck(result)
  console.log(row.version, row.level, row.integrityVerified, row.reviewRoute)
} finally {
  engine.close()
}
```

This example fetches a published archive and limits the scanner to zero model
calls. The shared engine handles version resolution, scanning, rules, caching,
rate limiting and cancellation.

The facade accepts `searchPackages(query, { size, signal })` and the shared
positional API. Use `ciScan({ dir, lockfile, prod, failLevel, deep, localFirst,
reviewBudget, signal })` for project scans. Check the boolean `failed` and
handle exceptions. Cancellation rejects even on the final dependency.
`summarizeCheck` returns untruncated evidence. The DSH plugin separately
filters and bounds model-facing output.

See the [DSH repository](https://github.com/nisconder/npm-safe-forDSH)
for the compatibility API, integration tests and release process.
The scanner is developed in [npm-safe](https://github.com/nisconder/npm-safe).
