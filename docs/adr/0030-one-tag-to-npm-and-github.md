# 0030: One version tag publishes to npm and to the GitHub release page

- **Status:** accepted; replaces the "npm later" part of [0015](0015-distribution.md)
- **Date:** 2026-12-22

## Context

[ADR 0015](0015-distribution.md) put the first release on the GitHub release page only and left npm for later. plog is meant for anyone who reads PAIC logs with an agent, and many of them have Node: `npm i -g` is what they try first. frodo-cli offers both, plus Homebrew. The npm account now exists.

## Decision

- **Two ways in, the same version:** `npm i -g @autumnfallenwang/plog`, and the release page with single programs that need no Node, install scripts, the npm package as a file, the skill as a zip and `SHA256SUMS`. No Homebrew.
- **One pipeline, `release.yml`, started by a `v*` tag.** It checks that the tag, `package.json` and the changelog agree, runs CI on Linux, macOS and Windows, builds every file once, installs and starts those same files on each system, and then waits for a person to approve before anything is public. Started by hand it does all of that and publishes nothing: a rehearsal.
- **No npm token.** npm trusts this one workflow file in this one repository (trusted publishing), which also gives each version its provenance. Only the publish job may ask for that identity, and it runs GitHub's own actions only.
- **A pre-release** (`0.1.0-rc.1`) goes to npm's `next` tag and is marked as a pre-release on GitHub; `latest` only ever moves to a full release.
- **The programs carry no paid certificate** for now.

## Alternatives considered

- **The release page only** (0015): Node users would download a file by hand for each version.
- **npm only:** needs Node on every machine, also where only an agent runs.
- **An npm token kept in GitHub:** a long-lived secret that can publish anything if it leaks.
- **Publishing without the approval:** a tag pushed by mistake would be public at once, and npm versions can't be replaced.
- **Apple's certificate now,** as frodo has: about $99 a year. It only helps people who download the macOS program with a browser; it can be added later without changing anything else. frodo's Windows program is unsigned too.

## Consequences

- npm accepts a trusted workflow only for a package that exists, so the first pre-release is published by hand, once.
- The `release` environment on GitHub must ask for a reviewer. The pipeline checks that and stops if it doesn't, because GitHub would create a missing environment without any protection.
- A browser download of a program shows a warning on macOS and Windows. The README says how to allow it.
