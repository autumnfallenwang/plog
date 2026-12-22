import { getToken, missingScopes } from "./auth";
import type { StoredProfile } from "./config";
import { needServiceAccount, platformOf } from "./credentials";
import { PlogError } from "./exit";
import { type HttpReply, type RequestStats, send } from "./http";
import type { Io } from "./io";
import { isPlainObject } from "./json";

/**
 * Names for the ids in audit events (changes --resolve, ADR 0024), looked up with the profile's
 * service account (ADR 0005). Only GETs of single objects, only the name fields. A profile
 * without a service account, or one that may not look, leaves ids as they are and says so.
 */

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_LOOKUPS = 100;
/** Where a person or a client that changes config lives, the likeliest first. */
const PEOPLE = ["teammember", "svcacct", "alpha_user", "bravo_user"];

export interface Names {
  names: Map<string, string>;
  /** Ids nobody could name. */
  unknown: number;
  /** Why some or all lookups weren't made. */
  problem?: string;
}

export async function resolveNames(
  io: Io,
  conn: string,
  profile: StoredProfile,
  ids: { people: readonly string[]; scripts: ReadonlyArray<{ id: string; realm: string }> },
  verbose: boolean,
  stats: RequestStats,
): Promise<Names> {
  const names = new Map<string, string>();
  const people = [...new Set(ids.people)].filter((i) => UUID.test(i));
  const scripts = [...new Map(ids.scripts.map((s) => [s.id, s])).values()].filter((s) =>
    UUID.test(s.id),
  );
  const all = people.length + scripts.length;
  if (all === 0) return { names, unknown: 0 };
  const platform = platformOf(profile);
  let token: string;
  try {
    const sa = await needServiceAccount(conn, profile, io, "plog changes --resolve");
    const scopes = "fr:idm:* fr:am:*";
    const grant = await getToken(io, { conn, platform, saId: sa.id, jwk: sa.jwk, scopes, verbose });
    const missing = missingScopes(scopes, grant.scope);
    if (missing.length === 2)
      return { names, unknown: all, problem: "the service account has no AM or IDM scope" };
    token = grant.access_token;
  } catch (e) {
    if (!(e instanceof PlogError)) throw e;
    return { names, unknown: all, problem: e.message.replace(/\.$/, "") };
  }
  const get = async (path: string): Promise<{ status: number; body?: Record<string, unknown> }> => {
    let reply: HttpReply;
    try {
      reply = await send(
        io,
        {
          method: "GET",
          url: `${platform}${path}`,
          headers: { authorization: `Bearer ${token}`, "accept-api-version": "resource=1.0" },
        },
        { verbose, what: "a name", tries: 2, stats },
      );
    } catch (e) {
      if (e instanceof PlogError) return { status: 0 };
      throw e;
    }
    const found = reply.status === 200 && isPlainObject(reply.json);
    return {
      status: reply.status,
      ...(found ? { body: reply.json as Record<string, unknown> } : {}),
    };
  };
  let left = MAX_LOOKUPS;
  // The last kind that knew an id is asked first: a tenant's admins are mostly of one kind.
  const kinds = [...PEOPLE];
  const refused: string[] = [];
  for (const id of people) {
    for (const kind of [...kinds]) {
      if (left-- <= 0) break;
      const p = await get(`/openidm/managed/${kind}/${id}?_fields=userName,givenName,sn,name`);
      if (p.status === 403) {
        // Tenants don't let a service account read their admins (live), so ask once, not per id.
        refused.push(kind);
        kinds.splice(kinds.indexOf(kind), 1);
      }
      const name = p.body && personName(p.body);
      if (!name) continue;
      names.set(id, name);
      kinds.splice(kinds.indexOf(kind), 1);
      kinds.unshift(kind);
      break;
    }
  }
  for (const s of scripts) {
    if (left-- <= 0) break;
    const realm = s.realm.replace(/^\//, "") || "alpha";
    const p = await get(
      `/am/json/realms/root/realms/${encodeURIComponent(realm)}/scripts/${s.id}?_fields=name`,
    );
    if (typeof p.body?.name === "string") names.set(s.id, p.body.name);
  }
  const unknown = all - names.size;
  let problem: string | undefined;
  if (left < 0) problem = `stopped after ${MAX_LOOKUPS} lookups`;
  else if (unknown > 0 && refused.includes("teammember")) {
    problem = "the tenant doesn't let the service account read its admins (HTTP 403)";
  }
  return { names, unknown, ...(problem ? { problem } : {}) };
}

function personName(p: Record<string, unknown>): string | undefined {
  const full = [p.givenName, p.sn].filter((x) => typeof x === "string" && x).join(" ");
  if (full) return full;
  for (const k of ["name", "userName"]) if (typeof p[k] === "string" && p[k]) return p[k] as string;
  return undefined;
}
