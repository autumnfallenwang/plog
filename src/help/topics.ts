import { LATE } from "../core/time";
import type { TopicSpec } from "./spec";

const exitCodes = `Every plog command uses the same exit codes. Exit 0 also covers "nothing found" and
"partial result": read the JSON summary (truncated, covered, warnings), not just the code.

  0  done            The command finished. Commands that read a window: also when 0 events
                     matched or the result was truncated (check "truncated" and "covered"). tail,
                     watch, feed: stopped by --duration or Ctrl-C. watch --until: the condition
                     was met. token validate: also for an expired token (read "valid").
  1  other failure   watch --until: the time was over before the condition was met. Otherwise
                     something unexpected: a bug, or output that couldn't be written (disk full,
                     no permission). The message says what; run again with -v for more.
  2  usage           The command can't run as typed: an unknown option, profile or source; a
                     missing or conflicting option; a time without a zone; a profile without the
                     credential the command needs. The error shows the corrected command.
  3  authentication  The tenant refused the credentials. Check them: plog conn validate <conn>
  4  API error       The tenant kept failing after retries (server errors, timeouts, rate limits).
                     The events that came before that are in the file; try again later, or with a
                     smaller window.
  5  truncated       Only with --strict (search, stats, patterns, trace, changes, incident): the
                     result was cut short. The error gives the span covered.

Why 0 for a truncated result: agent harnesses keep little of a failing command's output, so a
partial result with its summary is worth more than a failure. Use --strict when a script must
treat a partial result as a failure.`;

const config = `plog keeps its files in one folder, ~/.plog by default. PLOG_HOME moves it, and --home <dir>
overrides PLOG_HOME for one command. Nothing is shared with pctl or frodo.

  connections.json  the profiles. Owner-only (mode 600); plog warns if other users can read it.
  cache/            each profile's log source list, written by conn add and conn validate, so a
                    search can check source names without spending a request.
  live/             a note for each running tail and watch, so a second one can be pointed to the
                    first one's file.
  noise.json        optional, yours: changes to the noise list of --split-noise (plog help filters).
  presets.yaml      optional, yours: more presets for plog stats (plog help presets).

PROFILES
A profile is one environment: its base URL and one or both credentials.

  log API key      every command that reads logs uses it (the x-api-key and x-api-secret
                   headers). It can only read logs. Create one in the admin console: Tenant settings, Global
                   settings, Log API keys.
  service account  plog token signs a JWT with its private key and exchanges it for an access
                   token. Its AM and IDM scopes can also write, so the log commands don't use it.

Names use letters, digits, - and _. conn add checks each credential against the tenant before it
saves (--no-validate skips that) and never overwrites a profile: delete it, then add it again.

SECRETS IN VARIABLES
A secret can stay out of the file: leave it out at conn add and set its variable whenever plog
uses the profile. A variable that is set is used instead of the file's value.

  PLOG_<NAME>_LOG_API_SECRET  the log API secret
  PLOG_<NAME>_SA_JWK          the service account's private key (JWK JSON)

<NAME> is the profile name in upper case with - turned into _: my-dev reads
PLOG_MY_DEV_LOG_API_SECRET. Two names that map to the same variables (a-b and a_b) can't both
exist. conn show says where each secret comes from; no command prints a stored secret.

FROM PCTL
conn add --from-file reads a pctl connection file unchanged: platform, sa_id, sa_jwk or
sa_jwk_file (relative to the file), log_api_key, log_api_secret, description. Options on the
command line win over the file. admin_username and admin_password are ignored with a warning:
plog never stores admin passwords. pctl's own option names that plog changed (conn add -c and
--config) get an error that names plog's option and shows the fixed command.

PROXIES
plog goes through the proxy in HTTPS_PROXY, except to hosts in NO_PROXY. The single programs always
can; plog from npm needs Node 24.14 or later, or NODE_USE_ENV_PROXY=1 on Node 22.21 or later. A
request that fails while a proxy is set says which of these it was. Where a company inspects https
traffic, set NODE_EXTRA_CA_CERTS to its CA file (PEM). Every request carries the User-Agent
plog/<version>, so the tenant's own access logs can tell plog's requests apart.

EXAMPLES
  plog conn add dev --platform <url> --log-api-key <key-id> --log-api-secret <secret>
  plog conn add staging --from-file ./staging-conn.yaml
  PLOG_PROD_LOG_API_SECRET=<secret> plog conn validate prod
  plog conn list -v`;

