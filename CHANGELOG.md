# Changelog

## 2.3.0

- Pin both adapters to `@npm-safe/core@2.3.0` with 13 metadata and 74
  content rules. A corroborated security holding notice now prompts
  review. Deep scans can identify packaged credentials without printing
  their values and flag direct installation of bundled executables.
- Verify upgrades from the three published 2.2.0 packages and rollback
  on a shared profile. Recheck the holding notice and the existing
  dependency-padding finding after each restart with cached metadata.

## 2.2.0 - 2026-12-25

- Pin both adapters to the published 2.2.0 scanner with 12 metadata rules
  and 68 content rules. Compare versions, tags and ranges in one ordered
  `check_packages` call. Validate every target before scheduling any checks.

- Keep adapter declarations on package-local imports in private trials.
  Carry the reviewed SQLite declaration dependency from the 2.2.0 SDK.
- Show up to eight startup review details, including the affected phase,
  truncated field count and conditional destinations. Keep raw inputs out
  of the summary. Include deferred paths in non-blocking CI review.
- Block CI on incomplete cached content scans. Redact URL credentials,
  omit sensitive startup excerpts and validate names before watch removal.
- Move private adapters and trial scanners to `preview/`. A newer trial
  can replace a published plugin and roll back without leaving a nested
  facade ahead of the installed release in Node's search path.
- Verify both installed ESM imports. Add a repeatable 2.1.0 release
  round trip with [the original npm archives](docs/DSH-ACCEPTANCE.md#upgrade-and-rollback).
- Require the verified scanner pin to match both adapters before publishing.
- Compare the actual SDK working directory across short and long Windows
  paths during CLI acceptance tests.

## 2.1.0 - 2026-12-24

- Pin both DSH adapters to the verified `@npm-safe/core@2.1.0` release.
  The published plugin now requires the exact matching facade version.
  Keep optional private scanner trials in separate archives with source digests.
- Support packed installation in DSH 0.2.2-rc.3, 0.3.0-rc.4, 0.3.0-rc.5 and
  0.4.0-alpha.1. Add a repeatable [acceptance suite](docs/DSH-ACCEPTANCE.md)
  covering the SDK, plugin manager, CLI, Web, headless, ACP and programmatic tools.
  Compare both clean installs and round-trip upgrades with cached metadata.
- Record the [Web acceptance results](docs/acceptance/2026-12-24/README.md)
  for workspace selection, approval prompts and tool availability after restart.
- Clean up temporary profiles and staging files on Windows when the temporary
  directory contains non-ASCII characters, including on Node 24.9.0.
- Preserve file, startup, coverage, integrity and advisory evidence in DSH.
  Add local-first deep checks with a zero-call scanner review budget.
- Use the agent's selected local project for CI. Report independent blocking
  conditions separately from alerts below the configured threshold.
- Require a host decision for six mutation tools, mask sensitive settings,
  propagate cancellation, drain active work on unload and refresh watched
  releases even when their cached results are recent.
- Allow operators to isolate scanner state with a per-profile `stateDir`.
  Existing defaults and the shared read-only advisory index remain available.

## 2.0.4 - 2026-12-04

- Pin the facade to `@npm-safe/core@2.0.4`. DeepSeek Flash source reviews
  default to 65,536 output tokens and a five-minute timeout per request.
  Previously configured numeric limits remain in effect. The shared CLI's
  `npm-safe llm reset-limits` command restores model defaults for DSH too.
- Deep package checks inherit the additional concealed process-import rule and
  the shared scanner's environment-flow, dynamic-code and private-key fixes.

## 2.0.3 - 2026-12-03

- Pin the DSH facade to `@npm-safe/core@2.0.3`. Deep scans now report install hooks that start a detached bundled worker or enable an embedded program as a systemd user service. Both findings have High severity by default.
- Detect long runs of Unicode variation selectors in dynamic execution arguments. Tighten short-name typosquatting checks to reduce false positives.
- Require host approval for tools that change the watchlist, rules or settings. Bound batch size, concurrency, search results and setting inputs.

## 2.0.2 - 2026-11-14

- Align both adapter packages and the vendored scanner with `@npm-safe/core@2.0.2`.
- Inherit explicit OpenAI-compatible reasoning-effort configuration while preserving the model service's default when unset.
- Include the shared source-review fixes: one final-answer opportunity after a rejected supplementary request, and deterministic offset correction for a unique verbatim quote within the supplied evidence. Path and evidence boundaries, schema checks, and verdict constraints remain enforced.

## 2.0.1 - 2026-11-13

- Align both adapter packages with the shared `@npm-safe/core@2.0.1` release.
- Update the DSH SDK and supported host floor to `0.2.2-rc.3`; retain the shipped `dsh.bundle.patch` activation layer and declare manifest format 1.
- Declare the abstract `dsh-jobs` host peer and register the background job kind through its public type extension point.
