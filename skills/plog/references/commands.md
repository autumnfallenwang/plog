# Commands

<!-- Written by scripts/gen-skill.ts from plog's own help. Don't edit. -->

`plog <command> -h` prints the same with the output and exit codes; `-hhh` adds every field.

- `plog conn add`: save a connection profile and check its credentials
- `plog conn list`: list connection profiles
- `plog conn show`: show one profile, without its secrets
- `plog conn validate`: check a profile's credentials against the tenant
- `plog conn delete`: delete a connection profile
- `plog token get`: get a service-account access token
- `plog token decode`: decode a JWT without checking its signature
- `plog token validate`: check a JWT's structure and expiry
- `plog skill install`: install or update the agent skill for Claude Code and Codex, in this folder
- `plog skill uninstall`: remove the agent skill from this folder, or from the home folder
- `plog skill list`: show where the agent skill is installed, and which version
- `plog skill show`: print the bundled skill, or where it is
- `plog search`: fetch matching log events to a file and print a JSON summary
- `plog tail`: stream live log events to a file, de-duplicated
- `plog watch`: follow a tenant live: a line per new error, change, restart, login failure
- `plog mark`: name this moment, to use as --from or --to later
- `plog feed`: a complete, resumable stream of the original events, for log engines
- `plog ship`: print a tested shipper config for plog feed's files
- `plog stats`: count events by time and fields, and point out what stands out
- `plog patterns`: reduce messages to patterns, count them, and find the new ones
- `plog trace`: follow one transaction across AM and IDM as a timeline
- `plog changes`: show who changed which config, ESVs and restarts in a window, with diffs
- `plog incident`: report on an outage: logins, changes and restarts before it, new errors

Every command also takes `--home <dir>`, `-v, --verbose`, `-h, --help`, `--help-more`, `--help-all`, `--json`, `--version`.

## plog conn add

A profile holds the tenant URL and a log API key, a service account, or both. Every command that reads logs needs the log key; token needs the service account. Each credential is checked against the tenant before the profile is saved, unless --no-validate.

```sh
plog conn add <name> --platform <url> [--log-api-key <id> --log-api-secret <secret>] [--sa-id <id> (--sa-jwk-file <path> | --sa-jwk <json>)] [--description <text>] [--from-file <yaml>] [--no-validate]
```

- `--platform <url>`: Tenant base URL, for example https://openam-<tenant>.id.forgerock.io. Required unless --from-file gives it.
- `--log-api-key <id>`: Log API key id, from the admin console (Tenant settings, Global settings).
- `--log-api-secret <secret>`: Log API secret. Or leave it out and set PLOG_<NAME>_LOG_API_SECRET instead.
- `--sa-id <id>`: Service account id.
- `--sa-jwk-file <path>`: File holding the service account's private key (JWK JSON).
- `--sa-jwk <json>`: The private key as a JWK JSON string. Prefer --sa-jwk-file: a command line is kept in shell history.
- `--description <text>`: Free text, shown by plog conn list.
- `--from-file <yaml>`: Read the profile from YAML with pctl's keys: platform, sa_id, sa_jwk or sa_jwk_file, log_api_key, log_api_secret, description. Options on the command line win over the file.
- `--no-validate`: Save without checking the credentials against the tenant.

```sh
# A profile with a log API key: enough for every command that reads logs
plog conn add dev --platform https://openam-<tenant>.id.forgerock.io --log-api-key <key-id> --log-api-secret <secret>
# A profile with a service account too, for plog token
plog conn add prod --platform https://openam-<tenant>.id.forgerock.io --log-api-key <key-id> --log-api-secret <secret> --sa-id <sa-id> --sa-jwk-file ./sa-key.json
# Reuse a pctl connection file (same YAML keys)
plog conn add staging --from-file ./staging-conn.yaml
```

## plog conn list

List connection profiles.

```sh
plog conn list
```

```sh
# Every profile, without secrets
plog conn list
# Profiles in another plog folder (also: PLOG_HOME)
plog conn list --home ./ci-home
# Also where each secret comes from (the file or a variable), on stderr
plog conn list -v
```

