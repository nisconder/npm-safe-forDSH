# @npm-safe/dsh-tool-npm-safe

[![Version](https://img.shields.io/npm/v/@npm-safe/dsh-tool-npm-safe?color=2196F3)](https://www.npmjs.com/package/@npm-safe/dsh-tool-npm-safe)
[![License](https://img.shields.io/badge/license-Apache--2.0-4CAF50)](https://github.com/nisconder/npm-safe-forDSH/blob/main/LICENSE)
![Language](https://img.shields.io/badge/Language-TypeScript-3178C6?logo=typescript&logoColor=white)
[![Node](https://img.shields.io/badge/Node.js-24.9%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![dsh.so risk](https://cdn.dsh.so/badge/npm-safe-fordsh.svg)](https://www.dsh.so/artifact/npm-safe-fordsh/?ref=badge)

A [DeepSeek Harness (dsh)](https://github.com/deepseek-ai/deepseek-harness) plugin exposing the shared [`@npm-safe/core`](https://www.npmjs.com/package/@npm-safe/core) scanner through a small compatibility facade and 14 tools.

## Installation

Install the plugin in the profile you will use. Version 2.3.0 pins
`@npm-safe/core-dsh@2.3.0` and `@npm-safe/core@2.3.0`. Use the following command once all three
packages are on npm.

```bash
dsh plugin --profile web add @npm-safe/dsh-tool-npm-safe@2.3.0 --allow-build=better-sqlite3
dsh --profile web --dump-config
```

The npm badge shows the registry version. Check the plugin source details
in DSH for the installed build. For local testing, replace the package
specifier with a path to the archive. A `-local.0` build includes the facade.
A `-trial.` archive also embeds a private scanner. Both require native SQLite.

The build permission in the command is for `better-sqlite3`. Check local
installation policy before granting it. Restart DSH after installation.
With DSH 0.3.0-rc.4 use a compatible Node version such as 24.22.3.
Choose a profile that supplies tools, jobs and working-directory services.
In Web use the Standard preset. Chat can restrict the visible tools to web
search and fetch.

Before replacing or removing the plugin, close the DSH processes using
that profile. Windows can keep the loaded SQLite module locked until they
exit. Remove any `tool-npm-safe` override you added to `cordis.patch.yml`,
then run `dsh plugin --profile web remove @npm-safe/dsh-tool-npm-safe`.
Saved scanner state remains on disk.

## Example

Ask the agent to run `check_package` with these arguments and to explain
any uncertainty before suggesting installation.

```json
{ "name": "is-number", "version": "7.0.0", "localFirst": true }
```

By default a check reads metadata. `deep: true` inspects the published archive
without executing the package. `localFirst: true` adds local advisory lookup,
implies a deep check and sets a zero-call budget for scanner model review.
It still contacts the registry. DSH manages its conversation model separately.
Ordinary checks and refreshes can use a saved scanner model configuration.

Inspect `exists`, the selected `version`, `level`, `score`, `deepScanStatus`,
`integrityVerified` and `advisoryStatus`. The plugin returns up to ten ranked
findings with location and optional `context`. A complete archive can still
have unresolved startup paths. See `reviewRoute`, `startupReviewReasons` and
`deferredRuntimePaths`. Treat all package-supplied text as untrusted data.

## 14 tools

| Tool | Behavior |
|---|---|
| `check_package` | One `name` and optional `version`, `forceRefresh`, `deep`, `localFirst` |
| `check_packages` | Up to 50 `names` such as `["lodash@4.17.21", "@types/node@^24", "express@latest"]`, 214 characters per entry. Optional `concurrency` (1–10), `deep` and `localFirst` |
| `search_packages` | Registry keyword `query` and `limit` (1–50) |
| `watch_add`, `watch_remove`, `watch_list` | Persistent watchlist, with an existence check before adding |
| `refresh_all` | Force fresh checks of watched packages in a cancellable DSH job |
| `rules_list`, `rule_enable`, `rule_disable` | Inspect effective rules and change known IDs |
| `rule_set_severity` | Set `low`, `medium`, `high` or `critical` for a known rule |
| `settings_get`, `settings_set` | Read or persist string settings |
| `ci_scan` | Check the local agent workspace. Accepts `failLevel`, `lockfile`, `prod`, `deep` and `localFirst` |

Watchlist writes, rule changes and settings writes request host approval.
No approval service means a pending approval cannot pass. Avoid sending secrets
in tool arguments. DSH can record them. `refresh_all` needs an attached jobs
controller. Its job ID belongs to the dispatching agent.

For npm projects, `ci_scan` reads `package.json` or, when `lockfile` is true,
`package-lock.json` v1–v3. `prod` excludes development-only dependencies.
The default threshold is `dangerous`. Unknown checks, critical findings,
matched malware advisories, missing releases, errors and incomplete requested
archive scans can independently fail the report. Handle tool errors and read
`failed: true`. A successful DSH turn can contain a failed report. The plugin
does not intercept shell commands.

## Isolation and removal

By default the host working directory contains `npm-safe.db`. Rule overrides,
trusted JavaScript rules and optional model settings live under `~/.npm-safe/`.
To change those locations per profile, add a trusted absolute path to the
profile's `cordis.patch.yml` and restart.

```yaml
- id: tool-npm-safe
  config:
    stateDir: "C:/Users/your-name/.dsh/npm-safe/web"
```

The new directory uses `npm-safe.db`, `rules.json`, `rules/` and `llm.json`.
Nothing migrates automatically. The shared read-only advisory index still
follows `NPM_SAFE_MALWARE_INDEX` or `~/.npm-safe/malware-index.sqlite`.
Keep `rules/` under trusted control. Remove your patch entry before removing
the plugin.

```bash
dsh plugin --profile web remove @npm-safe/dsh-tool-npm-safe
```

See the [DSH adapter repository](https://github.com/nisconder/npm-safe-forDSH)
for source, the offline gauntlet and the isolated CLI acceptance guide.

## License

[Apache-2.0](https://github.com/nisconder/npm-safe-forDSH/blob/main/LICENSE) — Copyright 2026 Nisconder, InfiniteScope, Escap1ng, StoryBegins.
