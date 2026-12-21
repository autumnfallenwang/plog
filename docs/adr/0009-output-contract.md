# 0009: Output contract: files, one JSON summary, exit codes

- **Status:** accepted; exit code 1 added by [ADR 0019](0019-shared-options-exit-codes-home.md)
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
