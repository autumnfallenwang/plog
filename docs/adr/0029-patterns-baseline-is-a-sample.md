# 0029: On a tenant, the baseline of `patterns` is at most 20,000 events, spread over its time

- **Status:** accepted
- **Date:** 2026-12-22

## Context

`plog patterns --baseline <duration>` read every event of the time before the window. When the skill was tried on a live sandbox, an agent asked for "errors that were not there earlier today" and got an 18-hour baseline on a source that logs thousands of errors an hour: 150,000 events in 5 minutes, far from done, at 30 of the 60 requests a minute that every reader shares. Telling agents to ask for less didn't help: the question itself said "today" ([progress](../progress.md#2026-12-22)).

A baseline answers one question: was this pattern there before? That needs examples from the whole time, not every event. `watch` and `incident` already stop their look back at 20,000 events, but take the oldest ones, so the hours nearest to the window can be missing.

## Decision

- **At most 20,000 events** are read for a baseline that is a duration, on a tenant. `--max-events <n>` sets another limit; as before it holds for the window too. The window has no limit of its own without it.
- **All of it when it fits, else spread.** plog reads from the oldest event on, and after each page compares the pace so far with what is left of the time and of the limit. When the rest won't fit, it cuts the time left into equal parts, one for each 1,000 events still allowed, and takes the first page of each. A baseline that fits is read as before, with the same requests.
- **It says so.** `vs_baseline.sampled` is true and the `baseline_sampled` warning explains it: a rare pattern marked `new` may have been there, and the `baseline` counts are those of the sample.
- **A saved file is read whole:** it costs no requests.

## Alternatives considered

- **Stop at the oldest 20,000**, as `watch` and `incident` do: on the sandbox `incident`'s 2 hours before the window ended after 50 minutes that way, and a day would end before breakfast.
- **Cut every baseline into parts from the start:** 20 requests for a quiet hour that one request covers.
- **Read the newest events first:** the API returns the oldest first; no other order is documented.
- **Refuse a long baseline, or only warn:** the agent asked a fair question, and a sample answers it.

## Consequences

- A baseline costs about 20 requests at most, however long it is or busy the source; only a quiet one of many days takes more, one request for each day.
- `new` is certain only for a baseline that was read whole. The warning tells the two cases apart.
- `baseline.jsonl` holds the sample, in time order, each event as sent.
- `watch` and `incident` could use the same reading for their look back.
