# Changelog

All notable changes are listed here, one section per release. Versions follow [semantic versioning](https://semver.org/); 0.x until the v1 commands settle.

## 0.1.0 (not released yet)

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

- plog never changes a tenant. Output files and profiles are readable by their owner only, `plog-out/` ignores itself in git, and what plog prints from events is masked.
