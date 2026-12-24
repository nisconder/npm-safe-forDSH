# DSH compatibility API

`@npm-safe/core-dsh` re-exports the shared scanner. Its `NpmSafeEngine` accepts
the shared constructor options. See [the scanner](https://github.com/nisconder/npm-safe)
and the [pinned release](../../vendor/core-release.json).

## Check an exact release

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
  console.log(row.version, row.level, row.deepScanStatus, row.reviewRoute)
} finally {
  engine.close()
}
```

`summarizeCheck(result)` returns release identity, existence, score, risk
level, all static and enabled model findings, archive coverage, integrity,
advisory IDs and scope, startup review counts and reasons, and source-review
status where available. For a withdrawn release with exact advisory evidence
it preserves `unavailableRelease.version`. This projection is untruncated.
The DSH plugin separately limits and filters what the model receives.

The shared engine's `localFirst` mode can use a configured model fallback.
Pass a zero-call `SourceReviewBudget` with `localFirst: true` to rule out
scanner model calls. DSH supplies that budget automatically. Registry access
is still required. `deep`, `forceRefresh` and `version` work on single checks.

## Compatibility operations

```ts
engine.searchPackages(query, { size, signal })
engine.searchPackages(query, size, signal)
const report = await engine.ciScan({
  dir: process.cwd(),
  failLevel: SecurityLevel.Suspicious,
  lockfile: true,
  prod: true,
  localFirst: true,
  reviewBudget: new SourceReviewBudget({ maxCalls: 0 }),
  signal,
})
```

Import `SecurityLevel` from `@npm-safe/core-dsh`. All `ciScan` options
are optional. `deep` requests archive inspection and `localFirst` implies it.
The default threshold is `SecurityLevel.Dangerous`. Manifest selectors can be
ranges or tags. Lockfile mode checks exact versions in npm `package-lock.json`
v1, v2 or v3. Production mode retains production transitives.

The report has `dir`, `scannedAt`, `dependencyCount`, `failLevel`, `failed`,
`summary` and `packages`. Each dependency has one outcome, including when
recording history fails. `errors` and `deepIncomplete` can overlap risk-level
counts. Do not sum those fields to infer the dependency count.

Thresholds accumulate in the order `unknown`, `dangerous`, `suspicious`,
`safe`. A critical finding, matched malware advisory, missing release,
incomplete requested deep scan, scan error or history error fails the gate
independently of the threshold. Cancellation rejects, even after the last
dependency. Invalid project inputs can throw before any report is produced.
Callers should handle exceptions and inspect `report.failed`.
