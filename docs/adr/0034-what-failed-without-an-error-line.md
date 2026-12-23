# 0034: `trace` counts failed requests and syncs as problems, and names the search for what has no id

- **Status:** accepted; adds to [ADR 0024](0024-trace-and-changes.md)
- **Date:** 2026-12-22

## Context

Everyday questions asked of real tenants found answers that were there and didn't show.

- IDM's audit events say what happened in fields, not in a message. A record change (idm-activity) carries an empty `message`, or one that only repeats the operation; a sync (idm-sync) has none unless it failed. plog took the empty message for the text, so a record's 56 changes became one empty pattern, and `trace` showed a sync as the word `sync`.
- These events, and IDM's answers with a 5xx, are logged at level INFO also when they failed. `problems` looked at levels only, so a failed request had none.
- When a script fails in IDM, the exception is in idm-core within the same moment, without a transaction id. `trace` can't find it by the id.

## Decision

- **An event with an operation or a mapping is described by it:** `PATCH managed/<type>/<id>`, `sync <mapping> CREATE (ABSENT)`. A status is added when it isn't a success, and a message when it says more than the operation. This holds wherever plog puts an event into words.
- **`patterns` counts them by what was done:** one pattern for each operation and record type, and for each mapping, action, situation and status. These are never merged into `<*>`: which mapping failed is the answer.
- **In `trace`, an answer with a 5xx and a record change or sync that failed are problems,** whatever their level: after messages with an exception, before frequent warnings. 4xx answers aren't: a 401 is a normal step of many journeys.
- **For a 5xx from IDM, `next` has the idm-core search for that moment:** from the start of the request, at most 10 seconds before the answer, to a second after it, for lines with an exception or a SEVERE level.

## Alternatives considered

- **Show the exception from idm-core in the trace:** it has no id, and on a busy tenant other requests fail in the same second. plog would name a cause it can't know.
- **Only `--level error` for that search:** idm-core writes the exception as a line of its own, without a level.
- **A command for a record's history:** `search` and `stats` with one filter on idm-activity answer it. The help and the skill say so now.

## Consequences

- `problems` can hold entries at level INFO.
- Patterns of idm-activity and idm-sync from before don't match the new ones; compare a window with a baseline read by the same version, as `--baseline` does.
