# Design: plog v1

What plog v1 is and how it behaves. Why it exists: [background.md](background.md). The decisions behind it: [adr/](adr/). Later features: [later-features.md](later-features.md). How it's built and released: [development.md](development.md).

**Updated:** 2026-12-21

## Purpose and scope

A new CLI for PingOne Advanced Identity Cloud (PAIC) logs, built for coding agents (Claude Code, Codex) first and people second. pctl stays as it is (legacy); plog shares no code paths or config with it.

In scope: connection profiles, service-account tokens, log search, live tail, an official agent skill shipped with every release, and (later releases) summaries, traces, config-change history, live watch, incident reports.
Out of scope: running log backends (ELK, Loki), journey testing, writing to tenants.

## Principles

1. **No silent defaults that change the answer.** Search needs an explicit window; the summary always shows the window actually used.
2. **Output contract.** Raw events go to files; stdout is one short JSON summary; progress goes to stderr; secrets never appear in output.
3. **Say when results are partial.** `truncated`, the time span actually covered, and the reason, always in the summary.
4. **Exit 0 unless the command failed.** No matches and truncated results exit 0 (agent harnesses keep little of a failing command's output); `--strict` turns truncation into a failure.
5. **Filter on the tenant.** Level, query and transaction filters go into the API request, not applied after download.
6. **Respect the shared rate limit.** 60 requests/min per environment, shared with every other reader; pace by the rate-limit headers.
7. **Read-only.** plog never writes to a tenant.
8. **Small releases.** v1 has only the core commands; each later release is used in real work before the next.
9. **First-hand only.** No frodo-cli or frodo-lib: no dependency, no calls to a `frodo` binary, no frodo connection profiles, no copied code. plog calls the PAIC REST APIs itself (`/monitoring/logs*`, the AM token endpoint) and keeps its own profiles.
10. **The skill ships with the CLI.** An official agent skill lives in the same repo, carries the same version, and is updated in the same change as any command or option. It's tested like code.
11. **Help explains itself.** Anyone, person or agent, can learn a command fully from `--help` alone: what it does, every option, examples, output, exit codes, traps. Errors say what was wrong and show the fixed command.

## Configuration

`~/.plog/connections.json` (mode 600), separate from pctl. One profile per environment; at least one credential type.

| Field | Needed for | Notes |
|---|---|---|
| `platform` | everything | tenant base URL |
| `log_api_key`, `log_api_secret` | `search`, `tail` | log API key from the admin console; read-only by nature |
| `sa_id`, `sa_jwk` | `token` | service account; kept for current `token` use and future features |
| `description` | – | free text |

Secrets can also come from environment variables (`PLOG_<NAME>_LOG_API_SECRET`, `PLOG_<NAME>_SA_JWK`) instead of the file. `conn show` masks them.

## v1 commands

```
plog
├── conn     add | list | show | validate | delete
├── token    get | decode | validate
├── search   fetch matching log events → file + JSON summary
├── tail     live log stream → file
└── skill    install | show   (the bundled agent skill)
```

Common options: `-v/--verbose` (more stderr detail), `-h/--help`.

### conn

Same options as pctl `conn`, so muscle memory carries over.

```
plog conn add <name> --platform <url>
              [--log-api-key <id> --log-api-secret <secret>]
              [--sa-id <id> (--sa-jwk-file <path> | --sa-jwk <json>)]
              [--description <text>] [--from-file <yaml>] [--no-validate] [-v]
plog conn list [-v]
plog conn show <name> [-v]
plog conn validate <name> [-v]
plog conn delete <name> [--force] [-v]
```

- `add` validates by default: log key → `GET /monitoring/logs/sources`; service account → token grant. `--no-validate` skips it.
- `validate` reports each credential separately (log key: sources list; SA: granted scopes, expiry).
- Difference from pctl: pctl's `conn add -c <config>` is `--from-file` here, because `-c` means `--source` in the log commands.

### token

As pctl `token`, plus `--scopes`.

```
plog token get <name> [--scopes "<scope> <scope> ..."] [-f token|bearer|json] [-v]
plog token decode <token>
plog token validate <token>
```

- plog signs the service-account JWT itself and calls the tenant's token endpoint (no frodo).
- Default scopes: `fr:am:* fr:idm:*` (pctl's). `--scopes` replaces them, for example `--scopes "fr:am:* fr:idm:* fr:idc:esv:read"`.
- `-f json` includes the granted scopes and expiry, so a missing scope is visible at once.
- Output of `token get -f token` is the bare token on stdout (for piping into a header file), nothing else.

### search

```
plog search <name> -c <source[,source]> (--from <ts> --to <ts> | --since <dur>)
            [-q '<_queryFilter>'] [--txid <id>] [--level error|warn|info|debug|all]
            [-o <dir>] [--max-events <n>] [--no-noise-filter] [--strict] [-v]
```

- **Window:** `--from/--to` (ISO 8601, UTC) or `--since 30m|2h|3d`; one of them is required. Windows over 24 h are split into 24 h requests. Retention is 30 days; older parts are reported as skipped.
- **Sources:** `-c` takes one or more log sources (`am-core`, `idm-config`, `environment-access`, …); unknown names are rejected using the tenant's own source list.
- **Filters, all on the tenant:**
  - `-q` is passed as `_queryFilter` unchanged (paths must start with `/`; checked before sending).
  - `--txid` is passed as `transactionId`.
  - `--level` becomes a filter: JSON sources `/payload/level eq "<LEVEL>"`; text sources (`am-core`, `idm-core`) `/payload co "<LEVEL>"` with the product's level names (ERROR / SEVERE / WARNING …).
  - The noise filter is the only client-side filter: plog's own list of loggers that flood our tenants, built from what we observe and editable in config. `--no-noise-filter` turns it off.
- **Output:** `<dir>/events.jsonl` (default `./plog-out/<name>-search-<UTC time>/`), one event per line as returned (`timestamp`, `type`, `source`, `payload`), written page by page. stdout:

  ```json
  {"command": "search", "conn": "<name>", "sources": ["am-core"],
   "window": {"from": "2026-12-16T11:05:00Z", "to": "2026-12-16T11:30:00Z"},
   "filters": {"query": "/payload/level eq \"ERROR\"", "txid": null, "noise_filter": true},
   "events": 97, "pages": 1, "requests": 1, "rate_limit_waits": 0, "seconds": 2,
   "truncated": false, "covered": {"first": "2026-12-16T11:05:02Z", "last": "2026-12-16T11:29:51Z"},
   "file": "plog-out/<name>-search-20261221T180000Z/events.jsonl"}
  ```
- **Warnings** (a `warnings` array in the summary, never silent):
  - `recent_window`: the window ends less than 3 minutes before now; events arrive 1–3 minutes late, so the end may be incomplete.
  - `split_entries`: the source stores large JSON events as two text/plain entries; plog counts the fragments it saw (the file keeps them as returned) and the help shows the `or /payload co "…"` filter form that catches both halves. Re-joining them is left for a later release.
  - `retention`: part of the window is older than 30 days and was skipped.
- **Limits:** `--max-events` caps the run (default: none when writing to a file). When a cap or error stops the run early, `truncated` is `true` with `reason`, and `covered` shows the span actually fetched (results come oldest first).
- **Exit codes:** 0 done (including 0 events or truncated); 2 usage error; 3 authentication error; 4 API error after retries; 5 truncated with `--strict`.

### tail

```
plog tail <name> -c <source[,source]> [-q '<_queryFilter>'] [--level ...]
          [-o <file.jsonl>] [--duration <dur>] [--echo [--no-mask]] [-v]
```

- Polls `/monitoring/logs/tail` per source within the rate limit; de-duplicates events (the endpoint re-sends batches); keeps going through 429s and network errors with backoff.
- Writes events to the file (default `./plog-out/<name>-tail-<UTC time>.jsonl`); stops after `--duration` or on Ctrl-C, then prints the JSON summary (events per source, duplicates dropped, errors, gaps).
- stdout during the run: one progress line per minute (`12:01 am-core 1,204 | idm-core 23,580 | dup 312`). `--echo` prints the events instead, for a person watching, **masked by default** (tokens, JWTs, emails, `Authorization` values); `--no-mask` shows them raw. The file always keeps events as returned.
- Note: events reach the API 1–3 minutes late; the summary says so when a run is shorter than that.

### skill

```
plog skill install [--for claude|codex|both] [--scope user|project] [--link] [--force]
plog skill show [--path]
```

- `install` copies the skill bundled with this plog version into the agent's skills folder:

  | `--for` | `--scope user` | `--scope project` (current repo) |
  |---|---|---|
  | `claude` (default) | `~/.claude/skills/plog/` | `.claude/skills/plog/` |
  | `codex` | `~/.codex/skills/plog/` | `.agents/skills/plog/` |
  | `both` | both user folders above | `.agents/skills/plog/` plus a `.claude/skills/plog` symlink to it (the layout our workspaces already use) |

  Paths follow the current Claude Code and Codex docs ([Codex skills](https://developers.openai.com/codex/skills)); Codex's pages disagree on the repo path (`.agents/skills` vs `.codex/skills`), so re-check when implementing.

  It refuses to overwrite a different version without `--force`. `--link` makes a symlink to the installed package's copy instead, so `npm i -g` upgrades the skill too (npm installs only).
- `show` prints `SKILL.md` (or, with `--path`, where the bundled copy is), so an agent without the skill installed can still read it.
- Any plog command run with `-v` warns when an installed skill's version differs from the CLI's.

## Help system

One spec per command (description, options, examples, notes, output, exit codes, related commands) is the single source for `--help`, `--help --json`, `plog help <topic>`, the skill's `references/commands.md`, and the README command table. Nothing is written twice, so they can't drift.

### Help levels (frodo's `-h` / `-hh` / `-hhh`, with its gaps fixed)

frodo 4.18 splits help into three levels. Checked on `frodo esv apply`: `-h` 34 lines (command options only), `-hh` 61 lines (adds shared option groups: Authentication, Connection, Output, Runtime), `-hhh` 129 lines (adds environment variables, each with "overridden by `--option`"). What works: the command's own options aren't buried under ~40 shared ones, options are grouped, environment variables state their precedence, and a "Deployment: Cloud-only" line says where a command applies. What doesn't: `-hhh` promises "usage examples", but `esv apply`, `journey export`, `log fetch` and `conn save` have none, and the first level has no examples, output or exit codes.

plog keeps the same flags (familiar to anyone who uses frodo) and puts examples at the first level:

| Flag | Shows | Who it's for |
|---|---|---|
| `-h`, `--help` | everything about **this command**: usage, description, its own options, examples (3+), output, exit codes, notes, see also | the default; enough to use the command correctly |
| `-hh`, `--help-more` | `-h` plus the **shared options**, grouped: Connection (`--config`), Output (`-o`, `--format`, `--mask`), Runtime (`-v`, `--strict`) | when changing defaults that apply to every command |
| `-hhh`, `--help-all` | `-hh` plus **environment variables** with their precedence (`PLOG_CONFIG` … "overridden by `--config`"), the full output field reference, and every example | complete reference, also what `--help --json` returns |

A command that needs only a log key, only a service account, or both says so on one line (like frodo's "Deployment:" line), for example `Needs: log API key`.

### `plog --help` (root)

- One line per command, grouped: **Setup** (`conn`, `token`, `skill`), **Logs** (`search`, `tail`).
- **Start here:** the three commands a new user runs (`conn add`, `conn validate`, `search … --since 30m`).
- **Topics:** the `plog help <topic>` list. Version, config path, and where the skill is installed (if it is).

### `plog <command> -h` (the first level)

Every command shows the same sections, in this order:

```
plog search: fetch matching log events to a file and print a JSON summary

USAGE
  plog search <conn> -c <source[,source]> (--from <ts> --to <ts> | --since <dur>) [options]

OPTIONS
  -c, --source <list>     Log sources, comma-separated (see: plog help sources). Required.
      --since <dur>       Window ending now: 30m, 2h, 3d. One of --since or --from/--to is required.
      --from <ts>         Window start, ISO 8601 UTC (2026-12-16T11:05:00Z) ...
      --level <name>      error | warn | info | debug | all (default: all). Filtered on the tenant.
  ...                     (every option: meaning, type, allowed values, default, and whether it filters on the tenant)

EXAMPLES
  # Errors in am-core in the last 30 minutes
  plog search prod -c am-core --level error --since 30m
  # One transaction across AM and IDM
  plog search prod -c am-access,am-core,idm-access --txid 00-abc… --since 2h
  # Config changes on a day (JSON payloads: filter on fields)
  plog search prod -c idm-config --from 2026-12-15T00:00:00Z --to 2026-12-16T00:00:00Z -q '/payload/objectId eq "repo.ds"'

OUTPUT
  stdout: one JSON summary (fields: window, events, truncated, covered, file, ...; see: plog help output)
  files:  <out>/events.jsonl, one event per line, written as pages arrive

EXIT CODES
  0 done (also when 0 events or truncated)  2 usage  3 auth  4 API error  5 truncated with --strict

NOTES
  - Events reach the API 1–3 minutes late; a window ending "now" may be incomplete.
  - Results come oldest first: if truncated, the newest events are the ones missing; check "covered".
  - Text sources (am-core, idm-core) need -q '/payload co "..."'; JSON sources use field paths.

SEE ALSO
  plog tail, plog help filters, plog help sources, plog help time
```

- At least three examples per command, covering the common cases and one trap. Examples use generic names (`prod`, `00-abc…`), never real tenants.
- `--help --json` prints the whole spec (all three levels) as JSON: options with types, allowed values, defaults; environment variables; examples; exit codes. For agents and for generating docs.

### `plog help <topic>`

| Topic | What it explains |
|---|---|
| `sources` | every log source, what it holds, JSON or text payload, typical noise; the live list via `conn validate` |
| `filters` | `_queryFilter` syntax that works on PAIC logs: operators, leading `/`, case-insensitive `co`, text vs JSON payloads, split large entries, examples per source |
| `time` | `--since`, `--from/--to`, UTC, 24 h splitting, 30-day retention, 1–3 min lag |
| `output` | the JSON summary fields one by one, file layout, masking |
| `exit-codes` | each code, when it happens, what to do |
| `rate-limits` | 60 requests/min per environment shared by all readers, pacing, why to run one tail |
| `config` | profile file, fields, environment-variable secrets, log key vs service account |
| `agents` | how agents should use plog (the skill's core workflow), and `plog skill install` |

### Errors that teach

Every error has three parts: what went wrong, why, and the corrected command. For example:

```
error: search needs a time window.
  plog never assumes one, so a search can't silently cover the wrong period.
  try:  plog search prod -c am-core --since 30m
        plog search prod -c am-core --from 2026-12-16T11:00:00Z --to 2026-12-16T12:00:00Z
```

Planned messages include:
- an unknown source (with the tenant's list and a "did you mean");
- a filter path without its leading `/` (with the fixed filter);
- `--level` on an unknown payload shape;
- a missing log key or service account (which `conn add` options to use);
- an auth failure (with `plog conn validate <conn>`);
- rate-limited (with how long plog waited);
- a truncated result under `--strict` (with the covered span and how to narrow).

## Agent skill (ships with v1)

The skill follows the Agent Skills format (a folder with `SKILL.md`: YAML front matter with `name` and `description`, then instructions; extra files loaded only when needed). Lesson from pctl and the frodo skill: a skill kept in a separate repo went stale (one documented a version we had already replaced, one taught the `--from/--to` mistake). So this one lives in the plog repo, is versioned with it, and is checked by tests.

```
skills/plog/
├── SKILL.md              # short: when to use plog, the core workflow, rules; ~150 lines max
└── references/
    ├── commands.md       # generated from the CLI's own definitions at build time (never hand-edited)
    ├── recipes.md        # look back after a failure; watch a live test; find a transaction; what changed
    ├── filters.md        # _queryFilter by source: JSON payloads vs text payloads, case, splits, common fields
    └── paic-facts.md     # 24 h windows, oldest first, 1–3 min lag, 60 requests/min shared, tail re-sends, retention
```

`SKILL.md` content outline:
1. **When to use:** any question about what happened in a PAIC tenant (errors, failed logins, config changes, restarts), before guessing from code.
2. **Core workflow:** pick a window and sources → filter on the tenant (`--level`, `-q`, `--txid`) → `search` to a file → read the JSON summary → query the file (jq / later `stats`, `patterns`) → narrow and repeat. Never print raw events into the conversation.
3. **Live tests:** start `tail -o file` in the background before the test, slice the file afterwards; wait 3 minutes for late events.
4. **Rules:** plog is read-only; never echo secrets or raw payloads (they hold tokens and personal data); check `truncated` and `covered` before concluding "nothing happened"; share the 60 requests/min (one tail per environment).
5. **Pointers:** to the four reference files.

Front matter carries the plog version (`metadata: {plog-version: 0.1.0}`) so `install` and `-v` can compare.

Day-1 checks (see [development.md](development.md#tests)): every command and option named in the skill exists (`skill lint` test); `references/commands.md` is regenerated and unchanged in CI; the skill and its references contain no tenant names, emails or keys; a manual try in Claude Code and Codex is logged in progress.md before each release.

## Roadmap

| Release | Adds | Why then |
|---|---|---|
| v1 | `conn`, `token`, `search`, `tail`, `skill` + the official skill | correct, agent-safe basics, usable by agents from day one |
| v2 (skill updated with each) | `stats` (counts by time bucket × fields), `patterns` (message templates, masked); both also work on a saved file with `--in <file>` | the summary-first tier: answers without dumping raw events into the conversation |
| v3 | `trace <txid>` (one transaction across AM and IDM sources), `changes` (config, ESV and restart changes in a window, with diffs) | the "what failed / what changed and who" questions |
| v4 | `watch` (tail + rolling summary + new-pattern lines + `--until <condition>`), markers, `incident` (outage window, changes, restarts, top errors → report) | live troubleshooting and one-command investigations |
| later | `query` (SQL over saved files, DuckDB), `ship` (example Filebeat / Alloy / OTel Collector configs), `doctor` | when real use needs them |

## Open questions

Tracked in [plan.md](plan.md#open-questions).
