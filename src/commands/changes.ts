import { logSecretEnv, saJwkEnv } from "../help/shared";
import type { CommandSpec } from "../help/spec";
import {
  analysisExitCodes,
  commonFields,
  inOption,
  optionalConn,
  outOption,
  runOptions,
  windowOptions,
} from "./analysis-options";
import { runChanges } from "./changes-actions";

export const changes: CommandSpec = {
  kind: "command",
  path: ["changes"],
  section: "analysis",
  summary: "show who changed which config, ESVs and restarts in a window, with diffs",
  description:
    'Answers "what changed before this broke": journeys, scripts, connectors, mappings, endpoints and other config, ESV writes, promotions and restarts, in one list, oldest first. IDM changes come with a diff; AM\'s log names the changed fields only.',
  usage:
    "plog changes (<conn> | --in <path>) (--since <dur> | --from <ts> --to <ts>) [--type <list>] [--object <text>] [--by <text>] [--resolve]",
  needs: "log API key (nothing with --in); a service account for --resolve",
  args: [optionalConn],
  options: [
    inOption,
    ...windowOptions,
    {
      flags: "--type <list>",
      description:
        "Only these kinds, comma-separated: journey, script, node, saml, agent, connector, mapping, endpoint, emailTemplate, access, repo, esv-variable, esv-secret, restart, promotion, direct-config, log-key; other config goes by its own name.",
      type: "list",
      default: "every kind",
    },
    {
      flags: "--object <text>",
      description: "Only objects whose name contains this, in any case.",
      type: "string",
      default: null,
    },
    {
      flags: "--by <text>",
      description: "Only changes by this person: their id, or part of it.",
      type: "string",
      default: null,
    },
    {
      flags: "--resolve",
      description:
        "Look up the names of scripts and of people in the tenant's realms with the profile's service account (GET requests only). Tenant admins keep their ids: the tenant doesn't let a service account read them.",
      type: "boolean",
    },
    {
      flags: "--no-restarts",
      description:
        "Don't ask idm-core when IDM came up: one request less for each day of the window.",
      type: "boolean",
    },
    {
      flags: "--top <n>",
      description: "Changes to show, the latest ones; changes.json has all of them.",
      type: "integer",
      default: 20,
    },
    outOption("changes", "events.jsonl, idm-ready.jsonl and changes.json"),
    ...runOptions,
  ],
  env: [logSecretEnv, saJwkEnv],
  examples: [
    {
      comment: "What changed in the last day, and who did it?",
      cmd: "plog changes prod --since 24h",
    },
    {
      comment: "Everything before an outage",
      cmd: "plog changes dev --from 2026-12-15T00:00:00Z --to 2026-12-16T11:15:00Z",
    },
    {
      comment: "One connector's history (pctl: log changes --type connector --name MyConnector)",
      cmd: "plog changes dev --since 30d --type connector --object MyConnector",
    },
    {
      comment: "Script changes by name instead of id",
      cmd: "plog changes dev --since 7d --type script --resolve",
      level: 3,
    },
    {
      comment: "Restarts and the ESV writes they applied",
      cmd: "plog changes staging --since 7d --type restart,esv-variable,esv-secret",
      level: 3,
    },
  ],
  output: {
    stdout: "one JSON summary: counts by kind and person, the latest changes, restarts",
    files:
      "<out>/events.jsonl and idm-ready.jsonl, the events exactly as sent (not with --in); <out>/changes.json, every change with its whole diff",
    fields: [
      ...commonFields,
      {
        name: "changes, others",
        description: "changes that match, and those the options left out",
      },
      { name: "by_type, by_person", description: "how many of each, most first" },
      { name: "flags", description: "how many changes have each flag (see NOTES)" },
      { name: "unresolved", description: "with --resolve, {ids, why}: ids left without a name" },
      {
        name: "items",
        description:
          "{at, by, type, object, op, realm, fields, nodes, nodes_changed, diff, flags}; no_change ones and restarts aren't repeated here",
      },
      {
        name: "restarts",
        description:
          "{asked, by, idm_ready, am_started}: minutes after the request; asked is null for a start nobody requested",
      },
      { name: "next", description: "commands worth running next, with the window filled in" },
      { name: "files", description: "{events, changes}" },
    ],
  },
  exitCodes: analysisExitCodes,
  notes: [
    "This is about configuration. What happened to a user or another record is in idm-activity (plog help sources has the command).",
    "no_change: saved without a difference. full_replace: at least half of the top-level keys, and 3 or more, are gone. duplicate_entry: a list now holds the same entry twice. failed: the environment API refused it.",
    "A journey save writes every node; it is one change, with nodes_changed naming the nodes that differ.",
    "AM saves journeys as its internal user, dsameuser. plog finds the admin by the session the save was made in (recorded_as in changes.json); only when the session's start can't be found does by stay dsameuser.",
    "On staging and production, config arrives by promotion or a direct configuration session, so am-config and idm-config are mostly empty there: look at the promotion, direct-config and esv kinds.",
    "Diffs show the values as they were logged; --mask hides those of secret-looking fields. An encrypted value always prints as <encrypted>: IDM writes it anew on every save, so it can differ without a change.",
    "A restart is POST /environment/startup. IDM is usually up 3–5 minutes later, AM after 4–13, once for each instance.",
  ],
  seeAlso: ["plog stats", "plog patterns", "plog trace", "plog search"],
  pctlNames: {
    "--name": {
      plog: "--object",
      why: "plog matches part of the name, and lists every object without it",
    },
    "--days": {
      plog: "--since",
      why: "plog takes one window, --since or --from with --to",
      unit: "d",
    },
    "--format": { why: "the changes always go to changes.json, and stdout gets one JSON summary" },
  },
  run: runChanges,
};