const sources = `A source is one stream of a tenant's logs. Name one or more with -c, comma-separated; plog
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
  plog search prod -c environment-access --since 7d -q '/payload/eventName eq "ESV-ACCESS-OUTCOME"'`;

const filters = `Filters run on the tenant, so only matching events are downloaded. -q is sent as _queryFilter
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
  plog search prod -c am-access,am-core,idm-access --txid 00-abc… --since 2h`;

const time = `search covers one window, never a default one: --since 30m (ending now; s, m, h or d, at
most 30d), or --from and --to together. Both forms at once, or only one of --from and --to, is an
error, not a choice plog makes for you.

  --from 2026-12-16T11:05:00Z --to 2026-12-16T12:00:00Z            UTC
  --from 2026-12-16T06:05:00-05:00 --to 2026-12-16T07:00:00-05:00  an offset, converted to UTC

A time needs a zone: a date alone, or a time without Z or an offset, is refused with the same time
written in UTC. A moment named with plog mark works too: --from mark:step-3 (for the label
"step 3" as well). --to may be at most a minute ahead of this machine's clock. The summary shows
the window in UTC; -v also shows it in local time.

  - Windows over 24 hours are split into 24-hour requests, oldest first.
  - The tenant keeps logs 30 days; older parts are skipped and reported (the retention warning).
  - Events reach the API late: ${LATE}. So a window
    ending now may be incomplete: every --since search carries a recent_window warning. That is
    expected.
  - Results come oldest first: if a search stops early, the newest events are the ones missing.

EXAMPLES
  plog search prod -c am-core --since 30m
  plog search prod -c am-core --from 2026-12-16T11:00:00Z --to 2026-12-16T12:00:00Z
  plog tail dev -c am-core --duration 23m`;

const output = `Events go to files, one per line, each exactly as the tenant sent it (the same bytes; nothing
dropped, reordered or rewritten unless you ask); stdout gets one short JSON summary. Read the
summary before concluding anything.

search writes <out>/events.jsonl (default ./plog-out/<conn>-search-<UTC time>/), page by page,
so a killed search keeps what it had. -o names the folder; an existing events.jsonl in it is
replaced. The summary:

  window            {from, to}: the window searched, UTC
  filters           {query, txid, level, split_noise}: query is the whole _queryFilter sent
  events            events written to events.jsonl
  repeats_skipped   events the tenant sent twice, written once: it starts a page with the last
                    event of the page before
  noise             with --split-noise, {events, file}: events moved to noise.jsonl; else null
  pages, requests   pages read, HTTP requests made (retries and the source list included)
  rate_limit_waits  pauses for the shared rate limit
  truncated         true when the run stopped early; reason says why
  covered           {first, last}: timestamps of the first and last event written
  warnings          retention, recent_window, field_filter_split, split_entries, text_filter_json
  file              the events file

tail writes one .jsonl file (default ./plog-out/<conn>-tail-<UTC time>.jsonl) and prints a
progress line a minute (time, events per source, duplicates), then its summary: events per source,
total, duplicates, noise, errors, gaps, backfill, polls, requests, stopped_by, file. An event the
tail endpoint sends twice, byte for byte, is written once and counted in duplicates.

tail's first answer holds events from up to about 30 s before the start, but not all of them:
before_start counts them, and their time isn't complete in the file.

PLAIN OUTPUT AND --mask
Events hold personal data and tokens, and plog prints values as the tenant sent them. --mask, on
stats, patterns, trace, changes, incident, watch and tail --echo, hides tokens, passwords, cookies
and emails in what is printed and in the reports: JWTs, what follows Bearer or Basic, the values of
secret-looking fields, name=value; name=value in a text. Use it for output you pass on. It is a
help, not a guarantee: a secret that looks like an ordinary word stays. An encrypted value in a
config prints as <encrypted>, and <id>, <email> or <jwt> in a pattern stand for the parts that
differ, with or without it.

The events files are never masked, so only their owner can read them; feed's files keep the
system's usual permissions, for shippers that run as another user.
./plog-out/ gets a .gitignore that keeps it out of git; a folder named with -o elsewhere doesn't.

stats, patterns, trace, changes and incident print the same fields about what was read (window,
filters, events, truncated, covered, warnings; joined when large events came in two entries and
were put together, see plog help filters), then their result, next (commands worth running
next) and files. The warning unreadable_lines
counts lines of an --in file that aren't events; baseline_sampled says that patterns compared with
a sample of the time before, because it held too many events.

watch prints a line per thing that happens instead, and its JSON summary on stderr. The reports
(stats.json, patterns.json, timeline.txt, changes.json, report.md, watch.txt) are plain or masked
like what is printed.

--in takes a file or a run's folder. In a folder, noise.jsonl, baseline.jsonl and the files named
-before.jsonl are left out: they hold what was set aside or read only to compare with.`;

