# 0012: plog runs no log backend; ship with standard tools

- **Status:** accepted
- **Date:** 2026-12-21

## Context

pctl managed a local Docker Elasticsearch and Kibana stack. It needed Docker and GBs of RAM, didn't work in CI or on cloud agents, took several platform-specific fixes, and agents barely used it. PAIC can now push logs to OTLP or Splunk itself, and Elastic has an official integration that polls PAIC.

## Decision

plog gets events out of PAIC and writes JSONL (and stdout). It never runs Elasticsearch, Loki or any backend. For people who want logs in Elastic or Loki, [shipping.md](../shipping.md) lists the standard routes and gives example configs for Filebeat, Grafana Alloy and the OpenTelemetry Collector. A later version may add one standard export (OTLP/HTTP) if needed; no per-backend outputs.

## Alternatives considered

- **Keep managing ELK**: heavy, unused by agents, unrelated to PAIC.
- **Per-backend outputs (Elasticsearch bulk, Loki push, Splunk HEC)**: shippers already do buffering, retries and back-pressure.

## Consequences

- Local analysis without a server comes from files (jq now, `stats`/`patterns`/`query` later).
- The example configs are tested against a test Elastic and Loki before they're published.