## plog conn show

Show one profile, without its secrets.

```sh
plog conn show <name>
```

```sh
# One profile, without its secrets
plog conn show dev
# With the secret given by variable, secret_from names the variable
PLOG_DEV_LOG_API_SECRET=<secret> plog conn show dev
# A profile kept in another plog folder
plog conn show prod --home ./ci-home
```

## plog conn validate

Each credential in the profile is checked on its own: the log API key by reading the tenant's log source list, the service account by asking for a token.

```sh
plog conn validate <name>
```

```sh
# Check every credential in a profile
plog conn validate dev
# Check a rotated secret before storing it
PLOG_DEV_LOG_API_SECRET=<new-secret> plog conn validate dev
# See each request made (secrets masked)
plog conn validate prod -v
```

## plog conn delete

Delete a connection profile.

```sh
plog conn delete <name> [--force]
```

- `--force`: Delete without asking. Needed when stdin isn't a terminal (an agent, a script): plog never waits for an answer that can't come.

```sh
# Delete a profile (asks first on a terminal)
plog conn delete dev
# Delete from a script or an agent
plog conn delete dev --force
# Replace a profile: add never overwrites one
plog conn delete dev --force && plog conn add dev --from-file ./dev-conn.yaml
```

## plog token get

plog signs a JWT with the profile's service-account key and exchanges it at the tenant's AM token endpoint.

```sh
plog token get <name> [--scopes "<scope> <scope> ..."] [-f token|bearer|json]
```

- `--scopes <scopes>`: Scopes to ask for, separated by spaces (or commas); they replace the default. Default: fr:am:* fr:idm:*.
- `-f, --format <format>`: What to print: the bare token, "Bearer <token>", or JSON with the scopes granted and the expiry. One of token, bearer, json. Default: token.

```sh
# A token for the AM and IDM APIs (the default scopes)
plog token get dev
# Ask for ESV read access too
plog token get dev --scopes "fr:am:* fr:idm:* fr:idc:esv:read"
# See which scopes were granted and when the token expires
plog token get dev -f json
```

## plog token decode

Decode a JWT without checking its signature.

```sh
plog token decode <token>
```

```sh
# Read a token's header and claims
plog token decode <jwt>
# A token copied from an Authorization header
plog token decode "Bearer <jwt>"
# Read the token from a file or a pipe (- is stdin)
plog token decode - < ./token.txt
```

## plog token validate

Check a JWT's structure and expiry.

```sh
plog token validate <token>
```

```sh
# Is this token well formed and unexpired?
plog token validate <jwt>
# A token copied from an Authorization header
plog token validate "Bearer <jwt>"
# Check a saved token before reusing it (- reads stdin)
plog token validate - < ./token.txt
```

## plog skill install

Copies the skill that ships with this plog to where the agents look: for both, in the current folder, unless the options say otherwise. A plog skill that is already there is updated.

```sh
plog skill install [--for both|claude|codex] [-g] [--link] [--force]
```

- `--for <agent>`: Which agent to install for. One of both, claude, codex. Default: both.
- `-g, --global`: Install in your home folder, for every project, instead of the current folder.
- `--link`: With --global: link to the installed package's copy instead of copying it, so upgrading plog upgrades the skill (npm installs only).
- `--force`: Replace a plog skill that was edited, that is from a newer plog, or that is a link to somewhere else.

```sh
# For Claude Code and Codex, in this folder
plog skill install
# After upgrading plog: the same command updates it
plog skill install
# In your home folder, for every project
plog skill install --global
# Only for Codex
plog skill install --for codex
```

## plog skill uninstall

Removes what plog skill install put there: for Claude Code and Codex, in the current folder, unless the options say otherwise. Only plog's own skill is ever removed.

```sh
plog skill uninstall [--for both|claude|codex] [-g] [--force]
```

- `--for <agent>`: Which agent to uninstall for. One of both, claude, codex. Default: both.
- `-g, --global`: Remove it from your home folder instead of the current folder.
- `--force`: Also remove a skill that was edited after it was installed.

