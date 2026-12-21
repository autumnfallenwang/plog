# Development

How plog is built, tested, documented and released. It borrows the dev, docs, link and release flow from our home apps (for example [homeportal](https://github.com/autumnfallenwang/homeportal)), and a few practices seen in frodo-cli's repo. plog itself is first-hand: it uses no frodo-cli or frodo-lib code, dependency, binary or profiles ([ADR 0004](adr/0004-first-hand-no-frodo.md)). What plog does: [design.md](design.md).

**Updated:** 2026-12-21

## What we borrow, from where

| From | What | Why |
|---|---|---|
| home apps (homeportal) | pnpm with a pinned `packageManager`, Node 22+, TypeScript strict ESM, Biome for lint and format, Vitest | the house stack; same commands in every repo |
| home apps | script names `dev`, `build`, `test`, `test:fast`, `typecheck`, `lint`, `lint:fix` | muscle memory across repos |
| home apps | README + `docs/plan.md` + `docs/progress.md` + `docs/adr/NNNN-*.md` from a template; rule: a decision → ADR, plan updated, progress logged | simple ADRs and md progress, nothing heavier |
| home apps | a gitignored `private/` folder for notes about live environments | keeps tenant names out of a repo that may go public |
| home apps (`@homeportal/client`) | a version tag → CI checks the tag matches `package.json`, tests, `pnpm pack` → `gh release create` with the `.tgz`; consumers install by the release URL | no registry needed while the repo is private |
| common TS CLI practice (frodo-cli does the same) | `commander` for commands, `tsup` to bundle the CLI, `bin` pointing at the bundle | small, widely used; nothing frodo-specific |
| practice seen in frodo-cli | **snapshot tests of every command's `--help`** | the command surface is what agents depend on; a snapshot catches accidental changes |
| practice seen in frodo-lib | tests against **recorded API responses** (our own recordings) instead of a live tenant | CI needs no tenant or secrets |
| practice seen in frodo-cli | one release pipeline; npm under a scope with provenance (trusted publishing); `latest` and `next` dist-tags; per-OS binaries on GitHub Releases; `CHANGELOG.md` | the later public route |

Not borrowed: turbo and workspaces (one package, so no monorepo), Docker/Helm/Argo (nothing to deploy), macOS signing and a Homebrew tap (later, only if people outside the team use it), skills and agent configs for developing plog (the product skill is separate, below).

## Repo layout

```
plog/
├── src/
│   ├── cli.ts              # commander entry; the bin
│   ├── commands/           # conn.ts, token.ts, search.ts, tail.ts, skill.ts: each exports its spec (options, examples, notes, output, exit codes)
│   ├── help/               # renders specs to --help, --help --json, help topics; topics/*.md
│   ├── core/               # config (profiles), auth (log key, SA JWT), logapi (windows, paging,
│   │                       # rate-limit pacing, tail dedupe), output (files, JSON summary, exit codes), time
│   └── index.ts            # library exports: the "one core" a later MCP could reuse
├── test/
│   ├── unit/               # core logic
│   ├── cli/                # --help snapshots, exit codes, summary shape
│   ├── replay/             # commands against recorded, sanitized API responses
│   └── fixtures/           # the recordings (sanitized)
├── skills/plog/            # the official agent skill, shipped in every release
│   ├── SKILL.md
│   └── references/         # commands.md (generated), recipes.md, filters.md, paic-facts.md
├── scripts/                # record-fixtures.ts (records + sanitizes), check-no-secrets.ts, gen-skill-commands.ts
├── docs/
│   ├── design.md           # what v0.1 is and how it behaves
│   ├── plan.md             # v0.1 in/out, open questions, milestones (✅ ⬜ 🔄)
│   ├── progress.md         # dated log, newest first
│   ├── adr/                # 0000-template.md, 0001-… one decision each
│   ├── background.md       # why plog exists
│   ├── later-features.md   # v0.2 and later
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
  "name": "@<scope>/plog",
  "version": "0.1.0",
  "type": "module",
  "bin": { "plog": "dist/cli.js" },           // tsup output, starts with #!/usr/bin/env node
  "files": ["dist", "skills", "README.md", "CHANGELOG.md", "LICENSE"],
  "engines": { "node": ">=22" },
  "packageManager": "pnpm@10.29.3",
  "scripts": {
    "dev": "tsx src/cli.ts",                   // pnpm dev search <conn> --since 30m ...
    "build": "tsup && tsx scripts/gen-skill-commands.ts",   // also regenerates skills/plog/references/commands.md
    "test": "vitest run",                      // unit + cli + replay
    "test:fast": "vitest run test/unit",
    "test:live": "PLOG_LIVE=1 vitest run test/live",   // local only, read-only, never in CI
    "typecheck": "tsc --noEmit",
    "lint": "biome check .",
    "lint:fix": "biome check --write .",
    "prepack": "pnpm build",
    "binaries": "bash scripts/binaries.sh"     // bun build --compile for the 5 targets
  },
  "dependencies": { "commander": "…", "zod": "…", "jose": "…" },
  "devDependencies": { "typescript": "…", "tsup": "…", "tsx": "…", "vitest": "…", "@biomejs/biome": "…", "@types/node": "…" }
}
```

Pure-JavaScript dependencies only, so the single binaries stay simple.

## Dev, link and test flow

| Step | Command | Notes |
|---|---|---|
| Run from source | `pnpm dev search <conn> -c am-core --since 30m` | no build; quickest loop |
| Use it like the real thing | `pnpm build && pnpm link --global` → `plog …` anywhere; undo with `pnpm unlink --global` | the working copy is what `plog` runs, for trying it in Claude Code / Codex sessions |
| Test the exact artifact | `pnpm pack` → `npm i -g ./<scope>-plog-<ver>.tgz` | what users will install (the homeportal `pack` step) |
| Before every commit | `pnpm lint && pnpm typecheck && pnpm test` | same as CI |
| Live check, by hand | `pnpm test:live` with a local profile | read-only, small windows; results go in progress.md |

### Tests

1. **Unit:** time parsing (no default window; `--since`, `--from/--to`), 24 h window splitting, `--level` → server-side filter per source type, noise filter, tail dedupe, pacing from `X-RateLimit-*` headers, summary fields and exit codes. Each pctl trap in [background.md](background.md#what-went-wrong-with-pctl-log) gets a test.
2. **CLI help:** snapshots of `plog --help`, every `plog <cmd>` at `-h`, `-hh` and `-hhh`, every `plog help <topic>`, and `--help --json`; plus a help lint: every option has a description, type and default, every command has 3+ examples at `-h` and the standard sections, every environment variable names the option that overrides it, examples parse with the real CLI, and no example names a real tenant. Each planned error message has a test that triggers it and checks the suggested command.
3. **Replay:** `scripts/record-fixtures.ts` records real responses once (pages with cookies, a 429 with headers, tail redelivery, a text and a JSON payload, a split large entry), then masks hosts, ids, emails, tokens and user names. Tests run the commands against them through a fake `fetch`.
4. **No-secrets check:** `scripts/check-no-secrets.ts` fails CI if fixtures, `dist/` or the packed `.tgz` contain a tenant host pattern, an email, a JWT, or a key-like string.
5. **Skill checks:**
   - *skill lint*: every `plog …` command and `--option` named in `SKILL.md` and the references exists in the CLI; the front-matter version equals `package.json`.
   - `references/commands.md` regenerated in CI must equal the committed copy (no drift).
   - the no-secrets check covers `skills/` too.
   - `plog skill install` tested into a temp HOME for each `--for` and `--scope`, including the version-mismatch refusal.
   - before each release: a short manual try in Claude Code and in Codex (one look-back question, one live tail), logged in progress.md.
6. **Live (opt-in, local):** a few read-only commands against a real profile; never in CI, so GitHub holds no tenant secrets.
7. **OS matrix:** CI runs lint, typecheck and tests on Ubuntu, macOS and Windows (paths, quoting, Ctrl-C).

## Docs flow (home apps style)

As decided in [ADR 0016](adr/0016-docs-flow.md):

- **README:** what plog is, status, install, quick use, develop, a docs table, a decisions table.
- **[plan.md](plan.md):** v0.1 in/out, open questions, milestones M0–M7 with status (✅ ⬜ 🔄).
- **[progress.md](progress.md):** dated entries, newest first; each says what was done, tests added, and what was checked by hand (with commit ids).
- **[adr/](adr/):** one decision per file from [the template](adr/0000-template.md) (Status, Date, Context, Decision, Alternatives considered, Consequences); the 16 accepted so far are listed in the README.
- **Rules:** a decision → ADR + plan updated + progress entry. A command or option change → help spec, skill and docs in the same commit (the help lint and skill lint enforce names). `CHANGELOG.md` gets one section per release.
- `private/` (gitignored) holds notes that name real environments; the repo is public.

## Release and distribution, in stages

**Stage 1, private repo (now):**
- `release.yml` on a `v*` tag: the tag must match `package.json`; lint, typecheck, test; `pnpm pack` → `.tgz` (includes `skills/`); `plog-skill-<ver>.zip` of `skills/plog`; `bun build --compile` (the skill embedded, so `plog skill install` works from a binary too) for Linux x64/arm64, macOS arm64/x64, Windows x64; `SHA256SUMS`; `gh release create` with all of them (the homeportal client pattern).
- Install: `gh release download v0.1.0 -R <owner>/plog -p '*.tgz'` then `npm i -g ./plog-*.tgz`, or download a binary. Release assets of a private repo need `gh` auth.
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

`install.sh` / `install.ps1`: detect OS and CPU, download the matching archive, check it against `SHA256SUMS`, put `plog` in `~/.local/bin` (or `%LOCALAPPDATA%\plog`), print `plog --version`, and suggest `plog skill install`. With a private repo they download through `gh` (`gh release download`), so `gh auth login` comes first; once public, `curl -fsSL <release url>/install.sh | sh` works. Binaries are unsigned in stage 1: macOS needs `xattr -d com.apple.quarantine plog` after a browser download (not after `gh` or `curl`).

**Stage 2, public (only if the code stays generic and others want it):**
- The release page and its assets stay; npm is added as another way in.
- npm under a scope, published by GitHub Actions with trusted publishing (`id-token: write`) and provenance; prereleases on a `next` dist-tag.
- Homebrew tap and macOS signing only on demand.

## Safeguards that matter for this tool

- Config and secrets live outside the repo (`~/.plog/`); `private/` is gitignored; `files` is a whitelist; CI runs `npm pack --dry-run` and the no-secrets check.
- Fixtures are sanitized before commit; the recorder refuses to write if the sanitizer finds something.
- The tool never writes to a tenant; a test asserts every request it makes is a GET (plus the token grant).
- `package.json` and the lockfile contain no `@rockcarver/*` package; CI checks it.
