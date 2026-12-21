import { DEFAULT_HOME } from "../core/home";
import type { EnvSpec, OptionSpec } from "./spec";

export interface SharedGroup {
  name: string;
  options: readonly OptionSpec[];
}

/** The options every command accepts (ADR 0019). plog takes them out of argv before a command parses. */
export const sharedGroups: readonly SharedGroup[] = [
  {
    name: "Config",
    options: [
      {
        flags: "--home <dir>",
        description: "plog's folder: profiles, noise list, source cache.",
        type: "path",
        default: DEFAULT_HOME,
      },
    ],
  },
  {
    name: "Runtime",
    options: [
      {
        flags: "-v, --verbose",
        description: "More detail on stderr: each request (secrets masked), timings, local times.",
        type: "boolean",
      },
    ],
  },
  {
    name: "Help",
    options: [
      {
        flags: "-h, --help",
        description: "This command: usage, options, examples, output, exit codes, notes.",
        type: "boolean",
      },
      {
        flags: "--help-more",
        description: "Also the shared options. Short form: -hh.",
        type: "boolean",
      },
      {
        flags: "--help-all",
        description:
          "Also environment variables, the output field reference and every example. Short form: -hhh.",
        type: "boolean",
      },
      {
        flags: "--json",
        description: "With a help flag: the whole spec as JSON, for agents and tools.",
        type: "boolean",
      },
      {
        flags: "--version",
        description: "Print plog's version.",
        type: "boolean",
      },
    ],
  },
];

export const sharedOptions: readonly OptionSpec[] = sharedGroups.flatMap((g) => g.options);

/** Environment variables that apply to every command. */
export const sharedEnv: readonly EnvSpec[] = [
  {
    name: "PLOG_HOME",
    description: `plog's folder (default ${DEFAULT_HOME}).`,
    precedence: "Overridden by --home.",
  },
];

/** Per-profile secret variables (ADR 0019); commands list the ones they read. */
export const logSecretEnv: EnvSpec = {
  name: "PLOG_<NAME>_LOG_API_SECRET",
  description:
    "Log API secret for profile <NAME> (upper case, - becomes _: profile my-dev → PLOG_MY_DEV_LOG_API_SECRET).",
  precedence: "Used instead of the secret in the profile file.",
};

export const saJwkEnv: EnvSpec = {
  name: "PLOG_<NAME>_SA_JWK",
  description: "Service-account private key (JWK JSON) for profile <NAME>.",
  precedence: "Used instead of the key in the profile file.",
};
