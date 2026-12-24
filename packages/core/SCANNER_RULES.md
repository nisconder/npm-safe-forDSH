# Shared scanner rules

Detection rules and fixtures live in the [npm-safe scanner](https://github.com/nisconder/npm-safe/tree/main/src/scanner).
The pinned `@npm-safe/core@2.1.0` registers 12 metadata and 47 content rules
with an empty user configuration. A development build can differ even when
its package version is identical. Check the actual artifact digest and
`rules_list` or `engine.listRules()`.

Rule IDs, enabled flags and severity overrides come from the scanner.
Changing the effective rule configuration invalidates applicable cached
assessments. DSH rejects changes to unknown rule IDs and requests approval
before changing persistent rule settings.

The content scanner inspects published archives statically. Read archive
coverage, startup gaps and advisory availability separately. A conditional
helper or an unverified publication site is evidence for review. It does
not show that a package executed at runtime.

Custom JavaScript in the configured `rules/` directory runs with the host's
permissions. Use only trusted rule plugins.
