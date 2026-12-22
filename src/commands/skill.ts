import { ExitCode } from "../core/exit";
import type { CommandSpec, GroupSpec, OptionSpec } from "../help/spec";
import { runInstall, runList, runShow, runUninstall } from "./skill-actions";

const forOption = (verb: string): OptionSpec => ({
  flags: "--for <agent>",
  description: `Which agent to ${verb} for.`,
  type: "choice",
  choices: ["both", "claude", "codex"],
  default: "both",
});
const WHERE = [
  "In the current folder: .claude/skills/plog (Claude Code) and .agents/skills/plog (Codex). With --global: the same two in your home folder.",
];

const install: CommandSpec = {
  kind: "command",
  path: ["skill", "install"],
  summary: "install or update the agent skill for Claude Code and Codex, in this folder",
  description:
    "Copies the skill that ships with this plog to where the agents look: for both, in the current folder, unless the options say otherwise. A plog skill that is already there is updated.",
  usage: "plog skill install [--for both|claude|codex] [-g] [--link] [--force]",
  needs: "nothing",
  args: [],
  options: [
    forOption("install"),
    {
      flags: "-g, --global",
      description: "Install in your home folder, for every project, instead of the current folder.",
      type: "boolean",
    },
    {
      flags: "--link",
      description:
        "With --global: link to the installed package's copy instead of copying it, so upgrading plog upgrades the skill (npm installs only).",
      type: "boolean",
    },
    {
      flags: "--force",
      description:
        "Replace a plog skill that was edited, that is from a newer plog, or that is a link to somewhere else.",
      type: "boolean",
    },
  ],
  examples: [
    { comment: "For Claude Code and Codex, in this folder", cmd: "plog skill install" },
    { comment: "After upgrading plog: the same command updates it", cmd: "plog skill install" },
    { comment: "In your home folder, for every project", cmd: "plog skill install --global" },
    { comment: "Only for Codex", cmd: "plog skill install --for codex" },
    {
      comment: "Everywhere, following npm upgrades of plog",
      cmd: "plog skill install --global --link",
      level: 3,
    },
  ],
  output: {
    stdout: "one JSON object: for each agent, the folder and what was done",
    files: "SKILL.md and references/ in each folder",
    fields: [
      { name: "version", description: "the version of plog, and of the skill it installs" },
      { name: "scope", description: "project (the current folder) or global (the home folder)" },
      {
        name: "skills",
        description:
          "per agent: {agent, action, dir}; action is installed, updated (from: the version before), unchanged, or linked (the place is a link)",
      },
      {
        name: "warnings",
        description:
          "global_copy_wins: Claude Code will use another version, the one in your home folder",
      },
      { name: "next", description: "the command that settles the warning" },
    ],
  },
  exitCodes: [
    [ExitCode.Done, "installed, updated, or already up to date"],
    [ExitCode.Failure, "other failure, for example a folder can't be written"],
    [
      ExitCode.Usage,
      "usage: bad options; or what is there was edited, is from a newer plog (--force), or isn't plog's skill. Nothing was changed",
    ],
  ],
  notes: [
    ...WHERE,
    "Both agents read these folders from where they are started up to the root of the git repository, so install in the root to have the skill everywhere in it. Commit the two folders to share it.",
    "An agent that is running may need a restart to see a new skill.",
    "Any plog command run with -v warns when an installed skill is from another version of plog.",
  ],
  seeAlso: ["plog skill uninstall", "plog skill show", "plog help agents"],
  run: runInstall,
};

