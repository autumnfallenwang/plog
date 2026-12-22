# Contributing

plog is small and moves one release at a time ([plan](docs/plan.md)). Issues and pull requests are welcome.

## Before you start

- Read [docs/design.md](docs/design.md) and the [decisions](README.md#decisions). A change that goes against an accepted ADR starts with a new ADR that supersedes it.
- The tool is **read-only** and **first-hand** (no frodo-cli or frodo-lib): see [ADR 0003](docs/adr/0003-read-only.md) and [ADR 0004](docs/adr/0004-first-hand-no-frodo.md).

## The feature flow

1. **Branch:** every change starts on its own branch from an up-to-date `main` (`feat/<name>`, `fix/`, `docs/`, `chore/`). Nothing is committed on `main`.
2. **Docs first:** update the docs the change touches; a decision gets an ADR (below).
3. **Finish locally:** `pnpm lint && pnpm typecheck && pnpm test && pnpm check:secrets && pnpm check:outgoing`.
4. **Commit, push and open the pull request** once the change is complete; `main` moves only by merged pull requests with green CI.
5. **The sensitive check before anything goes out:** `pnpm check:outgoing` reads the commits about to be pushed (messages, paths, added lines, branch name) and refuses tenant hosts, emails, tokens and keys, the names in your own `private/sensitive-words.txt`, and the values in your local pctl and plog profiles. `pnpm install` turns on the pre-push git hook (`.githooks/pre-push`) that runs it on every push.

Claude Code sessions follow the same flow from [CLAUDE.md](CLAUDE.md); the project settings (`.claude/settings.json`) make commits, pushes, merges and pull requests ask first, and refuse commits on `main`.

## Working rules

1. **Docs flow:** a decision → an ADR (from [the template](docs/adr/0000-template.md)), [plan.md](docs/plan.md) updated, and an entry in [progress.md](docs/progress.md).
2. **A command or option change** updates, in the same commit: the command's help spec (description, options, 3+ examples, output, exit codes), the agent skill in `skills/plog/` (`pnpm build` writes its generated half), and the docs. Tests check the names match.
3. **Tests with every change:** unit tests for logic, help snapshots, replay tests against recorded responses. CI never talks to a real tenant.
4. **No real tenant data anywhere in the repo:** fixtures are recorded and then sanitized; examples use placeholders (see [SECURITY.md](SECURITY.md)). Notes about real environments stay in your local, gitignored `private/` folder.
5. Before pushing: the checks in step 3 of the feature flow (see [docs/development.md](docs/development.md)).

## Commit messages

One line saying what changed in plain words; a body when the why isn't obvious. Mention the ADR or milestone when there is one.
