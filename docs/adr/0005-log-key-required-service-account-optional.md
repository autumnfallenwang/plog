# 0005: Log API key for log commands; service account optional

- **Status:** accepted
- **Date:** 2026-12-21

## Context

The PAIC log API uses a log API key and secret, separate from service accounts. A log key can only read logs. Service-account scopes for AM and IDM are all-or-nothing (read and write). Some future features would benefit from a service account (names from ESV "last changed by", live restart status), and `token` is useful on its own.

## Decision

A profile holds a log API key, a service account, or both. Log commands need the log key. `token` needs the service account. Later features use the service account only to enrich results (and work without it, saying what's missing). Profiles keep the service account in place for those uses.

## Alternatives considered

- **Service account only** (if its token can read logs): not documented for service accounts; and it would put write-capable credentials behind a read-only tool.
- **Log key only, drop service accounts**: loses `token` and future enrichments.

## Consequences

- The common case needs only a read-only credential.
- `conn validate` checks each credential separately.
