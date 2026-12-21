/**
 * plog as a library: the same core the CLI uses, so a later read-only MCP server can call it
 * (ADR 0011). Only the help specs and the entry point exist so far; the log API core comes in M3–M5.
 */
export { allCommands, tree } from "./commands/index";
export { ExitCode, PlogError, UsageError } from "./core/exit";
export type { Io, SharedValues } from "./core/io";
export type * from "./help/spec";
export { type MainOptions, main } from "./main";
export { VERSION } from "./version";
