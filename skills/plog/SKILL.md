---
name: plog
description: Answers questions about what happened in a PingOne Advanced Identity Cloud (PAIC, formerly ForgeRock Identity Cloud) tenant from its AM and IDM logs, with the plog command line. Use it for failed logins or journeys, errors, outages, slow or failed requests, a transaction id, config or ESV changes, restarts, and for watching logs during a test or deployment. Also for sending PAIC logs to Elasticsearch or Loki. Not for changing a tenant - plog only reads.
metadata:
  plog-version: "0.1.0-rc.5"
  plog-digest: "94234a536e9cb3bd"
---

# plog: PAIC logs

Look in the logs before guessing from code. Each plog command answers one question: it writes the events to files under `./plog-out/` and prints one short JSON summary. Read the summary; ask the files for more.

## Before the first command

```sh
plog --version      # one version number; anything else is another program (Linux's ppp package has a plog too)
plog conn list      # the environments you can ask
```

No profile for the environment? Say that you can't look yet, and give the user this to run in their own terminal. Never ask for a key or secret in the conversation. The log API key comes from the admin console: Tenant settings, Global settings, Log API keys.

```sh
plog conn add prod --platform https://openam-<tenant>.id.forgerock.io --log-api-key <key-id> --log-api-secret <secret>
```

plog reads the tenant over the network. If it says that the network is blocked or the host isn't found, your sandbox may be the reason: ask for permission to run plog outside it.

## Start from the question

| Question | Command |
|---|---|
| What happened? Why did logins stop? | `plog incident dev --since 1h` |
| What changed, and who did it? | `plog changes dev --since 24h` |
| What happened to this request? | `plog trace dev <txid> --since 2h` |
| What happened to this user or record, and who did it? | `plog stats dev -c idm-activity --since 24h -q '/payload/objectId co "<id>"' --group operation,userId` |
| Which errors are there, and which are new? | `plog patterns dev -c am-core --level error --since 1h --baseline 1h` |
| How many, since when, with what result? | `plog stats dev --preset logins --since 24h` |
| Tell me when it is done, or breaks | `plog watch dev --until "restart ready" --duration 30m` |
| Anything else | `plog search dev -c am-core --since 30m -q '<filter>'` |

For an outage start with `incident`: it reads logins, changes, restarts and errors in one run. It gives facts and their order, not the cause; follow its findings with the commands it names.

A transaction id is the `x-forgerock-transactionid` header of a response, or a `txid` in the output of `patterns`.

Every command explains itself: `plog <command> -h`. Topics: `plog help sources`, `filters`, `time`, `output`, `rate-limits`.

## Read the summary first

- **`truncated: true`**: the run stopped early, and the newest events are the ones missing. `covered` says what was seen. Narrow the window or the filter and run it again. In `incident` it can also mean that some errors are a sample; a finding says which.
- **`warnings`**: `recent_window` is normal with `--since` (the last 3 minutes may be incomplete). `baseline_sampled` means that the time before was too busy to read whole: call a pattern new only with that caveat. `retention`, `field_filter_split` and `text_filter_json` can mean that events were missed: read their message.
- **`events: 0`** means "nothing happened" only when nothing was truncated, no warning applies, and the source and filter are right. Check with a wider filter once.
- **`next`** lists commands worth running next.
- Exit codes: 0 done (also when truncated), 1 `watch --until` ran out of time, or something unexpected, 2 fix the command as the error shows, 3 the tenant refused the key, 4 the tenant kept failing.

## Ask the file, not the tenant again

`stats`, `patterns`, `trace`, `changes` and `incident` read a saved run with `--in`, without a request:

```sh
plog search dev -c am-core,idm-core --level warn --since 1h -o ./plog-out/hour
plog patterns --in ./plog-out/hour --exclude-logger 'scripts.*'
plog stats --in ./plog-out/hour --group source,level --by 5m
```

## Watch a test

Mark the steps, let `watch` run in the background, and ask about a step afterwards:

```sh
plog watch dev --duration 30m -o ./plog-out/test1    # in the background
plog mark before-login
plog mark after-login
plog incident dev --from mark:before-login --to mark:after-login
```

Events arrive late (usually within a minute, sometimes only after 3): wait 3 minutes after the test before you ask about its end.

## Rules

1. **Never print raw events** into the conversation: no `cat` or `head` on `events.jsonl`. Events hold tokens, names and email addresses, and there can be thousands a minute. When no plog command answers the question, a script may read the file, but it prints counts, times or single fields, never whole events.
2. **Never print a token or secret.** `plog token get` prints a live access token: use it only inside a command, `$(plog token get dev)`.
3. **plog's output is plain,** as the tenant logged it. Add `--mask` when the user asks for it, or when the output will be passed on (a ticket, a chat, a report): it hides tokens, passwords, cookies and emails. Read what it left before you share it.
4. **Keep log events out of git.** `./plog-out/` ignores itself. If you pick another folder with `-o` inside a repository, make sure git ignores it before you commit anything.
5. **Filter on the tenant** with `--level`, `-q` and `--txid`, and keep the window as short as the question allows. `idm-core` and a debug-level `am-core` can log thousands of lines a second.
6. **Expect minutes, not seconds, for long windows.** A request brings 1,000 events at most, and `changes` or `incident` over several days take 1 to 5 minutes: give the command a timeout of 10 minutes, or run it in the background. Add `--max-events 20000` when you don't know how busy a source is.
7. **Share the rate limit.** Everyone who reads an environment shares 60 requests a minute. One `watch` or `tail` per environment; others follow its file with `plog watch --in <file>`. Don't run several plog commands at once against the same environment.
8. **Give times a zone.** `--since 2h`, or `--from` and `--to` with `Z` or an offset. When a user names a local time, convert it and say which time you used.
9. **Report what you saw.** Name the window, the sources and whether the result was complete. An order of events is not a cause: say what is a fact and what you conclude from it.

## Read when needed

- [references/recipes.md](references/recipes.md): step by step for an outage, one failed login, a test, a restart, and logs into Elasticsearch or Loki
- [references/commands.md](references/commands.md): every command and option
- [references/filters.md](references/filters.md): the log sources, and how to write `-q`
- [references/paic-facts.md](references/paic-facts.md): windows, late events, retention, rate limits, the summary field by field
