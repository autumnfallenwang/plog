# Development

How plog is built, tested, documented and released. It borrows the dev, docs, link and release flow from our home apps (for example [homeportal](https://github.com/autumnfallenwang/homeportal)), and a few practices seen in frodo-cli's repo. plog itself is first-hand: it uses no frodo-cli or frodo-lib code, dependency, binary or profiles ([ADR 0004](adr/0004-first-hand-no-frodo.md)). What plog does: [design.md](design.md).

**Updated:** 2026-12-21

## What we borrow, from where

| From | What | Why |
|---|---|---|
| home apps (homeportal) | pnpm with a pinned `packageManager`, Node 22.12+ (commander 15 needs it), TypeScript strict ESM, Biome for lint and format, Vitest | the house stack; same commands in every repo |
| home apps | script names `dev`, `build`, `test`, `test:fast`, `typecheck`, `lint`, `lint:fix` | muscle memory across repos |
| home apps | README + `docs/plan.md` + `docs/progress.md` + `docs/adr/NNNN-*.md` from a template; rule: a decision → ADR, plan updated, progress logged | simple ADRs and md progress, nothing heavier |
| home apps | a gitignored `private/` folder for notes about live environments | keeps tenant names out of a repo that may go public |
| home apps (`@homeportal/client`) | a version tag → CI checks the tag matches `package.json`, tests, `pnpm pack` → `gh release create` with the `.tgz`; consumers install by the release URL | no registry needed |
| common TS CLI practice (frodo-cli does the same) | `commander` for commands, `tsup` to bundle the CLI, `bin` pointing at the bundle | small, widely used; nothing frodo-specific |
| practice seen in frodo-cli | **snapshot tests of every command's `--help`** | the command surface is what agents depend on; a snapshot catches accidental changes |
| practice seen in frodo-lib | tests against **recorded API responses** (our own recordings) instead of a live tenant | CI needs no tenant or secrets |
| practice seen in frodo-cli | one release pipeline; npm under a scope with provenance (trusted publishing); `latest` and `next` dist-tags; per-OS binaries on GitHub Releases; `CHANGELOG.md` | the later public route |

Not borrowed: turbo and workspaces (one package, so no monorepo), Docker/Helm/Argo (nothing to deploy), macOS signing and a Homebrew tap (later, only if people outside the team use it), skills and agent configs for developing plog (the product skill is separate, below).

## Repo layout

```
plog/
├── src/
│   ├── cli.ts              # the bin: runs main() with the real process
│   ├── main.ts             # help flags and shared options out of argv, command words → spec, errors → exit codes
│   ├── cli/                # argv.ts (help levels, shared options, example splitting), parse.ts (commander per command)
│   ├── commands/           # conn, token, search, tail, skill, help: each exports its spec (options, examples, notes,
│   │                       # output, exit codes); a built command's actions are in <name>-actions.ts
│   ├── help/               # spec.ts (types), shared.ts (shared options, env), render.ts (-h/-hh/-hhh, --json),
│   │                       # lint.ts (the help lint), topics.ts
│   ├── core/               # exit codes and errors, io (streams, fetch, clock, prompt), home folder, config (profiles),
│   │                       # credentials, fromfile (pctl YAML), http (timeout, retries), jwt, auth (token grant),
│   │                       # logapi (source list; windows, paging, pacing, tail dedupe later), suggestions,
│   │                       # sensitive-data patterns; later output, time
│   └── index.ts            # library exports: the "one core" a later MCP could reuse
├── test/
│   ├── unit/               # core logic, help lint, repo rules (no @rockcarver, no secrets)
│   ├── cli/                # help snapshots (help-snapshots/*.txt), examples parse, exit codes and errors
│   ├── replay/             # commands against a fake tenant; safety.test.ts (read-only, no secrets in output)
│   └── fixtures/           # tenant.ts (the fake tenant), paic/ (response bodies: documented shapes, then recordings)
├── skills/plog/            # the official agent skill, shipped in every release
│   ├── SKILL.md
│   └── references/         # recipes.md; generated: commands.md, filters.md, paic-facts.md
├── scripts/                # check-no-secrets.ts (M2), record-fixtures.ts (M4), gen-skill.ts (M10)
├── docs/
│   ├── design.md           # what v0.1 is and how it behaves
│   ├── plan.md             # v0.1 in/out, open questions, milestones (✅ ⬜ 🔄)
│   ├── progress.md         # dated log, newest first
│   ├── adr/                # 0000-template.md, 0001-… one decision each
│   ├── background.md       # why plog exists
│   ├── later-features.md   # after search and tail (M6 on)
│   ├── shipping.md         # getting logs into Elastic or Loki
│   └── research/           # research notes
├── .github/workflows/      # ci.yml, release.yml
├── private/                # gitignored: live notes, manual test commands
├── package.json  pnpm-lock.yaml  tsconfig.json  tsup.config.ts  vitest.config.ts  biome.json
├── README.md  CHANGELOG.md  LICENSE
```

## package.json essentials

```jsonc
{
  "name": "@autumnfallenwang/plog",               // ADR 0017; the command is plog
  "version": "0.1.0-dev",                      // 0.1.0 at the release (M11)
  "type": "module",
  "bin": { "plog": "dist/cli.js" },           // tsup output, starts with #!/usr/bin/env node
  "files": ["dist", "skills", "README.md", "CHANGELOG.md", "LICENSE"],
  "engines": { "node": ">=22.12" },
  "packageManager": "pnpm@10.29.3",
  "scripts": {
    "dev": "tsx src/cli.ts",                   // pnpm dev search <conn> --since 30m ...
    "build": "tsup && tsx scripts/gen-skill.ts",   // the second part refreshes the generated half of skills/plog
    "test": "vitest run",                      // unit + cli + replay
    "test:fast": "vitest run test/unit",
    "test:live": "PLOG_LIVE=1 vitest run test/live",   // M4; local only, read-only, never in CI
    "typecheck": "tsc --noEmit",
    "lint": "biome check .",
    "lint:fix": "biome check --write .",
    "check:secrets": "tsx scripts/check-no-secrets.ts src test scripts docs .github README.md …",
    "prepack": "pnpm build",
    "binaries": "bash scripts/binaries.sh"     // M7; bun build --compile for the 5 targets
  },
  "dependencies": { "commander": "…", "yaml": "…" },  // yaml (M3) reads pctl's files; signing uses WebCrypto
                                                       // and checks are hand-written, so no jose or zod
  "devDependencies": { "typescript": "…", "tsup": "…", "tsx": "…", "vitest": "…", "@biomejs/biome": "…", "@types/node": "…" }
}
```

Pure-JavaScript dependencies only, so the single binaries stay simple.

## Dev, link and test flow

| Step | Command | Notes |
|---|---|---|
| Run from source | `pnpm dev search <conn> -c am-core --since 30m` | no build; quickest loop |
| Use it like the real thing | `pnpm build && pnpm link --global` → `plog …` anywhere; undo with `pnpm unlink --global` | the working copy is what `plog` runs, for trying it in Claude Code / Codex sessions |
| Test the exact artifact | `pnpm pack` → `npm i -g ./autumnfallenwang-plog-<ver>.tgz` | what users will install (the homeportal `pack` step; the release names it `plog-<ver>.tgz`) |
| Before every push | `pnpm lint && pnpm typecheck && pnpm test` | CI doesn't run on pushes to `main`, so this is the check between releases |
| Full CI on demand | `gh workflow run ci.yml` (or the Actions tab) | the same jobs as a release: three OSes, build, smoke run, pack, no-secrets check on the package |
| Help changed on purpose | `pnpm test -u`, then review the changed files in `test/cli/help-snapshots/` | the snapshots are the review of the command surface |
| Format | `pnpm lint:fix` | Biome formats code and JSON only (`files.includes` in `biome.json`); left to itself, Biome 2.6 also rewrites Markdown |
| Live check, by hand | `pnpm test:live` with a local profile | read-only, small windows; results go in progress.md |

### Tests

1. **Unit:** time parsing (no default window; `--since`, `--from/--to`), 24 h window splitting, `--level` → server-side filter per source type, noise filter, tail dedupe, pacing from `X-RateLimit-*` headers, summary fields and exit codes. Each pctl trap in [background.md](background.md#what-went-wrong-with-pctl-log) gets a test.
2. **CLI help:** snapshots of `plog --help`, every `plog <cmd>` at `-h`, `-hh` and `-hhh`, every `plog help <topic>`, and `--help --json`; plus a help lint: every option has a description, type and default, every command has 3+ examples at `-h` and the standard sections, every environment variable names the option that overrides it, examples parse with the real CLI, and no example names a real tenant. Each planned error message has a test that triggers it and checks the suggested command. The lint is `src/help/lint.ts`; examples are run through the real parser in a dry run (`test/cli/examples.test.ts`), and their profile names must be generic (`dev`, `staging`, `prod`, `sandbox`).
3. **Replay:** since M3, a fake tenant (`test/fixtures/tenant.ts`) answers the log source list and the token grant with the bodies in `test/fixtures/paic/`, checks the log key and the signed assertion as the tenant does, and records every request. `test/replay/safety.test.ts` runs every built command and asserts that every request is a GET except the token grant, and that no stored secret reaches stdout or stderr, even with `-v`. Since M4 it also serves `/monitoring/logs` and `/monitoring/logs/tail` (`test/fixtures/logs.ts`): pages with cookies, comma-joined sources, a small `_queryFilter` evaluator with the case rules seen live, the live 400 and 500 answers, rate-limit headers, tail batches. The response shapes come from the live checks; the events are made up in those shapes, never recorded, since real events hold personal data. Tests run the commands against it through a fake `fetch`.
4. **No-secrets check:** `scripts/check-no-secrets.ts` fails CI if fixtures, `dist/` or the packed `.tgz` contain a tenant host pattern, an email, a JWT, or a key-like string.
5. **Skill checks:**
   - *skill lint*: every command line in `SKILL.md` and the references parses with the real CLI, and every command and option they name exists; the front-matter version equals `package.json`.
   - the generated references and the digest must equal what `scripts/gen-skill.ts` writes (no drift).
   - the no-secrets check covers `skills/` too.
   - `skill install` and `uninstall` tested in a temporary project and home folder for each `--for`, with and without `--global`: updates, edits, newer versions, links, folders that aren't plog's.
   - before each release: a short manual try in Claude Code and in Codex (one look-back question, one live tail), logged in progress.md.
6. **Live (opt-in, local):** a few read-only commands against a real profile; never in CI, so GitHub holds no tenant secrets.
7. **OS and Node matrix:** CI runs on `v*` tags, pull requests (Dependabot's included) and on demand, not on every push. It runs lint, typecheck, tests and a build smoke test on Ubuntu, macOS and Windows with Node 22.12, the floor in `engines` (paths, quoting, Ctrl-C), plus Ubuntu with the current Node LTS, so code written on a newer Node can't use APIs that 22 lacks.

## Feature flow

Every change: a branch from an up-to-date `main` (`feat/`, `fix/`, `docs/`, `chore/`) → the docs and any ADR first → the code → locally `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm check:secrets`, `pnpm check:outgoing` → commit, push and a pull request once the change is complete → merged with green CI. Never a commit on `main`. Claude follows the same flow ([CLAUDE.md](../CLAUDE.md)) and asks before every commit, push, merge and pull request.

**The sensitive check** (`scripts/check-outgoing.ts`) runs before every push and merge: by the pre-push git hook (`.githooks/pre-push`, turned on by `pnpm install`) and by the Claude hook. It reads what is about to go out (each commit's message, the paths and lines it adds, the branch name) and looks for the generic patterns of `check:secrets`, the names in `private/sensitive-words.txt` (git-ignored, so the list never reaches the repo), and the values in the local pctl and plog profiles (hosts and their tenant part, key and account ids, secrets, private-key parts), read at check time and never printed. It reports where and what kind, never the value. CI's `check:secrets` stays the last line on GitHub; it can't know the private names, which is why the local check exists.

## Docs flow (home apps style)

As decided in [ADR 0016](adr/0016-docs-flow.md):

- **README:** what plog is, status, install, quick use, develop, a docs table, a decisions table.
- **[plan.md](plan.md):** what is in and out, open questions, milestones with status (✅ ⬜ 🔄).
- **[progress.md](progress.md):** dated entries, newest first; each says what was done, tests added, and what was checked by hand (with commit ids).
- **[adr/](adr/):** one decision per file from [the template](adr/0000-template.md) (Status, Date, Context, Decision, Alternatives considered, Consequences); the 16 accepted so far are listed in the README.
- **Rules:** a decision → ADR + plan updated + progress entry. A command or option change → help spec, skill and docs in the same commit (the help lint and skill lint enforce names). `CHANGELOG.md` gets one section per release.
- `private/` (gitignored) holds notes that name real environments; the repo is public.

## Release and distribution, in stages

**Stage 1, GitHub Releases (now; the repo is public):**
- `release.yml` on a `v*` tag: the tag must match `package.json`; lint, typecheck, test; `pnpm pack` → `.tgz` (includes `skills/`), renamed from `autumnfallenwang-plog-<ver>.tgz` to `plog-<ver>.tgz` ([ADR 0017](adr/0017-package-name.md)); `plog-skill-<ver>.zip` of `skills/plog`; `bun build --compile` (the skill embedded, so `plog skill install` works from a binary too) for Linux x64/arm64, macOS arm64/x64, Windows x64; `SHA256SUMS`; `gh release create` with all of them (the homeportal client pattern).
- Install: `curl -fsSL https://github.com/autumnfallenwang/plog/releases/latest/download/install.sh | sh`, or download a binary or the `.tgz` from the release page (`npm i -g ./plog-<ver>.tgz`). No login is needed: the repo is public.
- Versions: semver, `0.x` until the v1 commands settle.

**Release page assets (every release, both stages):**

| Asset | For |
|---|---|
| `plog-<ver>-linux-x64.tar.gz`, `plog-<ver>-linux-arm64.tar.gz` | Linux binary (tar keeps the executable bit) |
| `plog-<ver>-macos-arm64.tar.gz`, `plog-<ver>-macos-x64.tar.gz` | macOS binary |
| `plog-<ver>-windows-x64.zip` | Windows `plog.exe` |
| `plog-<ver>.tgz` | the npm package (`npm i -g ./plog-<ver>.tgz`) |
| `plog-skill-<ver>.zip` | the skill alone, for agents on machines without plog |
| `SHA256SUMS` | checksums for all of the above |
| `install.sh`, `install.ps1` | one-line install |

`install.sh` / `install.ps1`: detect OS and CPU, download the matching archive, check it against `SHA256SUMS`, put `plog` in `~/.local/bin` (or `%LOCALAPPDATA%\plog`), print `plog --version`, and suggest `plog skill install`. Binaries are unsigned in stage 1: macOS needs `xattr -d com.apple.quarantine plog` after a browser download (not after `gh` or `curl`).

**Stage 2, npm (when the package is ready for it):**
- The release page and its assets stay; npm is added as another way in.
- npm under a scope, published by GitHub Actions with trusted publishing (`id-token: write`) and provenance; prereleases on a `next` dist-tag.
- Homebrew tap and macOS signing only on demand.

## Safeguards that matter for this tool

- Config and secrets live outside the repo (`~/.plog/`); `private/` is gitignored; `files` is a whitelist; CI runs `npm pack --dry-run` and the no-secrets check.
- Fixtures are sanitized before commit; the recorder refuses to write if the sanitizer finds something.
- The tool never writes to a tenant; a test asserts every request it makes is a GET (plus the token grant).
- `package.json` and the lockfile contain no `@rockcarver/*` package; CI checks it.
