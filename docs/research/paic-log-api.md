# PAIC (AIC) Logs REST API: current state (researched 2026-12-21)

Sources: Ping docs as of Dec 2026, fetched as `.md`; Ping's `aic-mcp-server` (main, 2026-10-19); frodo-lib main `b1e7840` (2026-12-21, v5.0.0-82); npm packages frodo-lib 4.12.0 and frodo-cli 4.18.0 / 5.0.0-43.
**[U]** = uncertain or undocumented. **[obs]** = someone saw it on a live tenant (frodo), but Ping does not document it.

Short URL keys used below:
- PULL = https://docs.pingidentity.com/pingoneaic/tenants/audit-debug-logs-pull.html
- SRC = https://docs.pingidentity.com/pingoneaic/tenants/audit-debug-log-sources.html
- OVR = https://docs.pingidentity.com/pingoneaic/tenants/audit-debug-logs.html
- PUSH = https://docs.pingidentity.com/pingoneaic/tenants/audit-debug-logs-push.html
- PUSHAPI = https://docs.pingidentity.com/pingoneaic/tenants/audit-debug-logs-push-api.html
- CONSOLE = https://docs.pingidentity.com/pingoneaic/tenants/audit-debug-logs-monitoring.html
- KEY = https://docs.pingidentity.com/pingoneaic/developer-docs/authenticate-to-rest-api-with-api-key-and-secret.html
- SA = https://docs.pingidentity.com/pingoneaic/tenants/service-accounts.html
- UC = https://docs.pingidentity.com/pingoneaic/use-cases/use-case-audit-logging.html
- RNA = https://docs.pingidentity.com/pingoneaic/release-notes/rapid-channel-changelog-archive.html
- RNR = https://docs.pingidentity.com/pingoneaic/release-notes/regular-channel-changelog.html
- FL = https://github.com/rockcarver/frodo-lib/blob/main/ (path appended)
- MCPL = https://github.com/pingidentity/aic-mcp-server/blob/main/src/tools/logs/queryLogs.ts
- Archived ForgeRock copy: https://backstage.forgerock.com/docs/idcloud/latest/tenants/audit-debug-logs.html (same content, now under docs.pingidentity.com)

## 1. Endpoints and parameters

**Endpoints**
- `GET /monitoring/logs`: stored logs. `GET /monitoring/logs/tail`: latest entries. `GET /monitoring/logs/sources`: list of sources. (PULL, SRC)

