// pnpm install runs this (package.json "prepare"): it points git at the repo's own hooks in
// .githooks/ (pre-push runs the sensitive check). Silent and harmless outside a git checkout.
import { spawnSync } from "node:child_process";

spawnSync("git", ["config", "core.hooksPath", ".githooks"], { stdio: "ignore" });
