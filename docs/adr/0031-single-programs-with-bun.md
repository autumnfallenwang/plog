# 0031: The single programs are built with Bun, and behave like the npm version

- **Status:** accepted
- **Date:** 2026-12-22

## Context

The release page offers plog as one file per system, for machines without Node. Two ways were tried or looked at (open question Q3): `bun build --compile`, which builds for every system on one Linux machine, and Node's own single-executable format, which frodo-cli uses with one build machine per system.

A Bun program runs on Bun's runtime, not on Node, so it can behave differently from what the tests on Node show. Tried on 2026-12-22 with Bun 1.4.5:

- All tests but one pass on Bun's runtime; the one differs in the detail of an error text.
- By default the program runs code named in a `bunfig.toml` in the folder it is started in, and reads that folder's `.env`. For a tool that holds tenant keys and is started inside any repository, that is a hole.
- Bun reports "host not found" and "connection refused" as the same error.
- It follows `HTTPS_PROXY` by itself. Node doesn't, unless told to.
- The macOS program for Intel keeps the signature of Bun itself, which no longer matches the file.

## Decision

- **Bun, with a pinned version,** for Linux x64 and arm64, macOS arm64 and x64, and Windows x64. The x64 programs for Linux and Windows use Bun's baseline build, which also runs on processors, and virtual ones, without AVX2.
- **Nothing in the current folder changes how plog runs:** built without the loading of `bunfig.toml` and `.env`. A test starts the program in a folder with both.
- **The skill is inside the program,** so `plog skill install` works. `--link` and `skill show --path` need a folder, so they say that they need the npm package.
- **The same words for the same trouble:** when Bun's error is vague, plog tries a plain connection once to learn the real reason.
- **Proxies work in both.** On Node, plog turns on Node's own support when `HTTPS_PROXY` is set (Node 24.14 and later). On an older Node a failed request says what to do (Q10).
- **The whole test suite also runs on Bun** in the release pipeline, and each finished program is installed and started on its own system.
- **The macOS programs are signed again on a Mac** in the pipeline, with a local signature that costs nothing.

## Alternatives considered

- **Node's single-executable format:** the same runtime as the tests, but it needs a build machine per system, and Node 25.5 or later.
- **No single programs:** people without Node could not use plog.

## Consequences

- Each program is about 100 MB, about 40 MB to download: it holds the whole runtime.
- Alpine and other musl systems get a clear message from the install script and use npm.
- A new Bun version is a change to test, like any other dependency. Its number is in `.bun-version` only.
