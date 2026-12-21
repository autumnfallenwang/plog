# 0010: A small v1, then one release at a time

- **Status:** accepted
- **Date:** 2026-12-21

## Context

We know many useful features (summaries, traces, change history, live watch, incident reports). Building them all at once delays everything and guesses at details.

## Decision

The first version, v0.1, has only `conn`, `token`, `search`, `tail` and `skill`. Then: v0.2 `stats` and `patterns`; v0.3 `trace` and `changes`; v0.4 `watch` (with `--until` and markers) and `incident`; later `query`, `ship`, `doctor`. Each release is used in real work before the next one starts ([later-features.md](../later-features.md)).

## Alternatives considered

- **Build the incident command first**: it depends on everything else.

## Consequences

- The first release is useful on its own: correct search and tail, agent-safe.
- Later plans can change after real use.
