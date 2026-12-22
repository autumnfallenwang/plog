import { ExitCode } from "../core/exit";
import type { CommandSpec, GroupSpec } from "../help/spec";

const install: CommandSpec = {
  kind: "command",
  path: ["skill", "install"],
  summary: "install the bundled agent skill for Claude Code or Codex",
  description:
    "Copies the skill that ships with this plog version into the agent's skills folder. The skill carries plog's version, so the two never drift apart.",
  usage: "plog skill install [--for claude|codex|both] [--scope user|project] [--link] [--force]",
  needs: "nothing",
  args: [],
  options: [
    {
      flags: "--for <agent>",
      description: "Which agent to install for.",
      type: "choice",
      choices: ["claude", "codex", "both"],
      default: "claude",
    },
    {
      flags: "--scope <scope>",
      description:
        "user: your home folder, for every project. project: this repo, for everyone who works in it.",
      type: "choice",
      choices: ["user", "project"],
      default: "user",
    },
    {
      flags: "--link",
      description:
        "Symlink to the installed package's copy instead of copying, so upgrading plog upgrades the skill (npm installs only).",
      type: "boolean",
    },
    {
      flags: "--force",
      description: "Replace an installed skill of a different version.",
      type: "boolean",
    },
  ],
  examples: [
    { comment: "For Claude Code, in your home folder", cmd: "plog skill install" },
    {
      comment: "For Claude Code and Codex, in this repo",
      cmd: "plog skill install --for both --scope project",
    },
    {
      comment: "After upgrading plog: replace the older installed version",
      cmd: "plog skill install --force",
    },
    {
      comment: "Codex, linked so npm upgrades carry the skill along",
      cmd: "plog skill install --for codex --link",
      level: 3,
    },
  ],
  output: {
    stdout: "one JSON summary: where the skill was installed, its version, what it replaced",
  },
  exitCodes: [
    [ExitCode.Done, "installed"],
    [ExitCode.Failure, "other failure, for example a folder can't be written"],
    [ExitCode.Usage, "usage: bad options, or a different version is installed (add --force)"],
  ],
  notes: [
    "Any plog command run with -v warns when an installed skill's version differs from plog's.",
  ],
  seeAlso: ["plog skill show", "plog help agents"],
  milestone: "M10",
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
    [ExitCode.Failure, "other failure"],
    [ExitCode.Usage, "usage: bad options"],
  ],
  seeAlso: ["plog skill install", "plog help agents"],
  milestone: "M10",
};

export const skillGroup: GroupSpec = {
  kind: "group",
  path: ["skill"],
  summary: "the agent skill that ships with plog, for Claude Code and Codex",
  section: "setup",
  children: [install, show],
  seeAlso: ["plog help agents"],
};