const rateLimits = `The log API allows 60 requests a minute per environment, and every reader of that environment
shares them: plog, pctl, frodo, scripts, the admin console, other people. It is a rolling
minute: each request frees its place 60 s after it was sent. Each answer says how many are left
(X-RateLimit-Remaining).

  - plog pauses when 10 or fewer are left, so other readers keep a share: 2 s at 10 left, longer
    the fewer there are (22 s at none). The summary counts the pauses (rate_limit_waits); -v
    shows them.
  - A 429 means none are left: plog waits as long as the tenant says, then retries.
  - tail and watch poll every 5 s, 12 requests a minute. Run one of them per environment and
    let others read its file (plog watch --in <file>); a second one says which file that is.
  - A search over a busy source can take many pages: idm-core can log thousands of lines a
    second. Filter on the tenant (--level, -q, --txid) and narrow the window first.`;

const shipping = `plog runs no log engine. plog feed writes a complete stream of the original events to
files; a standard shipper you run carries them into the engine you run. plog ship prints a config
for each, tested end to end with real tenant events:

  plog ship filebeat     Filebeat into Elasticsearch (with plog ship es-template, installed once)
  plog ship alloy        Grafana Alloy into Loki
  plog ship otel         the OpenTelemetry Collector into Elasticsearch, Loki (OTLP) or both

What the configs do: take the time, source, level and transaction id from each event; keep
idm-core's text lines apart from JSON payloads (an Elasticsearch field can't be both); in
Elasticsearch, give each event an id from its own text, so an event shipped twice is stored once.

FIND A REQUEST
Search for the beginning of a transaction id: most events carry it as <id>/0 or <id>/0/1, so an
exact search finds little or nothing.
  Elasticsearch, Filebeat   paic.payload.transactionId: <id>*   (Kibana; or a prefix query)
  Elasticsearch, Collector  "<id>"                              (full text)
  Loki, Alloy               {job="plog"} | txid =~ "<id>.*"
  Loki, Collector           {service_name="plog"} | trace_id =~ "<id>.*"

GOOD TO KNOW
  - Loki keeps no id: keep the shipper's read positions on lasting disk, or a restart ships
    events twice.
  - Loki refuses entries more than about an hour older than the newest of their stream, and
    entries older than its reject_old_samples_max_age (often a week): ship a long backfill
    before live events, not alongside them.
  - Loki refuses lines over 256 KB, and a few events are larger (idm-core): raise max_line_size in
    Loki's limits_config to store them. The shipper then reports the whole batch as dropped, though
    only the large event is missing; it stays in the feed's files.
  - feed, not tail: tail can miss events the tenant stores late; feed misses none.
  - feed sends the events as they are, with their tokens, cookies and personal data. To mask them,
    do it on the way in: Elasticsearch has a redact processor for ingest pipelines (Platinum or
    Enterprise licence), Grafana Alloy a loki.secretfilter component.

EXAMPLES
  plog feed prod -c am-everything,environment-access -o /var/lib/plog/prod
  plog ship alloy --path '/var/lib/plog/prod/feed-*.jsonl' --env prod --loki http://loki:3100
  plog ship es-template > logs-paic.json`;

