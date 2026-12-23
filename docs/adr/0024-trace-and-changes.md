# 0024: `trace` follows the root of a transaction id; `changes` reads every source of change and groups by save

- **Status:** accepted; output is plain, and masked only with `--mask`, since [ADR 0032](0032-plain-output-mask-is-an-option.md); failed requests and syncs are problems since [ADR 0034](0034-what-failed-without-an-error-line.md)
- **Date:** 2026-12-22

## Context

Two questions end most investigations: what happened to this one request, and what changed before it broke. The M8 live check (sandbox, dev and staging tenants, counts and shapes only) found:

- IDM keeps AM's transaction id and adds to it (`<id>/0/1` …), and a browser's next requests in the same journey count on from it (`<uuid>-12`, `<uuid>-13`). Asking for a login's full id gave 145 events; asking for its root gave 689 from 5 sources, with the IDM call among them.
- idm-core's lines have no transaction field: only `/payload co "<root>"` finds them (2 lines in the same login), and no field filter does.
- am-config says which fields changed, never the values. A journey save is one transaction with an event for each node: 4,520 events were 514 saves on the sandbox. 3,615 of them list no changed field: the save touched the node and changed nothing.
- idm-config carries the object before and after, so a real diff is possible. 98 of 433 events on the dev tenant had the same content before and after.
- AM records journey saves as `dsameuser`, its internal user: all 153 journeys saved on the sandbox. Each of these events has a tracking id, the admin's session, and other events of that session name one person (5 of 5 sessions looked up).
- ESV writes and restarts are in environment-access, whose readers' GETs are the rest of it. After `POST /environment/startup`, IDM logs `OpenIDM ready` 3–5 minutes later and AM writes `AM-BOOT-JSON-UPDATED` to am-config after 4–13 minutes, once for each instance.
- On staging, idm-config was empty for 29 days and am-config held only boot events: config arrives there by promotion and direct configuration sessions, which environment-access has.

## Decision

- **`plog trace <conn> <txid>`** searches for the root of the id in every AM and IDM source (`--exact` for that id only), and idm-core by text, in a second request made side by side with the first, because joining them made the tenant about four times slower. stdout gets one ordered timeline of at most 40 lines: journey steps and results, requests with their status, warnings and errors; quieter debug lines are folded into counts. `timeline.txt` has every line.
- **`plog changes <conn>`** reads am-config, idm-config and environment-access for a window, without naming an object first. Events of one transaction and one journey become one change. Each says when, who, what kind, which object, the operation, the fields, for IDM a diff, and flags: `no_change`, `full_replace` (at least half of the top-level keys, and 3 or more, are gone), `duplicate_entry` (a list now holds the same entry twice), `failed`.
- **Who is the person, not `dsameuser`:** found by the session id in the events already read, or in am-activity's `AM-SESSION-CREATED`, asked for only when needed.
- **Restarts are part of the answer:** each request to restart with the IDM and AM starts that followed, and starts nobody asked for. They come from idm-core in a request of their own, one for each day of the window, matched with `eq`: `co` and `sw` took the tenant ten times as long.
- **Values in diffs are masked** like everything printed: secret-looking keys and encrypted values never show, long texts (scripts) show how many lines changed.
- **`--resolve`** turns script ids, and the ids of people in the tenant's realms, into names with the profile's service account, by GET only. Tenant admins keep their ids: the tenant answers 403 when a service account asks for them (live). Whatever stays an id is counted, with the reason.
- A window is required, as everywhere ([ADR 0007](0007-no-hidden-time-window.md)); with `--in` both work on a saved file.

## Alternatives considered

- **`trace` without a window, looking back until it finds the id:** up to 30 requests of a shared 60 for an id that may be mistyped.
- **pctl's way, one named object at a time:** the question is usually "what changed", before anyone knows what.
- **Script names from am-core's logger names** (they hold both id and name): free, but only for scripts that ran and logged in the window.

## Consequences

- An unusual id format is used as it is, up to its first `/`.
- An am-config change shows field names only; the values have to be read in the tenant.