const uninstall: CommandSpec = {
  kind: "command",
  path: ["skill", "uninstall"],
  summary: "remove the agent skill from this folder, or from the home folder",
  description:
    "Removes what plog skill install put there: for Claude Code and Codex, in the current folder, unless the options say otherwise. Only plog's own skill is ever removed.",
  usage: "plog skill uninstall [--for both|claude|codex] [-g] [--force]",
  needs: "nothing",
  args: [],
  options: [
    forOption("uninstall"),
    {
      flags: "-g, --global",
      description: "Remove it from your home folder instead of the current folder.",
      type: "boolean",
    },
    {
      flags: "--force",
      description: "Also remove a skill that was edited after it was installed.",
      type: "boolean",
    },
  ],
  examples: [
    { comment: "From this folder, for Claude Code and Codex", cmd: "plog skill uninstall" },
    { comment: "From your home folder", cmd: "plog skill uninstall --global" },
    { comment: "Only Claude Code's", cmd: "plog skill uninstall --for claude" },
  ],
  output: {
    stdout: "one JSON object: for each agent, the folder and what was done",
    fields: [
      { name: "scope", description: "project (the current folder) or global (the home folder)" },
      {
        name: "skills",
        description:
          "per agent: {agent, action, dir, from}; action is removed (from: its version) or absent",
      },
      {
        name: "elsewhere, next",
        description: "when nothing was here: where there is one, and the command that removes it",
      },
    ],
  },
  exitCodes: [
    [ExitCode.Done, "removed, or there was nothing to remove"],
    [ExitCode.Failure, "other failure, for example a folder can't be changed"],
    [
      ExitCode.Usage,
      "usage: bad options; or what is there was edited (--force), or isn't plog's skill. Nothing was changed",
    ],
  ],
  notes: [
    ...WHERE,
    "In a project, .claude and .agents are removed too when nothing else is in them.",
  ],
  seeAlso: ["plog skill install", "plog help agents"],
  run: runUninstall,
};

const list: CommandSpec = {
  kind: "command",
  path: ["skill", "list"],
  summary: "show where the agent skill is installed, and which version",
  description:
    "Looks in the four places the agents read: for Claude Code and Codex, in the current folder and in your home folder.",
  usage: "plog skill list",
  needs: "nothing",
  args: [],
  options: [],
  examples: [
    { comment: "Is the skill installed here, and up to date?", cmd: "plog skill list" },
    { comment: "Only what needs an update", cmd: "plog skill list | jq .next" },
    { comment: "Keep the list", cmd: "plog skill list > skills.json" },
  ],
  output: {
    stdout: "one JSON object: this plog's version and a line for each of the four places",
    fields: [
      { name: "version", description: "this plog's version, and its skill's" },
      {
        name: "skills",
        description:
          "per place: {agent, scope, dir, version, status}; to: where it leads, when it is a link",
      },
      {
        name: "status",
        description:
          "current, older (install updates it), newer (than this plog), edited, not_plog (something else is there), absent, unreadable",
      },
      { name: "next", description: "the commands that update what is older, or install it" },
    ],
  },
  exitCodes: [
    [ExitCode.Done, "listed (also when it is installed nowhere)"],
    [ExitCode.Failure, "other failure, for example this plog came without its skill"],
    [ExitCode.Usage, "usage: bad options"],
  ],
  notes: ["When both have one, Claude Code uses the home folder's copy, not the project's."],
  seeAlso: ["plog skill install", "plog skill uninstall", "plog help agents"],
  run: runList,
};

const show: CommandSpec = {
  kind: "command",
  path: ["skill", "show"],
  summary: "print the bundled skill, or where it is",
  usage: "plog skill show [--path]",
  needs: "nothing",
  args: [],
  options: [
    {
      flags: "--path",
      description: "Print the folder of the bundled copy instead of SKILL.md.",
      type: "boolean",
    },
  ],
  examples: [
    { comment: "Read the skill without installing it", cmd: "plog skill show" },
    { comment: "Where the bundled copy is", cmd: "plog skill show --path" },
    { comment: "Save it to read later", cmd: "plog skill show > plog-skill.md" },
  ],
  output: { stdout: "SKILL.md as text, or one path with --path" },
  exitCodes: [
    [ExitCode.Done, "printed"],
    [ExitCode.Failure, "other failure, for example this plog came without its skill"],
    [ExitCode.Usage, "usage: bad options"],
  ],
  seeAlso: ["plog skill install", "plog help agents"],
  run: runShow,
};

export const skillGroup: GroupSpec = {
  kind: "group",
  path: ["skill"],
  summary: "the agent skill that ships with plog, for Claude Code and Codex",
  section: "setup",
  children: [install, uninstall, list, show],
  seeAlso: ["plog help agents"],
};
