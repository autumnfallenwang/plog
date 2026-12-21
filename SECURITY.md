# Security

## Reporting a vulnerability

Please report security problems privately through GitHub: **Security → Report a vulnerability** on this repository. Don't open a public issue for them.

## Never post real tenant data

plog reads PAIC logs, which contain access tokens, session ids, user names, emails and other personal data. In issues, pull requests, discussions and test fixtures:

- never paste raw log events, JSONL files from `plog-out/`, or `plog` output that wasn't masked;
- never include log API keys or secrets, service-account keys (JWKs), tokens, or tenant URLs;
- replace tenant names, journey names, user names and ids with placeholders (`<tenant>`, `<journey>`, `<user>`, `00-abc…`).

If you've posted something sensitive by mistake, delete it and rotate the key.

## How plog handles secrets

- plog is read-only: it never changes a tenant ([ADR 0003](docs/adr/0003-read-only.md)).
- Profiles live in `~/.plog/` with owner-only permissions; secrets can come from environment variables instead.
- Secrets are never printed, logged or put on a command line by plog; `conn show` masks them.
- Raw events go only to files you choose; printed samples are masked.
