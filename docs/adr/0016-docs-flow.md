# 0016: Docs flow: README, plan, progress, ADRs

- **Status:** accepted
- **Date:** 2026-12-21

## Context

We want a simple, Markdown-only way to keep design, decisions and progress together, like our home apps, without process tooling.

## Decision

- `README.md`: what plog is, status, install, quick use, docs and decisions tables.
- `docs/plan.md`: v1 scope, open questions, milestones with status.
- `docs/progress.md`: dated log, newest first: what was done, tests added, what was checked by hand.
- `docs/adr/`: one decision per file, from `0000-template.md`.
- `CHANGELOG.md`: one section per release.
- A decision → an ADR, the plan updated, a progress entry. A command or option change → help spec, skill and docs in the same commit.
- Notes that name real environments stay in the gitignored `private/` folder; the repo is public.

## Alternatives considered

- **Agent skills or other tooling for the dev process**: not needed now.

## Consequences

- Every pull request is checked for these updates (see the pull request template).
