# PAIC response fixtures

Bodies the fake tenant (`test/fixtures/tenant.ts`) answers with. They follow the shapes in Ping's documentation and in RFC 6749, not recordings: M3 had no live check. The M4 live check records real responses with `scripts/record-fixtures.ts`, sanitized, and replaces these where they differ.

| File                        | Answer to                                      | Shape from                                                                                        |
| --------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `sources.json`              | `GET /monitoring/logs/sources`                 | Ping's log API docs (`result` and paging fields); source names from docs/research/paic-log-api.md |
| `log-key-refused.json`      | the same, with a wrong key or secret (401)     | assumed: the body is not documented; plog reads only the status                                   |
| `token-granted.json`        | `POST /am/oauth2/access_token`                 | Ping's service-account docs; the fake tenant puts a generated JWT in `access_token`               |
| `token-invalid-scope.json`  | the same, with a scope the account lacks (400) | RFC 6749 §5.2                                                                                     |
| `token-invalid-client.json` | the same, with a wrong account id or key (400) | RFC 6749 §5.2                                                                                     |
