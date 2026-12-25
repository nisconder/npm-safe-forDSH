# Shared scanner release

The scanner lives in [nisconder/npm-safe](https://github.com/nisconder/npm-safe).
This workspace uses the built archive recorded in `core-release.json` and
`pnpm-lock.yaml`. The published facade requests the same exact registry version.

## Verify without changing the pin

- `node scripts/use-core-tarball.mjs --check` checks the archive structure,
  digest, manifest, dependency, workspace override and lockfile. It runs before installation.
- `node scripts/use-core-tarball.mjs --verify` also checks each installed core
  file, compiles and typechecks both packages and runs their unit tests.
- Add `--core-tarball PATH` to either command to compare an external archive
  against the existing pin. An archive with a different digest fails even if
  its version matches.
- `pnpm run gauntlet` adds archive tests, an offline facade check, packed
  host tests and official profile manager tests. See [DSH acceptance](../docs/DSH-ACCEPTANCE.md).

## Change the release intentionally

Private builds and replacements of an existing version with a different
digest are rejected. Use the [development comparison](../docs/DSH-ACCEPTANCE.md#development-core-comparison)
to evaluate those builds without changing the release pin.

1. Obtain the reviewed `@npm-safe/core` archive, preferably from the registry for a release.
2. Run `node scripts/use-core-tarball.mjs --core-tarball PATH` without check or
   verify flags. This writes the verified bytes into `vendor/` and updates the
   release record, facade dependency and workspace override.
3. Regenerate the lockfile with `pnpm install --lockfile-only --ignore-scripts`.
   Review changes and install the reviewed dependencies. Use `--offline` when
   the packages are cached. Remove old archives once unreferenced.
4. Run `pnpm run gauntlet` and review the checksums. Commit the pin, archive
   and lockfile together.

The publication workflow first requires the two adapter versions and the
scanner pin to agree. It then compares the registry core integrity with the
local pin and checks the staged SHA-512 sums before publishing the regular
facade and plugin archives in order. Local and trial candidates are private.
For an unreleased scanner, use `--dev-core` or `--trial-core` in the
[separate test path](../docs/DSH-ACCEPTANCE.md#development-core-comparison)
and leave the release pin intact.
