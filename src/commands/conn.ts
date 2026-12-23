import { ExitCode } from "../core/exit";
import { logSecretEnv, saJwkEnv } from "../help/shared";
import type { ArgSpec, CommandSpec, GroupSpec } from "../help/spec";
import { runAdd, runDelete, runList, runShow, runValidate } from "./conn-actions";

const nameArg: ArgSpec = {
  name: "name",
  description: "Profile name: letters, digits, - and _ (for example dev, prod).",
  required: true,
};

const PLATFORM = "https://openam-<tenant>.id.forgerock.io";

const add: CommandSpec = {
  kind: "command",
  path: ["conn", "add"],
  summary: "save a connection profile and check its credentials",
  description:
    "A profile holds the tenant URL and a log API key, a service account, or both. Every command that reads logs needs the log key; token needs the service account. Each credential is checked against the tenant before the profile is saved, unless --no-validate.",
  usage:
    "plog conn add <name> --platform <url> [--log-api-key <id> --log-api-secret <secret>] [--sa-id <id> (--sa-jwk-file <path> | --sa-jwk <json>)] [--description <text>] [--from-file <yaml>] [--no-validate]",
  needs: "nothing (it stores the credentials you give and checks them)",
  args: [nameArg],
  options: [
    {
      flags: "--platform <url>",
      description: `Tenant base URL, for example ${PLATFORM}.`,
      type: "url",
      required: "unless --from-file gives it",
      default: null,
    },
    {
      flags: "--log-api-key <id>",
      description: "Log API key id, from the admin console (Tenant settings, Global settings).",
      type: "string",
      default: null,
    },
    {
      flags: "--log-api-secret <secret>",
      description: "Log API secret. Or leave it out and set PLOG_<NAME>_LOG_API_SECRET instead.",
      type: "string",
      default: null,
      secret: true,
    },
    {
      flags: "--sa-id <id>",
      description: "Service account id.",
      type: "string",
      default: null,
    },
    {
      flags: "--sa-jwk-file <path>",
      description: "File holding the service account's private key (JWK JSON).",
      type: "path",
      default: null,
    },
    {
      flags: "--sa-jwk <json>",
      description:
        "The private key as a JWK JSON string. Prefer --sa-jwk-file: a command line is kept in shell history.",
      type: "json",
      default: null,
      secret: true,
    },
    {
      flags: "--description <text>",
      description: "Free text, shown by plog conn list.",
      type: "string",
      default: null,
    },
    {
      flags: "--from-file <yaml>",
      description:
        "Read the profile from YAML with pctl's keys: platform, sa_id, sa_jwk or sa_jwk_file, log_api_key, log_api_secret, description. Options on the command line win over the file.",
      type: "path",
      default: null,
    },
    {
      flags: "--no-validate",
      description: "Save without checking the credentials against the tenant.",
      type: "boolean",
    },
  ],
  env: [logSecretEnv, saJwkEnv],
  examples: [
    {
      comment: "A profile with a log API key: enough for every command that reads logs",
      cmd: `plog conn add dev --platform ${PLATFORM} --log-api-key <key-id> --log-api-secret <secret>`,
    },
    {
      comment: "A profile with a service account too, for plog token",
      cmd: `plog conn add prod --platform ${PLATFORM} --log-api-key <key-id> --log-api-secret <secret> --sa-id <sa-id> --sa-jwk-file ./sa-key.json`,
    },
    {
      comment: "Reuse a pctl connection file (same YAML keys)",
      cmd: "plog conn add staging --from-file ./staging-conn.yaml",
    },
    {
      comment: "Keep the secret out of the profile file: give it by variable when plog runs",
      cmd: `PLOG_DEV_LOG_API_SECRET=<secret> plog conn add dev --platform ${PLATFORM} --log-api-key <key-id>`,
      level: 3,
    },
  ],
  output: {
    stdout:
      "one JSON summary: saved, the platform, and each credential's check: its status, and the log sources or the granted scopes (secrets are never printed)",
    files:
      "<home>/connections.json (owner-only); <home>/cache/sources-<name>.json, the source list search checks names against",
    fields: [
      { name: "saved", description: "true when the profile was written" },
      { name: "platform", description: "the tenant's base URL, as saved" },
      {
        name: "log_key",
        description:
          'the log key\'s check, or null without one: status "ok" with sources, "refused" (the tenant said no), "failed" (no usable answer), or "not checked" (--no-validate)',
      },
      {
        name: "service_account",
        description:
          'the service account\'s check, the same way: status "ok" with scope and expires_in',
      },
      { name: "file", description: "the profile file" },
    ],
  },
  exitCodes: [
    [ExitCode.Done, "saved (and checked, unless --no-validate)"],
    [ExitCode.Failure, "other failure, for example the profile file can't be written"],
    [ExitCode.Usage, "usage: bad options, a name that exists, no credential given"],
    [ExitCode.Auth, "the tenant refused a credential; nothing saved"],
    [ExitCode.Api, "the tenant couldn't be reached after retries; nothing saved"],
  ],
  notes: [
    "A name that already exists is refused: delete it first (plog conn delete <name> --force).",
    "pctl's --admin-username and --admin-password are not supported: plog never stores admin passwords.",
    "A secret on a command line ends up in shell history; prefer --sa-jwk-file, --from-file, or the PLOG_<NAME>_… variables.",
    "A secret given by option or file is saved in the profile. One given only by its PLOG_<NAME>_… variable is not: set the variable whenever plog uses the profile.",
  ],
  seeAlso: ["plog conn validate", "plog conn list", "plog help config"],
  pctlNames: {
    "-c": { plog: "--from-file", why: "-c means --source in plog's log commands" },
    "--config": { plog: "--from-file", why: "-c means --source in plog's log commands" },
    "--admin-username": { why: "plog never stores admin passwords" },
    "--admin-password": { why: "plog never stores admin passwords" },
  },
  run: runAdd,
};

