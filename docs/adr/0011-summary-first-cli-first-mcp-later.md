# 0011: Summary-first, CLI first; MCP later and only if needed

- **Status:** accepted
- **Date:** 2026-12-21

## Context

Research in December 2026 ([research/cli-vs-mcp.md](../research/cli-vs-mcp.md), [research/agent-log-tools.md](../research/agent-log-tools.md)): agent-engineering guidance says a CLI is usually the easiest way in for agents with a shell; vendors ship an agent-mode CLI beside their MCP servers; comparisons find success about equal and cost driven by output shape. Our own pilot: MCP took about twice the time and cost. Ping's own remote MCP server already returns raw log events to chat users.

## Decision

plog is a CLI. Its later commands are summary-first (counts, patterns, traces, changes) and all live in one core library, so a thin, read-only MCP server could call the same functions later. That MCP is built only when a user without a shell needs it (a chat client, a cloud agent, a monitoring bot limited to read-only), exposing the summary tools, not raw search, and returning file paths for large results.

## Alternatives considered

- **An MCP server first**: no benefit for agents with a shell; every event would pass through the model.
- **A raw-passthrough MCP**: duplicates Ping's remote MCP.

## Consequences

- Agents use plog through Bash and the skill ([ADR 0013](0013-official-agent-skill.md)).
- The core stays free of CLI concerns so it can be reused.
