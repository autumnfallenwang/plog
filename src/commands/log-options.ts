import type { ArgSpec, OptionSpec } from "../help/spec";

/** Arguments and options `search` and `tail` share, so their help says the same thing. */

export const connArg: ArgSpec = {
  name: "conn",
  description: "Connection profile with a log API key (see: plog conn list).",
  required: true,
};

export const sourceOption: OptionSpec = {
  flags: "-c, --source <list>",
  description:
    "Log sources, comma-separated (see: plog help sources). Checked against the tenant's own list.",
  type: "list",
  required: true,
  default: null,
};

export const queryOption: OptionSpec = {
  flags: "-q, --query <filter>",
  description:
    "A _queryFilter, sent to the tenant unchanged. Paths start with / (see: plog help filters).",
  type: "string",
  default: null,
  tenantSide: true,
};

export const levelOption: OptionSpec = {
  flags: "--level <name>",
  description: "Keep this level and the more severe ones: warn keeps warnings and errors.",
  type: "choice",
  choices: ["error", "warn", "info", "debug", "all"],
  default: "all",
  tenantSide: true,
};
