# 0027: Split entries are joined when plog analyses them, never in the files

- **Status:** accepted
- **Date:** 2026-12-22

## Context

A JSON event too large for one log entry is stored by the tenant as two `text/plain` entries ([Ping's docs](https://docs.pingidentity.com/pingoneaic/tenants/audit-debug-logs-pull.html)). Until now plog counted such fragments (`split_entries`) and went on without them. For `search` that is right: its file holds what the tenant sent. For the analysis commands it is not: with a change stored in two halves, `plog changes` and `plog incident` listed the small changes and left out the large one. A full replace of a big config object is the change most worth seeing, and the likeliest to be split.

What we know about the halves is only what Ping writes. A sandbox searched for them held none, and the largest event seen live (235 KB, idm-config) came whole. So the size at which the tenant splits, the order of the two halves and their times are not known.

`changes` does receive the halves: its filter excludes GET requests (`!(… eq "GET")`), which a text entry passes.

## Decision

- **The files stay as they are.** `search`, `tail`, `feed` and the `events.jsonl` of every analysis run hold the two entries exactly as sent ([ADR 0009](0009-output-contract.md)).
- **What plog analyses is the whole event.** `stats`, `patterns`, `trace`, `changes`, `incident` and `watch` put the two halves together first, on a tenant's window and on a saved file. On a saved file this comes before the filters, so a field filter finds the event there.
- **A join is made only when it is certain:**
  - both are `text/plain` entries of the same JSON source, at most 5 seconds apart;
  - neither is a JSON object by itself, and the two texts together, in either order, are;
  - of several possible partners the nearest in time is taken, and with two equally near none is. Two saves of one object can be cut at the same place, and a mix of the two would be a change nobody made.
- **What was done is said.** `joined` in the summary counts the events put together (only there when it isn't 0), and `events` counts each of them once. The `split_entries` warning is left for the halves without a partner.

## Alternatives considered

- **Join in the files too:** the file would no longer be what the tenant sent.
- **Only warn, louder:** an agent would have to find and join the halves itself, with a script that prints parts of config objects.
- **Join by order alone** (each fragment with the next): right only if the tenant always stores and returns the halves side by side, which nobody has confirmed.

## Consequences

- `changes` and `incident` no longer miss a large config change that was split.
- `trace`, `watch` with its default level, and any field filter ask the tenant by field, and the tenant can't match a field in half an event. There plog still never sees the halves. For config changes, `plog changes` is the command that does.
- An event the tenant ever stores in three entries stays unjoined, and is counted in the warning.
- When a real split event turns up, compare it with the rules above and note its shape in [the API notes](../research/paic-log-api.md).
