# 0014: Help system: one spec per command, three levels, examples first

- **Status:** accepted; shared option groups changed by [ADR 0019](0019-shared-options-exit-codes-home.md)
- **Date:** 2026-12-21

## Context

Agents and people learn a command from `--help`. frodo's three help levels (`-h`, `-hh`, `-hhh`) keep a command's own options apart from ~40 shared ones and document environment variables with their precedence, but its examples are missing and its first level has no output or exit codes.

## Decision

Each command has one spec (description, options with types, allowed values and defaults, examples, notes, output, exit codes, related commands). From it come: `-h/--help` (everything about the command, with 3+ examples), `-hh/--help-more` (plus shared options, grouped), `-hhh/--help-all` (plus environment variables with precedence, the full output reference, all examples), `--help --json`, `plog help <topic>` (`sources`, `filters`, `time`, `output`, `exit-codes`, `rate-limits`, `config`, `agents`), the skill's `commands.md`, and the README command table. Each command states what credential it needs. Errors say what went wrong, why, and the corrected command.

## Alternatives considered

- **One flat help screen**: shared options would bury the command's own.
- **Hand-written docs beside the help**: drift.

## Consequences

- Help is tested: snapshots of every level, a help lint (descriptions, types, defaults, 3+ examples, examples parse, no real tenant names), and a test per planned error message.
