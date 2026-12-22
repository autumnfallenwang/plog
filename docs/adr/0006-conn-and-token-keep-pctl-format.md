# 0006: conn and token keep pctl's format; token gets --scopes

- **Status:** accepted
- **Date:** 2026-12-21

## Context

People who used pctl know its `conn` and `token` commands. pctl's `token get` always asks for `fr:am:* fr:idm:*`, so its tokens couldn't read ESVs.

## Decision

`plog conn add|list|show|validate|delete` and `plog token get|decode|validate` use pctl's options (`--platform`, `--sa-id`, `--sa-jwk-file`, `--sa-jwk`, `--log-api-key`, `--log-api-secret`, `--description`, `--no-validate`, `--force`, `-f token|bearer|json`, `-v`). Two changes: `token get --scopes "<scope> …"` replaces the default scopes, and `conn add -c <file>` becomes `--from-file`, because `-c` means `--source` in the log commands. `token get -f json` shows the scopes actually granted.

Not carried over: pctl's `--admin-username` and `--admin-password` (plog never stores admin passwords), and pctl's rule that a profile must have a service account ([ADR 0005](0005-log-key-required-service-account-optional.md) makes it optional). `--from-file` reads pctl's YAML keys (`platform`, `sa_id`, `sa_jwk` or `sa_jwk_file`, `log_api_key`, `log_api_secret`, `description`), so a pctl connection file works unchanged; admin fields in it are ignored with a warning.

## Alternatives considered

- **New option names**: no benefit, and it breaks habits.
- **Importing a profile straight from pctl's `~/.pctl/connections.json`** (`conn add --from-pctl <profile>`): rejected in the M3 review (2026-12-21). plog and pctl stay separate: plog reads a pctl file only when given one with `--from-file`.

## Consequences

- Easy to move from pctl; the config itself is separate ([ADR 0001](0001-new-log-only-cli.md)).
- A pctl option name that plog changed or dropped (`conn add -c`/`--config`, `--admin-username`, `--admin-password`) gets an error naming plog's option and the fixed command, with secret values masked; `search` and `tail` add pctl's names for theirs (`--days`, `-l`, `--component`) in M4 and M5.