const presets = `A preset is what to count for a usual question: the sources, a filter for the tenant, and the
fields to group by. Use one with plog stats <conn> --preset <name>; -q adds to its filter, and
-c or --group replace its sources or fields.

  logins       journeys completed, by result. Counts AM-TREE-LOGIN-COMPLETED: people's logins.
               A wrong password counts as FAILED only when the journey ends there; most let the
               person try again first.
               AM-LOGIN-COMPLETED would mostly count service accounts and agents, which keep
               succeeding while nobody can log in. By journey: --group result,entries/info/treeName
  idm-traffic  IDM's REST calls, by method and status. Scheduled tasks, most of idm-access, are
               left out.
  esv-writes   changes to ESV variables and secrets, by method and status.
  restarts     POST /environment/startup: a restart someone asked for, which applies ESV changes.

YOUR OWN
Presets in <plog's folder>/presets.yaml are added to these; the same name replaces one:

  presets:
    token-requests:
      description: OAuth token requests, by result
      sources: am-access
      query: /payload/http/request/path co "access_token"
      group: response/status, response/statusCode
      good: SUCCESSFUL

sources and group are needed. good is the value of the first group field that means "it works":
a stretch without it, while others keep coming, is reported as an anomaly.

A preset's filter matches JSON fields, so it misses the rare large event the tenant stored as two
text entries (see: plog help filters).`;

const agents = `plog is built for coding agents: a command answers one question, writes the events to files, and
prints one short JSON summary. The skill teaches an agent which command answers which question:

  plog skill install             for Claude Code and Codex, in this folder; again to update it
  plog skill install --global    in your home folder, for every project
  plog skill uninstall           takes it out again (--global: out of the home folder)
  plog skill list                where it is installed, and which version
  plog skill show                prints it, without installing

START FROM THE QUESTION
  what happened, why did logins stop    plog incident prod --since 1h
  what changed, and who did it          plog changes prod --since 24h
  what happened to this request         plog trace prod <txid> --since 2h
  which errors, and which are new       plog patterns prod -c am-core --level error --since 1h
  how many, since when                  plog stats prod --preset logins --since 24h
  tell me when it is done               plog watch dev --until "restart ready" --duration 30m
  anything else                         plog search prod -c am-core --since 30m -q '<filter>'

RULES
  - Read the summary before concluding: truncated, covered and warnings say what was not seen.
    "No events" in a truncated or too recent window proves nothing.
  - Never print an events file into the conversation: events hold tokens and personal data, and
    one minute can be thousands of lines. Ask the file: plog patterns --in <file>, or stats, trace
    and changes with --in; none of them asks the tenant again.
  - Filter on the tenant (--level, -q, --txid) and keep the window short.
  - All readers of an environment share 60 requests a minute: one tail or watch each.
  - Events arrive late: ${LATE}. For a complete record
    of a test, search 3 minutes after it.
  - Output is plain, as the tenant logged it. Add --mask when it will be passed on: a ticket, a
    chat, a report.
  - plog only reads. It never changes a tenant, and a stored secret is never printed.

Not this plog? Linux's ppp package has another program of the same name: plog --version prints one
version number when it is this one.`;

/** `plog help <topic>`. A topic is written in the milestone that builds what it describes. */
export const topics: readonly TopicSpec[] = [
  {
    name: "sources",
    summary: "every log source: what it holds, JSON or text payloads, typical noise",
    body: sources,
  },
  {
    name: "filters",
    summary: "_queryFilter on PAIC logs: operators, case, levels, split entries, noise",
    body: filters,
  },
  {
    name: "time",
    summary: "--since, --from/--to with a zone, UTC, 24-hour splitting, 30-day retention, lag",
    body: time,
  },
  {
    name: "output",
    summary: "the JSON summary field by field, the files, plain output and --mask",
    body: output,
  },
  { name: "exit-codes", summary: "what each exit code means and what to do", body: exitCodes },
  {
    name: "rate-limits",
    summary: "the 60 requests a minute every reader shares; pacing; one tail",
    body: rateLimits,
  },
  {
    name: "presets",
    summary: "what plog stats --preset counts, and how to add your own",
    body: presets,
  },
  {
    name: "shipping",
    summary: "getting plog feed's events into Elasticsearch, Loki or another log engine",
    body: shipping,
  },
  {
    name: "config",
    summary: "plog's folder, profiles, secret variables, log key vs service account",
    body: config,
  },
  {
    name: "agents",
    summary: "how coding agents should use plog, and plog skill install",
    body: agents,
  },
];

export function findTopic(name: string): TopicSpec | undefined {
  return topics.find((t) => t.name === name);
}
