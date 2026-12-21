# 0019: Shared options, exit code 1, plog's home folder, secret variable names

- **Status:** accepted
- **Date:** 2026-12-21

## Context

The help design ([ADR 0014](0014-help-system.md)) listed shared options that no command defined (`--config`, `--format`, `--mask`) and options that belong to one command (`-o` is a folder for `search` and a file for `tail`; `--strict` only applies to `search`). The exit codes in [ADR 0009](0009-output-contract.md) had no code for failures that are neither usage, auth nor API errors. Environment-variable secret names were undefined for profile names such as `my-dev`, and the noise list was "editable in config" with no config file. The help framework, built first, needs all of this fixed.

## Decision

- **Shared options in v0.1**, on every command: `-v/--verbose`, `--home <dir>`, the help flags (`-h`, `-hh`, `-hhh`, `--help-more`, `--help-all`, `--json` with a help flag) and `--version`. `-o/--out`, `--strict`, `-f` and `--no-mask` belong to the commands that use them. `--mask` and `--fields` become shared options in v0.2, with `stats` and `patterns`.
- **plog's home folder** is `~/.plog/` by default; `PLOG_HOME` moves it and `--home` overrides `PLOG_HOME`. It holds `connections.json` (mode 600), an optional `noise.json` with the user's additions to the noise list, and `cache/` (each profile's source list).
- **Exit codes:** 0 done, **1 any other failure** (an unexpected error, output that can't be written), 2 usage (bad options, an unknown profile, a profile without the credential the command needs), 3 authentication, 4 API error after retries, 5 truncated with `--strict`.
- **Secret variables:** `PLOG_<NAME>_LOG_API_SECRET` and `PLOG_<NAME>_SA_JWK`, where `<NAME>` is the profile name in upper case with `-` turned into `_`. A variable that is set is used instead of the file's value. Profile names use letters, digits, `-` and `_`; `conn add` refuses a name whose variable form clashes with an existing profile.

## Alternatives considered

- **`--config <file>` for the profiles file only**: the noise list and the source cache need a place too; one folder covers all three.
- **Exit 1 for usage errors** (commander's default): an agent couldn't tell a typo from a crash.
- **Keep `-o` and `--strict` as shared options**: their meaning differs per command, which is what shared options must not do.

## Consequences

- [ADR 0009](0009-output-contract.md) gains exit code 1, and the shared option groups in [ADR 0014](0014-help-system.md) change; both point here.
- Tests run with `PLOG_HOME` set to a temporary folder, so they never touch the real profiles.
