# Changelog

All notable changes are listed here, one section per release. Versions follow [semantic versioning](https://semver.org/); 0.x until the v1 commands settle.

## Unreleased

- `conn add | list | show | validate | delete` and `token get | decode | validate` (M3): profiles in `~/.plog/` (moved by `PLOG_HOME` or `--home`), secrets from `PLOG_<NAME>_…` variables, `--from-file` for pctl's connection files, each credential checked against the tenant, `token get --scopes`, and the `config` help topic.
- `search` and `tail` (M4, M5): an explicit window with a zone, filters on the tenant (`-q`, `--txid`, one `--level` for every source), events written as the tenant sent them, page by page, a JSON summary with truncation and warnings, pacing within the shared rate limit, tail de-duplication and error survival, `--split-noise`, masked `--echo`; the `sources`, `filters`, `time`, `output` and `rate-limits` help topics.
- `feed` and `ship` (M6): a complete, resumable stream of the original events for log engines, a lag behind live, with a state file, rotation and a request cap; tested shipper configs for Filebeat, Grafana Alloy and the OpenTelemetry Collector into Elasticsearch and Loki; the `shipping` help topic.
- `stats` and `patterns` (M7): counts by time and fields with anomalies, and messages reduced to patterns with a baseline; on a tenant's window or a saved file (`--in`); the `presets` help topic and `presets.yaml`.
- `trace` and `changes` (M8): one transaction across AM and IDM as a timeline; config, ESV and restart changes in a window with who, diffs and flags; both on a tenant's window or a saved file.
- `watch`, `mark` and `incident` (M9): a line for each new error, change, restart or login failure, `--until` a condition is met, and following another run's file; names for moments that `--from` and `--to` take (`mark:<label>`); one report of an outage with what changed before it. `--backfill` on `tail` and `watch` adds the events tail didn't bring.
- `skill install | uninstall | list | show` (M10): the agent skill for Claude Code and Codex, in the current folder or with `--global` in the home folder; `install` also updates; the `agents` help topic; `-v` warns about a skill of another version.
- Short pauses instead of a full minute when the shared rate limit runs low; a `text_filter_json` warning when `/payload co` is used on JSON sources, where it never matches.
- Large events the tenant stored in two entries are joined for `stats`, `patterns`, `trace`, `changes`, `watch` and `incident` (`joined` in the summary); the files keep both entries as sent.
- Output files are readable by their owner only (`feed`'s keep the system's permissions, for shippers), and `plog-out/` ignores itself in git.
- `changes` leaves out `HEAD` and `OPTIONS` requests; an error about a blocked network names the agent's sandbox as the likely reason.
- `patterns --baseline <duration>` reads at most 20,000 events from a tenant, spread over the whole time when there are more, and says so (`sampled`, `baseline_sampled`).
- Scaffold (M2): `plog --help`, every v0.1 command's help at three levels and as JSON, `plog help <topic>`, errors that teach. The commands themselves are not built yet.
- Repository, design and decisions ([docs/progress.md](docs/progress.md)).