**Authentication**
- Documented method: the `x-api-key` and `x-api-secret` headers. You create these as Log API Keys in Tenant Settings > Global Settings. (KEY)
- New and undocumented for the logs API **[U]**: a bearer token with scope `fr:idc:monitoring:*`.
  - Ping's own local MCP server calls `/monitoring/logs` this way, with a user token obtained by RFC 8693 token exchange. (MCPL; https://github.com/pingidentity/aic-mcp-server/blob/main/README.md)
  - The hosted Remote MCP exposes `queryLogs` under its own scope `aic:mcp:logs.read`. (https://developer.pingidentity.com/build-with-ai/aic-remote-mcp-server/available-tools.html)
  - frodo measured on 2026-11-14 that `AICMCPExchangeClient` accepts `fr:idc:monitoring:*` for interactive admin logins. Its note says "no API module of the library requires it yet". (FL src/shared/Constants.ts)
  - AM policies `idmadminclient_scope_fr_idc_monitoring_read` and `idmadminclient_scope_fr_idc_monitoring_admin` were created on 2025-09-23. They appear in frodo test recordings (FL src/test/mock-recordings).
  - **`fr:idc:monitoring:*` is NOT in the documented service-account scope list (SA).** Service-account access is unverified.

**Response shape**

`{result:[{payload, timestamp, type, source}], resultCount, pagedResultsCookie, totalPagedResultsPolicy:"NONE", totalPagedResults:-1, remainingPagedResults:-1}`.
- `type` is `application/json` or `text/plain`, depending on the source. `am-everything` mixes both. (PULL)
- frodo notes that fetch results carry `_id`, but tail results have no unique id. **[obs]** (FL src/ops/cloud/LogOps.ts)

**Parameters**
- `source`
  - On tail, a comma-separated list is documented. (PULL)
  - On `/monitoring/logs`, Ping's MCP server and frodo both send comma-joined sources. Works in practice, but the docs do not say so explicitly. **[U]** (MCPL; FL src/api/cloud/LogApi.ts)
- `beginTime` / `endTime` (ISO 8601)
  - `endTime` defaults to now. `beginTime` defaults to endTime − 24 h.
  - The span must be ≤ 24 h. (PULL)
  - Going over gives an opaque **400**: 24 h worked, 25 h failed. **[obs]** (FL LogOps.ts `MAX_LOG_WINDOW_MS`)
  - The Ping MCP tool says to use times "without milliseconds" **[U]**. (MCPL)
- `transactionId`: equals the `x-forgerock-transactionid` response header of any request. (PULL)
- `_queryFilter`: works on both `/monitoring/logs` and `/tail`. (PULL)
- `_pagedResultsCookie`: from `pagedResultsCookie`. Also used by tail. (PULL)
  - The cookie in the UC example is base64 JSON that starts `{"_sortKeys…` (UC).
  - Cookie lifetime is undocumented **[U]**.
- `_pageSize`: the page-size limit is 1000. Ping says "do not override with a greater value" (PULL). Ping's MCP server sends `_pageSize` (default 100, max 1000) (MCPL).
- `_fields` and `_sortKeys`: not documented for logs **[U]**.
  - frodo: results come oldest-first within the window, so an unfiltered fetch truncates before it reaches recent events **[obs]**. (FL src/mcp/CapabilityMetadata.ts `cloud.log.fetch` notes)
  - The admin console has a newest/oldest toggle, probably done client-side **[U]**. (CONSOLE)

**`_queryFilter` behaviour**
- Docs give examples for `eq`, `co`, `sw`, `pr`, and `and` (PULL). The CREST grammar adds `or`, `!`, `gt`/`ge`/`lt`/`le` and parentheses (https://docs.pingidentity.com/pingoneaic/developer-docs/crest/query.html).
- Ping's MCP tool lists `eq co sw lt le gt ge pr !` plus `and`/`or` (MCPL). frodo verified live that `or` and parentheses work (FL LogOps.ts `buildEventFilter`).
- **A field path without the leading `/` returns an opaque 500** (MCPL; FL CapabilityMetadata.ts).
- Nested payload fields: use JSON-pointer paths such as `/payload/client/ip`. For arrays, **omit the index**: `/payload/entries/info/nodeType`, not `/payload/entries/0/...`. (PULL)
- Plain-text sources (am-core, idm-core debug lines) are filtered with `/payload co "…"`, which matches the whole text payload. (PULL) Checked live (M6): it matches text payloads only, never a value inside a JSON payload, and gives no error there.
- **Large entries:** JSON output that is too big is stored as **two text/plain entries**, so JSON field filters miss it. Workaround: `/payload/x co "v" or /payload co "v"`. (PULL)
- Is `co` case-insensitive? **Not documented anywhere I found [U]. Test it live before relying on it.**
- The CREST page says `co` is deprecated for `/openidm/*` endpoints only, not for logs. (CREST query page above)

## 2. Limits

**Retention:** 30 days. (OVR; PULL)

**`/monitoring/logs`** (PULL)
- 1000 logs per page.
- **60 requests per minute per environment.** dev, staging and prod each have their own quota.
- Theoretical maximum of 60k logs per minute, which cannot be changed.
- The quota is shared by every reader of that environment: frodo, MCP servers, scripts. (FL src/utils/LogApiRateLimitUtils.ts)

**Rate-limit headers** (every response): `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` (epoch seconds). (PULL)
- Since Jul 2024, `X-RateLimit-Limit` is fixed at 60 (FRAAS-20970, RNA).
- frodo nevertheless saw "recorded answers report different limits" **[obs]**.
- A 429 may also carry `Retry-After`, which Ping does not document **[obs]**. (FL LogApiRateLimitUtils.ts)

**429 behaviour:** the limit was exceeded and no results come back. (PULL)

**Request timeout:** 60 s. A fix in May 2025 changed it from 15 s to 60 s (FRAAS-24990, RNA; regular channel 17436.7, 13 May 2025).

**Tail** (PULL; UC)
- Same 60/min limit and headers as `/monitoring/logs`, with up to **15,000 lines per request**.
- The first call returns the last **15 s**.
- Each later call returns entries from the last returned entry (**inclusive**) to the latest entry but one.
- Slow polling can miss entries. Ping says tail is for debugging only.
- Duplicates go beyond the documented boundary event. Whole earlier batches came back verbatim, sometimes inside a single poll's result array **[obs]** (FL LogOps.ts `createLogTailStream`).

**Ingestion delay** of about 1–3 minutes before events become queryable **[obs]** (FL CapabilityMetadata.ts).

## 3. Log sources today (21, from SRC)

| Group | Sources |
|---|---|
| AM | am-access, am-activity, am-authentication, am-config, am-core, am-everything |
| Environment | **environment-access** |
| IDM | idm-access, idm-activity, idm-authentication, idm-config, idm-core, idm-everything, idm-recon, idm-sync |
| IGA add-on | **iga-api**, **jas** |
| WS-Fed add-on | **ws-activity**, **ws-config**, **ws-core**, **ws-everything** |

**Added in the last ~18 months**
- **environment-access**: regular channel 19379.7, **28 Oct 2025**, FRAAS-17087 "Audit logging of modifications to environments". (https://docs.pingidentity.com/pingoneaic/release-notes/regular-channel/version-19379.7.html)
- **iga-api / jas**: rapid channel, 09 Apr 2026, IGA-4247. (RNA)
  - Both are debug and operational sources, **not** governance audit trails. Use the IGA Audit API for that. (SRC)
- **ws-***: the add date is not in the changelogs I searched **[U]**. Its sample events date from Dec 2024. (SRC)
- `KEY` and `UC` still show the old 14-source list, so they are stale.

**What environment-access contains** (SRC #environment-access)
- "All modifications made to the environment, including ESVs, promotions, and configuration changes". This covers the core environment APIs only (`/environment/*`), not AM/IDM/WS access.
- Event names: `ENVIRONMENT-ACCESS-OUTCOME`, `ESV-ACCESS-OUTCOME`, `PROMO-ACCESS-OUTCOME`, `LOG-ACCESS-OUTCOME`.
- Fields:
  - `userId`: the admin who acted.
  - **`trackingIds`**: link the call to the OAuth bearer token and admin session.
  - `client.ip`, `http.method`, `http.path`, `http.queryParameters`, `http.request.headers` (user-agent, x-forwarded-for), `request.detail` (auth_type), `response.status`, `response.statusCode`, `response.elapsedTime`, `transactionId` (in `uuid/N` form).
- The sample event is a GET, so reads appear to be logged too, not only writes **[U]**.

**Other source facts relevant to an agent** (SRC)
- `am-config` and `idm-config` are **empty in staging and production**, because config changes happen only in dev. Promotions and ESV edits in upper environments show up in environment-access.
- `am-core` and `idm-core`:
  - Levels: DEBUG (AM) and FINE (IDM) in dev/sandbox; WARNING+ (AM) and INFO/WARNING+ (IDM) in staging/prod.
  - am-core also holds authentication-script logging.
- `idm-recon` is disabled by default. It needs `recon` added to the IDM audit `topics`.
- `AM-TREE-LOGIN-STARTED` is disabled by default.
- The `*-everything` sources aggregate only their own family. No source spans AM and IDM together.
- frodo's attribution caveat **[obs]**: am-config changes to trees and nodes are attributed to `dsameuser`. To find the real admin, follow `trackingIds` to am-activity `AM-SESSION-CREATED` (FL CapabilityMetadata.ts).

### Seen live in M8

Sandbox, dev and staging tenants, 2026-12-22, 7 to 29 days, counts and shapes only **[obs]**:
- **Writes in environment-access:** `PUT /environment/variables/<name>`, `PUT /environment/secrets/<name>`, `POST /environment/secrets/<name>/versions` (and `/versions/<n>`), `DELETE` of both, `POST /environment/startup` (a restart), `PUT /environment/direct-configuration/session/init|apply|abort`, `POST /keys` (a new log API key). No promotion was made in that time.
- **A restart:** `OpenIDM ready` in idm-core 3–5 minutes after the request, `AM-BOOT-JSON-UPDATED` in am-config after 4–13, once for each instance. Both also appear without a request.
- **am-config:** `changedFields` names the fields; there is no before or after. A journey save is one transaction with an event for each node, most of them with an empty list. Journey saves are recorded as `dsameuser`; `trackingIds` is the admin's session, which am-activity's `AM-SESSION-CREATED` ties to a person.
- **idm-config:** `before` and `after` whole, up to 235 KB; 98 of 433 updates changed nothing. Not empty on dev only: staging had none in 29 days.
- **Transaction ids:** `<uuid>/0/1`, `<uuid>-<n>`, `<uuid>-request-<n>/0/1`, `00-<trace>-<span>-01/0`. The `transactionId` parameter matches any id that contains it, in JSON events only.
- **Service accounts:** the scope `fr:idc:monitoring:*` is refused, and a token with the AM and IDM scopes gets a 401 from the log API. `GET /openidm/managed/teammember/<id>` is a 403.
- **Filter speed on a day of idm-core:** `/payload eq` 4–13 s; `co` and `sw` 29 s to 6 minutes, although both find the same single line.

## 4. New log-related features, 2025–2026

| Date | Feature | ID | Source |
|---|---|---|---|
| 13 May 2025 (regular) | Log request timeout fixed to 60 s | FRAAS-24990 | RNA |
| Jun 2025 | Fix for `source:"unknown"` in `/monitoring/logs/*` | FRAAS-25434 | RNA |
| 16 Jul 2025 rapid; 12 Aug 2025 regular 18368.8 | **Admin-console log monitoring (beta)**, dev and sandbox only | FRAAS-25665 | CONSOLE; RNA |
| 26 Aug 2025 | **Log streaming ("log event exporter")** | FRAAS-19963 | PUSH; PUSHAPI; RNA |
| 28 Oct 2025 | **environment-access** source (covers promotion, ESV and config-change audit) | FRAAS-17087 | see §3 |
| Dec 2025 | Streaming: am-/idm-everything carry the sub-source in `source` / `extracted_source` | FRAAS-28686 | RNA |
| Apr 2026 | iga-api and jas sources | IGA-4247 | — |
| 01 Jul 2026 | Node version logged in `AM-NODE-LOGIN-COMPLETED` (for node versions > 1.0) | — | RNR |
| Jul 2026 | Splunk streaming adds `stream_source` | FRAAS-31319 | — |
| Nov 2026 | Fix: streaming config values were parsed as YAML | FRAAS-36139 | — |
| 20 Nov 2026 | **AIC Remote MCP Server** (opt-in, all environments) with `getLogSources` and `queryLogs` | IAM-11686 | RNR; https://docs.pingidentity.com/pingoneaic/build-with-ai/aic-remote-mcp-server.html |

Notes on these features:
- **Admin-console monitoring:** live tail, search, and a rule-based or advanced `_queryFilter` builder. Default sources are am-everything + idm-everything, with a 24 h window. Summary fields are `source`, `eventName`, `transactionId`.
- **Log streaming:**
  - Configured with `/environment/telemetry`, `/environment/telemetry/otlp/{id}` and `/environment/telemetry/splunk/{id}`. Scope: `fr:idc:telemetry:*`.
  - Formats: OTLP (HTTP or gRPC, PROTO or JSON) or Splunk HEC.
  - One streaming configuration per environment.
- **Remote MCP Server:** in immutable environments (UAT, staging, prod) it is read-only. Its use cases include "Find all logs for transaction abc-123". (https://developer.pingidentity.com/build-with-ai/aic-remote-mcp-server/overview.html)
- Tenant auditor role (read-only), May–Jun 2025. (RNA)

**Other "who changed it" signals (not logs)**
- ESV objects carry `lastChangedBy` and `lastChangeDate`, plus `loaded` and `loadedVersion` (FL src/api/cloud/VariablesApi.ts, SecretsApi.ts). This is long-standing, not new.
- Promotion reports carry `promoter` and `createdDate`. Since Jul 2026 they are sorted newest-first (FRAAS-33591) (FL src/api/cloud/EnvPromotionApi.ts; RNR).
- ANALYTICS-868 (Jun 2025): the "Tenant Admin Initiated Managed Objects Changes" report. (RNA)
- Tenant RSS feeds for release-deferral windows (FRAAS-28236, Oct 2026). These are not event notifications. (https://docs.pingidentity.com/pingoneaic/release-notes/rapid-channel-changelog.html)

**Not found:** no log-key scopes or expiry, no logs-API deprecations, no general tenant event-notification webhook for config changes **[U]**.

**Also available:** `/monitoring/prometheus/am` and `/monitoring/prometheus/idm` metrics, using the same API key and secret. (https://docs.pingidentity.com/pingoneaic/tenants/monitoring.html)

## 5. How frodo implements log search

**Versions**

| Package | Stable (npm `latest`) | Prerelease (npm `next`) |
|---|---|---|
| frodo-lib | 4.12.0 (2026-10-05) | 5.0.0-82 (2026-12-21) |
| frodo-cli | 4.18.0 | 5.0.0-43 |

Where each feature landed (FL CHANGELOG.md):
- `searchEvents`: v4.3.2.
- `createLogTailStream`: v4.8.5.
- **Rate-limit pacing and `LOG_API_RATE_LIMITED`: v5.0.0-38 (2026-11-12), so not in 4.x stable.** I checked the 4.12.0 typings: no `rateLimit` or `rateLimitShare`.
- `LOG_API_CREDENTIAL_MISSING`: v5.0.0-33.

**`searchEvents`** (FL src/ops/cloud/LogOps.ts)
- Signature: `(source, startTs, endTs, eventNames?, principal?, maxEvents=1000, dedupeByTransactionId=true, rateLimitShare=0.5)`.
- Builds the server-side filter `(/payload/eventName eq "A" or …) and /payload/userId co "<principal>"`. It refuses any value that contains `"`.
- Splits the range into ≤ 24 h windows (`MAX_LOG_WINDOW_MS = 24*60*60*1000`) and pages through each with the cookie until `maxEvents`.
- Paces requests with `getSearchSpacingMs`, so it uses at most `rateLimitShare` of the limit and spreads the rest over the window. With no rate-limit headers it waits 1 s between requests.
- On a 429 it retries once after `Retry-After` or `X-RateLimit-Reset` + 1 s margin. Otherwise it fails with `FrodoError` code **`LOG_API_RATE_LIMITED`**, plus `rateLimit {limit, remaining, resetAt}` with clock-skew correction (FL src/utils/LogApiRateLimitUtils.ts; FL src/api/BaseApi.ts `generateLogApi`).
- Dedupe keeps the **last** event per `payload.transactionId`, which is the actual outcome of a fail-then-retry.

**`createLogTailStream(source)`** (FL LogOps.ts)
- Exposes `poll()` and `rateLimit`. It tracks the cookie and dedupes by **`timestamp|JSON(payload)`**, keeping up to `MAX_TAIL_DEDUPE_KEYS = 5000` keys, oldest evicted first.
- A tail call does **not** auto-wait on 429 (`waitOnRateLimit:false`). The caller owns the pacing, and the stream keeps its position.

**`fetch`**
- Per-request timeout of 60 s.
- Passes `beginTime`/`endTime` only when both are set, plus `transactionId`, `_queryFilter` (URL-encoded) and `_pagedResultsCookie`. It sends no `_pageSize` (FL src/api/cloud/LogApi.ts).

**Level maps** (FL LogOps.ts)
- Numeric: `0:[SEVERE,ERROR,FATAL]  1:[WARNING,WARN,CONFIG]  2:[INFO,INFORMATION]  3:[DEBUG,FINE,FINER,FINEST]  4:[ALL]`.
- `logLevelMap[X]` is cumulative: X plus everything more severe. For example, `WARN` gives `SEVERE, ERROR, FATAL, WARNING, WARN, CONFIG`.
- `resolvePayloadLevel` reads `payload.level` for JSON. For text/plain it uses the regex `^([^:]*):`, and when that does not match it returns null, so those lines drop out.

**Default noise filter** = `miscNoise + samlNoise + journeysNoise`, about 95 logger names matched against `payload.logger` or `type` (FL LogOps.ts).
- miscNoise examples: `com.iplanet.dpro.session.*`, `com.sun.identity.authentication.*` (AuthD, LoginState, AMLoginContext…), `com.sun.identity.sm.*`, `com.sun.identity.idm.server.*`, `oauth2`, `org.apache.http.*`, `org.forgerock.audit.AuditServiceImpl`, `org.forgerock.openam.cts.*`, `org.forgerock.openam.rest.CsrfFilter`, `org.forgerock.openam.sm.datalayer.*`, `org.forgerock.opendj.ldap.CachedConnectionPool` / `LoadBalancer`, `org.forgerock.secrets.*`.
- samlNoise: `com.sun.identity.cot.COTCache`, `com.sun.identity.saml2.meta.SAML2MetaCache`, `org.apache.xml.security.*` (KeyInfo, XMLSignature, Transforms…).
- journeysNoise: `org.forgerock.openam.auth.trees.engine.AuthTreeExecutor`.
- `text/plain` is deliberately left out of the filter, because excluding it would hide IDM script logging.

**frodo-cli `log fetch`** (4.18.0, read from the bundle, not run)
- Options: `-c sources`, `-b/-e` (begin defaults to now − 1 h when only `-e` is given, begin must be ≤ 30 days ago), `-l level`, `-t txid`, `-f/--query-filter`, `-s/--search-string`, `-d/--defaults`.
- `-s/--search-string` is a **client-side, case-sensitive substring** test on the JSON-stringified event.
- `-d/--defaults` turns on the noise filter. Without it, a custom filter is read from `$HOME/<FRODO_LOG_NOISEFILTER_FILENAME>`.
- Pages are fetched recursively with a fixed 1 s sleep. **No 24 h chunking**, so wider windows will 400 **[U]**.
- `searchEvents` is used only by the frodo MCP capability `cloud.log.searchEvents`, not by a CLI command.
- 5.0.0-43 adds a `frodo log exporter` command group for log streaming config (inferred from the bundle) **[U]**.
- frodo auto-creates Log API keys with admin credentials when none are saved.