```sh
# From this folder, for Claude Code and Codex
plog skill uninstall
# From your home folder
plog skill uninstall --global
# Only Claude Code's
plog skill uninstall --for claude
```

## plog skill list

Looks in the four places the agents read: for Claude Code and Codex, in the current folder and in your home folder.

```sh
plog skill list
```

```sh
# Is the skill installed here, and up to date?
plog skill list
# Only what needs an update
plog skill list | jq .next
# Keep the list
plog skill list > skills.json
```

## plog skill show

Print the bundled skill, or where it is.

```sh
plog skill show [--path]
```

- `--path`: Print the folder of the bundled copy instead of SKILL.md.

```sh
# Read the skill without installing it
plog skill show
# Where the bundled copy is
plog skill show --path
# Save it to read later
plog skill show > plog-skill.md
```

## plog search

Events go to a file page by page, so a killed run keeps what it had; stdout gets one short JSON summary that says which window was searched, how many events matched, and whether the result is complete.

```sh
plog search <conn> -c <source[,source]> (--from <ts> --to <ts> | --since <dur>) [-q <filter>] [--txid <id>] [--level <name>] [-o <dir>] [--max-events <n>] [--split-noise] [--strict]
```

- `-c, --source <list>`: Log sources, comma-separated (see: plog help sources). Checked against the tenant's own list. Required.
- `--since <dur>`: Window ending now: 30m, 2h, 3d (units s, m, h, d; at most 30d). Required one of --since or --from with --to.
- `--from <ts>`: Window start, ISO 8601 with a zone: 2026-12-16T11:05:00Z, or 2026-12-16T06:05:00-05:00. Required with --to, unless --since.
- `--to <ts>`: Window end, the same format; at most a minute in the future. Required with --from, unless --since.
- `-q, --query <filter>`: A _queryFilter, sent to the tenant unchanged. Paths start with / (see: plog help filters).
- `--txid <id>`: Only events of this transaction (the x-forgerock-transactionid response header).
- `--level <name>`: Keep this level and the more severe ones: warn keeps warnings and errors. One of error, warn, info, debug, all. Default: all.
- `-o, --out <dir>`: Folder for events.jsonl. Default: ./plog-out/<conn>-search-<UTC time>/.
- `--max-events <n>`: Stop after n events; the summary then says "truncated". Default: no cap.
- `--split-noise`: Move events from the noise list's loggers into noise.jsonl beside the events file. Off by default: every event is kept as returned.
- `--strict`: Exit 5 instead of 0 when the result is truncated.

```sh
# Errors in am-core in the last 30 minutes
plog search prod -c am-core --level error --since 30m
# One transaction across AM and IDM
plog search prod -c am-access,am-core,idm-access --txid 00-abc… --since 2h
# Config changes on a day (JSON payloads: filter on fields)
plog search prod -c idm-config --from 2026-12-15T00:00:00Z --to 2026-12-16T00:00:00Z -q '/payload/objectId eq "repo.ds"'
# Text payloads (idm-core lines): match text, not fields; co ignores case
plog search dev -c idm-core --since 1h -q '/payload co "SEVERE"'
```

## plog tail

Polls the tenant's tail endpoint for all the sources in one request, paced so other readers keep their share of the rate limit, and drops the batches the endpoint sends twice. Keeps going through rate limits and network errors.

```sh
plog tail <conn> -c <source[,source]> [-q <filter>] [--level <name>] [-o <file.jsonl>] [--duration <dur>] [--split-noise] [--backfill] [--echo [--mask]]
```

