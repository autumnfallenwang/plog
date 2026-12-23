# 0032: What plog prints is plain; `--mask` hides tokens and personal data

- **Status:** accepted; replaces the masked output of [ADR 0009](0009-output-contract.md), [ADR 0023](0023-stats-and-patterns-analyse-locally.md) and [ADR 0024](0024-trace-and-changes.md)
- **Date:** 2026-12-22

## Context

The events files hold what the tenant sent, but whatever plog printed from them was masked, unless `--no-mask`. The tests on real tenants showed what that costs:

- **It hid what was asked for.** A `changes` diff said `<masked>` for a field whose name ends in `token`, even with `--no-mask`, and the person who made a change was `<email>`.
- **It promised more than it did.** Cookies written inside a message as `name=value; name=value` were printed whole, so "masked" output wasn't safe to pass on.

Log tools keep what they are given and leave masking to an option: Splunk, Elasticsearch, Grafana Loki with Alloy, Datadog and CloudWatch all do; pctl and frodo have no masking at all.

## Decision

- **Plain by default.** What `stats`, `patterns`, `trace`, `changes`, `incident`, `watch` and `tail --echo` print from events, and the reports they write, shows values as the tenant sent them.
- **`--mask`** on each of these hides JWTs, bearer and basic credentials, the values of secret-looking fields (passwords, tokens, secrets, API keys), `Authorization` and `Cookie` values, cookies in a text (`name=value; name=value`, or after the word cookie), and email addresses. It covers stdout and the reports.
- **The events files, and `feed`, are never masked,** with or without it.
- **`--no-mask` is gone.** Whoever types it is told that plain is the default, with the command that works.
- **Not a matter of masking:** plog's own keys, secrets and tokens are never printed (only `plog token get` prints a token, because that is its job). An encrypted value in a config shows as `<encrypted>`: it is written anew at every save, so its text says nothing. `patterns` puts `<id>`, `<email>` or `<jwt>` for the parts that differ, to count messages that are alike together.
- **The skill tells an agent** that output is plain, to add `--mask` when the user asks for it or when the output leaves the conversation (a ticket, a chat, a report), and still never to print an events file.

## Alternatives considered

- **Masked by default, with better rules:** still hides what was asked for, and no set of rules finds every secret in free text, so the promise stays wrong.
- **Mask the events files too:** they would no longer be the tenant's original data ([ADR 0009](0009-output-contract.md)), and a masked value can't be brought back.
- **A setting for the whole installation** (an environment variable): possible later; an option on the command shows in the command what its output is.

## Consequences

- An agent's conversation can hold tokens and personal data that were in the messages it asked about. The short output keeps that small: patterns, counts and single lines, no event dumps.
- `--mask` is a help, not a guarantee: a secret that looks like an ordinary word stays. The help says so.
- Whoever ships events with `feed` masks them in the shipper or the engine; `plog help shipping` names what those offer.
