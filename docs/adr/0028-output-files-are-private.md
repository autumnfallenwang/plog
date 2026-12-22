# 0028: Output files are readable by their owner only, and plog-out ignores itself in git

- **Status:** accepted
- **Date:** 2026-12-22

## Context

The events plog writes hold tokens, session ids, names and email addresses, unmasked by design. They were written with the system's usual permissions, so on most machines every other user could read them, while plog's profiles were private. And since the skill works in project folders ([ADR 0026](0026-skill-install-both-here-update-uninstall.md)), `./plog-out/` usually sits in a git repository, one `git add .` away from being pushed. The skill told agents to check that; a rule for agents is weaker than a file.

`plog feed` is different: its files are written to be read by a shipper, which often runs as another user.

## Decision

- **Every file plog creates with events, or with results made from them, is readable and writable by its owner only** (mode 600), wherever `-o` puts it. That covers `search`, `tail`, `watch`, the analysis commands and `mark`.
- **`feed` keeps the system's usual permissions** for its event files and folder, so a shipper can read them. Whoever wants them tighter sets the umask or the folder's permissions.
- **`./plog-out/` gets a `.gitignore` with `*`** the first time plog writes in it, as test and lint tools do for their caches. Folders named with `-o` elsewhere don't: plog doesn't decide what another folder is for.
- **plog changes nothing that exists:** neither the mode of an existing file or folder, nor a `.gitignore` already in `plog-out/`, whatever it says.

## Alternatives considered

- **Private folders as well (700):** the file names say little, and a private `plog-out/` would shut shippers out of the feed inside it.
- **Private feed files with an option to open them:** every shipper setup would fail first, usually without an error message.
- **Adding a line to the project's own `.gitignore`:** a change in a file the user keeps.
- **Writing to the home folder instead:** agents and people look for results in the project, and sandboxed agents may only write there.

## Consequences

- Another user, or a program running as one, can no longer read a `search` or `tail` file. For programs that is what `feed` is for.
- On Windows the mode has no effect; files there take the folder's permissions.
- A file that git already tracks stays tracked: `.gitignore` only covers new ones.