- `-c, --source <list>`: Log sources, comma-separated (see: plog help sources). Checked against the tenant's own list. Required.
- `-q, --query <filter>`: A _queryFilter, sent to the tenant unchanged. Paths start with / (see: plog help filters).
- `--level <name>`: Keep this level and the more severe ones: warn keeps warnings and errors. One of error, warn, info, debug, all. Default: all.
- `-o, --out <file>`: The JSONL file to write. Default: ./plog-out/<conn>-tail-<UTC time>.jsonl.
- `--duration <dur>`: Stop after this long: 10m, 2h. Default: until Ctrl-C.
- `--echo`: Print the events on stdout as they arrive (as sent, or masked with --mask); the summary then goes to stderr.
- `--split-noise`: Move events from the noise list's loggers into noise.jsonl beside the events file (<out>.noise.jsonl). Off by default: every event is kept as returned.
- `--backfill`: When it stops, wait until late events have arrived (3 minutes), search the same span once more and write what tail missed to <out>.late.jsonl. Costs a request for each 1,000 stored events.
- `--mask`: With --echo: hide tokens, passwords, cookies and emails in what is printed. By default the events are printed as the tenant sent them; the file always has them so.

```sh
# Record two sources during a 20-minute test (run it in the background)
plog tail dev -c am-authentication,idm-core -o live.jsonl --duration 20m
# Errors as they happen, for a person watching, tokens and emails hidden
plog tail dev -c am-core --level error --echo --mask
# Only one journey's authentication events
plog tail dev -c am-authentication -q '/payload/entries/info/treeName eq "Login"' --duration 10m
```

## plog watch

For watching a test, a deployment or a restart without reading its log lines. Asks the tenant only for what it reports, prints a line when something happens, and with --until ends as soon as a condition is met. The events themselves go to a file.

```sh
plog watch (<conn> | --in <path>) [--until <condition>] [--duration <dur>] [-c <source[,source]>] [-q <filter>] [--level <name>] [--every <dur>] [--backfill] [--mask]
```

- `--until <condition>`: End with exit 0 once this is met: "restart ready", "no SUCCESSFUL for 10m", "FAILED>5/1m", "errors>0", 'text "Connection refused"'; join several with or (see NOTES). Default: none: until --duration or Ctrl-C.
- `--duration <dur>`: Stop after this long: 10m, 2h. With --until, exit 1 if it wasn't met by then. Default: until Ctrl-C.
- `--in <path>`: Watch a file instead of a tenant, without a request: one that a running tail or watch still writes is followed; a finished one is played through by its own times.
- `-c, --source <list>`: Log sources, comma-separated (see: plog help sources). Default: am-authentication, am-core, am-config, idm-core, idm-access, idm-config, environment-access.
- `-q, --query <filter>`: A _queryFilter to use instead of watch's own; every event it lets through is then grouped into patterns (see: plog help filters). Default: what watch reports (see NOTES).
- `--level <name>`: Messages of this level and worse count, and give a NEW line for each new pattern. all asks the tenant for every event. One of error, warn, info, debug, all. Default: error.
- `--every <dur>`: How often to print a SUM line of what was counted; none when it was nothing. Default: 1m.
- `--baseline <span>`: Read this much time before the start, so that NEW leaves out what was already going on. Default: 1h.
- `--no-baseline`: Don't: every pattern is new the first time it is seen.
- `--backfill`: When it ends, wait until late events have arrived (3 minutes), search the same span once more, write what tail missed to late.jsonl and count it in.
- `-o, --out <dir>`: Folder for events.jsonl, watch.txt and watch.json. Default: ./plog-out/<conn>-watch-<UTC time>/.
- `--mask`: Hide tokens, passwords, cookies and emails in what is printed and in the reports. By default values are shown as the tenant sent them; the events files always are.

```sh
# Wait for a restart to finish, then go on (exit 1 after 30 minutes without it)
plog watch dev --until "restart ready" --duration 30m
# Watch a test, and stop early when nobody can log in any more
plog watch dev --duration 1h --until "no SUCCESSFUL for 10m or FAILED>20/1m"
# Read what another plog tail is recording, without polling the tenant again
plog watch --in live.jsonl
```

## plog mark

Notes the time under a label, so a question about one step of a test needs no clock: every --from and --to takes mark:<label>. Asks no tenant.

```sh
plog mark <label>
```

```sh
# Before a step of a test
plog mark "step 3"
# After it
plog mark step-3-done
# Again, for a repeated test (the latest mark of a name counts)
plog mark start
```

## plog feed

