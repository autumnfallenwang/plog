# 0009: Output contract: files, one JSON summary, exit codes

- **Status:** accepted; exit code 1 added by [ADR 0019](0019-shared-options-exit-codes-home.md); amended 2026-12-21 in M4 (original events, metadata only in the summary); samples are plain, not masked, since [ADR 0032](0032-plain-output-mask-is-an-option.md)
- **Date:** 2026-12-21

## Context

Agents read command output in a limited context; harnesses keep only an excerpt of a failing command's output. Raw logs carry tokens and personal data.

## Decision

- Raw events go to files (default `./plog-out/<conn>-<command>-<UTC time>/`), written page by page so a killed run keeps what it had.
- stdout is one short JSON summary: window, sources, filters, counts, pages, requests, rate-limit waits, seconds, `truncated` (with reason), `covered` (first and last timestamp), file paths. Later commands add `anomalies` and `next`.
- Progress goes to stderr; secrets never appear anywhere; printed samples are masked.
- Exit codes: 0 done (including 0 events and truncated), 1 any other failure, 2 usage, 3 auth, 4 API error after retries, 5 truncated with `--strict`.

## Alternatives considered

- **Print events to stdout** (pctl's default): floods the conversation.
- **Non-zero exit on truncation by default**: the agent would lose most of the output.

## Consequences

- Every command must report partial results honestly in the summary.
- Tests check the summary shape and exit codes.

## Amendment (M4, 2026-12-21)

plog's output is read by agents, log shippers and live tails, not by people, so:
- **The events files are the tenant's events exactly as sent:** each line is the event's original text (no re-serialisation, field reordering or escaping; checked live, byte for byte), and nothing is added, dropped or rewritten unless the user asks (`-q`, `--level`, `--txid` on the tenant; `--max-events`; `--split-noise`). tail writes an event the endpoint sends twice only once, and counts it.
- **The run's metadata is the stdout summary and nothing else.** plog adds no metadata to events and saves no summary file: an agent reads the summary from the command's output, a script redirects it, and a shipper adds per-event fields itself ([shipping.md](../shipping.md)). pctl's default output wrapped the events in a metadata document; that's not carried over.
- **stdout is one thing at a time:** the summary, or with `tail --echo` the event stream (the summary then goes to stderr). Progress lines go to stderr.

