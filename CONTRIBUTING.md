# Contributing

Thanks for helping make npm installs safer for DeepSeek Harness users.

## Good first contributions

- Add detection rules and scanner fixtures in the shared [npm-safe repository](https://github.com/nisconder/npm-safe).
- Improve a finding's evidence or recommendation.
- Reproduce the plugin on another supported operating system.
- Improve DSH compatibility documentation.
- Report a false positive with the exact package and version.

## Development

Run `pnpm run lint` to check that the three runtime DSH peer ranges match the advertised host range. Cordis and the development fixtures keep independent versions. The gauntlet runs the same check before building. Test host compatibility separately with the actual release candidate.

```bash
pnpm install --frozen-lockfile
pnpm run gauntlet
```

Use the pinned pnpm 11.7.0 and a matching native SQLite binding. The offline
gauntlet verifies the core pin, builds and typechecks both packages, tests the
facade and boots the packed bundle in DSH. See [DSH acceptance](docs/DSH-ACCEPTANCE.md)
for cross-version and CLI checks. Keep plugin tests deterministic and make
registry access explicit.

Keep changes focused and include tests for behavior changes. Before opening a
pull request, run the full build, typecheck, and test suite. Never commit API
keys, npm tokens, registry credentials, or unrelated package tarballs. The
reviewed shared-core release in `vendor/` is managed only through
`scripts/use-core-tarball.mjs`; see [the release workflow](vendor/README.md).

For vulnerabilities, follow [SECURITY.md](SECURITY.md) instead of opening a
public issue.
