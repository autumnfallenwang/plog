# 0033: The event a tenant repeats between two pages is written once; `incident` reads around the outage

- **Status:** accepted; adds to [ADR 0009](0009-output-contract.md) and [ADR 0025](0025-watch-and-incident.md)
- **Date:** 2026-12-22

## Context

Two results on real tenants were wrong without a warning.

**The same event twice.** When a search takes more than one page, the last event of a page came back as the first of the next. Checked live with two sources and two page sizes: at every one of 24 page edges exactly one event, byte for byte the same; the repeats move with the page size, so the tenant doesn't store them twice; no event was missing, and none came twice within a page. So `stats` and `patterns` counted about one event in a thousand twice.

**An outage without its cause.** `incident` stops reading errors at 20,000 for each source. They come oldest first, so on a busy tenant the reading ended before the outage began, and the report said nothing about the errors that started it. Its timeline had the same trouble: 246 entries, most of them error patterns seen once, shortened from the middle, which cut out the restart.

## Decision

- **The repeat is dropped, and counted.** When the first event of a page is, byte for byte, the last one of the page before, it is written once. The summary says how many (`repeats_skipped`). Only this place is looked at: two equal lines elsewhere are two events, and stay.
- **`incident` finds the outage first.** It reads the logins, then the errors: all of them from 5 minutes before the last good login to 10 minutes after the first failure, and the rest of the window as a sample spread over its time, read the way `patterns` reads a baseline ([ADR 0029](0029-patterns-baseline-is-a-sample.md)). Without an outage the whole window is read that way. The report says where it is a sample.
- **The timeline goes by weight.** Logins, restarts and changes come first; instances that start one after another are one line; then new errors, those with an exception and the frequent ones first, until 30 lines are full. What is left out is counted, and `report.md` has everything.

## Alternatives considered

- **Drop every repeated line of a search:** two events can be equal, and in the original data they are two.
- **Keep the repeat and only warn:** every count would still be wrong, and a shipper would store it twice. What the tenant holds is one event.
- **Raise `incident`'s limit:** the tenant gives at most 60,000 events a minute, shared with every other reader, and a busy one logs more than that.
- **Read errors from the newest back:** the API returns the oldest first; no other order is documented.

## Consequences

- A file from a search holds one line for each event the tenant returned, less the repeats at page edges; the count says how many.
- `incident` reads the logins before it starts on the errors, so it takes a few seconds longer.
- An error that happened once, away from the outage, can be missing from the sample on a busy tenant; the report says so, and `plog search` finds it.
