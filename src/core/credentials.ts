import { type LogKeyRef, logKeyOf, type StoredProfile, serviceAccountOf } from "./config";
import { UsageError } from "./exit";
import type { JwkInput } from "./fromfile";
import type { Io } from "./io";
import { parseJsonQuietly } from "./json";
import { jwkImportProblem, jwkProblem } from "./jwt";
import type { LogKey } from "./logapi";

/** Parses and checks a service-account key. Messages say where the key came from, never what it is. */
export async function loadJwk(input: JwkInput): Promise<Record<string, unknown>> {
  let value: unknown = input.value;
  const fail = (problem: string) =>
    new UsageError({
      message: `the service-account key from ${input.origin} ${problem}.`,
      why: "It must be the private key (JWK JSON) downloaded when the service account was created.",
    });
  if (typeof value === "string") {
    const parsed = parseJsonQuietly(value);
    if (!parsed.ok) throw fail(parsed.problem);
    value = parsed.value;
  }
  const shape = jwkProblem(value);
  if (shape) throw fail(shape);
  const jwk = value as Record<string, unknown>;
  const load = await jwkImportProblem(jwk);
  if (load) throw fail(load);
  return jwk;
}

/** The platform as stored, without a trailing slash (a hand-edited file may have one). */
export function platformOf(p: StoredProfile): string {
  return p.platform.replace(/\/+$/, "");
}

/** The conn add command that recreates profile p, with `extra` options at the end. */
export function reAdd(name: string, p: StoredProfile, extra: string): string {
  const key = p.log_api_key ? ` --log-api-key ${p.log_api_key} --log-api-secret <secret>` : "";
  const sa = p.sa_id ? ` --sa-id ${p.sa_id} --sa-jwk-file ./sa-key.json` : "";
  return `plog conn add ${name} --platform ${platformOf(p)}${key}${sa}${extra}`;
}

/** The log key a command needs (search, tail), or a usage error that says how to get one. */
export function needLogKey(name: string, p: StoredProfile, io: Io, command: string): LogKey {
  const ref: LogKeyRef | undefined = logKeyOf(name, p, io.env);
  if (!ref) {
    throw new UsageError({
      message: `profile ${name} has no log API key.`,
      why: `${command} reads logs with a log API key; this profile has only a service account. A profile can't be changed: delete it and add it again with the key.`,
      tries: [
        `plog conn delete ${name} --force`,
        reAdd(name, p, " --log-api-key <key-id> --log-api-secret <secret>"),
      ],
    });
  }
  if (ref.secret.value === undefined) {
    throw new UsageError({
      message: `the log API key of profile ${name} has no secret.`,
      why: `It isn't saved in the profile, and ${ref.secret.variable} isn't set.`,
      tries: [`${ref.secret.variable}=<secret> ${command} ${name} …`],
    });
  }
  return { id: ref.id, secret: ref.secret.value };
}

export interface ServiceAccount {
  id: string;
  jwk: Record<string, unknown>;
}

/** The service account a command needs (token), or a usage error that says how to get one. */
export async function needServiceAccount(
  name: string,
  p: StoredProfile,
  io: Io,
  command: string,
): Promise<ServiceAccount> {
  const ref = serviceAccountOf(name, p, io.env);
  if (!ref) {
    throw new UsageError({
      message: `profile ${name} has no service account.`,
      why: `${command} signs in with a service account; this profile has only a log API key. A profile can't be changed: delete it and add it again with the service account.`,
      tries: [
        `plog conn delete ${name} --force`,
        reAdd(name, p, " --sa-id <sa-id> --sa-jwk-file ./sa-key.json"),
      ],
    });
  }
  const { value, from, variable } = ref.jwk;
  if (value === undefined) {
    throw new UsageError({
      message: `the service account of profile ${name} has no key.`,
      why: `It isn't saved in the profile, and ${variable} isn't set.`,
      tries: [`${variable}="$(cat ./sa-key.json)" ${command} ${name}`],
    });
  }
  const jwk = await loadJwk({ value, origin: from === "file" ? `profile ${name}` : variable });
  return { id: ref.id, jwk };
}
