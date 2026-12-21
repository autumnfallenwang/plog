# 0006: conn and token keep pctl's format; token gets --scopes

- **Status:** accepted
- **Date:** 2026-12-21

## Context

People who used pctl know its `conn` and `token` commands. pctl's `token get` always asks for `fr:am:* fr:idm:*`, so its tokens couldn't read ESVs.

## Decision

`plog conn add|list|show|validate|delete` and `plog token get|decode|validate` use pctl's options (`--platform`, `--sa-id`, `--sa-jwk-file`, `--sa-jwk`, `--log-api-key`, `--log-api-secret`, `--description`, `--no-validate`, `--force`, `-f token|bearer|json`, `-v`). Two changes: `token get --scopes "<scope> …"` replaces the default scopes, and `conn add -c <file>` becomes `--from-file`, because `-c` means `--source` in the log commands. `token get -f json` shows the scopes actually granted.

## Alternatives considered

- **New option names**: no benefit, and it breaks habits.

## Consequences

- Easy to move from pctl; the config itself is separate ([ADR 0001](0001-new-log-only-cli.md)).
