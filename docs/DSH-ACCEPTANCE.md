# DSH acceptance

[Install](../README.md#install) · [中文安装说明](../README_zh.md) · [Core pin](../vendor/README.md)

See the [2.1.0 candidate report](acceptance/2026-12-24/README.md) for the
host matrix results, Web screenshots and a per-turn record of the separate
browser checks.

## 中文速查

[2026 年 12 月 24 日实测](acceptance/2026-12-24/README.md)包含三轮宿主测试、独立的 Web 界面验收和逐轮记录。

- 默认执行 `pnpm run gauntlet --rounds 2`。它使用仓库锁定的宿主和本机 SQLite 绑定，离线构建、校验、运行测试并比较重复打包的字节。
- `--candidate-cache DIR` 在每个临时宿主中实际安装候选包。`--trial-core FILE` 再对照一份受信任的开发核心。两者都需要准备好的离线缓存。
- 有受信任的本地扫描器源码时，可以先运行 `pnpm run pack:trial-core ../npm-store`。将输出的 `.input.tgz` 作为 `--trial-core` 输入。DSH 安装时请选择验收输出 `trial/` 内的插件包。
- 同时指定 `--cli` 和 `--trial-core` 时，每轮还会在同一个临时 profile 中切换到试用版、切回发布核心版并移除，检查缓存、设置、关注列表与卸载结果。
- `--cli DIR` 使用独立目录中已安装的官方 DSH。`--web` 只开放本机随机端口，验证匿名访问被拒、会话执行和事件历史。`--live-registry` 单独允许读取 `is-number@7.0.0` 的元数据和归档。
- 成功后查看输出目录里的 `gauntlet-report.json` 和 `SHA512SUMS`。开发核心包位于 `trial/`，不参与发布。使用 Web 时选择 Standard。更换或移除插件前先退出该 profile 的 DSH 进程。

## Run the offline suite

Use a checkout with its frozen workspace dependencies installed, pnpm 11.7.0,
Node 24.9 or later, a matching `better-sqlite3` native binding and `tar` on
PATH. Choose a Node version accepted by every external host you add. We used
24.22.3 for the official CLI. The test runner creates and removes temporary
directories, including directory junctions on Windows.

```sh
pnpm run gauntlet --rounds 2 --out ./release-assets/acceptance
```

The first stages compare the release archive, its SHA-512, lockfile and
installed files. They build and typecheck both adapters, run unit and archive
tests, call the facade, and stage packages. Each round re-packs the adapters
and compares bytes with the staging set. Host tests use the public package
entrypoints. The manager tests include a deliberate version mismatch, rollback,
install, runtime resolution, a scan, process exit and removal.

Default tests use the paired packages with a linked scanner. The SDK checks
tool registration, approvals, cancellation, refresh jobs, profile isolation,
scan evidence and CI decisions. It exercises the agent loop with scripted
responses. The manager also checks a single-file installation. For repeatable
local runs use a new output directory and check the command's exit status
before consuming a report.

## Host matrix

| DSH | Cordis | SDK and plugin manager | Official CLI |
|---|---|---|---|
| 0.2.2-rc.3 | 4.1.0 | Local workspaces only | — |
| 0.3.0-rc.4 | 4.2.1 | Locked workspace | Isolated host |
| 0.3.0-rc.5 | 4.2.1 | External fixture | — |
| 0.4.0-alpha.1 | 4.2.2-alpha.3 | External fixture | — |

Repeat `--host DIR` and `--profile-host DIR` for each additional release.
Point each flag at a project root containing installed `node_modules`.
Keep all `@deepseek-ai/dsh-*` packages in each project on the same release.
The workspace host always runs. No flag downloads a DSH distribution.

- The SDK fixture needs `@deepseek-ai/cordis` and the scoped packages
  `dsh-agent-loop-testkit`, `dsh-jobs`, `dsh-jobs-local`, `dsh-tools`,
  `dsh-user-approval` and `dsh-working-directory`.
- The manager fixture also needs `dsh-plugin-manager` and `dsh-app-boot`
  with their peers. Our projects explicitly included `dsh-home-paths`,
  `dsh-official-bundles`, `dsh-package-manifest` and `cordis-plugin-loader`.
- The CLI fixture contains `@deepseek-ai/dsh@0.3.0-rc.4` with its matching
  dependencies. The command uses its declared executable through Node.

## Install the actual single-file candidate

Pass `--candidate-cache DIR` to install the private `-local.0` package
in every selected host. Without this option the test supplies the scanner and
facade via local overrides for paired-package tests. A candidate includes
the adapter facade. Its published scanner and production dependencies must
already be available in the offline store.

Prepare this cache in a disposable directory using the same OS, Node, pnpm
and registry settings as the test. Keep its `PNPM_HOME` at `DIR/pnpm` and
`XDG_CACHE_HOME` at `DIR/cache`. Use `pnpm run pack:local` after building to
obtain the candidate. In a separate staging project, declare that exact
tarball as a `file:` dependency and set these workspace options.

```yaml
packages:
  - .
nodeLinker: hoisted
autoInstallPeers: false
ignoreScripts: true
```

Populate the store and metadata cache from the reviewed dependency graph in
that staging project. A lockfile-only resolution and a frozen install with
scripts disabled are separate preparation steps. Restore the original
environment before running the suite. The gauntlet requests offline installs
only and fails on a cache miss. A private trial uses the same production
dependency set.

The verifier checks the installed plugin, embedded facade and scanner files
against their expected bytes. It checks the facade's actual ESM resolution,
the SQLite package path and version, then copies a matching prebuilt native
binding into the disposable installation. No install scripts run in the
test hosts. First-time native compilation needs separate validation.

## Official CLI and profiles

```sh
pnpm run gauntlet --cli ./fixtures/cli --candidate-cache ./fixtures/store --web --rounds 2
```

Every CLI suite uses its own temporary home, DSH configuration, database,
advisory index and project. Only a small allowlist of environment variables
is inherited. It runs `plugin add`, checks `--dump-config`, loads the
plugin, runs the selected checks, removes the plugin and compares each stock
configuration with its original output.

| Surface | Evidence |
|---|---|
| Native tools | A packed layer starts in the official CLI, returns scan evidence, rejects and accepts mutations and handles a job |
| Headless | JSON events include a deep scan and a rejected write. A second process resumes the session and reads the unchanged setting |
| ACP | A protocol client starts a session, denies a permission request and checks the resulting turn |
| SDK | JSON-RPC calls check a release and a project. Deny, allow once and deny again are verified through subsequent reads |
| SDK presets | Standard repeats the full turn. Chat hides plugin tools. Minimal and Cordis expose the scan. PTC calls the scanner through `run_code` |
| Web | Configuration recovery always runs. `--web` also boots `127.0.0.1` on port 0 with `--no-open`, checks anonymous HTTP 401 and runs a Standard turn through the Web session controller. Live and persisted tool event sequence numbers must agree |

The SDK and Web preset files must agree after removal of comment lines.
The programmatic tool check uses the DSH read-only sandbox with the Node
API disabled and tests nested approval. The conversation provider is a
deterministic local stream. There is no external model request, interactive
browser, logged-in Web client or editor in these tests.

By default the registry is a local fixture. `--live-registry` requires
`--cli` and permits one exact npm metadata and tarball pair. The native
probe checks `is-number@7.0.0`, a complete scan, nonzero file coverage
and verified integrity. The sample is never installed or executed.

## Development core comparison

From a trusted local scanner checkout with its own compiler and dependencies
already installed, prepare the input with the following command.

```sh
pnpm run pack:trial-core ../npm-store
```

This compiles the current source tree to a temporary directory, including
uncommitted source edits. It uses the scanner's TypeScript, emits LF, skips
source maps, normalizes the license and selects the same runtime files as
the trial packer. The original build directory stays untouched. The private
`.input.tgz` in `release-assets/trial-input/` is an input to the command
below. Install the resulting plugin under `trial/` in DSH.

Use only a reviewed `@npm-safe/core` tarball built from trusted source.
The test executes the scanner. Its dependencies and license must agree with
the pin, and the archive must include `LICENSE`, `dist/index.js` and
`dist/index.d.ts`. The trial packer selects runtime and type files, omits
the CLI and source maps, and records the source archive's full SHA-512 in
`trial/trial-core.json`. The private plugin and scanner carry a digest
suffix so two builds with an identical upstream version remain distinct.

```sh
pnpm run gauntlet --candidate-cache ./fixtures/store --trial-core ./fixtures/core.tgz --cli ./fixtures/cli --web --rounds 2 --out ./release-assets/comparison
```

The suite runs the pinned and trial candidates separately on each host.
Each host records `structuralControl` for a synthetic package with two
placeholder dependencies. A scanner with `content-dependency-padding`
must return structured evidence including the dependency count. A different
rule inventory can legitimately give a different result. This fixture
checks attribution and transport. It provides no estimate of detection accuracy across the registry.

For quick iteration, `pnpm run test:host --dev-core DIR` or
`pnpm run test:profile --dev-core DIR` can link a compiled scanner directory
directly. Linked development checks cannot verify release bytes.

### Upgrade and rollback

Using both `--cli` and `--trial-core` adds a round trip on the same
disposable profile in each round. To repeat just this test against the
comparison output after building the adapters, run the following command.

```sh
pnpm run test:upgrade ./fixtures/cli --candidate-cache ./fixtures/store --trial-core ./fixtures/core.tgz --verify-packs ./release-assets/comparison
```

The official CLI installs the pinned candidate, replaces it with the trial,
and replaces the trial with the pinned candidate again. Each step verifies
the installed files and starts a new process. All three share a scanner
database. Saved settings and watches must survive. The second and third
checks reuse cached metadata without `forceRefresh`. An immutable synthetic
tarball keeps its original integrity value between processes. Each result
must agree with its fresh-install control. Finally the CLI removes the plugin
and the test confirms the original profile configuration and retained data.

## Read the result

The output contains two standard adapter tarballs, a private single-file
candidate, `SHA512SUMS` and `gauntlet-report.json`. When requested, the
private trial has its own subdirectory and checksum list. Only the two
standard packages belong in the registry release workflow.

Inspect the Node version, `hostInstall`, `cli`, DSH and Cordis versions,
per-round pass/skip counts and hashes. CLI records also include SDK call
and approval counts and any live registry evidence. The older 0.2.2-rc.3
host lacks remote workspace selection. Only that capability check can skip.
A successful report describes this exact set of hosts and package bytes.
It does not imply a public release or a run of remote CI.
