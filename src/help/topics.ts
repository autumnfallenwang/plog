import type { TopicSpec } from "./spec";

const exitCodes = `Every plog command uses the same exit codes. Exit 0 also covers "nothing found" and
"partial result": read the JSON summary (truncated, covered, warnings), not just the code.

  0  done            The command finished. search: also when 0 events matched or the result was
                     truncated (check "truncated" and "covered"). tail: stopped by --duration or
                     Ctrl-C. token validate: also for an expired token (read "valid").
  1  other failure   Something unexpected: a bug, or output that couldn't be written (disk full,
                     no permission). The message says what; run again with -v for more.
  2  usage           The command can't run as typed: an unknown option, profile or source; a
                     missing or conflicting option; a time without a zone; a profile without the
                     credential the command needs. The error shows the corrected command.
  3  authentication  The tenant refused the credentials. Check them: plog conn validate <conn>
  4  API error       The tenant kept failing after retries (server errors, timeouts, rate limits).
                     search and tail keep the events they got in the file; try again later, or
                     with a smaller window.
  5  truncated       Only with search --strict: the result was cut short. The error gives the
                     span covered and how to narrow the search.

Why 0 for a truncated result: agent harnesses keep little of a failing command's output, so a
partial result with its summary is worth more than a failure. Use --strict when a script must
treat a partial result as a failure.`;

const config = `plog keeps its files in one folder, ~/.plog by default. PLOG_HOME moves it, and --home <dir>
overrides PLOG_HOME for one command. Nothing is shared with pctl or frodo.

  connections.json  the profiles. Owner-only (mode 600); plog warns if other users can read it.
  cache/            each profile's log source list, written by conn add and conn validate, so a
                    search can check source names without spending a request.
  noise.json        your additions to the noise list (with search, in M4).

PROFILES
A profile is one environment: its base URL and one or both credentials.

  log API key      search and tail read logs with it (the x-api-key and x-api-secret headers). It
                   can only read logs. Create one in the admin console: Tenant settings, Global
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
plog calls the tenant with Node's built-in fetch, which ignores HTTPS_PROXY and HTTP_PROXY (pctl's
HTTP library follows them). On a newer Node, also set NODE_USE_ENV_PROXY=1; Node 22.12 has no such
switch. A request that fails while a proxy variable is set says so. Every request carries the
User-Agent plog/<version>, so the tenant's own access logs can tell plog's requests apart.

EXAMPLES
  plog conn add dev --platform <url> --log-api-key <key-id> --log-api-secret <secret>
  plog conn add staging --from-file ./staging-conn.yaml
  PLOG_PROD_LOG_API_SECRET=<secret> plog conn validate prod
  plog conn list -v`;

/** `plog help <topic>`. A topic is written in the milestone that builds what it describes. */
export const topics: readonly TopicSpec[] = [
  {
    name: "sources",
    summary: "every log source: what it holds, JSON or text payloads, typical noise",
    milestone: "M4",
  },
  {
    name: "filters",
    summary:
      "_queryFilter on PAIC logs: operators, the leading /, case-insensitive co, text vs JSON payloads, split entries",
    milestone: "M4",
  },
  {
    name: "time",
    summary: "--since, --from/--to with a zone, UTC, 24-hour splitting, 30-day retention, lag",
    milestone: "M4",
  },
  {
    name: "output",
    summary: "the JSON summary field by field, the files, masking",
    milestone: "M4",
  },
  { name: "exit-codes", summary: "what each exit code means and what to do", body: exitCodes },
  {
    name: "rate-limits",
    summary: "60 requests a minute per environment, shared by every reader; pacing; one tail",
    milestone: "M4",
  },
  {
    name: "config",
    summary: "plog's folder, profiles, secret variables, log key vs service account",
    body: config,
  },
  {
    name: "agents",
    summary: "how coding agents should use plog, and plog skill install",
    milestone: "M6",
  },
];

export function findTopic(name: string): TopicSpec | undefined {
  return topics.find((t) => t.name === name);
}
