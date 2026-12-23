# Sources and filters

<!-- Written by scripts/gen-skill.ts from plog's own help. Don't edit. -->

## sources: every log source: what it holds, JSON or text payloads, typical noise

```text
A source is one stream of a tenant's logs. Name one or more with -c, comma-separated; plog
checks the names against the tenant's own list (kept per profile in <home>/cache, refreshed when
a name isn't in it, and by conn add and conn validate). Several sources go in one request.

  AM          am-access, am-activity, am-authentication, am-config, am-core, am-everything
  IDM         idm-access, idm-activity, idm-authentication, idm-config, idm-core,
              idm-everything, idm-recon, idm-sync
  Environment environment-access: ESV, promotion and config changes, and log API reads
  Add-ons     iga-api, jas (IGA); ws-activity, ws-config, ws-core, ws-everything (WS-Fed)

WHAT IS WHERE
  idm-activity       the history of users, roles and other records: which record (/payload/objectId,
                     managed/<type>/<id>), what was done (operation), by whom (userId)
  idm-sync           each sync of a record: mapping, action, situation, status
  idm-access         requests to IDM's REST API; am-access those to AM
  am-authentication  journeys, their nodes and results
  am-config, idm-config, environment-access  configuration and ESVs: plog changes reads all three
  am-core, idm-core  AM's and IDM's own messages, scripts' too

PAYLOADS
Every source carries JSON payloads except idm-core, whose payloads are text: Java logging's
layout, one line per event. A record is a header line ([thread] date time logger method), then
a line that starts with its level (SEVERE:, WARNING:, INFO:, FINE:), then any stack trace.
  - The level is /payload/level on JSON events, /payload/severity on environment-access (lower
    case), and the start of the line on idm-core. --level covers all three.
  - The *-everything sources mix their family's sources, and environment-access returns events
    whose source field reads log-access or esv-access: each event's source says where it came from.
  - am-core's level depends on the tenant: debug in some dev tenants (mostly noise, see plog help
    filters), WARN and up in others. am-config and idm-config are empty outside dev.

EXAMPLES
  plog search prod -c am-everything --since 1h --level error
  plog search dev -c idm-core --since 30m -q '/payload co "Script"'
  plog stats dev -c idm-activity --since 24h -q '/payload/objectId co "<id>"' --group operation,userId
  plog search prod -c environment-access --since 7d -q '/payload/eventName eq "ESV-ACCESS-OUTCOME"'
```

## filters: _queryFilter on PAIC logs: operators, case, levels, split entries, noise

```text
Filters run on the tenant, so only matching events are downloaded. -q is sent as _queryFilter
unchanged, --txid as transactionId, and --level becomes part of the _queryFilter.

  /payload/level eq "ERROR"           a JSON field; paths start with / (without it: an HTTP 500)
  /payload/entries/info/treeName ...  arrays: leave out the index
  /payload/objectId co "endpoint/"    contains, inside one JSON field
  /payload co "timeout"               contains, in a text payload (idm-core lines) only
  /payload sw "SEVERE:"               starts with
  a and b, a or b, !a, ( )            combine; also pr, gt, ge, lt, le

CASE
eq and co ignore case; sw doesn't. On text payloads, co "error" also matches lines that only
mention the word; sw "SEVERE:" matches the level line itself.

/payload co never looks inside a JSON event: on a JSON source it matches nothing, so plog warns
(text_filter_json). Name the field instead: /payload/message co "timeout".

LEVELS
--level error keeps SEVERE, ERROR and FATAL; warn adds WARNING, WARN and CONFIG; info adds INFO;
debug adds DEBUG and FINE to FINEST; all, the default, sends no level filter. It is one filter
for every source: /payload/level, /payload/severity, or a text line starting with the level.
Lines without a level (idm-core headers and stack traces) are left out unless --level all.

SPLIT ENTRIES
The tenant stores a JSON event too large for one entry as two text/plain entries. A field filter
can't match those, so plog warns (field_filter_split) and shows the "(…) or /payload co "…""
form that catches both halves. search, tail and feed keep both entries as sent, and search counts
them (split_entries). The analysis commands put the two halves together before they count or
compare, and say how many (joined); split_entries then counts halves without a partner. changes
and incident see split config changes this way; trace and watch ask the tenant by field, so a
split event doesn't reach them.

NOISE
Nothing is dropped after download: by default the files hold every event the tenant returned.
--split-noise moves events whose JSON logger is on the noise list into noise.jsonl beside the
events file, and the summary counts them. The list is pctl's and frodo's 97 AM debug loggers plus
6 seen flooding a debug-level am-core (health checks, secrets, LDAP); text payloads are never
noise. <home>/noise.json changes it: {"version": 1, "add": ["<logger>"], "remove": ["<logger>"]}.

EXAMPLES
  plog search prod -c am-core --since 1h --level error
  plog search prod -c am-authentication --since 2h -q '/payload/result eq "FAILED"'
  plog search dev -c idm-core --since 30m -q '/payload sw "SEVERE:"'
  plog search prod -c am-access,am-core,idm-access --txid 00-abc… --since 2h
```
