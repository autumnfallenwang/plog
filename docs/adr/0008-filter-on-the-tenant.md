# 0008: Filter on the tenant

- **Status:** accepted; amended 2026-12-21 in M4 (one level filter for every source; noise only on request, moved not dropped)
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

## Amendment (M4, 2026-12-21)

The live check settled the details (plan Q5–Q8):
- `--level` is one tenant-side filter for every source and any mix of them: `/payload/level eq` for JSON sources, `/payload/severity eq` for environment-access, and `/payload sw "<LEVEL>:"` for idm-core, the only text source. It returned exactly what per-shape filters returned, so plog needs no per-source table.
- Nothing runs on the client by default. The noise list is applied only with `--split-noise`, which moves matching events to `noise.jsonl` instead of dropping them; the files otherwise hold every event the tenant returned. The list is pctl's and frodo's 97 AM debug loggers plus 6 observed ([research/pctl-log-code.md](../research/pctl-log-code.md#noise-pctl-frodo-then-and-now)).

