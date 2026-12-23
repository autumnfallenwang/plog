# PAIC log facts

<!-- Written by scripts/gen-skill.ts from plog's own help. Don't edit. -->

## time: --since, --from/--to with a zone, UTC, 24-hour splitting, 30-day retention, lag

```text
search covers one window, never a default one: --since 30m (ending now; s, m, h or d, at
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
  - Events reach the API late: usually within a minute, sometimes only after 3. So a window
    ending now may be incomplete: every --since search carries a recent_window warning. That is
    expected.
  - Results come oldest first: if a search stops early, the newest events are the ones missing.

EXAMPLES
  plog search prod -c am-core --since 30m
  plog search prod -c am-core --from 2026-12-16T11:00:00Z --to 2026-12-16T12:00:00Z
  plog tail dev -c am-core --duration 23m
```

## rate-limits: the 60 requests a minute every reader shares; pacing; one tail

```text
The log API allows 60 requests a minute per environment, and every reader of that environment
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
    second. Filter on the tenant (--level, -q, --txid) and narrow the window first.
```

## output: the JSON summary field by field, the files, plain output and --mask

```text
Events go to files, one per line, each exactly as the tenant sent it (the same bytes; nothing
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
-before.jsonl are left out: they hold what was set aside or read only to compare with.
```

## exit-codes: what each exit code means and what to do

```text
Every plog command uses the same exit codes. Exit 0 also covers "nothing found" and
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
treat a partial result as a failure.
```
