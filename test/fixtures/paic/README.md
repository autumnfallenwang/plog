# PAIC response fixtures

Bodies the fake tenant (`test/fixtures/tenant.ts`) answers with. The first four were checked against a live sandbox tenant on 2026-12-21 (M3's live check, 9 read-only requests) and copied from its answers; tokens are never recorded. `token-invalid-client.json` still follows RFC 6749: the live check didn't send a wrong key.

| File                        | Answer to                                      | Shape from                                                                                                                                    |
| --------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `sources.json`              | `GET /monitoring/logs/sources`                 | the live tenant: `result` plus the paging fields, 21 sources                                                                                  |
| `log-key-refused.json`      | the same, with a wrong key or secret (401)     | the live tenant; plog reads only the status                                                                                                   |
| `token-granted.json`        | `POST /am/oauth2/access_token`                 | the live tenant; its `access_token` was encrypted (a JWE, five parts, about 1,240 characters), so the fake tenant makes one of the same shape |
| `token-invalid-scope.json`  | the same, with a scope the account lacks (400) | the live tenant's `error` and `error_description` (asked for one unsupported scope; the text for several is a guess)                          |
| `token-invalid-client.json` | the same, with a wrong account id or key (400) | RFC 6749 §5.2                                                                                                                                 |

Also seen live: the tenant may answer with the granted scopes in another order (asked for `fr:am:* fr:idm:* fr:idc:esv:read`, it said `fr:idc:esv:read fr:am:* fr:idm:*`); the fake tenant does the same with `reorderScope`. Not yet used by the fake tenant: the source list answer carries `x-ratelimit-limit: 60`, `x-ratelimit-remaining` and `x-ratelimit-reset` (seconds since 1970, about a minute ahead). The M4 live check records the search answers with `scripts/record-fixtures.ts`.
