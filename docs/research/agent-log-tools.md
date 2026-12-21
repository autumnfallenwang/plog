# How observability vendors expose log search to AI agents (as of 2026-12-21)

Purpose: decide whether the internal log CLI for PingOne AIC should also become an MCP server.
Method: vendor docs, official GitHub repos, and engineering blogs, read on 2026-12-21. **[U]** = not confirmed from a primary source. Tool names are copied from docs or source.

## At a glance

| Vendor | Server (status) | Transport / auth | Log tools (exact names) | Query lang | Raw vs aggregate | Default / max rows | Read-only control |
|---|---|---|---|---|---|---|---|
| Datadog | Datadog MCP Server (GA 2026-03-09) | remote HTTP; OAuth (PAT/API key possible) | `search_datadog_logs`, `analyze_datadog_logs`, `ddsql_run_query`, `execute_code` | Datadog log search + SQL | both; SQL aggregation | token budget + cursor, `max_tokens` | `mcp_write` perm + org switch hides writes |
| Grafana | `grafana/mcp-grafana` v2.10 (OSS); Grafana Cloud remote MCP (preview areas) | stdio/SSE/HTTP, SA token; Cloud: OAuth 2.1 | `query_loki_logs`, `query_loki_stats`, `query_loki_patterns`, `list_loki_label_*`, `analyze_loki_labels` | LogQL | both; patterns + metric queries | 10 / 100, 1 h, 16 KiB budget | `--disable-write`, `--enabled-tools` |
| Elastic | Agent Builder MCP (GA 9.3); MCP Service (preview) | Kibana HTTP; API key / OAuth 2.1 (Serverless) | `observability.get_logs`, `get_log_groups`, `get_log_change_points`, `run_log_rate_analysis`, `platform.core.execute_esql` | ES\|QL (+KQL filter) | aggregate-first (`get_logs` = histogram+count+categories+samples) | 10 / 100, 1 h; ES\|QL 100 | per-tool; MCP Service can't be read-only |
| Splunk | Splunk MCP Server app 2.2 (2026-11-25) | HTTP in Splunk; per-user token, OAuth (Cloud) | `splunk_run_query`, `splunk_submit_query`, `splunk_get_query_results`, `saia_generate_spl` … | SPL / SPL2 | raw; aggregation via SPL `stats` | 6 h; 10k default / 50k max rows; `sample_ratio` | SPL command allowlist, role→tool map |
| AWS CloudWatch | `awslabs.cloudwatch-mcp-server` v0.3.0 | local stdio only; IAM | `execute_log_insights_query`, `get_logs_insight_query_results`, `analyze_log_group`, `execute_cwl_insights_batch` | Logs Insights | both; `analyze_log_group` = anomalies + top patterns | none by default ("Always include a limit") | IAM only |
| Google Cloud Logging | remote `logging.googleapis.com/mcp` (family GA 2026-05-01) | HTTP; OAuth + IAM (`roles/logging.admin`) | `list_log_entries`, `list_log_names`, bucket/view tools | Logging query language | raw only | page 50 | `readOnlyHint` |
| Azure Monitor | Azure MCP Server 2.0 (GA 2026-04-09) | local stdio / self-hosted; Entra | `monitor workspace log query`, `monitor resource log query`, `monitor workspace log search` | KQL | raw rows | 20 rows, 24 h; search 100 | `--read-only` |
| Honeycomb | hosted MCP (GA 2025-09-09) | remote; OAuth / mgmt key | `run_query`, `run_bubbleup`, `find_columns`, `get_trace` … | Honeycomb query spec | **aggregations only** | not documented [U] | OAuth read-only consent |
| Sentry | `getsentry/sentry-mcp`, hosted `mcp.sentry.dev` | remote OAuth (stdio for self-hosted) | `search_logs`, `search_errors`, `analyze_issue_with_seer` | Sentry search syntax | both (events, counts, time series) | 10 / 100, 14 d | `readOnlyHint`, `?access=` groups |
| New Relic | hosted MCP (GA Sep 2026 [U]) | remote OAuth `observability:read` | `list_recent_logs`, `get_log_statistics`, `analyze_entity_logs`, `execute_nrql_query` | NRQL | both | not documented | OAuth scope |
| **Ping AIC** | AIC Remote MCP (20 Nov 2026) | remote HTTP; OAuth admin | `getLogSources`, `queryLogs` | CREST `_queryFilter` | **raw only, pretty JSON** | 100 / 1000, ≤24 h | read-only in UAT/stg/prod |

## Vendor details

