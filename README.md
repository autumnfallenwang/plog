# plog

An agent-first command line for **PingOne Advanced Identity Cloud (PAIC) logs**. It searches and tails tenant logs the way a coding agent needs them: an explicit time window, filters that run on the tenant, raw events saved to files, and one short JSON summary that says exactly what was covered.

**Status:** every command below works. Test versions of the first release, 0.1.0, are out: `npm i -g @autumnfallenwang/plog@next`, or a program from the [releases page](https://github.com/autumnfallenwang/plog/releases) ([the plan](docs/plan.md), [progress](docs/progress.md)). The commands under [Install](#install) work from 0.1.0 on.

## Why

Agents (Claude Code, Codex) troubleshoot PAIC by reading logs. The tools we used before could quietly search the wrong window, drop the newest events, or flood the conversation with raw lines. plog is built around those lessons ([background](docs/background.md)):

- **No hidden defaults.** You give the time window; the summary shows the window actually used.
- **Filters run on the tenant**, so busy sources come back in seconds, complete.
- **Files plus one JSON summary.** Raw events (which hold tokens and personal data) go to files, never into the conversation.
- **Honest about partial results:** `truncated`, the span actually covered, and why.
- **Read-only.** plog never changes a tenant.
- **Ships with an agent skill**, versioned with the CLI.

## Commands

| Command | What it does |
|---|---|
| `plog conn add \| list \| show \| validate \| delete` | Connection profiles: tenant URL, log API key, optional service account |
| `plog token get \| decode \| validate` | Service-account tokens, with `--scopes` |
| `plog search` | Fetch matching log events to a file and print a JSON summary |
| `plog tail` | Stream live log events to a file, de-duplicated |
| `plog watch` | Follow a tenant live: a line for each new error, change, restart or login failure; `--until "restart ready"` |
| `plog mark` | Name a moment, for `--from mark:<label>` and `--to` |
| `plog feed`, `plog ship` | A complete, resumable stream for log engines, and tested shipper configs |
| `plog stats` | Count events by time and fields, with presets such as `logins`; point out what stands out |
| `plog patterns` | Reduce messages to patterns, count them, mark the new ones |
| `plog trace` | Follow one transaction across AM and IDM as a timeline |
| `plog changes` | Who changed which config and ESVs, with diffs, and when AM and IDM restarted |
| `plog incident` | One report of an outage: logins, changes and restarts before it, new errors |
| `plog skill install \| uninstall \| list \| show` | The bundled agent skill, for Claude Code and Codex: in this folder, or everywhere with `--global` |

```sh
plog conn add dev --platform https://openam-<tenant>.id.forgerock.io --log-api-key <id> --log-api-secret <secret>
plog search dev -c am-core --level error --since 30m
plog tail dev -c am-authentication,idm-core -o live.jsonl --duration 20m
plog skill install                           # for Claude Code and Codex, in this folder
```

Every command explains itself: `-h` (with examples), `-hh` (plus shared options), `-hhh` (everything), `--help --json`, and `plog help <topic>`. Full behaviour: [docs/design.md](docs/design.md). Ideas for later: [later features](docs/later-features.md).

## Install

**With Node 22.12 or later:**

```sh
npm i -g @autumnfallenwang/plog
```

**Without Node,** a single program for Linux and macOS (x64 and arm64) and Windows (x64):

```sh
# Linux, macOS: to ~/.local/bin
curl -fsSL https://github.com/autumnfallenwang/plog/releases/latest/download/install.sh | sh
```

```powershell
# Windows: to %LOCALAPPDATA%\plog
irm https://github.com/autumnfallenwang/plog/releases/latest/download/install.ps1 | iex
```

The scripts check the download against the release's checksums and need no administrator. Set `PLOG_INSTALL_DIR` for another folder. Everything is also on the [releases page](https://github.com/autumnfallenwang/plog/releases) to download by hand. To update, install again the same way, then run `plog skill install` where you use the skill.

- **Is it this plog?** `plog --version` prints a version such as `0.1.0`. Some Linux systems have another `plog`, the log viewer of the `ppp` package; the folder that comes first in `PATH` wins. The install script tells you when that is the other one. If the other one still answers right after installing, the shell remembers where it was: open a new terminal, or run `rehash` (zsh) or `hash -r` (bash).
- **A warning after a browser download?** The programs carry no paid certificate ([ADR 0030](docs/adr/0030-one-tag-to-npm-and-github.md)). macOS: `xattr -d com.apple.quarantine plog`. Windows: More info, then Run anyway. npm and the install scripts avoid it.
- **Behind a company proxy?** plog uses `HTTPS_PROXY`; from npm that needs Node 24.14 or later. See `plog help config`.

## Develop

TypeScript on Node 22.12+, pnpm, commander, yaml, tsup, Vitest, Biome.

```sh
pnpm install
pnpm dev search -h                           # run from source
pnpm lint && pnpm typecheck && pnpm test     # what CI runs (plus build, pack and the no-secrets check)
pnpm build && pnpm link --global             # use the working copy as `plog`
```

Commands, tests, docs flow and release steps: [docs/development.md](docs/development.md). Contributing rules: [CONTRIBUTING.md](CONTRIBUTING.md).

## Docs

| Doc | What's in it |
|---|---|
| [docs/design.md](docs/design.md) | What plog is and how it behaves: commands, options, output, help, skill |
| [docs/plan.md](docs/plan.md) | Scope, open questions, milestones with status |
| [docs/progress.md](docs/progress.md) | Dated log of what was done and decided |
| [docs/adr/](docs/adr/) | Architecture decision records, one decision each |
| [docs/background.md](docs/background.md) | Why plog exists: what went wrong with earlier tools |
| [docs/later-features.md](docs/later-features.md) | after search and tail: the feed for log engines, stats, patterns, trace, changes, watch, incident |
| [docs/shipping.md](docs/shipping.md) | Getting PAIC logs into Elastic or Loki, with example shipper configs |
| [docs/development.md](docs/development.md) | Build, test, link, docs flow, release |
| [docs/research/](docs/research/) | Research notes: the PAIC log API, agent log tools, CLI vs MCP |

When a decision is made: record it as an ADR, update the plan, and log it in progress.

## Decisions

| ADR | Decision |
|---|---|
| [0001](docs/adr/0001-new-log-only-cli.md) | A new log-only CLI; pctl stays as it is |
| [0002](docs/adr/0002-typescript-on-node.md) | TypeScript on Node 22+ |
| [0003](docs/adr/0003-read-only.md) | plog never writes to a tenant |
| [0004](docs/adr/0004-first-hand-no-frodo.md) | First-hand: no frodo-cli or frodo-lib |
| [0005](docs/adr/0005-log-key-required-service-account-optional.md) | Log API key for log commands; service account optional |
| [0006](docs/adr/0006-conn-and-token-keep-pctl-format.md) | `conn` and `token` keep pctl's format; `token` gets `--scopes` |
| [0007](docs/adr/0007-no-hidden-time-window.md) | No hidden time window |
| [0008](docs/adr/0008-filter-on-the-tenant.md) | Filter on the tenant |
| [0009](docs/adr/0009-output-contract.md) | Output contract: files, one JSON summary, exit codes |
| [0010](docs/adr/0010-small-v1-progressive-releases.md) | A small v1, then one release at a time |
| [0011](docs/adr/0011-summary-first-cli-first-mcp-later.md) | Summary-first, CLI first; MCP later and only if needed |
| [0012](docs/adr/0012-no-log-backends-ship-with-standard-tools.md) | plog runs no log backend; ship with standard tools |
| [0013](docs/adr/0013-official-agent-skill.md) | An official agent skill ships with every release |
| [0014](docs/adr/0014-help-system.md) | Help system: one spec per command, three levels, examples first |
| [0015](docs/adr/0015-distribution.md) | Distribution: GitHub Releases now, npm later |
| [0016](docs/adr/0016-docs-flow.md) | Docs flow: README, plan, progress, ADRs |
| [0017](docs/adr/0017-package-name.md) | Package `@autumnfallenwang/plog`; the command and release files stay `plog` |
| [0018](docs/adr/0018-time-input.md) | Time input: a zone is required, one window form at a time |
| [0019](docs/adr/0019-shared-options-exit-codes-home.md) | Shared options, exit code 1, plog's home folder, secret variable names |
| [0020](docs/adr/0020-engine-feed-and-analysis-before-skill-and-release.md) | After search and tail: the log-engine feed and agent analysis, then the skill and the first release |
| [0021](docs/adr/0021-feed-complete-lagged-resumable.md) | `plog feed`: a complete, lagged, resumable stream for log engines |
| [0022](docs/adr/0022-pacing-on-a-rolling-limit.md) | Short pauses when the shared rate limit runs low, not a full minute |
| [0023](docs/adr/0023-stats-and-patterns-analyse-locally.md) | `stats` and `patterns`: fetch once, analyse locally, answer in one screen |
| [0024](docs/adr/0024-trace-and-changes.md) | `trace` follows the root of a transaction id; `changes` reads every source of change and groups by save |
| [0025](docs/adr/0025-watch-and-incident.md) | `watch` prints a line when something happens and ends on a condition; `incident` puts facts in order and names no cause |
| [0026](docs/adr/0026-skill-install-both-here-update-uninstall.md) | `skill install` serves both agents in the current folder, updates in place, and has an uninstall |
| [0027](docs/adr/0027-join-split-entries-when-analysing.md) | Large events the tenant stored in two entries are joined for the analysis commands, never in the files |
| [0028](docs/adr/0028-output-files-are-private.md) | Output files are readable by their owner only, `feed`'s excepted; `plog-out/` ignores itself in git |
| [0029](docs/adr/0029-patterns-baseline-is-a-sample.md) | On a tenant, the baseline of `patterns` is at most 20,000 events, spread over its time |
| [0030](docs/adr/0030-one-tag-to-npm-and-github.md) | One version tag publishes to npm and to the GitHub release page, after a person's OK |
| [0031](docs/adr/0031-single-programs-with-bun.md) | The single programs are built with Bun, carry the skill, and behave like the npm version |
| [0032](docs/adr/0032-plain-output-mask-is-an-option.md) | Output is plain; `--mask` hides tokens, cookies and emails |
| [0033](docs/adr/0033-repeated-page-edges-and-reading-around-an-outage.md) | The event a tenant repeats between two pages is written once; `incident` finds the outage first and reads the errors around it |
| [0034](docs/adr/0034-what-failed-without-an-error-line.md) | `trace` counts failed requests and syncs as problems, and names the search for what has no id |

## License

[MIT](LICENSE)
