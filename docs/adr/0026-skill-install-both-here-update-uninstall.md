# 0026: `skill install` serves both agents in the current folder, updates in place, and has an uninstall

- **Status:** accepted
- **Date:** 2026-12-22

## Context

[ADR 0013](0013-official-agent-skill.md) put the skill in this repo and planned `skill install` with Claude Code and the home folder as defaults, refusing to replace another version without `--force`. Before building it (M10):

- Most of our work happens in project folders used with both Claude Code and Codex, so the usual command needed two options, and an upgrade needed a third.
- Codex's docs have settled the question ADR 0013 left open (plan Q2): it reads `.agents/skills` in the project and `~/.agents/skills` in the home folder. The `~/.codex/skills` in our design is no longer listed.
- Claude Code prefers a skill in the home folder over one of the same name in the project, so an old global copy hides a newer project copy. Codex shows both.
- Since version 0.176, Codex shows its model only the names of skills, not their descriptions.
- Our earlier skills were installed with the `skills` npm tool: into the project by default, `-g` for the home folder, one copy in `.agents/skills` and a link to it from `.claude/skills`.

## Decision

1. **Both agents by default.** `plog skill install` installs for Claude Code and Codex. `--for claude` or `--for codex` picks one.
2. **The current folder by default.** `-g, --global` uses the home folder instead.

   | | current folder (default) | `--global` |
   |---|---|---|
   | Claude Code | `.claude/skills/plog/` | `~/.claude/skills/plog/` |
   | Codex | `.agents/skills/plog/` | `~/.agents/skills/plog/` |

3. **A plog skill that is already there is updated.** No option is needed. Three things stop it, before anything is written: the skill there comes from a newer plog, someone edited it, or the folder isn't plog's skill. `--force` overrides the first two, never the third.
4. **`plog skill uninstall`** takes the same `--for` and `--global`, and removes what `install` put there. Nothing to remove is not an error. An edited skill needs `--force`; a folder that isn't plog's skill is never touched.
5. **Two real copies, no link between them**, so each can be installed and removed alone, git on Windows can check them out, and an update writes both. A link someone made themselves is respected: plog never writes or deletes through a link.
6. **An edit is noticed by a digest.** `SKILL.md`'s front matter carries plog's version and a digest of the skill's files, written by the build. No extra file is needed in the user's repo.
7. **`--link` needs `--global`.** It links to this machine's plog package, which means nothing to others who check out the project.
8. **`plog skill list`** shows the four places (two agents, here and in the home folder), with the version and state of what is there. It is how a user finds an old global copy.
9. **The name stays `plog`.** In a try with Codex 0.179 (one run each, in an otherwise empty folder) the names `plog`, `plog-paic-logs` and `paic-logs` were all picked up.

## Alternatives considered

- **ADR 0013's defaults** (Claude Code, home folder): one agent and one machine; a project's other users get nothing.
- **Refuse another version without `--force`:** a needless step for the usual case, an upgrade.
- **Always replace:** loses edits, and lets an older plog put a shared project's skill back.
- **One copy and a link:** saves 50 KB, but `uninstall --for codex` would break Claude Code's link, and Windows needs a special permission for links.
- **The root of the git repository instead of the current folder:** surprising when run in a subfolder. The help says where agents look.

## Consequences

- `install` run again after an upgrade is all it takes, in each project. Any command run with `-v` says when an installed skill is from another version.
- `install` in a project warns when the home folder holds another version, because Claude Code would use that one.
- The build must refresh the digest whenever the skill changes; a test fails if it didn't.
