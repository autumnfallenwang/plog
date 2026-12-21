# 0007: No hidden time window

- **Status:** accepted
- **Date:** 2026-12-21

## Context

pctl's `--days` defaulted to 1 and silently overrode `--from/--to`; most of our searches covered a different window than asked ([background.md](../background.md#what-went-wrong-with-pctl-log)).

## Decision

Commands that search history require a window: `--from/--to` or `--since`. There is no default. The JSON summary always shows the window actually used, and windows over 24 hours are split into 24-hour requests automatically.

## Alternatives considered

- **A default like "last hour"**: convenient, but the same class of silent mistake.

## Consequences

- One more option to type; errors explain it and show the fixed command ([ADR 0014](0014-help-system.md)).
