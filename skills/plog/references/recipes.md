# Recipes

Replace `dev` with a profile from `plog conn list`, and the times with yours.

## An outage: "nobody could log in between 11 and 12"

1. One report. It reads 2 hours before the window too, where the change that broke things usually is:

   ```sh
   plog incident prod --from 2026-12-16T11:00:00Z --to 2026-12-16T12:00:00Z
   ```

2. Read `findings` and the timeline: when logins stopped and worked again, what was changed or restarted before, which errors are new. The whole report is `report.md` in the run's folder.
3. No change in those 2 hours? Look further back:

   ```sh
   plog changes prod --from 2026-12-14T00:00:00Z --to 2026-12-16T11:00:00Z
   ```

4. Follow one failure with a transaction id from the report:

   ```sh
   plog trace prod 11111111-2222-4333-8444-555555555555 --from 2026-12-16T11:00:00Z --to 2026-12-16T12:00:00Z
   ```

## One failed login or request

With the `x-forgerock-transactionid` header of the response:

```sh
plog trace dev 11111111-2222-4333-8444-555555555555-request-3/0 --since 2h
```

plog searches for the root of the id, so the journey's other requests and what AM asked of IDM are found too. `--exact` keeps to the one id.

After a 500 from IDM, `next` has the idm-core search for that moment: a failed script's exception carries no id. What it finds can belong to another request of the same second.

Without an id, find the failures, then trace one:

```sh
plog stats dev --preset logins --since 2h --group result,entries/info/treeName
plog search dev -c am-authentication --since 2h -q '/payload/result eq "FAILED"'
plog patterns dev -c am-core --level warn --since 2h --baseline 2h
```

## What changed

```sh
plog changes dev --since 24h
plog changes dev --since 30d --type connector --object MyConnector
plog changes dev --since 7d --type esv-variable,esv-secret,restart
```

IDM changes come with a diff; for AM only the changed fields are known. Admins are shown by id: a service account can't look up their names. `no_change` marks a save that changed nothing.

## What happened to this record

The history of users, roles and other records is in idm-activity (`changes` is about configuration). Who did what, and when:

```sh
plog stats dev -c idm-activity --since 24h -q '/payload/objectId co "<id>"' --group operation,userId,transactionId
```

Then follow one change with its transaction id. The timeline shows the request it came from and the syncs that followed:

```sh
plog trace dev <txid> --since 24h
```

Which mappings fail to sync:

```sh
plog patterns dev -c idm-sync --since 24h -q '!(/payload/status eq "SUCCESS")'
```

## Is this error new?

```sh
plog patterns dev -c am-core,idm-core --level error --since 1h --baseline 1h
```

Patterns the hour before didn't have are marked new. Take a `txid` from one and trace it. "New today" works too, with a longer baseline (`--baseline 18h`): plog reads at most 20,000 events for it, spread over that time, and warns (`baseline_sampled`) when that was only a part.

## During a test

```sh
plog watch dev --duration 1h --until "no SUCCESSFUL for 10m or FAILED>20/1m" -o ./plog-out/test1
```

Run it in the background and do the test. Each line says what is new: an error pattern, a change, a restart, a login that failed. Put a mark before each step (`plog mark step-1`), then ask per step, 3 minutes after the end:

```sh
plog patterns dev -c am-core,idm-core --level error --from mark:step-1 --to mark:step-2
```

`tail` and `watch` can miss events the tenant stores late. For a complete record, search the same window 3 minutes after the test, or add `--backfill`.

## Wait for a restart

```sh
plog watch dev --until "restart ready" --duration 30m
```

Exit 0 when the restart is over, exit 1 when 30 minutes passed without it.

## A large window

Narrow first, then read more. Look at the counts before you download everything:

```sh
plog stats prod -c am-access --since 24h --by 1h --group response/status --max-events 50000
```

With `--max-events` the result may be `truncated`: the counts then hold for `covered` only.

## Logs into Elasticsearch, Loki or another engine

plog writes the files, a standard shipper sends them, and you run the engine:

```sh
plog feed prod -c am-everything,environment-access -o /var/lib/plog/prod
plog ship alloy --path '/var/lib/plog/prod/feed-*.jsonl' --env prod --loki http://loki:3100
```

`plog help shipping` says what to look out for.
