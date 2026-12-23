# 0025: `watch` prints a line when something happens and ends on a condition; `incident` puts facts in order and names no cause

- **Status:** accepted; how `incident` reads errors and fills its timeline changed in [ADR 0033](0033-repeated-page-edges-and-reading-around-an-outage.md)
- **Date:** 2026-12-22

## Context

`tail` records everything, and nobody can read it: idm-core alone writes about 18,000 events a minute. During a test or a restart the questions are "is anything new going wrong", "tell me when it's done" and "was it my change". Afterwards the question is "what happened".

The M9 live check (sandbox, dev and staging tenants, counts and shapes only) found:

- The tail endpoint takes a filter. In the same 70 s, a filter for what matters returned 49 events where the unfiltered tail returned 22,516 on dev, and 1,571 against 19,818 on the sandbox. It lost fewer of the events that matter than the unfiltered tail did.
- Events reach tail 20–25 s after they happen, 39 s at most, in 4 minutes on three tenants.
- Tail and search return an event as the same bytes (all 2,188 compared), so lines can be compared. In 5 busy seconds on the sandbox the unfiltered tail had lost 329 of 1,204 events.
- Each tenant had stretches without a successful login in the last 29 days (3 to 5 each, 13 minutes to 55 hours), found by the rule from [ADR 0023](0023-stats-and-patterns-analyse-locally.md).

## Decision

**`plog watch <conn>`** is tail's loop with an analysis on top.

- **It asks the tenant only for what it reports**: logins, messages of `--level` (default `error`), IDM 5xx answers, config and ESV changes, restarts. `-c`, `-q` and `--level` change that. The raw events it gets go to `events.jsonl` as sent.
- **stdout is lines, one for each thing that happened**, so an agent that wakes on each line wakes for a reason: `NEW` (an error pattern not seen in the hour before, from a search at the start), `CHANGE`, `RESTART`, `LOGINS` (no success for 10 minutes while others fail; working again), `GAP` (events may be missing), and a `SUM` line every `--every` (default 1 minute). The JSON summary goes to stderr, as with `tail --echo`, and to `watch.json`.
- **`--until <condition>`** ends it, exit 0. If the time is over first, exit 1, so `plog watch … && next-step` is safe. The conditions are a small fixed language: `restart ready`, `no SUCCESSFUL for 10m`, `FAILED>5/1m`, `errors>0`, `new>0`, `text "<words>"`, joined with `or`. Anything else is a usage error: a mistyped condition must not wait for ever. Absence is judged a minute late, because events arrive late.
- **`--in <file>`** watches a file instead: a finished one is played through by its own times; one that a running tail or watch still writes is followed. This is how several readers share one tail.
- **One tail, many readers:** a running tail or watch notes its file in plog's folder. A second one on the same profile gets a warning that names the file and the command to follow it. It isn't refused: two sources sets are a fair reason for two tails, and pacing ([ADR 0022](0022-pacing-on-a-rolling-limit.md)) keeps both within the limit.
- **`--backfill`** (tail and watch) searches the same span again once 3 minutes have passed and writes what tail missed to `late.jsonl` beside the events, never into them.

**`plog mark <label>`** notes a time under a name, in `plog-out/marks.jsonl` (or `$PLOG_MARKS`). Every `--from` and `--to` accepts `mark:<label>`. Marks are never written into an events file, which holds only what the tenant sent.

**`plog incident <conn> --from … --to …`** answers "what happened" in one run: logins and stretches without a success, config, ESV and restart changes from 2 hours before (`--before`), error patterns that are new against that time, IDM 5xx answers. It prints findings and a short timeline, and writes `report.md`.

- **It gives facts and their order, never a cause.** "The last change before the failures: …" is a fact a reader can check; "caused by" isn't. Each finding has the command that shows its events.

## Alternatives considered

- **`tail --summary` instead of a new command:** tail's promise is every event as sent; watch's is few lines and a filter by default. One command with both would need its options explained twice.
- **`--between-marks a b` on each analysis command:** one more option on six commands; `mark:` in the times plog already takes does the same.
- **Free text as a condition** (`--until 'ready'`): a typo of `restart ready` would search for a text that never comes.
- **A server that shares one tail among readers:** plog has no background process ([design](../design.md)); a file is enough.
- **A line of metrics (`/monitoring/prometheus/…`) beside the logs, and a trace printed live as its events arrive:** left for when a real use needs them. `restart ready` covers the first case seen, and `plog trace` takes 1.5 s once the events are there.

## Consequences

- With the default filter, watch doesn't see other events; its `events.jsonl` isn't a full record. `plog tail` or `plog search` give that.
- `restart ready` means the first IDM and the first AM instance are up. Others may follow: the logs don't say how many there are.
- The baseline search costs a few requests at the start.
