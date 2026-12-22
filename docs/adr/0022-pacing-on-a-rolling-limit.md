# 0022: Short pauses when the shared rate limit runs low

- **Status:** accepted; changes the waiting rule in [design.md](../design.md#search)
- **Date:** 2026-12-21

## Context

The log API allows 60 requests a minute per environment, shared by every reader. plog keeps a reserve for the others: from M4 on, when an answer said 10 or fewer were left (`X-RateLimit-Remaining`), it waited for the reset the tenant announces (`X-RateLimit-Reset`), taking that for the end of a fixed minute.

The live comparison before M6's merge showed what the headers mean. `X-RateLimit-Reset` is always about 60 s from now, whenever it is asked, and `X-RateLimit-Remaining` recovers on its own: 9 left became 26 within 9 s. The limit is a rolling one: each request frees its place a minute after it was sent. So every pause lasted a full minute although places came free all along; it was most of why the feed fell up to 127 s behind on a busy source.

## Decision

When 10 or fewer requests are left, plog pauses 2 s for each request the count is below 11: 2 s at 10 left, 12 s at 5, 22 s at none, and never longer than the announced reset. The next answer brings a new count, so the pauses shrink as places come free and grow while other readers are busy.

A 429 still waits for the announced reset: it is rare, and a refused request says that nothing is left.

## Alternatives considered

- **Keep waiting for the reset:** the most polite, but a minute's stop for places that come free within seconds.
- **No reserve, rely on 429s:** pctl's way; it takes the last requests from every other reader first.
- **An even pace from the start (one request a second):** slows every short search for a limit it would never reach.

## Consequences

- Long searches, tails and feeds keep moving when the limit runs low, at about 20 requests a minute near the reserve and 3 a minute when the others use everything.
- `rate_limit_waits` counts more, shorter pauses.
