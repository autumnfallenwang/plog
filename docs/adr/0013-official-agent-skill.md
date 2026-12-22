# 0013: An official agent skill ships with every release

- **Status:** accepted
- **Date:** 2026-12-21

## Context

Agents work better with a short guide to a tool. Our earlier skills for pctl and frodo lived in a separate repo and went stale: one described a version we had replaced, one taught pctl's `--from/--to` trap.

## Decision

The skill lives in this repo at `skills/plog/` (`SKILL.md` plus `references/`), carries plog's version, and ships in every release (npm package, binaries, and a separate zip). `plog skill install [--for claude|codex|both] [--scope user|project]` installs the bundled copy; `plog skill show` prints it. `references/commands.md` is generated from the CLI's own command specs. Tests check that every command and option the skill names exists and that versions match. A command or option change updates the skill in the same commit.

## Alternatives considered

- **A separate skills repo**: drifts, as before.
- **No skill, only `--help`**: agents read help, but a skill gives the workflow and the rules (read-only, check `truncated`, don't print raw events).

## Consequences

- The skill is part of every change's review.
- Install paths for Codex need re-checking when implemented (its docs disagree on the repo path). Done in M10.
- The install defaults and `--scope` above were replaced before they were built: see [ADR 0026](0026-skill-install-both-here-update-uninstall.md).
