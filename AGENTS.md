# DSH 适配层协作

- `packages/core` 是共享扫描器的兼容层，`packages/tool-npm-safe` 负责 DSH 工具和注册。检测逻辑在上游核心维护。
- 更改宿主兼容范围时，同步核对 `engines.dsh` 与对应的 DSH peers。Cordis 和开发测试宿主有独立版本。保留已有支持范围，声明兼容前用对应宿主实测。
- 按根目录 packageManager 固定的 pnpm 运行 `pnpm run lint` 和 `pnpm run check:core`。涉及打包或公开 API 时再执行 `pnpm run gauntlet`。完整宿主、升级和 CLI 实测按 CONTRIBUTING.md 区分结果。
- 核心归档固定在 vendor，核对时使用 `--check`。不要将本地试验包、调试缓存或真实凭证混入正式制品。