### Datadog
- **What it is:** the Datadog MCP Server, GA 9 Mar 2026. The docs still say it is "under significant development". (https://www.datadoghq.com/newsroom/press-releases/datadog-launches-mcp-server/ ; https://docs.datadoghq.com/mcp_server.md)
- **Transport and auth:** remote only, over streamable HTTP at `https://mcp.datadoghq.com/v1/mcp` (one URL per site).
  - OAuth 2.0 is recommended.
  - Personal or service access tokens work as a bearer, for example in CI.
  - API key plus app key is "not recommended".
  (https://docs.datadoghq.com/mcp_server/setup.md)
- **Log tools:**
  - `search_datadog_logs` returns raw logs. It takes `query`, `indexes`, `from`, `to`, and `sort` in Datadog log search syntax.
  - `analyze_datadog_logs` runs SQL for counts and aggregations.
  - `ddsql_run_query` and `ddsql_schema_search_unstructured_fields`.
  - `execute_code` runs agent-written JS against `dd.*`. It is read-only.
  - The `logs-configuration` toolset can write pipelines, indexes, and archives.
  (https://docs.datadoghq.com/mcp_server/tools.md ; https://docs.datadoghq.com/byoc-logs/guides/query_logs_with_mcp/)
- **Bounds:** "Responses are truncated based on the estimated length". Most tools take `max_tokens`. Paging is by **token budget**: "The server cuts off its response after a certain number of tokens and returns a cursor for more". Rarely used fields are trimmed by default. Default and maximum row counts are not documented **[U]**.
- **Read/write:** there is no read-only flag. Writes need the `mcp_write` permission, and an org setting can hide all write tools. Only the `core` toolset loads by default; `toolsets` and `omit_tools` URL parameters change that.
- **Investigation:** the `investigator` toolset includes `trigger_general_investigation` and `get_bits_ai_investigation` (Bits AI). No dedicated MCP tool for log patterns was found **[U]**.
- **Design lessons** (engineering blog, 4 Mar 2026, verified): https://www.datadoghq.com/blog/engineering/mcp-server-agent-tools.md
  - "CSV uses about half as many tokens" as JSON per record. YAML saves about 20% for nested data.
  - Trimming fields together with the format change lets some tools fit about **5× more records** in the same token budget.
  - "Let agents query, not just retrieve": with SQL, some eval runs were about **40% cheaper**.
  - Actionable errors ("did you mean …").
  - A core toolset plus opt-in toolsets.
- **Code Execution** (GA 22 Sep 2026): input tokens fell by **73%** and accuracy rose from **74% to 90%** in Datadog's evals. (https://www.datadoghq.com/blog/datadog-code-execution.md)
- **Agent CLI:** **Pup**. Commands include `pup logs search|list|aggregate`, with OAuth and PKCE login and `-o json|yaml|csv|tsv|table` output. It detects AI agents and pages by cursor. (https://raw.githubusercontent.com/DataDog/pup/HEAD/README.md)
  - **Datadog's own split:** Pup for shell agents, CI, and scripts; MCP for chat and IDE work. (https://www.datadoghq.com/blog/give-your-ai-agents-live-datadog-access-from-the-command-line.md, 5 Jun 2026)

### Grafana / Loki
- **What it is:**
  - The OSS `grafana/mcp-grafana`, v2.10.0 (18 Dec 2026). Transports are stdio (default), SSE, and streamable HTTP. Auth is a service-account token, with an on-behalf-of mode. (https://github.com/grafana/mcp-grafana)
  - The Grafana Cloud remote MCP at `https://mcp.grafana.com/mcp`, OAuth 2.1. The consent screen can grant read-only. Its tool areas are in "public preview… rolling out gradually". (https://grafana.com/docs/grafana-cloud/ai-tools/mcp-servers/cloud-mcp.md)
- **Log tools:** `query_loki_logs`, `query_loki_stats` (index stats), `query_loki_patterns` (detected patterns with counts), `list_loki_label_names`, `list_loki_label_values`, `analyze_loki_labels`. The query language is **LogQL**; metric queries aggregate on the server. (https://github.com/grafana/mcp-grafana/blob/main/tools/loki.go)
- **Bounds** (verified in source):
  - Row limit defaults to **10**, max **100**. The default window is the last hour, newest first.
  - The response budget is **16 KiB** (`--max-loki-response-bytes`). Lines over 2 KiB are clipped with "...[clipped N bytes]".
  - `format` can be `full`, `compact` (grouped by stream), or `loki`.
  - Results carry **hints**, such as narrowing the range or using `line_format` to keep only the needed fields, and empty-result causes such as `no_matching_streams`.
  - An opt-in **Loki cost guardrail** (`shadow`/`enforce`) requires a selective stream selector and caps the range at 24 h. It pre-checks the `index/stats` byte estimate. Blocked queries get rewrite guidance.
  (https://github.com/grafana/mcp-grafana/blob/main/CHANGELOG.md)
- **Read/write:** `--disable-write`, `--disable-<category>`, `--enabled-tools`.
- **Investigation:**
  - The Sift tools `find_error_pattern_logs` and `find_slow_requests` were **removed in 2.0.0 (29 Sep 2026)** (CHANGELOG, verified). Investigation moved to the hosted Grafana Assistant.
  - Assistant Investigations is GA and returns "a structured report with findings, supporting evidence, and recommended next steps". (https://grafana.com/whats-new/2026-07-29-assistant-investigations-is-now-generally-available-in-grafana-cloud/)
  - `generate_deeplink` returns URLs.
- **Agent CLI:** **gcx**, GA 28 Jul 2026. Commands include `gcx logs query` and `gcx logs query-patterns --level error`. Agent mode is auto-detected or set with `GCX_AGENT_MODE=true`, and gives stable JSON. (https://grafana.com/blog/get-observability-in-the-terminal-for-you-and-your-agents-with-the-gcx-cli-tool ; https://grafana.com/docs/grafana-cloud/ai-tools/gcx/guides/find-logs/) No Grafana guidance on when to use gcx vs MCP was found **[U]**.

### Elastic
- **What it is:**
  - The Agent Builder MCP endpoint `{KIBANA_URL}/api/agent_builder/mcp`, GA in 9.3 and on Serverless. Auth is an API key, or OAuth 2.1 on Serverless. (https://www.elastic.co/docs/solutions/search/agent-builder/mcp-server)
  - The hosted "Elastic MCP Service", a preview with generic `execute_read`/`execute_write`. It "can't be limited… to read-only actions". (https://www.elastic.co/docs/explore-analyze/ai-features/elastic-mcp-service)
  - The old `elastic/mcp-server-elasticsearch` is deprecated.
- **Log tools:**
  - **`observability.get_logs`** (GA 9.4) returns, in one call, a **histogram, the total count, compact samples, and message categories**.
  - `observability.get_log_groups`, `get_log_change_points`, `run_log_rate_analysis`.
  - `platform.core.execute_esql` and `generate_esql`.

  The query language is **ES|QL**, plus KQL in `kqlFilter`. (https://www.elastic.co/docs/explore-analyze/ai-features/agent-builder/tools/builtin-tools-reference)
- **Bounds** (Kibana source, https://github.com/elastic/kibana/tree/main/x-pack/solutions/observability/plugins/observability_agent_builder/server/tools/get_logs):
  - `get_logs`: `limit` 10 by default, max 100. Default range `now-1h`. About 30 histogram buckets. A **default field projection**. Values are capped at 500 characters. Top 10 values for key fields.
  - `execute_esql`: limit 100.
  - The `get_logs` description has a built-in **funnel**: add NOT clauses "until categories shows fewer than 20 distinct patterns".
- **Guidance:**
  - Specialized tools give "lower latency, lower cost, and higher reliability" than free-form ES|QL. (https://www.elastic.co/search-labs/blog/database-retrieval-tools-context-engineering)
  - From Elastic's sre-triage skill: `KEEP` a subset of fields. Ten such docs come to about 1k tokens, while one full doc can exceed 4k. (https://github.com/elastic/agent-skills/blob/main/skills/observability/sre-triage/references/log-investigation.md)
- **Agent CLI:** `@elastic/cli`, a technical preview (14 Sep 2026). It has `--json`, `--output-fields`, `--dry-run`, and `esql query --format tsv`. (https://www.elastic.co/search-labs/blog/elastic-cli-ai-agents)
  - **Elastic's skills say: "If the `elastic` CLI is installed: use the CLI"**, with MCP as the fallback.

### Splunk
- **What it is:** the Splunk MCP Server app (Splunkbase 7931). Version 2.0 shipped 2 Sep 2026 and 2.2 on 25 Nov 2026. It comes preinstalled for eligible Splunk Cloud 10.6 customers. (https://help.splunk.com/en/splunk-cloud-platform/mcp-server-for-splunk-platform/2.2/release-notes ; https://www.splunk.com/en_us/blog/artificial-intelligence/splunk-mcp-server-2-0.html)
- **Transport and auth:** an HTTP endpoint inside Splunk (`/services/mcp`). It takes a per-user encrypted bearer token valid for up to 180 days, used through `npx mcp-remote`. OAuth is available on Splunk Cloud in some regions. Tools run as the calling user. (https://help.splunk.com/en/splunk-enterprise/mcp-server-for-splunk-platform/2.2/set-up-and-connect-to-splunk-mcp-server/connecting-to-the-mcp-server-and-settings)
- **Tools:**
  - `splunk_run_query` (SPL, or SPL2 with `@spl2`).
  - The async path: `splunk_submit_query` returns a `sid`, then `splunk_get_query_results` (paged) and `splunk_cancel_query`.
  - `splunk_run_saved_search`, `splunk_get_indexes`, `splunk_get_sourcetypes`, `splunk_get_metadata`.
  - AI Assistant tools: `saia_generate_spl`, `saia_explain_spl`, `saia_optimize_spl`, `saia_find_data_source`.

  Aggregation is done through SPL `stats`. (https://help.splunk.com/en/splunk-cloud-platform/mcp-server-for-splunk-platform/2.2/use-and-manage-mcp-server-tools)
- **Bounds:**
  - The default time range is **6 h**, cut from 24 h in 2.0.
  - Six tools page results.
  - The row limit defaults to 10,000 with a configurable max of 50,000.
  - `sample_ratio` samples 1-in-N.
  - Results report `scan_count` and `event_count`.
  - An unversioned page says 1 min and 1000 events, which conflicts with the figures above **[U]**.
- **Read/write:** an SPL command allowlist, a role-to-tool map, and per-tool rate limits.
- **Gaps:** no patterns or deeplink tool and no agent CLI were found **[U]**.

### AWS CloudWatch Logs
- **What it is:** the `awslabs.cloudwatch-mcp-server`, v0.3.0 (15 Sep 2026). It runs **only as a local process** (stdio or Docker): it "can only be run locally on the same host as your LLM client". Auth is an AWS profile with IAM. (https://github.com/awslabs/mcp/blob/main/src/cloudwatch-mcp-server/README.md)
- **Tools:** `describe_log_groups` (also returns saved queries), `analyze_log_group`, `execute_log_insights_query`, `get_logs_insight_query_results`, `cancel_logs_insight_query`, `execute_cwl_insights_batch`, and `recommend_indexes_*`. The query language is **CloudWatch Logs Insights**. (https://github.com/awslabs/mcp/blob/main/src/cloudwatch-mcp-server/awslabs/cloudwatch_mcp_server/cloudwatch_logs/tools.py)
- **Raw vs summary:** the Insights query returns flattened rows plus statistics. **`analyze_log_group` is aggregate-first.** It returns anomaly-detector findings, the result of `pattern @message | sort @sampleCount desc | limit 5`, and an error-regex pattern variant.
- **Bounds:**
  - No default cap. The tool description says: "CRITICAL: The volume of returned logs can easily overwhelm the agent context window. Always include a limit."
  - The pattern output drops `@tokens` and `@visualization` "to keep the token usage down". (https://github.com/awslabs/mcp/blob/main/src/cloudwatch-mcp-server/awslabs/cloudwatch_mcp_server/common.py)
  - Async queries are polled for up to 30 s, after which the tool returns a `queryId` to resume with.
  - The batch tool runs ≤50 log groups and ≤7 concurrent queries per chunk. It splits a time range again when it hits 10k records, warns above 100k, and returns a `summary`.
- **Read/write:** the required IAM actions are read-only, but the server has no read-only flag.
- **Other AWS options:**
  - The hosted **AWS MCP Server** (GA 6 May 2026) is generic: `aws___run_script` runs sandboxed Python against AWS APIs, and `aws___get_tasks` checks on it. It has no log-specific tools. (https://aws.amazon.com/about-aws/whats-new/2026/05/aws-mcp-server/ ; https://docs.aws.amazon.com/agent-toolkit/latest/userguide/understanding-mcp-server-tools.md)
  - CloudWatch investigations (GA Jun 2025) run in the console and Amazon Q, with no MCP access documented. (https://aws.amazon.com/about-aws/whats-new/2025/06/ga-accelerate-troubleshooting-amazon-cloudwatch-investigations)

### Google Cloud Logging
- **What it is:** a remote server at `https://logging.googleapis.com/mcp`, over streamable HTTP.
  - Auth is OAuth plus IAM. It needs `roles/mcp.toolUser` and **`roles/logging.admin`**, an admin role even for reads (verified).
  - The page gives no GA or preview label for this server. (https://docs.cloud.google.com/logging/docs/use-logging-mcp)
  - Google's remote MCP family went GA on 1 May 2026. (https://docs.cloud.google.com/mcp/release-notes)
- **Tools:** `list_log_entries`, `list_log_names`, `list_buckets`/`get_bucket`, and `list_views`/`get_view`.
  - The query language is the **Logging query language**, with filters up to 20k characters.
  - Output is **raw `LogEntry` objects only**.
  - `pageSize` defaults to 50, with `pageToken` for paging. An empty page that carries a token means the search has not finished.
  - The time window comes only from the filter.
  - `readOnlyHint: true`.
  (https://docs.cloud.google.com/logging/docs/reference/v2/mcp/tools_list/list_log_entries)
- **Local option:** `@google-cloud/observability-mcp`, a preview that is "not an officially supported Google product". In its source, `nextPageToken` is not passed back to the agent. (https://github.com/googleapis/gcloud-mcp/tree/main/packages/observability-mcp)
- **Investigation:** the Gemini Cloud Assist MCP tool `investigate_issue` does RCA over logs, metrics, and traces, multi-turn through `contextId`. It is in private preview. (https://docs.cloud.google.com/cloud-assist/reference/mcp)

### Azure Monitor / Log Analytics
- **What it is:** Azure MCP Server 2.0, GA 9 Apr 2026. It runs over local stdio or can be self-hosted remotely.
  - It has a `--read-only` flag.
  - The default "namespace" mode exposes one `monitor` tool routed by `command`, which keeps the tool list small.
  (https://github.com/microsoft/mcp/blob/main/servers/Azure.Mcp.Server/README.md ; https://github.com/microsoft/mcp/blob/main/servers/Azure.Mcp.Server/docs/azmcp-commands.md)
- **Log tools** (all ReadOnly):
  - `monitor workspace log query` and `monitor resource log query` take **KQL** up to 10k characters. They reject `or 1==1` and management commands.
  - `monitor workspace log search` returns at most 100 rows over a span of 30 days or less.
  - There are predefined `recent` and `errors` queries.
  (https://github.com/microsoft/mcp/tree/main/tools/Azure.Mcp.Tools.Monitor/src/Commands/Log)
- **Bounds:** `--hours` defaults to 24 and `--limit` to 20. A `| limit N` is appended unless the query already has one. Output is raw row JSON. (https://github.com/microsoft/mcp/blob/main/tools/Azure.Mcp.Tools.Monitor/src/Options/MonitorOptionDescriptions.cs)
- **Hosted option:** the Azure Monitor dashboards with Grafana MCP at `https://mcp.dashboard.azure.com`, Entra OAuth only.
  - It has `amgmcp_query_resource_log` (KQL) and `amgmcp_kusto_query`.
  - `amgmcp_dashboard_search` returns portal **links**.
  (https://learn.microsoft.com/azure/managed-grafana/azure-monitor-dashboards-mcp-server)

### Honeycomb
- **What it is:** a hosted MCP at `https://mcp.honeycomb.io/mcp`, GA 9 Sep 2025.
  - Auth is OAuth, where the consent screen can grant read-only for everything, or a Management Key.
  - The `X-MCP-Toolset` header limits which tools load.
  (https://www.honeycomb.io/blog/honeycomb-mcp-ga-support-bubbleup-heatmaps-histograms ; https://docs.honeycomb.io/integrations/mcp/configuration-guide)
- **Tools:**
  - `run_query` returns **aggregations only**, with sampling metadata.
  - `get_query_results`, `find_queries`.
  - `find_columns` searches columns by intent.
  - `run_bubbleup` diffs an outlier subset against a baseline.
  - `get_trace`, `list_spans`, `get_span_details`.
  - Write tools for boards and triggers.
  - Async agents `canvas_agent_invoke`/`canvas_agent_poll_response`, and `goal_agent_invoke`, which returns an `investigation_url`.
  - `run_query` is limited to 100/min.
  (https://docs.honeycomb.io/integrations/mcp/tools.md)
- **Lessons Honeycomb published:**
  - **CSV instead of JSON saved "roughly 40%"** of tokens with no loss in comprehension. (GA blog above)
  - The main problem was "the sheer amount of tokens that our query data API returns". JSON made for code is "probably not what you should return to an LLM". (https://www.honeycomb.io/blog/mcp-easy-as-1-2-3)
  - Build curated tools, not API wrappers. (https://www.honeycomb.io/blog/hosted-mcp-now-available)

### Sentry
- **What it is:** hosted at `https://mcp.sentry.dev/mcp` (OAuth or bearer token), or stdio through `sentry mcp`, mainly for self-hosted Sentry.
  - `?access=` groups filter the tools.
  - Sentry "strongly recommend[s] the hosted version".
  (https://github.com/getsentry/sentry-mcp ; https://blog.sentry.io/yes-sentry-has-an-mcp-server-and-its-pretty-good)
- **Log tool:** `search_logs` returns "individual events, counts, aggregates, or a time series" in **Sentry search syntax**. Siblings are `search_errors`, `search_traces`, and `search_metrics`. (https://github.com/getsentry/sentry-mcp/blob/main/packages/mcp-core/src/tools/catalog/search-logs.ts)
- **Bounds:**
  - `limit` defaults to **10**, max **100**. `period` defaults to 14d.
  - `fields` projects columns.
  - Every result includes an **Explorer URL**.
  - `readOnlyHint: true`.
  - When a query is rejected or empty, an embedded agent suggests a fix.
  (https://github.com/getsentry/sentry-mcp/blob/main/packages/mcp-core/src/tools/support/search-events/search.ts)
- **RCA:** `analyze_issue_with_seer` returns a root cause, code locations, and a fix. A new analysis "takes minutes".
- **Design note:** tool descriptions link to the syntax docs instead of embedding them, to "keep tools/list small".

### New Relic
- **What it is:** a hosted MCP at `mcp.newrelic.com/mcp/`, with OAuth scope `observability:read`. It "never grants more than your roles allow". (https://docs.newrelic.com/docs/agentic-ai/mcp/overview.md)
  - **[U]** It was reportedly renamed "Ground Truth" and went GA in Sep 2026. (https://docs.newrelic.com/docs/release-notes/docs-release-notes/docs-9-18-2026/)
- **Tools** (verified):
  - `execute_nrql_query` (**NRQL**) and `natural_language_to_nrql_query`.
  - `list_recent_logs` returns **raw** logs.
  - **`get_log_statistics`** returns **aggregates**: counts, breakdowns by level and attribute, and trends.
  - **`analyze_entity_logs`** returns **analysis**: error patterns, anomalies, and recurring issues.
  - `search_errors`, `get_error_statistics`, and `analyze_deployment_impact`.
  (https://docs.newrelic.com/docs/agentic-ai/mcp/tool-reference.md)
- **Bounds:** the docs state no row limits or defaults. Usage is limited to 2,000 calls per hour per user. The `include-tags` header filters tools.


### Ping Identity: AIC Remote MCP Server (the platform we log against)

- **What it is:** an HTTP MCP server hosted by Ping. Sign-on is OAuth 2.0 with an AIC administrator account. The page names no MCP client list and no GA/preview label. It says "Use the AIC Remote MCP Server for new projects." (https://developer.pingidentity.com/build-with-ai/aic-remote-mcp-server/overview.html) The release note dates it **20 Nov 2026**, opt-in (see `../RESEARCH-paic-log-api.md`).
- **Log tools:** `getLogSources` and `queryLogs`, both under scope `aic:mcp:logs.read` (plus the mandatory `aic:mcp:access`). The Logging category has no write tools. (https://developer.pingidentity.com/build-with-ai/aic-remote-mcp-server/available-tools.html)
- **Write vs read:** sandbox and dev get the full toolset (read, write, delete). UAT, staging, and prod are read-only, apart from three report-authoring tools. (overview page above)
- **Log examples in Ping's docs:** "Show me failed login attempts in the last hour", "Find all logs for transaction abc-123". (overview page)
- **`queryLogs` shape:** read from the open-source local twin `pingidentity/aic-mcp-server`. The hosted server's source is not public, so treat it as matching only **[U]**. (https://github.com/pingidentity/aic-mcp-server/blob/main/src/tools/logs/queryLogs.ts)
  - Parameters: `sources[]`, `beginTime`/`endTime` (ISO without milliseconds, window at most 24 h, default the last 24 h), `transactionId`, `queryFilter` (CREST `_queryFilter`, at most 2000 characters; the description warns that a field path without its leading `/` gives a 500), `pagedResultsCookie`, and `pageSize` (default **100**, max **1000**).
  - Annotations: `readOnlyHint: true`, `openWorldHint: true`.
  - **Output:** the raw `/monitoring/logs` response, pretty-printed with `JSON.stringify(data, null, 2)`, plus the transaction ID. No field projection, aggregation, truncation, or summary. (https://github.com/pingidentity/aic-mcp-server/blob/main/src/utils/responseHelpers.ts)
- **Takeaway:** Ping's own MCP is a thin wrapper over `/monitoring/logs` that returns raw events. It is the "thin REST wrapper" pattern that the evaluations below find weakest on open-ended analysis. The underlying API has no aggregation endpoint, so any counts, patterns, or histograms would have to be computed client-side.

## Patterns vendors use to keep results small and useful

1. **Two tiers of tools.** Every mature server pairs a raw-search tool in its native query language with at least one **reduce-first** tool. Examples:
   - `analyze_log_group`: anomalies plus top-5 `pattern` clusters.
   - `observability.get_logs`: histogram, count, categories, and a few samples in one call.
   - `query_loki_patterns` and `query_loki_stats`.
   - `get_log_statistics` and `analyze_entity_logs`.
   - `analyze_datadog_logs` (SQL).
   - Honeycomb `run_query`, which returns aggregates only, and `run_bubbleup`.

   Google Logging and Ping AIC are the outliers: they have only raw search.
2. **Small defaults, stated in the tool description.** Sentry, Grafana, and Elastic return 10 rows by default (max 100); Azure 20; Google 50 per page. Default windows are 1 h (Grafana, Elastic), 6 h (Splunk), and 24 h (Azure). AWS has no default and instead says "Always include a limit".
3. **Budgets in bytes or tokens, not only rows.**
   - Datadog: a token budget with a cursor, plus `max_tokens`.
   - Grafana: a 16 KiB response budget and 2 KiB line clipping.
   - Elastic: a default field projection and a 500-character value cap.
   - Splunk: `sample_ratio`.
   - Claude Code's own fallback: above 25k tokens or 50k characters, the result is written to a file.
4. **Compact formats and field projection.** CSV/TSV instead of JSON saves about 50% (Datadog) or 40% (Honeycomb). Dropping rarely used fields fits 5× more records (Datadog). Other examples are Elastic `KEEP` and `--output-fields`, Sentry `fields`, and Grafana `compact` format.
5. **Results steer the next call.** Grafana returns narrowing hints and empty-result causes, and Elastic's description says to add NOT clauses until there are fewer than 20 patterns. Sentry and Datadog suggest corrected queries and "did you mean" fields. Anthropic's guidance agrees.
6. **Handles and links instead of data.**
   - Sentry returns an Explorer URL.
   - Grafana has `generate_deeplink`.
   - Honeycomb returns an `investigation_url`.
   - Azure returns portal links.
   - Async query IDs let the agent resume (AWS `queryId`, Splunk `sid`).
   - MCP allows `resource_link` results. Checkly credits Playwright's output-to-file plus link for removing the MCP-vs-CLI token gap.
7. **RCA moves into vendor-side agents.** Examples: Datadog Bits AI investigations, Grafana Assistant Investigations, Gemini `investigate_issue`, and Sentry Seer. Honeycomb runs Canvas and Goal agents. Grafana *removed* its Sift pattern tools from the MCP server in 2.0 in favor of the hosted assistant.
8. **Code execution as the escape hatch.** Datadog's `execute_code` cut input tokens 73% and raised accuracy from 74% to 90%. The AWS hosted server offers `aws___run_script`. This is the server-side version of what a shell agent already does with `jq` and Python on a saved file.
9. **CLI and MCP shipped side by side.** Datadog has Pup, Grafana gcx, and Elastic `@elastic/cli`; all of these CLIs have an agent mode and stable JSON/CSV output.
   - Datadog: **CLI for shell agents and CI; MCP for chat and IDE**.
   - Elastic's skills: **use the CLI if it is installed**, otherwise MCP.
   - Hosted MCP plus OAuth is the default way to reach users who have no shell.
10. **Read-only is enforced on the server**, not by the model. Mechanisms include OAuth read scopes and consent screens, `--read-only` and `--disable-write`, org-level write switches, an SPL command allowlist, and Azure's KQL tautology and management-command blocks.

## Evidence: what works better for agents

### Guidance from Anthropic, the harness the team uses

- **Tool design:** offer `search_logs`, returning only relevant lines plus surrounding context, rather than `read_logs`. Use pagination, range selection, filtering, and truncation with sensible defaults. If you truncate, steer the agent toward narrower queries. Offer a `response_format` of concise or detailed: in Anthropic's example, 72 tokens versus 206. Return names that carry meaning, not raw UUIDs. Write actionable error messages. (https://www.anthropic.com/engineering/writing-tools-for-agents)
- **Claude Code limits on MCP output:**
  - A warning shows above **10,000** tokens. The default cap is **25,000** tokens (`MAX_MCP_OUTPUT_TOKENS`).
  - A result that is too large, or a text result over **50,000** characters, is **saved to a file**. The model gets the file path instead.
  - A server can raise that threshold per tool with `_meta["anthropic/maxResultSizeChars"]`, up to 500,000 characters.
  - HTTP responses over 16 MiB fail.
  (https://code.claude.com/docs/en/mcp, section "MCP output limits and warnings")
- **Just-in-time context:** agents keep "lightweight identifiers (file paths, stored queries, web links)" and load data when needed. Claude Code uses targeted queries plus `head`/`tail` "without ever loading the full data objects into context." (https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents, 29 Sep 2025)
- **Code execution with MCP:** intermediate results otherwise "must pass through the model". Filtering in an execution environment means "the agent sees five rows instead of 10,000". Anthropic's example cuts 150k tokens to 2k. This requires a sandbox. (https://www.anthropic.com/engineering/code-execution-with-mcp, 4 Nov 2025)
- **What the MCP spec allows:** tools may return `resource_link` items (a URI, not the data), `structuredContent` with an `outputSchema`, and annotations. (https://modelcontextprotocol.io/specification/2025-06-18/server/tools)

### CLI vs MCP benchmarks (third-party; small samples, read with care)

- **Scale Labs** (8 Jul 2026) is the most rigorous study found.
  - Design: 50 long-horizon enterprise tasks, ≥4 runs each, Opus 4.6/4.8 and GPT-5.4/5.5. Interfaces: MCP-only, CLI generated from the same schemas, both, and a hybrid.
  - Findings: "CLI is not a better tool interface than MCP by default." CLI helped weaker models on **retrieval-heavy** tasks, and the gap mostly closes for frontier models.
  - Cost per solved task: Opus 4.8 was cheaper on MCP ($18.9 vs $25.1), GPT-5.5 cheaper on CLI ($12.8 vs $25.2). CLI took 2–3× more turns.
  - Given both interfaces, models mostly defaulted to MCP. The authors recommend a deliberate hybrid: bulk search on CLI, targeted reads and writes on MCP.
  (https://labs.scale.com/blog/mcp-vs-cli)
- **Arize** (May 2026, updated Oct 2026): GitHub tasks, Opus 4.6, 500 trials.
  - Correctness was equal across arms: bare shell 0.845, MCP 0.834, skills 0.833/0.826.
  - On the hardest tier, MCP cost more than 6× as much as skills and took about 5× as long. The agent fell back to bash to parse MCP JSON.
  - Quote: "MCP collapses on open-ended analysis when it's used as a thin REST wrapper."
  - Recommendation: CLI for local work and pre-configured auth; MCP for remote or proprietary tools, OAuth, and enterprise access control. A short, opinionated skill beat a long one.
  (https://arize.com/blog/mcp-vs-cli-skills-for-agents-what-our-eval-found-and-which-you-should-use.md)
- **Checkly** (30 Jul 2026): Playwright MCP vs CLI plus a skill on the same task used about the same tokens (48–50k vs 45–48k). The author attributes MCP's earlier token problem to (1) loading every schema up front and (2) inline output. Deferred tool loading and returning large output as files or resource links have fixed both. (https://www.checklyhq.com/blog/mcp-vs-cli-token-efficiency/)
- **GitHub Agentic Workflows** (1 Sep 2026): the built-in Playwright tool is now CLI-only. Reasons: schema overhead in context, a simpler audit surface, and localhost reachability. The post gives no measured numbers. MCP is kept for stateful, introspection-heavy loops. (https://github.github.com/gh-aw/blog/2026-09-01-why-playwright-cli-replaces-playwright-mcp/)
- **Mario Zechner** (Aug 2025), terminal tools, 120 runs: "truly is a wash". Tool design and documentation mattered more than the protocol. If users already have a shell, build a good CLI first; an MCP layer on top is then cheap. (https://mariozechner.at/posts/2025-08-15-mcp-vs-cli/)
- **Internal data point:** our own internal pilot (REST vs frodo CLI vs frodo MCP) passed 9/9 on every interface. MCP took about 2× the time and cost, and CLI ≈ REST. This matches the "thin wrapper" finding above.

### Raw logs vs reduce-first (research)

- **LogDx-CI** (arXiv 2605.28876, May 2026): 11 log-reduction tools on 35 CI failures.
  - Single-shot: grep+tail hybrids lead the cost/quality frontier, matching grep quality with 4.5× fewer tokens.
  - In a **5-turn agent loop**, the quality spread across tools shrinks about 7×, because the agent recovers through follow-up calls. Weak reductions still cost 2–4× more tool calls.
  - Implication: reduction mostly buys **cost**, not success, once the agent can iterate.
  (https://arxiv.org/abs/2605.28876)
- **OpenRCA** (ICLR 2025, Microsoft): 68 GB of telemetry. The baseline RCA-agent writes Python to retrieve and analyze data "to avoid processing overly long contexts". Accuracy stays low (Claude 3.5: 11.34%). (https://microsoft.github.io/OpenRCA ; https://raw.githubusercontent.com/microsoft/OpenRCA/main/README.md)
- **ORCA-bench** (arXiv 2607.28545, v3 Sep 2026): 1,079 RCA tasks, with logs, metrics, and traces queried through Grafana.
  - Best accuracy is 25.3% on Medium and 10% on Hard.
  - The main failure is hallucinated root causes. Removing source-code access raised hallucination for every model.
  - The abstract does not compare raw retrieval with aggregation **[U]**.
  (https://arxiv.org/abs/2607.28545)

## What this means for pctl log (my inference, not vendor claims)

- **What helps agents is how small and well-shaped the output is, not whether it comes over MCP or a CLI.** Scale, Arize, Checkly, and Zechner all land there. Our own pilots 5 and 6 found the same.
- **The vendors with a shell CLI tell agents to use it when it is there.** Datadog says use Pup for shell agents and CI. Elastic's skills say use the CLI if it is installed. Grafana ships gcx alongside MCP.
- **MCP's clear wins are chat-only clients, OAuth, and enforced read-only access.** For AIC logs, Ping already ships a hosted MCP. It returns raw events only, so there is little value in a second thin MCP server that does the same.
- **What the mature servers have, and pctl and Ping's `queryLogs` lack, is a reduce-first tier:**
  - counts and a time histogram;
  - top values for chosen fields;
  - message patterns or categories;
  - field projection;
  - CSV/TSV output;
  - a byte or token budget with a resume cursor;
  - hints for the next query;
  - full results saved to a file, with a path or link returned.

  The AIC API has no server-side aggregation, so the tool has to build this on the client from paged raw events, within the 60 requests/min shared limit.
- **Suggested order:**
  1. Add these features to the CLI first (agent mode, compact output, summary and pattern subcommands, save-to-file), plus a short skill.
  2. Only if chat-only users need it, expose the same functions through a thin local MCP (stdio).
  3. Set `readOnlyHint` and concise defaults: about 10–20 rows, projected fields, and a summary first.