Searches the tenant a set lag behind live, again and again, and writes each event once, exactly as the tenant sent it: into rotating files a shipper reads (Filebeat, Grafana Alloy, the OpenTelemetry Collector), or on stdout. A state file lets it stop and start again without losing or repeating events. Unlike tail, it misses nothing the tenant stores; the price is a couple of minutes' delay.

```sh
plog feed <conn> -c <source[,source]> [-q <filter>] [--level <name>] (-o <dir> | --stdout) [--from <ts>] [--lag <dur>] [--overlap <dur>] [--every <dur>] [--max-rate <n>] [--rotate <size>] [--duration <dur>]
```

- `-c, --source <list>`: Log sources, comma-separated (see: plog help sources). Checked against the tenant's own list. Required.
- `-q, --query <filter>`: A _queryFilter, sent to the tenant unchanged. Paths start with / (see: plog help filters).
- `--level <name>`: Keep this level and the more severe ones: warn keeps warnings and errors. One of error, warn, info, debug, all. Default: all.
- `-o, --out <dir>`: Folder for the event files (feed-<UTC time>.jsonl) and the state file. Default: ./plog-out/<conn>-feed/.
- `--stdout`: Write the events on stdout instead of files, for a shipper reading a pipe. Give --state too.
- `--state <file>`: Where the feed keeps its place. Default: <out>/feed-state.json.
- `--from <ts>`: Start here (ISO 8601 with a zone) instead of now; only for a first run, within the 30-day retention. Default: now minus the lag.
- `--lag <dur>`: How far behind live to stay, so late-stored events are in by then. Default: 2m.
- `--overlap <dur>`: How much of the last window to read again, for stragglers; never from before the start. Default: 30s.
- `--every <dur>`: How often to read. Default: 1m.
- `--max-rate <n>`: At most n requests a minute (the 60 are shared with every other reader of the environment). Default: 20.
- `--rotate <size>`: Start a new file past this size: 100MB, 1GB. Default: 100MB.
- `--duration <dur>`: Stop after this long, once the read in progress is done (a busy source can take a minute or two more). Default: until Ctrl-C.

```sh
# Feed AM and environment changes into files a shipper reads (run it as a service)
plog feed prod -c am-everything,environment-access -o /var/lib/plog/prod
# A busy source: keep warnings and errors (idm-core logs thousands of lines a minute)
plog feed prod -c idm-core --level warn -o /var/lib/plog/prod-idm
# Backfill the last day first, then keep going
plog feed dev -c am-everything --from 2026-12-20T00:00:00Z -o ./feed
```

## plog ship

Prints a config for a standard shipper that carries plog feed's files into a log engine: Filebeat into Elasticsearch, Grafana Alloy into Loki, the OpenTelemetry Collector into either, and the Elasticsearch index template Filebeat's data needs. Each was tested end to end with real tenant events. plog runs none of them; adjust the printed config to your setup.

```sh
plog ship <filebeat|alloy|otel|es-template> [--path <glob>] [--env <name>] [--es <url>] [--loki <url>] [--to <engines>]
```

