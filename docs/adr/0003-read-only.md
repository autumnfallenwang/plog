# 0003: plog never writes to a tenant

- **Status:** accepted
- **Date:** 2026-12-21

## Context

plog is meant to be run by agents, often unattended. A tool that can only read can't break a tenant by mistake, and can be allowed to run without asking.

## Decision

Every request plog makes is a read (`GET`), except the OAuth token request for the optional service account. No command creates, changes or deletes anything in a tenant. A test asserts this for every command.

## Alternatives considered

- **Add write commands later "behind a flag".** That would make every plog command something to approve before running.

## Consequences

- plog is safe to allow in agent permission settings.
- Anything that needs a write (for example an ESV change) belongs in other tools.
