# 0001: A new log-only CLI; pctl stays as it is

- **Status:** accepted
- **Date:** 2026-12-21

## Context

pctl is our earlier PAIC tool: connection profiles, tokens, journey tests, a local ELK stack, and log search. Agents used its log search more than anything else, and it has traps that silently give wrong or partial answers ([background.md](../background.md#what-went-wrong-with-pctl-log)). Fixing them touches almost every log command, and its other parts (ELK, journey tests) aren't needed for log work.

## Decision

Build **plog**, a new CLI only for PAIC logs, designed for coding agents first. pctl is left as it is (legacy): no fixes, no shared code, no shared config. plog keeps its own profiles in `~/.plog/`.

## Alternatives considered

- **Fix pctl in place.** The fixes reach nearly every log command and its output contract; the unrelated parts (ELK, journey) would keep slowing changes down.
- **Use frodo's log commands.** Slow on busy sources (filters after download at one request a second), output spread over lines, and we want to stay independent of it ([ADR 0004](0004-first-hand-no-frodo.md)).
- **Write investigation scripts per case.** That's what we did; each case cost about an hour.

## Consequences

- A clean start for agent-first behaviour: explicit windows, server-side filters, files plus a JSON summary.
- Users keep pctl for its other commands; plog needs its own `conn add`.
- Lessons from pctl become tests in plog.