- `--path <glob>`: The feed files the shipper reads. Default: ./plog-out/*-feed/feed-*.jsonl.
- `--env <name>`: An environment name: part of the index name (logs-paic-<env>), a label in Loki, a resource attribute for otel. Default: default.
- `--es <url>`: Elasticsearch's URL. Default: http://localhost:9200.
- `--loki <url>`: Loki's URL. Default: http://localhost:3100.
- `--to <engines>`: For otel: es, loki, or es,loki. Default: es,loki.

```sh
# Loki: a Grafana Alloy config for a production feed's folder
plog ship alloy --path '/var/lib/plog/prod/feed-*.jsonl' --env prod --loki http://loki:3100
# Elasticsearch: install the index template once, then run Filebeat with the config
plog ship es-template > logs-paic.json && plog ship filebeat --env prod --es https://es.example.com:9200 > filebeat.yml
# The OpenTelemetry Collector into Loki only
plog ship otel --to loki --env dev
```

## plog stats

Answers "how many, when, with what result" without printing events: a table of counts per time bucket, the largest groups, and anomalies such as a stretch without one successful login. The events themselves go to a file.

```sh
plog stats (<conn> | --in <path>) (--preset <name> | -c <source[,source]>) (--since <dur> | --from <ts> --to <ts>) [--by <dur>] [--group <field,…>] [-q <filter>]
```

- `--preset <name>`: Sources, filter and fields for a usual question: logins, idm-traffic, esv-writes, restarts, or your own (see: plog help presets).
- `-c, --source <list>`: Log sources, comma-separated (see: plog help sources). Checked against the tenant's own list. Required unless --preset or --in. Default: the preset's sources.
- `--in <path>`: Read a saved file (or a folder of .jsonl files) from search, tail or feed instead of a tenant; no request is made.
- `--since <dur>`: Window ending now: 30m, 2h, 3d (units s, m, h, d; at most 30d). Required one of --since or --from with --to, unless --in. Default: with --in, the whole file.
- `--from <ts>`: Window start, ISO 8601 with a zone: 2026-12-16T11:05:00Z. Required with --to, unless --since.
- `--to <ts>`: Window end, the same format; at most a minute in the future. Required with --from, unless --since.
- `--by <dur>`: Length of a time bucket: 5m, 1h, 1d. Buckets start on whole UTC units. Default: chosen so the window has at most 48.
- `--group <list>`: Fields to count by, comma-separated, named as in filters without /payload/: result, response/status, entries/info/treeName; also source and level. Default: the preset's fields, or source.
- `--top <n>`: Groups to show; the rest are added up as (other). Default: 10.
- `-q, --query <filter>`: A _queryFilter, sent to the tenant unchanged. Paths start with / (see: plog help filters).
- `--txid <id>`: Only events of this transaction.
- `--level <name>`: Keep this level and the more severe ones: warn keeps warnings and errors. One of error, warn, info, debug, all. Default: all.
- `-o, --out <dir>`: Folder for events.jsonl and stats.json. Default: ./plog-out/<conn>-stats-<UTC time>/.
- `--max-events <n>`: Stop after n events; the summary then says "truncated". Default: no cap.
- `--mask`: Hide tokens, passwords, cookies and emails in what is printed and in the reports. By default values are shown as the tenant sent them; the events files always are.
- `--strict`: Exit 5 instead of 0 when the result is truncated.

```sh
# Did logins work today, and when did they not?
plog stats prod --preset logins --since 24h
# Failed journeys by name, per hour
plog stats prod --preset logins --since 3d --by 1h --group result,entries/info/treeName
# A saved file: which levels, without asking the tenant again
plog stats --in plog-out/prod-search-20261216T120000Z --group source,level
```

## plog patterns

Answers "which kinds of messages are these, and what is new": messages that differ only in ids, numbers and names become one pattern with a count, first and last time, and a transaction id to follow. With --baseline, patterns that weren't there before are marked.

```sh
plog patterns (<conn> -c <source[,source]> | --in <path>) (--since <dur> | --from <ts> --to <ts>) [--level <name>] [--baseline <span>] [--exclude-logger <list>]
```

- `-c, --source <list>`: Log sources, comma-separated (see: plog help sources). Checked against the tenant's own list. Required unless --in. Default: with --in, every source in the file.
- `--in <path>`: Read a saved file (or a folder of .jsonl files) from search, tail or feed instead of a tenant; no request is made.
- `--since <dur>`: Window ending now: 30m, 2h, 3d (units s, m, h, d; at most 30d). Required one of --since or --from with --to, unless --in. Default: with --in, the whole file.
- `--from <ts>`: Window start, ISO 8601 with a zone: 2026-12-16T11:05:00Z. Required with --to, unless --since.
- `--to <ts>`: Window end, the same format; at most a minute in the future. Required with --from, unless --since.
- `--baseline <span>`: Compare with the time just before the window (a duration: 1h, 1d) or with a saved file (a path); patterns it doesn't have are marked new. A tenant is asked for at most 20,000 events (or --max-events), spread over that time.
- `--exclude-logger <list>`: Leave out these loggers, comma-separated; * matches anything (scripts.*).
- `--top <n>`: Patterns to show, most frequent first; patterns.json has all of them. Default: 10.
- `-q, --query <filter>`: A _queryFilter, sent to the tenant unchanged. Paths start with / (see: plog help filters).
- `--txid <id>`: Only events of this transaction.
- `--level <name>`: Keep this level and the more severe ones: warn keeps warnings and errors. One of error, warn, info, debug, all. Default: all.
- `-o, --out <dir>`: Folder for events.jsonl and patterns.json. Default: ./plog-out/<conn>-patterns-<UTC time>/.
- `--max-events <n>`: Stop after n events; the summary then says "truncated". Default: no cap.
- `--mask`: Hide tokens, passwords, cookies and emails in what is printed and in the reports. By default values are shown as the tenant sent them; the events files always are.
- `--strict`: Exit 5 instead of 0 when the result is truncated.

```sh
# Which errors does am-core have, and how many of each?
plog patterns prod -c am-core --level error --since 1h
# What is new since the hour before an outage?
plog patterns prod -c am-core --level warn --from 2026-12-16T11:05:00Z --to 2026-12-16T11:30:00Z --baseline 1h
# A saved file, compared with yesterday's, without journey scripts
plog patterns --in today.jsonl --baseline yesterday.jsonl --exclude-logger 'scripts.*'
```

## plog trace

Answers "what happened to this request": every event of a transaction, and of the requests that belong to the same journey, in one ordered timeline. Steps, results, requests and problems get their own lines; the debug lines between them are counted.

```sh
plog trace (<conn> | --in <path>) <txid> (--since <dur> | --from <ts> --to <ts>) [--exact] [--top <n>]
```

- `--in <path>`: Read a saved file (or a folder of .jsonl files) from search, tail or feed instead of a tenant; no request is made.
- `--since <dur>`: Window ending now: 30m, 2h, 3d (units s, m, h, d; at most 30d). Required one of --since or --from with --to, unless --in. Default: with --in, the whole file.
- `--from <ts>`: Window start, ISO 8601 with a zone: 2026-12-16T11:05:00Z. Required with --to, unless --since.
- `--to <ts>`: Window end, the same format; at most a minute in the future. Required with --from, unless --since.
- `--exact`: Only this id. By default plog searches for its root, which also finds what AM asked of IDM and the journey's other requests.
- `-c, --source <list>`: Log sources, comma-separated (see: plog help sources). Checked against the tenant's own list. Default: every AM and IDM source.
- `--top <n>`: Lines of the timeline to show; timeline.txt has every line. Default: 40.
- `-o, --out <dir>`: Folder for events.jsonl, idm-core.jsonl and timeline.txt. Default: ./plog-out/<conn>-trace-<UTC time>/.
- `--max-events <n>`: Stop after n events; the summary then says "truncated". Default: no cap.
- `--mask`: Hide tokens, passwords, cookies and emails in what is printed and in the reports. By default values are shown as the tenant sent them; the events files always are.
- `--strict`: Exit 5 instead of 0 when the result is truncated.

```sh
# A failed login, from the id in its response header
plog trace prod 11111111-2222-4333-8444-555555555555-request-3/0 --since 2h
# A known time: narrower is faster
plog trace prod 11111111-2222-4333-8444-555555555555 --from 2026-12-16T11:10:00Z --to 2026-12-16T11:20:00Z
# From a file tail wrote, without asking the tenant
plog trace --in live.jsonl 11111111-2222-4333-8444-555555555555
```

## plog changes

Answers "what changed before this broke": journeys, scripts, connectors, mappings, endpoints and other config, ESV writes, promotions and restarts, in one list, oldest first. IDM changes come with a diff; AM's log names the changed fields only.

```sh
plog changes (<conn> | --in <path>) (--since <dur> | --from <ts> --to <ts>) [--type <list>] [--object <text>] [--by <text>] [--resolve]
```

- `--in <path>`: Read a saved file (or a folder of .jsonl files) from search, tail or feed instead of a tenant; no request is made.
- `--since <dur>`: Window ending now: 30m, 2h, 3d (units s, m, h, d; at most 30d). Required one of --since or --from with --to, unless --in. Default: with --in, the whole file.
- `--from <ts>`: Window start, ISO 8601 with a zone: 2026-12-16T11:05:00Z. Required with --to, unless --since.
- `--to <ts>`: Window end, the same format; at most a minute in the future. Required with --from, unless --since.
- `--type <list>`: Only these kinds, comma-separated: journey, script, node, saml, agent, connector, mapping, endpoint, emailTemplate, access, repo, esv-variable, esv-secret, restart, promotion, direct-config, log-key; other config goes by its own name. Default: every kind.
- `--object <text>`: Only objects whose name contains this, in any case.
- `--by <text>`: Only changes by this person: their id, or part of it.
- `--resolve`: Look up the names of scripts and of people in the tenant's realms with the profile's service account (GET requests only). Tenant admins keep their ids: the tenant doesn't let a service account read them.
- `--no-restarts`: Don't ask idm-core when IDM came up: one request less for each day of the window.
- `--top <n>`: Changes to show, the latest ones; changes.json has all of them. Default: 20.
- `-o, --out <dir>`: Folder for events.jsonl, idm-ready.jsonl and changes.json. Default: ./plog-out/<conn>-changes-<UTC time>/.
- `--max-events <n>`: Stop after n events; the summary then says "truncated". Default: no cap.
- `--mask`: Hide tokens, passwords, cookies and emails in what is printed and in the reports. By default values are shown as the tenant sent them; the events files always are.
- `--strict`: Exit 5 instead of 0 when the result is truncated.

```sh
# What changed in the last day, and who did it?
plog changes prod --since 24h
# Everything before an outage
plog changes dev --from 2026-12-15T00:00:00Z --to 2026-12-16T11:15:00Z
# One connector's history (pctl: log changes --type connector --name MyConnector)
plog changes dev --since 30d --type connector --object MyConnector
```

## plog incident

Answers "what happened" in one run: when logins stopped and worked again, what was changed and restarted from 2 hours before, which errors are new, and in what order. Gives facts and their order, never a cause; each finding names the command that shows its events. Also writes a Markdown report.

```sh
plog incident (<conn> | --in <path>) (--since <dur> | --from <ts> --to <ts>) [--before <dur>] [-o <dir>]
```

- `--in <path>`: Read a saved file (or a folder of .jsonl files) from search, tail or feed instead of a tenant; no request is made.
- `--since <dur>`: Window ending now: 30m, 2h, 3d (units s, m, h, d; at most 30d). Required one of --since or --from with --to, unless --in. Default: with --in, the whole file.
- `--from <ts>`: Window start, ISO 8601 with a zone: 2026-12-16T11:05:00Z. Required with --to, unless --since.
- `--to <ts>`: Window end, the same format; at most a minute in the future. Required with --from, unless --since.
- `--before <dur>`: Also read this much before the window: changes that came first, and errors that were already there. Default: 2h.
- `--top <n>`: Timeline lines to print: logins, restarts and changes first, then new errors, those with an exception and the frequent ones first. report.md has up to 200. Default: 30.
- `-o, --out <dir>`: Folder for report.md and the events. Default: ./plog-out/<conn>-incident-<UTC time>/.
- `--max-events <n>`: Read at most n events of each kind (logins, AM errors, IDM errors, 5xx, changes). Of too many errors, those around the start of an outage are read whole and the others as a sample; the summary then says "truncated", and a finding what is a sample. Default: 20000.
- `--mask`: Hide tokens, passwords, cookies and emails in what is printed and in the reports. By default values are shown as the tenant sent them; the events files always are.
- `--strict`: Exit 5 instead of 0 when the result is truncated.

```sh
# Nobody could log in between 11 and 12: what happened?
plog incident prod --from 2026-12-16T11:00:00Z --to 2026-12-16T12:00:00Z
# Something broke in the last hour, maybe after yesterday's change
plog incident dev --since 1h --before 24h
# Between two marks of a test
plog incident dev --from mark:step-3 --to mark:step-3-done
```
