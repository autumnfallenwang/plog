# plog: rules for Claude

plog is a CLI for PingOne Advanced Identity Cloud logs, for coding agents first. The repo is **public**. Read [docs/design.md](docs/design.md), [docs/plan.md](docs/plan.md) and [CONTRIBUTING.md](CONTRIBUTING.md) before changing anything.

## The feature flow

1. **Branch first.** Every feature, fix or docs change starts on its own branch from an up-to-date `main`: `git switch -c feat/<name>` (or `fix/`, `docs/`, `chore/`). Never commit on `main`; a hook refuses it.
2. **Docs before code.** Update the docs the change touches (design, plan, the help spec, `docs/`). A decision gets an ADR from [the template](docs/adr/0000-template.md) and a line in the README's decision table; every change gets a dated entry in [progress.md](docs/progress.md).
3. **Finish locally.** Build, then run `pnpm lint`, `pnpm typecheck`, `pnpm test` (on Node 22.12 too when the change could depend on Node), `pnpm check:secrets` and `pnpm check:outgoing`. Report the results as they are.
4. **No commit, push, merge or pull request without the user's OK** in this conversation, each time. The project settings make push, merge and pull request commands ask as well (a commit has no prompt of its own, so ask in words); don't work around that. The same goes for a version tag, a CI run and anything on npm.
5. **The sensitive check before anything goes out.** `pnpm check:outgoing` must pass before a push or merge. The pre-push git hook and the Claude hook run it too, and refuse on any finding.

## Never in the repo, a commit message, a branch name or a pull request

Real tenant names, hosts, ids, keys, tokens, secrets, emails or log content, and the user's organisation. Use placeholders (`openam-<tenant>.id.forgerock.io`, profile names `dev`, `staging`, `prod`, `sandbox`). Notes and scripts about real environments go in the git-ignored `private/` folder. `private/sensitive-words.txt` lists the names the check must catch; add to it whenever a new one comes up.

## How to build

- Start from pctl's code for the area (`~/github/pctl`) and port what works; change it only for a known bug, a newly found bug, or a decision in our docs. Write the keep/fix/drop map down ([example](docs/research/pctl-log-code.md)).
- Default output is the tenant's original data, byte for byte; anything else is opt-in and loses nothing. Run metadata lives only in the stdout JSON summary.
- Live checks against real tenants are read-only, paced within the shared 60 requests a minute, print only counts and shapes, and need the user's OK first.
- plog is read-only and first-hand: no frodo dependency, calls or copied code ([ADR 0003](docs/adr/0003-read-only.md), [ADR 0004](docs/adr/0004-first-hand-no-frodo.md)).

## Where things are

| What | Where |
|---|---|
| Commands, one spec each | `src/commands/` |
| API, config, time, filters | `src/core/` |
| The agent skill | `skills/plog/`: `SKILL.md` and `recipes.md` by hand, the rest written by `pnpm build` (`scripts/gen-skill.ts`) |
| Tests and the fake tenant | `test/` (`test/fixtures/tenant.ts`) |
| The checks | `scripts/check-no-secrets.ts` (generic patterns), `scripts/check-outgoing.ts` (what's about to go out) |
| Releases | `.github/workflows/release.yml`, `scripts/release.ts`, `scripts/try-release.mjs`, `scripts/install/`; how: [development.md](docs/development.md#release-and-distribution) |
| The guards | `.claude/settings.json` + `scripts/guard-bash.mjs` (for Claude), `.githooks/pre-push` (for everyone; `pnpm install` turns it on) |
