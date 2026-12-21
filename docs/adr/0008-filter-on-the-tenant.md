# 0008: Filter on the tenant

- **Status:** accepted
- **Date:** 2026-12-21

## Context

Filtering after download is slow and gets cut off on busy sources: errors-only over 30 minutes of a debug source took 96 s and was truncated client-side, versus 2 s and complete with a `_queryFilter`.

## Decision

`-q` is sent as `_queryFilter`, `--txid` as `transactionId`, and `--level` is turned into a tenant-side filter: field filters for JSON payloads (`/payload/level eq "ERROR"`), text matches for text payloads (`am-core`, `idm-core`: `/payload co "SEVERE"`). Only the noise filter (plog's own list of noisy loggers, editable in config) runs on the client.

## Alternatives considered

- **Client-side level filtering** (pctl, frodo): simpler, but slow and truncation-prone.

## Consequences

- plog must know which sources carry text vs JSON payloads, and the help explains filter syntax per source.
- Filter mistakes (no leading `/`) are caught before sending.
