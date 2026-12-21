# 0018: Time input: a zone is required, and one window form at a time

- **Status:** accepted
- **Date:** 2026-12-21

## Context

[ADR 0007](0007-no-hidden-time-window.md) makes the window explicit, but an explicit window can still be read wrongly. pctl accepted `2026-12-16` and times without a zone; whether such a time means UTC or local time is a guess, and a wrong guess shifts the window by hours (five, on the US East Coast) without any sign in the output. That is the same kind of silent mistake as pctl's `--days` overriding `--from/--to`.

## Decision

- A window is given as `--since <dur>` (ending now; units `s`, `m`, `h`, `d`) or as both `--from` and `--to`. Exactly one form: both forms, or only one of `--from`/`--to`, is a usage error.
- `--from` and `--to` are ISO 8601 times **with a zone**: `Z` or an offset (`-05:00`). Offsets are converted to UTC. A time without a zone, or a date alone, is refused; the error shows the same time written in UTC.
- `--from` must be before `--to`. A `--to` more than one minute in the future is refused (one minute allows for clock skew).
- The summary always shows the window in UTC. With `-v`, stderr also shows it in local time.
- Windows over 24 hours are split into 24-hour requests; the part older than the 30-day retention is skipped and reported as a warning.

## Alternatives considered

- **Treat times without a zone as UTC**: what most log APIs do, but a person in another zone types local time and gets the wrong window silently.
- **Treat them as local time**: the same guess the other way; agents often run on UTC machines.
- **`--from` alone means "until now"**: convenient, but a second meaning for one option; `--since` already covers it.

## Consequences

- Every time-related mistake fails fast with the corrected command, which is cheap for an agent to fix.
- Unit tests cover each rule; the `time` help topic explains them.
