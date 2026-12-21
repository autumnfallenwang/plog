# Progress

A dated log of what was done and decided, newest first. The plan and milestone status live in [plan.md](plan.md).

---

## 2026-12-21

- **Checked that every pctl finding came across** ([background.md](background.md#where-each-finding-went)): added a finding → answer table, and four details that were only in help text: `search` warnings for a window ending in the last 3 minutes, split large entries and skipped retention; `tail --echo` masked by default; `lnav` as the viewer for people; re-joining split entries noted for later.
- **Repo created** (M1): public, MIT licence; docs, ADRs, issue and pull-request templates, security and contributing notes. No code yet.
- **Design for v1** (M0): [design.md](design.md): `conn`, `token`, `search`, `tail`, `skill`; principles, output contract, help system, agent skill; later releases in [later-features.md](later-features.md); shipping to Elastic/Loki in [shipping.md](shipping.md); build and release in [development.md](development.md).
- **16 decisions** accepted ([ADR 0001](adr/0001-new-log-only-cli.md)–[0016](adr/0016-docs-flow.md)): a new log-only CLI with pctl left as is; TypeScript on Node; read-only; first-hand with no frodo; log key required and service account optional; pctl's `conn`/`token` format with `--scopes`; no hidden time window; filters on the tenant; files plus one JSON summary; a small v1 and one release at a time; summary-first and CLI first, MCP only if needed; no log backends in plog; an official skill in every release; one help spec with three levels; GitHub Releases now and npm later; Markdown docs flow.
- **Why** ([background.md](background.md)): pctl log's traps found in our agent sessions (77 of 137 searches covered the wrong window; 18 silent truncations; level numbers off by one; filters after download, 96 s truncated vs 2 s complete on the tenant), and an outage investigation that took about an hour and 20 queries.
- **Research** ([research/](research/)): the PAIC log API today; how 11 vendors expose logs to agents; CLI vs MCP guidance and evidence.
