# 0017: Package name @autumnfallenwang/plog; the command and release files stay "plog"

- **Status:** accepted
- **Date:** 2026-12-21

## Context

The scaffold needs a package name now, and the docs disagreed on the release file name (`plog-<ver>.tgz` in the README and [ADR 0015](0015-distribution.md), `<scope>-plog-<ver>.tgz` in development.md). The unscoped npm name `plog` is taken by an unrelated logging package. This was open question Q1.

## Decision

- The npm package is `@autumnfallenwang/plog`, the scope of the GitHub account that owns the repo. The command it installs is `plog`.
- `pnpm pack` writes `autumnfallenwang-plog-<ver>.tgz`; the release pipeline renames it to `plog-<ver>.tgz`, so every release file starts with `plog-`.
- Publishing to npm still comes later ([ADR 0015](0015-distribution.md)); the name is fixed now so nothing has to be renamed then.

## Alternatives considered

- **Another unscoped name** (`paic-log`, `plog-cli`): the package name would no longer match the command.
- **An npm organization now**: an account and a scope to manage before anyone outside the team uses plog. If that changes, publishing under an organization is a rename at the npm step.

## Consequences

- `package.json`, development.md and the release pipeline use these names.
- Q1 is closed.
