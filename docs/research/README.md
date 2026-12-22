# Research notes

Background research behind plog's design, gathered 2026-12-21 from public sources (each claim has its source link; **[U]** marks uncertain items). They are snapshots, not maintained docs: check the sources again before relying on a detail.

| Note | Question |
|---|---|
| [paic-log-api.md](paic-log-api.md) | What the PAIC log API can do today: endpoints, filters, limits, sources, new features, how frodo-lib uses it |
| [agent-log-tools.md](agent-log-tools.md) | How Datadog, Grafana, Elastic, Splunk, AWS, Google, Azure, Honeycomb, Sentry, New Relic and Ping expose logs to AI agents |
| [cli-vs-mcp.md](cli-vs-mcp.md) | Agent-engineering guidance and evidence on CLI vs MCP vs skills for coding agents |
| [pctl-log-code.md](pctl-log-code.md) | What plog's search and tail kept, fixed and dropped from pctl's log code; frodo's noise list then and now |
| [tail-late-events.md](tail-late-events.md) | Why a live tail misses late-stored events, measured on PAIC, and how Loki, Google, AWS, Splunk, Elastic and frodo handle it |
