/**
 * plog as a library: the same core the CLI uses, so a later read-only MCP server can call it
 * (ADR 0011). So far: profiles, credentials, the token grant and the log source list. The commands
 * themselves run through main().
 */
export { allCommands, tree } from "./commands/index";
export { DEFAULT_SCOPES, getToken, type TokenGrant } from "./core/auth";
export {
  findProfile,
  type Home,
  openHome,
  type Profiles,
  readProfiles,
  type StoredProfile,
  secretVariable,
} from "./core/config";
export { needLogKey, needServiceAccount, platformOf } from "./core/credentials";
export { ApiError, AuthError, ExitCode, PlogError, UsageError } from "./core/exit";
export { type Io, processIo, type SharedValues } from "./core/io";
export { decodeJwt } from "./core/jwt";
export { type LogKey, listSources } from "./core/logapi";
export type * from "./help/spec";
export { type MainOptions, main } from "./main";
export { VERSION } from "./version";
