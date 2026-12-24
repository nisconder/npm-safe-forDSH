# DSH 2.1.0 candidate verification · 24 December 2026

[Run the suite](../../DSH-ACCEPTANCE.md) · [Web turn ledger](turns.csv) · [Adapter source](https://github.com/nisconder/npm-safe-forDSH/tree/54cabf3ca110b89e4421ff5c5174b1907eede256)

**The pinned candidate passed all three host rounds.** Each round included
a private scanner comparison and an upgrade followed by a rollback.
A separate browser session confirmed that DSH Web showed the scanner's
verdict, requested approval before writes and restored the 14 tools after
the plugin was re-enabled and the profile restarted.

本轮在 Windows 上完成三轮宿主测试和 66 轮 Web 交互。公开候选包使用
`@npm-safe/core@2.1.0`。R33 仅作隔离对照。下表与截图记录同一合成样本
在两种核心下的结果，不能用于估算真实检出率。[逐轮记录](turns.csv)保留了
审批拒绝、参数错误和工具不可用的对照组。

## What changed with the scanner

Both installs used the adapter at [`54cabf3`](https://github.com/nisconder/npm-safe-forDSH/commit/54cabf3ca110b89e4421ff5c5174b1907eede256)
on Windows x64 with Node 24.22.3, pnpm 11.7.0 and DSH Web 0.3.0-rc.4.
The DSH source panel identifies the installed build. The README badge
follows the version on npm.

| Check | Pinned core 2.1.0 | Private R33 comparison |
|---|---|---|
| Single-file plugin | `2.1.0-local.0` | `2.1.0-trial.redc746e02071` |
| Installed files verified | 649 | 372 |
| Rules shown by DSH | 59 | 80 |
| [Placeholder fixture](../../../scripts/host/registry-fixture.mjs) | [safe · 100/100](pinned-scan.jpg) | [suspicious · 85/100](trial-scan.jpg) |
| Two-dependency project, `failLevel=suspicious` | Passed | Blocked |
| Clean project before and after switching | Passed twice | Passed twice |
| Corrupt tarball / missing entry | Dangerous / unknown | Dangerous / unknown |
| Unavailable release with advisory / missing package | Dangerous / unknown | Dangerous / unknown |

The placeholder contains two unused runtime dependencies. Only the trial
returned `filler-log` and the count of two. This checks that DSH carries a
scanner decision through to the user and the CI result. The comparison
scanner is a separate, private input. It is outside the release pin.

<details>
<summary>Compare the same package in Standard mode</summary>

**B1-01 · Pinned** — the tool returned zero findings.

![Standard mode showing a safe result and verified integrity](pinned-scan.jpg)

**T1-01 · Trial** — the tool returned a file location and two unused dependencies.

![Standard mode showing the placeholder finding and its location](trial-scan.jpg)

</details>

## Browser checks

Computer Use drove the stock Web interface in an isolated profile. The
provider used scripted responses, synthetic registry fixtures and a local
advisory index. No inspected package was installed or executed. The browser
run made no external inference or live registry requests.

| Check | Observation | Turns |
|---|---|---|
| Tool visibility | Standard, Minimal and Create (Cordis) could scan directly. Chat hid the tools. PTC exposed the scan through [`run_code`](ptc.jpg). | B1-10–13, T1-13–16, B2-01, T2-01 |
| Approval scope | [Deny](approval.jpg), allow once, deny again. Readback went from unset to green and stayed green after reload. A nested PTC denial also left its key unset. | T1-02–05, T2-02 |
| Workspace selection | Switching between two registered projects changed the scanned manifest. Returning to the original session restored the initial verdict. | B2-02–04, T2-03–05 |
| Watch and refresh | The job finished with one refresh. A denied removal kept the watch. An approved removal cleared it. | T2-12–15 |
| Rule changes | All three writes were denied. The rule stayed enabled at its previous severity. Only rejection paths were exercised in Web. | T2-16–17 |
| Disable and restore | An existing session lost all 14 tools after restart and regained the same set after another restart. The setting survived. Overwriting it required approval again. | L1–L3 |

<details>
<summary>Inspect the approval, programmatic scan and restart</summary>

![DSH asking whether to permit a single settings write](approval.jpg)

![Structured scan result in PTC and a warning about partial file sandbox enforcement](ptc.jpg)

![Restored tools, successful scan and unchanged setting after a refused overwrite](restart.jpg)

</details>

### Reading the [ledger](turns.csv)

The 44 scenarios covered 66 completed turns in seven process runs.
`B` denotes the pinned build, `T` the trial and `L` the trial's restart
sequence. Position is the call order within a turn. Six rows at position
zero show an unavailable direct tool. The remaining 75 rows pair a call
with a result, including 71 direct calls covering all 14 plugin tools,
three `run_code` calls and one `job_output`.

The 11 expected tool errors comprised seven denials, two workspaces
without a manifest and two invalid package names. A CI result of
`blocked` is a successful tool response. The nested PTC denial is
recorded on its successful outer call. The ledger retains only tool names,
outcomes and selected fixture observations. Raw prompts, paths, session
identifiers and private archives stay local.

## Recheck the candidate

1. Follow the [offline setup](../../DSH-ACCEPTANCE.md#run-the-offline-suite)
   and run `pnpm run gauntlet --rounds 2`. Compare the three hashes below
   with the generated `SHA512SUMS`.
2. For the extended run, prepare the [additional hosts](../../DSH-ACCEPTANCE.md#host-matrix),
   [offline cache](../../DSH-ACCEPTANCE.md#install-the-actual-single-file-candidate)
   and a [separate development core](../../DSH-ACCEPTANCE.md#development-core-comparison).
   The automated `--web` probe covers HTTP authentication and the session
   controller. The browser steps above require a separate Web session.
3. In a disposable profile with a local fixture provider, select Standard,
   inspect `fixture-placeholder@1.0.0`, and check the tool result.
   Repeat the approval and restart steps in the same session. Use separate
   profiles for scanner comparisons. The exact R33 result requires the
   original private scanner input.

The extended run passed 95 unit and five archive tests before the host
rounds. **Each of three rounds passed 187 checks with zero failures and
two skips.** Only DSH 0.2.2-rc.3 lacked remote workspace selection, once
per scanner. DSH 0.3.0-rc.4, 0.3.0-rc.5 and 0.4.0-alpha.1 ran the full SDK
and manager checks. The 0.3.0-rc.4 CLI also exercised headless, SDK, ACP,
PTC, Web, profile recovery and the live `is-number@7.0.0` integrity check.

<details>
<summary>Adapter SHA-512 digests at 54cabf3</summary>

```text
10796058a657d8c0d784c788a88e9b1a375ac18f407dd05bb3bb15d5c5eec4c099187711af2f5d056c3af590cf38bf6243c0665239ddb92a10d94b6882f9f490  npm-safe-core-dsh-2.1.0.tgz
e678863702f0ef266690cd1d5bc598936f7b11734ea4ac41a61902680b299cae7ff03047ec48b71855c169bf33d55726cff3d2ef718c245afd3f9481a970a267  npm-safe-dsh-tool-npm-safe-2.1.0.tgz
dd6c637741535eb1bcbdf0623e3299b6d1661f7e0ca5e3d160d9575f1e3cff0e239402f8d6787edb2c52b6a845c5c18cd2f3e34884f9cbb49c38b08899165fd5  npm-safe-dsh-tool-npm-safe-2.1.0-local.0.tgz
```

</details>

**Limits.** Installation scripts were disabled and a matching
`better-sqlite3@12.11.1` binding was reused. Fresh native compilation and
autonomous model routing remain untested. Hot reload was disabled during
the browser checks. Windows reported partial file sandbox enforcement
in PTC. The embedded browser did not open the native folder picker, so
workspace switching used pre-registered projects.
