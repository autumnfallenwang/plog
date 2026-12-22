# 0015: Distribution: GitHub Releases now, npm later

- **Status:** accepted; its npm part is replaced by [0030](0030-one-tag-to-npm-and-github.md)
- **Date:** 2026-12-21

## Context

plog should install easily on Linux, macOS and Windows, with or without Node. An npmjs.com account is needed only to publish to the npm registry.

## Decision

A `v*` tag runs the release pipeline: the tag must match `package.json`; lint, typecheck and test; then a GitHub Release with per-OS archives (`bun build --compile`: Linux x64/arm64, macOS arm64/x64 as `.tar.gz`, Windows x64 as `.zip`), the npm package `.tgz`, `plog-skill-<ver>.zip`, `SHA256SUMS`, and `install.sh` / `install.ps1` (detect OS and CPU, verify the checksum, install to the user's bin folder, suggest `plog skill install`). Publishing to npm under a scope, with trusted publishing and provenance and a `next` tag for pre-releases, comes later when the package is ready for it; the release page stays.

## Alternatives considered

- **npm only**: needs Node on every machine.
- **Per-OS build runners** (as frodo does with pkg): more pipeline; Bun builds all targets from one Linux runner.
- **macOS signing and a Homebrew tap now**: only worth it with users outside the team.

## Consequences

- Unsigned macOS binaries downloaded by a browser need `xattr -d com.apple.quarantine plog`.
- An npmjs.com account (with 2FA) is needed only at the npm step.
