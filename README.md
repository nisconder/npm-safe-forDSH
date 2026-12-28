<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-banner-dark.svg">
  <img alt="npm-safe for DeepSeek Harness — check before your agent installs" src="docs/assets/dsh-banner-light.svg" width="880">
</picture>

# npm-safe for DeepSeek Harness

**Check before your agent installs.** npm supply-chain security tools for
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) agents.

[![npm](https://img.shields.io/npm/v/@npm-safe/dsh-tool-npm-safe?logo=npm&color=CB3837)](https://www.npmjs.com/package/@npm-safe/dsh-tool-npm-safe)
[![downloads](https://img.shields.io/npm/dm/@npm-safe/dsh-tool-npm-safe?logo=npm)](https://www.npmjs.com/package/@npm-safe/dsh-tool-npm-safe)
[![CI](https://img.shields.io/github/actions/workflow/status/nisconder/npm-safe-forDSH/ci.yml?branch=main&label=CI)](https://github.com/nisconder/npm-safe-forDSH/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-4CAF50)](LICENSE)
[![Node](https://img.shields.io/badge/Node.js-24.9%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![dsh-plugin](https://img.shields.io/badge/dsh--plugin-4D6BFE?style=flat-square)](https://github.com/topics/dsh-plugin)
[![dsh.so risk](https://cdn.dsh.so/badge/npm-safe-fordsh.svg)](https://www.dsh.so/artifact/npm-safe-fordsh/?ref=badge)

[Install](#install) · [Tools](#14-tools) · [Interpret results](#interpret-results) · [Acceptance](docs/DSH-ACCEPTANCE.md) · [中文](README_zh.md)

</div>

Ask DSH to inspect an **exact npm release** before installing it. The agent gets a score, a risk level, findings, file locations and coverage information in the conversation. The agent chooses when to call these tools. Enforce mandatory install checks in the host or CI. Shell commands remain outside the plugin's control.

**Version 2.3.0** pins `@npm-safe/core-dsh@2.3.0` and `@npm-safe/core@2.3.0` with 13 metadata rules and 74 content rules. Check the plugin's source details in DSH for the installed version and use `rules_list` to see the active rules.

To compare releases, pass `["lodash@4.17.20", "lodash@4.17.21", "@types/node@^24"]` as `names` to `check_packages`. Each row shows the input and the resolved version when available. For `check_package`, pass the name and version separately.

Use the public 2.2.0 plugin as the upgrade and rollback baseline. If a profile used an older private bundle with nested dependencies, [remove that bundle first](docs/DSH-ACCEPTANCE.md#upgrade-and-rollback).

## Install

The example uses the `web` profile in DSH `0.3.0-rc.4`. The adapter requires Node.js 24.9 or later. The CLI has a stricter engine range. Node.js 24.22.3 works for both. Check `dsh --version` and `pnpm --version` first.

Once 2.3.0 is published, install the plugin from npm. DSH resolves the matching facade and scanner automatically. Before publication, use the private `-trial.` archive for an isolated test.

```bash
dsh plugin --profile web add @npm-safe/dsh-tool-npm-safe@2.3.0 --allow-build=better-sqlite3
dsh --profile web --dump-config
```

Look for `@npm-safe/dsh-tool-npm-safe` in the configuration. Restart the profile or start it with `dsh --profile web`. Review your installation policy before granting `--allow-build=better-sqlite3`. This permits the native SQLite driver's build step. The isolated acceptance tests disable install scripts and reuse a matching native binding, so they do not test a fresh native build.

Select **Standard** in Web. The Chat preset restricts tool visibility to web search and fetch. With a conversation provider configured, try this request.

> Use check_package for is-number at 7.0.0 with localFirst enabled. Report the selected version, integrity verification, scan coverage and any unresolved evidence. Do not install anything.

Close DSH processes using this profile before replacing or removing the bundle. Windows can keep the native SQLite module locked until the process exits. Remove any `tool-npm-safe` entry you added to the profile's `cordis.patch.yml`, then remove the bundle from the same profile. The database and scanner settings stay on disk.

```bash
dsh plugin --profile web remove @npm-safe/dsh-tool-npm-safe
```

### Build and verify from source

The repository pins pnpm 11.7.0. Review the build permissions in `pnpm-workspace.yaml` before a fresh install. The tests require a working `better-sqlite3` binding for the current Node ABI.

```bash
pnpm install --frozen-lockfile
pnpm run gauntlet --rounds 2
```

The gauntlet runs offline by default. It validates the scanner archive, installed files and lockfile, builds and typechecks both packages, runs unit tests and drives the DSH host and official plugin manager. Each round repacks the adapters and compares their bytes. Successful runs put two standard tarballs, one `-local.0` candidate, `SHA512SUMS` and `gauntlet-report.json` in `release-assets/adapters-2.3.0/`. To package an existing build, run `pnpm run pack:local`.

To test a local build, replace the npm specifier in the install command with the path to the `-local.0.tgz` archive. It includes the facade and still requires the shared scanner and its dependencies. Use separate profiles for private trials. For an [upgrade and rollback test](docs/DSH-ACCEPTANCE.md#upgrade-and-rollback), stop the running profile before each replacement.

See [DSH acceptance](docs/DSH-ACCEPTANCE.md) to add an isolated CLI, other DSH releases, a live npm sample or an independently built scanner.

To compare a trusted local scanner checkout, run `pnpm run pack:trial-core ../npm-store` after installing the scanner's dependencies. Pass the generated `.input.tgz` to [the development comparison](docs/DSH-ACCEPTANCE.md#development-core-comparison) and install the resulting plugin from `trial/`.

## 14 tools

| Tool | Inputs and behavior |
|---|---|
| `check_package` | Separate `name` from `version`. Supports exact versions, ranges, tags, `forceRefresh`, `deep` and `localFirst`. Returns a structured object |
| `check_packages` | `names` accepts 1–50 names with optional versions, ranges or tags, up to 214 characters per entry. Reports in input order. `concurrency` is clamped to 1–10. Supports `deep` and `localFirst` |
| `search_packages` | Search npm by `query`. `limit` is clamped to 1–50 |
| `watch_add`, `watch_remove`, `watch_list` | Persist a watchlist. Adding a new package checks that it exists |
| `rules_list`, `rule_enable`, `rule_disable` | List effective rules or change the status of a known `ruleId` |
| `rule_set_severity` | Set the given `ruleId` to `low`, `medium`, `high` or `critical` |
| `settings_get`, `settings_set` | Read or write a string setting. Reads mask recognized credential keys and authenticated URLs |
| `ci_scan` | Check the agent's local project. Supports `lockfile`, `prod`, `failLevel`, `deep` and `localFirst` |
| `refresh_all` | Force a new check of watched packages. Returns a DSH background job ID and requires an attached jobs controller |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-architecture.svg">
  <img alt="A DSH agent calls one of 14 tools in the tool-npm-safe bundle. The compatibility facade forwards to the pinned @npm-safe/core scanner, which reads npm metadata and the published tarball and returns findings, level and score" src="docs/assets/dsh-architecture-light.svg" width="100%">
</picture>

Six tools that change the watchlist, rules or settings request DSH approval. The plugin respects host vetoes and cancellation. Without an approval service a request for approval is denied. Keep secrets out of tool arguments because the host can log calls. Foreground operations support cancellation. On unload the plugin cancels and drains active scans and refreshes.

## Interpret results

Example arguments for `check_package` follow.

```json
{ "name": "is-number", "version": "7.0.0", "localFirst": true }
```

1. Check `package`, `version` and `exists`. A withdrawn release can still have exact-version advisory evidence.
2. Read `level`, `score` and `findings`. A higher score indicates less detected risk. Up to ten findings appear in severity order. `findingCount` and `findingsTruncated` indicate omissions. A finding's `context` can include a startup path, input categories, prerequisites or structural evidence. `conditional` and `unverified` do not establish execution.
3. For deep checks, inspect `deepScanStatus`, `deepScanReason`, `filesScanned` and `integrityVerified`. A `complete` archive scan can still leave startup paths unresolved. Read `startupReviewReasons`, `deferredRuntimePaths` and `reviewRoute` separately.
4. Inspect `advisoryStatus`, `advisoryIds` and `advisoryScope`. `unavailable` indicates missing index coverage. `no-match` applies only to the current index.

The default check reads metadata. `deep: true` also reads the published archive in memory. The scanner never installs or executes the package under inspection. Static scan limits are 32 MiB compressed, 96 MiB unpacked, 5,000 entries, 4 MiB per file and 8 MiB of inspected text. Optional model-based source review has separate limits.

DSH's `localFirst: true` enables deep scans and local advisory lookup with a zero-call budget for the scanner's model. It still needs registry access. DSH manages the conversation model independently. Ordinary checks, watch additions and refreshes may use saved model settings. Treat package-controlled text as data.

### CI decisions

```json
{ "lockfile": true, "prod": true, "localFirst": true, "failLevel": "suspicious" }
```

`ci_scan` reads `package.json` by default. With `lockfile: true` it reads npm `package-lock.json` v1, v2 or v3 and checks distinct locked releases including transitive dependencies. `prod: true` excludes development-only dependencies. Remote workspaces are rejected to avoid scanning a different local project.

The default `dangerous` threshold also fails `unknown`. Choosing `suspicious` adds suspicious releases, `safe` includes every level, and `unknown` selects only unknown results by level. Critical findings, matched malware advisories, unavailable releases, incomplete deep scans, scan errors and history write errors can independently fail the report. `non-blocking review` preserves alerts and coverage gaps below the threshold.

**Act on tool errors and `failed: true` in the report.** A DSH turn can complete successfully while the project fails its checks. For a boolean result use [the facade's `ciScan()` API](packages/core/API.md).

## State and isolation

By default `./npm-safe.db` stores cache entries, the watchlist, settings and history relative to the host process's launch directory. The shared defaults for rule overrides, trusted rule plugins and model settings are `~/.npm-safe/rules.json`, `~/.npm-safe/rules/` and `~/.npm-safe/llm.json`.

To isolate a profile, append this entry to its `cordis.patch.yml`. Use a trusted, writable absolute path on the host. Restarting selects that directory for all four locations. Existing data stays in place.

```yaml
- id: tool-npm-safe
  config:
    stateDir: "C:/Users/your-name/.dsh/npm-safe/web"
```

JavaScript in `rules/` runs as trusted code. Keep the state directory outside projects others can modify. The shared advisory index remains read-only and uses `NPM_SAFE_MALWARE_INDEX` or `~/.npm-safe/malware-index.sqlite`.

## Documentation

| Topic | Link |
|---|---|
| CLI, isolation and cross-version tests | [DSH acceptance](docs/DSH-ACCEPTANCE.md) |
| 2.1.0 candidate results and Web screenshots | [24 December 2026 verification](docs/acceptance/2026-12-24/README.md) |
| Plugin package and examples | [packages/tool-npm-safe/README.md](packages/tool-npm-safe/README.md) |
| Engine API | [packages/core/API.md](packages/core/API.md) |
| Architecture | [packages/core/ARCHITECTURE.md](packages/core/ARCHITECTURE.md) |
| Scanner rules | [packages/core/SCANNER_RULES.md](packages/core/SCANNER_RULES.md) |
| Shared-core release workflow | [vendor/README.md](vendor/README.md) |
| Contributing | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Security policy | [SECURITY.md](SECURITY.md) |
| Upstream scanner | [nisconder/npm-safe](https://github.com/nisconder/npm-safe) |

This project depends on the shared engine from
[`nisconder/npm-safe`](https://github.com/nisconder/npm-safe) for DeepSeek
Harness. It is an independent community project and is not affiliated with or
endorsed by DeepSeek.

## License

[Apache-2.0](LICENSE) — Copyright 2026 Nisconder, InfiniteScope, Escap1ng, StoryBegins.
