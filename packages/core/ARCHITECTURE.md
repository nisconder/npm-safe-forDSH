# DSH adapter architecture

The plugin's [bundle patch](../tool-npm-safe/cordis.patch.yml) inserts the
`tool-npm-safe` row. It depends on the host's tools, jobs and working directory
services. Each mounted instance owns one scanner and one SQLite connection.
The host can set an absolute `stateDir` in its profile patch. The advisory
index remains shared and read-only.

The [facade](src/index.ts) extends `@npm-safe/core`. The shared core resolves
versions, reads project dependencies, validates archives, checks rules,
handles cache invalidation and evaluates thresholds. The facade preserves
legacy search arguments and composes a DSH CI report. It also exposes a
single evidence projection for individual, batch and project results.

The [tool layer](../tool-npm-safe/src/index.ts) validates inputs and forwards
cancellation. Its pre-execution middleware respects the host decision and
requests approval for six persistent changes. Foreground calls observe the
caller and plugin lifetime. Watch refreshes own a job controller so they can
continue after dispatch. Unload aborts outstanding operations and waits for
them before closing SQLite.

[Evidence rendering](../tool-npm-safe/src/evidence.ts) caps field lengths,
prioritizes severe findings and reserves space for every batch verdict.
[Finding context](../tool-npm-safe/src/finding-context.ts) selects startup
categories and static activation conditions without forwarding raw flow
objects. CI output separates failing packages from non-blocking alerts.

See [DSH acceptance](../../docs/DSH-ACCEPTANCE.md) for the packed SDK,
plugin manager, CLI and independent development-core checks. See
[scanner release management](../../vendor/README.md) for the pin and archive
verification process.
