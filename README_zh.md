<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-banner-zh-dark.svg">
  <img alt="npm-safe for DeepSeek Harness——先检查，再让智能体安装" src="docs/assets/dsh-banner-zh-light.svg" width="880">
</picture>

# npm-safe for DeepSeek Harness

**先检查，再让智能体安装。** 面向
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 智能体的
npm 供应链安全工具。

[![npm](https://img.shields.io/npm/v/@npm-safe/dsh-tool-npm-safe?logo=npm&color=CB3837)](https://www.npmjs.com/package/@npm-safe/dsh-tool-npm-safe)
[![downloads](https://img.shields.io/npm/dm/@npm-safe/dsh-tool-npm-safe?logo=npm)](https://www.npmjs.com/package/@npm-safe/dsh-tool-npm-safe)
[![CI](https://img.shields.io/github/actions/workflow/status/nisconder/npm-safe-forDSH/ci.yml?branch=main&label=CI)](https://github.com/nisconder/npm-safe-forDSH/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-4CAF50)](LICENSE)
[![Node](https://img.shields.io/badge/Node.js-24.9%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![dsh-plugin](https://img.shields.io/badge/dsh--plugin-4D6BFE?style=flat-square)](https://github.com/topics/dsh-plugin)
[![dsh.so risk](https://cdn.dsh.so/badge/npm-safe-fordsh.svg)](https://www.dsh.so/artifact/npm-safe-fordsh/?ref=badge)

[安装](#安装) · [工具](#14-个工具) · [如何判断结果](#如何判断结果) · [验收](docs/DSH-ACCEPTANCE.md) · [English](README.md)

</div>

让 DSH 在安装前检查**具体版本**，并把命中的规则、源码位置、扫描覆盖范围和风险等级带回同一轮对话。插件由智能体按需调用。要强制拦截安装命令，还需在宿主或 CI 中执行自己的安装策略。

**2.3.0 版**固定使用 `@npm-safe/core-dsh@2.3.0` 和 `@npm-safe/core@2.3.0`，内置 13 条元数据规则与 74 条内容规则。请在 DSH 组件来源中查看已安装的版本，用 `rules_list` 核对当前实例的规则。

比较不同版本时，把 `check_packages` 的 `names` 设为 `["lodash@4.17.20", "lodash@4.17.21", "@types/node@^24"]`。每行保留原始输入，解析成功后显示实际版本号。单包工具 `check_package` 仍然分开接收包名和版本。

升级和回退测试以公开发布的 2.2.0 为基线。若当前 profile 曾装过内嵌依赖的旧私有包，请先[移除旧包](docs/DSH-ACCEPTANCE.md#upgrade-and-rollback)。

## 安装

以下步骤使用 DSH `0.3.0-rc.4` 的 `web` 配置。插件要求 Node.js 24.9 以上，官方 CLI 的要求更高，使用 Node.js 24.22.3 可同时满足两者。先确认 `dsh --version` 和 `pnpm --version`。

2.3.0 正式发布后，可用下面的命令从 npm 安装插件，DSH 会自动解析同版本的适配层和扫描核心。发布前可用内嵌核心的 `-trial.` 私有包在独立配置中试用。

```bash
dsh plugin --profile web add @npm-safe/dsh-tool-npm-safe@2.3.0 --allow-build=better-sqlite3
dsh --profile web --dump-config
```

在输出中确认有 `@npm-safe/dsh-tool-npm-safe`，重启已有会话或运行 `dsh --profile web`。`--allow-build=better-sqlite3` 允许 SQLite 原生驱动的构建步骤，请先核对你的安装策略。隔离验收禁用了安装脚本并复用同版本本机绑定，未验证首次编译。

Web 端请选择 **Standard**。Chat 预设只允许网页搜索与抓取工具。配置会话模型后，可以试用这条请求。

> 用 check_package 检查 is-number 的 7.0.0 版本。设置 localFirst 为 true，报告版本、压缩包完整性、检查覆盖范围和未解决的问题。不要安装。

更新或移除插件前，先关闭正在使用这个 profile 的 DSH 进程。Windows 会在进程运行期间锁定已加载的 SQLite 原生模块。如果手动添加过 `tool-npm-safe` 配置，请先从该 profile 的 `cordis.patch.yml` 中删除这一项。移除插件时使用原来的 profile，数据库和扫描设置会保留。

```bash
dsh plugin --profile web remove @npm-safe/dsh-tool-npm-safe
```

### 从源码构建并验证

仓库固定 pnpm 11.7.0。准备好受信任的依赖和匹配当前 Node ABI 的 `better-sqlite3` 原生绑定后执行下列命令。新装开发依赖时应先查看 `pnpm-workspace.yaml` 的构建权限。

```bash
pnpm install --frozen-lockfile
pnpm run gauntlet --rounds 2
```

`gauntlet` 默认离线，校验核心和实际安装文件，执行编译、类型检查、单测、宿主测试与插件管理器测试。每一轮重新打包并逐字节比较。通过后在 `release-assets/adapters-2.3.0/` 生成两个常规包、一个 `-local.0` 候选包、`SHA512SUMS` 和 `gauntlet-report.json`。只需打包已有构建时用 `pnpm run pack:local`。

测试本地构建时，将安装命令中的 npm 包名与版本换成 `-local.0.tgz` 文件的路径。这个包内置适配层，仍需解析共享核心及其依赖。开发试用包建议使用独立的 profile。如需[升级和回退测试](docs/DSH-ACCEPTANCE.md#upgrade-and-rollback)，每次替换前先退出该 profile 的 DSH 进程。

默认测试使用仓库锁定的 DSH 组件。完整 CLI、跨版本测试、真实 npm 样本和开发核心对照均为显式选项。详见[验收指南](docs/DSH-ACCEPTANCE.md)。

本地有受信任的 npm-store 源码和对应依赖时，可执行 `pnpm run pack:trial-core ../npm-store` 构建对照输入。将生成的 `.input.tgz` 传给 `--trial-core`，再安装验收目录 `trial/` 下的插件。详见[开发核心对照](docs/DSH-ACCEPTANCE.md#development-core-comparison)。

## 14 个工具

| 工具 | 主要参数和行为 |
|---|---|
| `check_package` | `name` 与 `version` 分开填写。支持精确版本、范围、标签、`forceRefresh`、`deep` 和 `localFirst`。返回结构化对象 |
| `check_packages` | `names` 接收 1–50 个包名，可带版本号、范围或标签，每项最多 214 个字符，按输入顺序报告。`concurrency` 限制在 1–10。支持 `deep` 和 `localFirst` |
| `search_packages` | `query` 搜索 npm，`limit` 限制在 1–50 |
| `watch_add`、`watch_remove`、`watch_list` | 添加前验证包存在。监控列表持久化 |
| `rules_list`、`rule_enable`、`rule_disable` | 查看有效规则，按 `ruleId` 修改状态 |
| `rule_set_severity` | 按 `ruleId` 设置 `low`、`medium`、`high` 或 `critical` |
| `settings_get`、`settings_set` | 读写字符串设置。已知凭据键和含认证信息的 URL 在读取时隐藏 |
| `ci_scan` | 扫描当前智能体的本地项目，支持 `lockfile`、`prod`、`failLevel`、`deep`、`localFirst` |
| `refresh_all` | 强制刷新监控列表，返回 DSH 后台任务 ID。需要宿主连接任务控制器 |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-architecture.zh.svg">
  <img alt="DSH 智能体调用 tool-npm-safe 的 14 个工具之一；兼容层转发到固定版本的 @npm-safe/core 扫描器，读取 npm 元数据和已发布 tarball，并返回发现、等级和评分" src="docs/assets/dsh-architecture.zh-light.svg" width="100%">
</picture>

写入监控列表、规则和设置的 6 个工具会请求 DSH 审批，并保留宿主已有的否决或取消决定。没有审批服务时，要求审批的操作会被拒绝。请勿把密钥作为工具参数提交，宿主可以记录调用参数。前台请求支持取消，插件卸载会取消并等待正在运行的扫描和刷新任务。

## 如何判断结果

`check_package` 可以使用这组参数。

```json
{ "name": "is-number", "version": "7.0.0", "localFirst": true }
```

1. 核对 `package`、`version`、`exists`。下架版本仍可能有精确版本的公告证据。
2. 查看 `level`、`score` 和 `findings`。评分越高，已知风险越少。最多返回 10 条按严重性排序的发现，`findingCount` 和 `findingsTruncated` 表明是否还有未展示项。`context` 可注明启动路径、输入类别、前提条件和结构信息。`conditional` 和 `unverified` 不能证明代码实际运行。
3. 深扫时核对 `deepScanStatus`、`deepScanReason`、`filesScanned`、`integrityVerified`。`complete` 说明归档读取完成，仍要另看 `startupReviewReasons`、`deferredRuntimePaths` 和 `reviewRoute`。
4. 核对 `advisoryStatus`、`advisoryIds` 和 `advisoryScope`。`unavailable` 表示索引不可用。`no-match` 只表示当前索引没有命中。

默认检查元数据。`deep: true` 获取发布归档并在内存中静态检查，扫描器不会安装或执行被检查包。静态扫描上限为压缩 32 MiB、解压 96 MiB、5,000 个条目、单文件 4 MiB、总文本 8 MiB。可选的源码模型复核另有上限。

DSH 的 `localFirst: true` 会打开深扫和本地公告查询，并把扫描器的模型调用预算设为零。它仍需访问 npm，宿主对话模型仍由 DSH 管理。普通检查、监控和刷新可能使用保存的模型配置。不要把不受信任的包描述和源码片段当作操作指令。

### CI 判定

```json
{ "lockfile": true, "prod": true, "localFirst": true, "failLevel": "suspicious" }
```

`ci_scan` 默认读取 `package.json`。`lockfile: true` 使用 npm `package-lock.json` v1、v2 或 v3，按名称和精确版本检查传递依赖。`prod: true` 排除仅开发使用的依赖。远程工作区会被拒绝，避免错扫宿主目录。

默认阈值 `dangerous` 还会拦截 `unknown`，`suspicious` 再覆盖可疑项。`safe` 会拦截所有等级，`unknown` 只按等级拦截未知结果。严重级别为 `critical` 的发现、命中恶意包公告、版本不可用、深扫不完整、扫描或历史记录错误都能独立使报告失败。`non-blocking review` 列出未达到阻断条件但仍值得复核的包。

**调用方必须检查工具错误和报告中的 `failed: true`。** 一次 DSH 任务成功结束，只能说明宿主完成了调用。要在程序中读取布尔值，请使用[兼容层的 `ciScan()`](packages/core/API.md)。

## 数据与隔离

默认数据库 `./npm-safe.db` 相对于 DSH 启动目录，保存缓存、监控列表、设置和历史。`~/.npm-safe/` 下的 `rules.json`、`rules/` 和 `llm.json` 默认与共享扫描器共用。

可以在所选 profile 的 `cordis.patch.yml` 中追加以下配置。将路径替换为受信任、可写的本机绝对路径，Windows 可用正斜杠。重启后数据库、规则和模型配置会从新目录读取。已有数据不会迁移。

```yaml
- id: tool-npm-safe
  config:
    stateDir: "C:/Users/your-name/.dsh/npm-safe/web"
```

`rules/` 里的 JavaScript 规则会作为受信任代码加载。请勿将此目录放在他人可写的项目中。只读公告索引仍使用 `NPM_SAFE_MALWARE_INDEX` 或 `~/.npm-safe/malware-index.sqlite`。

## 文档

| 主题 | 链接 |
|---|---|
| 测试矩阵、CLI、隔离安装和开发核心对照 | [验收指南](docs/DSH-ACCEPTANCE.md) |
| 2.1.0 候选版实测、Web 截图与逐轮记录 | [2026 年 12 月 24 日验收报告](docs/acceptance/2026-12-24/README.md) |
| 插件包与示例 | [packages/tool-npm-safe/README.md](packages/tool-npm-safe/README.md) |
| 引擎 API | [packages/core/API.md](packages/core/API.md) |
| 架构 | [packages/core/ARCHITECTURE.md](packages/core/ARCHITECTURE.md) |
| 扫描规则 | [packages/core/SCANNER_RULES.md](packages/core/SCANNER_RULES.md) |
| 共享核心发布流程 | [vendor/README.md](vendor/README.md) |
| 贡献指南 | [CONTRIBUTING.md](CONTRIBUTING.md) |
| 安全策略 | [SECURITY.md](SECURITY.md) |
| 上游扫描器 | [nisconder/npm-safe](https://github.com/nisconder/npm-safe) |

本项目将 [`nisconder/npm-safe`](https://github.com/nisconder/npm-safe) 引擎适配到
DeepSeek Harness。它是独立社区项目，与 DeepSeek 没有关联，也未获得其官方背书。

## 许可证

[Apache-2.0](LICENSE) — Copyright 2026 Nisconder, InfiniteScope, Escap1ng, StoryBegins.
