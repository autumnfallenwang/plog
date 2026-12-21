# Contributing

plog is small and moves one release at a time ([plan](docs/plan.md)). Issues and pull requests are welcome.

## Before you start

- Read [docs/design.md](docs/design.md) and the [decisions](README.md#decisions). A change that goes against an accepted ADR starts with a new ADR that supersedes it.
- The tool is **read-only** and **first-hand** (no frodo-cli or frodo-lib): see [ADR 0003](docs/adr/0003-read-only.md) and [ADR 0004](docs/adr/0004-first-hand-no-frodo.md).

## Working rules

1. **Docs flow:** a decision → an ADR (from [the template](docs/adr/0000-template.md)), [plan.md](docs/plan.md) updated, and an entry in [progress.md](docs/progress.md).
2. **A command or option change** updates, in the same commit: the command's help spec (description, options, 3+ examples, output, exit codes), the agent skill in `skills/plog/`, and the docs. Tests check the names match.
3. **Tests with every change:** unit tests for logic, help snapshots, replay tests against recorded responses. CI never talks to a real tenant.
4. **No real tenant data anywhere in the repo:** fixtures are recorded and then sanitized; examples use placeholders (see [SECURITY.md](SECURITY.md)). Notes about real environments stay in your local, gitignored `private/` folder.
5. Before pushing: `pnpm lint && pnpm typecheck && pnpm test` (once the scaffold exists; see [docs/development.md](docs/development.md)).

## Commit messages

One line saying what changed in plain words; a body when the why isn't obvious. Mention the ADR or milestone when there is one.
