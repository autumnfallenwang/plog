# Changelog

All notable changes are listed here, one section per release. Versions follow [semantic versioning](https://semver.org/); 0.x until the v1 commands settle.

## 0.1.0 (2026-12-25)

The first release: PAIC logs for coding agents and log engines, read-only.

**Getting in**

- `conn add | list | show | validate | delete`: profiles in `~/.plog/` (moved by `PLOG_HOME` or `--home`), secrets from `PLOG_<NAME>_…` variables, `--from-file` for pctl's connection files; each credential is checked against the tenant.
- `token get | decode | validate`: service-account tokens, with `--scopes`.
- Works behind a company proxy (`HTTPS_PROXY`, `NO_PROXY`) and with a company CA (`NODE_EXTRA_CA_CERTS`).

**Reading logs**

- `search` and `tail`: an explicit window with a time zone, filters that run on the tenant (`-q`, `--txid`, one `--level` for every source), events written exactly as the tenant sent them, and one JSON summary that says what was covered, what was cut short and why. Both keep within the tenant's shared rate limit.
- `feed` and `ship`: a complete, resumable stream of the original events for log engines, with tested configs for Filebeat, Grafana Alloy and the OpenTelemetry Collector into Elasticsearch and Loki.

**Answering questions without printing events**

- `stats`: counts by time and fields, with presets such as `logins`, and what stands out.
- `patterns`: messages reduced to patterns, counted, with the new ones marked. A baseline too large to read whole is sampled over all of its time, and the summary says so.
- `trace`: one transaction across AM and IDM as a timeline.
- `changes`: who changed which config and ESVs, with diffs, and when AM and IDM restarted.
- `watch`, `mark` and `incident`: a line for each new error, change, restart or login failure, `--until` a condition is met; names for moments; one report of an outage with what came before it.
- All of them work on a tenant's window or a saved file (`--in`), and join large events that the tenant stored in two entries.

**Agents**

- `skill install | uninstall | list | show`: the agent skill for Claude Code and Codex, in the current folder or everywhere with `--global`.
- Every command explains itself: `-h`, `-hh`, `-hhh`, `--help --json`, and `plog help <topic>`.

**Safety**

- plog never changes a tenant. Output files and profiles are readable by their owner only, and `plog-out/` ignores itself in git. `--mask` hides tokens, passwords, cookies and emails in what is printed.

*The rest is for those who used a test version: what changed from one to the next.*

### Changed since 0.1.0-rc.5

From a 24-hour `feed` on real tenants, compared with the log API event by event: 1.4 million events, none missing and none twice.

- **`feed` prints its progress line every minute while it catches up too,** between the pages of a long read and in its waits. It printed only between reads, so it said nothing for up to 21 minutes after a burst of events and looked stuck. `behind_max_seconds` now also counts how far it falls behind during a read.
- **Loki's line limit is explained** in the configs `plog ship` prints for Loki, `plog ship -h`, `plog help shipping` and [shipping.md](docs/shipping.md): Loki refuses lines over 256 KB unless `max_line_size` is raised, a few events are larger, and the shipper then reports the whole batch as dropped although only that event is missing.

### Changed since 0.1.0-rc.4

From everyday questions asked of real tenants.

- **Record changes (idm-activity) are described** by operation and record, `PATCH managed/<type>/<id>`, in `trace` and `patterns`; they were blank, because their message is empty. Changed fields are added in brackets, and the status when it isn't a success. `patterns` counts them by operation and record type, and no longer mixes creates and updates of AM's config.
- **Syncs (idm-sync, idm-recon) are described** by mapping, action and situation, `sync <mapping> CREATE (ABSENT)`; a failed one with its status and reason too. `patterns` counts them by mapping, action, situation and status.
- **`trace`: `problems` also lists** answers with a 5xx, and record changes and syncs that failed, although the tenant logs them at level INFO. They come after messages with an exception and before frequent warnings. In a timeline that doesn't fit they are kept like errors.
- **`trace`: after a 5xx from IDM, `next` starts with the idm-core search** for that moment. IDM logs the exception of a failed script without a transaction id, so `trace` can't find it, and doesn't guess.
- **Help:** `plog help sources` and `changes -h` say that the history of users and other records is in idm-activity; `help sources` has the command, and says what else is where. `plog help shipping` and [shipping.md](docs/shipping.md) show how to find a transaction id in Elasticsearch and Loki: by its beginning, since most events add `/0` or similar to it. The skill has the question "What happened to this record?".

### Changed since 0.1.0-rc.2

From tests on real tenants. The first two can change what a script or a test expects.

**Output is plain, `--mask` hides**

- `stats`, `patterns`, `trace`, `changes`, `incident`, `watch` and `tail --echo` print values as the tenant logged them, on stdout and in their reports. Until now emails, tokens and secret-looking values were replaced.
- New option `--mask` on these commands: `<jwt>`, `<masked>` and `<email>` instead of JWTs, bearer and basic credentials, values of secret-looking fields (also in JSON or `password=…` inside a message), cookies (every value of `name=value; name=value`, and pairs after the word cookie) and email addresses. `tail --mask` needs `--echo`. Very long texts no longer take minutes to mask.
- `--no-mask` is gone: exit 2, with the command that works.
- `changes` shows the values of fields such as `clientSecret` or `idToken` in a diff; with `--mask`, `<masked>`. An encrypted value is `<encrypted>` either way.
- The same as before: events files and `feed` are never masked, `patterns` writes `<id>`, `<email>`, `<jwt>` and the like where messages differ, and plog never prints its own keys.

**An option given twice is refused**

- Exit 2 for any option with a value, such as `-c am-core -c idm-core`, which silently searched only the last. The error has the corrected command: lists are joined (`-c am-core,idm-core`), filters combined (`-q '(a) and (b)'`), of anything else both variants are shown.

**Right results**

- The event a tenant repeats at the start of each page is written and counted once. New summary field `repeats_skipped` in `search`, `stats`, `patterns`, `trace`, `changes` and `incident` (not with `--in`). `events` is lower by that number than in rc.2.
- `incident` reads the logins first, then all errors from 5 minutes before the last good login to 10 minutes after the first failure, and the rest as a sample spread over the window when there are too many (20,000 for each kind, or `--max-events`). Before, it read the oldest 20,000 and could stop before the outage. When something is a sample, `truncated` is true, `reason` says so and a finding names it; `baseline_sampled` warns when the time before the window is one. A file (`--in`) is read whole, without a limit unless you give one.
- `incident`'s `timeline` has 30 lines by default (was 20), chosen by weight and printed in time order: logins, restarts, changes, then new errors, those with an exception and the frequent ones first. Instances that start within 15 minutes of each other are one line. The last line says what is left out.
- `trace`: `problems` lists messages with an exception first, then the most frequent; `more_problems` says how many there are beyond the 5.
- `watch` prints at most 5 NEW lines a minute on stdout, those with an exception first, then a NEW line that counts the others. `watch.txt` has every line; counts and `--until "new>0"` are as before. When the time before the start is too busy to read whole, it reads a sample of all of it, no longer its oldest part.
- `tail`: new summary field `before_start` (`{events, from, complete: false}`, or null): events from before the start, of which the tenant's first answer has only some.

**Input**

- Suggested commands run as printed: a window without zones is corrected at both ends at once, never ends before it starts, and never in the future. `--to <date>` suggests the end of that day.
- pctl's `--days` next to `--from` and `--to` is left out of the suggestion instead of adding a second window.
- `mark:step-3` finds a mark named "step 3" too, when it is the only match.

**Help and installation**

- Corrected: exit codes 1 (`watch --until` out of time) and 5 (every command with `--strict`), the files in plog's folder, what a log key is for, `tail`'s pauses. One wording for how late events arrive: usually within a minute, sometimes only after 3.
- New in the help: when a wrong password counts as a failed login (when the journey ends there), and that `feed` sends unmasked events, with what Elasticsearch and Grafana Alloy offer to mask them.
- The install scripts recognise a plog installed with npm and no longer call it another program. The release page starts with the install commands. The README says what to do when the shell still starts an older `plog` (`rehash`).