const list: CommandSpec = {
  kind: "command",
  path: ["conn", "list"],
  summary: "list connection profiles",
  usage: "plog conn list",
  needs: "nothing",
  args: [],
  options: [],
  examples: [
    { comment: "Every profile, without secrets", cmd: "plog conn list" },
    {
      comment: "Profiles in another plog folder (also: PLOG_HOME)",
      cmd: "plog conn list --home ./ci-home",
    },
    {
      comment: "Also where each secret comes from (the file or a variable), on stderr",
      cmd: "plog conn list -v",
    },
  ],
  output: {
    stdout:
      "one JSON object: the home folder and, for each profile, name, platform, description, log_key and service_account (true when usable) and missing (variables to set); no secrets",
  },
  exitCodes: [
    [ExitCode.Done, "listed (also when there are none)"],
    [ExitCode.Failure, "other failure, for example an unreadable profile file"],
    [ExitCode.Usage, "usage: bad options"],
  ],
  seeAlso: ["plog conn show", "plog conn add", "plog help config"],
  run: runList,
};

const show: CommandSpec = {
  kind: "command",
  path: ["conn", "show"],
  summary: "show one profile, without its secrets",
  usage: "plog conn show <name>",
  needs: "nothing",
  args: [nameArg],
  options: [],
  env: [logSecretEnv, saJwkEnv],
  examples: [
    { comment: "One profile, without its secrets", cmd: "plog conn show dev" },
    {
      comment: "With the secret given by variable, secret_from names the variable",
      cmd: "PLOG_DEV_LOG_API_SECRET=<secret> plog conn show dev",
    },
    {
      comment: "A profile kept in another plog folder",
      cmd: "plog conn show prod --home ./ci-home",
    },
  ],
  output: {
    stdout:
      "one JSON object: platform, description, and per credential its id, where its secret comes from (the file or a variable) and any problem; secrets are never printed, not even in part",
  },
  exitCodes: [
    [ExitCode.Done, "shown"],
    [ExitCode.Failure, "other failure"],
    [ExitCode.Usage, "usage: unknown profile (see plog conn list)"],
  ],
  seeAlso: ["plog conn list", "plog conn validate"],
  run: runShow,
};

const validate: CommandSpec = {
  kind: "command",
  path: ["conn", "validate"],
  summary: "check a profile's credentials against the tenant",
  description:
    "Each credential in the profile is checked on its own: the log API key by reading the tenant's log source list, the service account by asking for a token.",
  usage: "plog conn validate <name>",
  needs: "a log API key, a service account, or both (each one present is checked)",
  args: [nameArg],
  options: [],
  env: [logSecretEnv, saJwkEnv],
  examples: [
    { comment: "Check every credential in a profile", cmd: "plog conn validate dev" },
    {
      comment: "Check a rotated secret before storing it",
      cmd: "PLOG_DEV_LOG_API_SECRET=<new-secret> plog conn validate dev",
    },
    { comment: "See each request made (secrets masked)", cmd: "plog conn validate prod -v" },
  ],
  output: {
    stdout:
      'one JSON summary: ok, and per credential its status ("ok", "refused", "failed" or "incomplete") with the log sources it can read or the scopes granted',
    files: "<home>/cache/sources-<name>.json, refreshed from the tenant's list",
  },
  exitCodes: [
    [ExitCode.Done, "every credential in the profile works"],
    [ExitCode.Failure, "other failure"],
    [ExitCode.Usage, "usage: unknown profile, or a secret or key that isn't saved or set"],
    [ExitCode.Auth, "the tenant refused a credential (the summary says which)"],
    [ExitCode.Api, "the tenant couldn't be reached after retries"],
  ],
  seeAlso: ["plog conn add", "plog token get", "plog help config"],
  run: runValidate,
};

const del: CommandSpec = {
  kind: "command",
  path: ["conn", "delete"],
  summary: "delete a connection profile",
  usage: "plog conn delete <name> [--force]",
  needs: "nothing",
  args: [nameArg],
  options: [
    {
      flags: "--force",
      description:
        "Delete without asking. Needed when stdin isn't a terminal (an agent, a script): plog never waits for an answer that can't come.",
      type: "boolean",
    },
  ],
  examples: [
    { comment: "Delete a profile (asks first on a terminal)", cmd: "plog conn delete dev" },
    { comment: "Delete from a script or an agent", cmd: "plog conn delete dev --force" },
    {
      comment: "Replace a profile: add never overwrites one",
      cmd: "plog conn delete dev --force && plog conn add dev --from-file ./dev-conn.yaml",
    },
  ],
  output: {
    stdout: "one JSON object: conn, deleted (true or false), file",
    files:
      "removes the profile from <home>/connections.json, and its source list from <home>/cache/",
  },
  exitCodes: [
    [ExitCode.Done, "deleted"],
    [ExitCode.Failure, "not deleted: you answered no, or the profile file can't be written"],
    [ExitCode.Usage, "usage: unknown profile, or no --force without a terminal"],
  ],
  seeAlso: ["plog conn list", "plog conn add"],
  run: runDelete,
};

export const connGroup: GroupSpec = {
  kind: "group",
  path: ["conn"],
  summary: "connection profiles: tenant URL, log API key, optional service account",
  section: "setup",
  children: [add, list, show, validate, del],
  seeAlso: ["plog help config"],
};
