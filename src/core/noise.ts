import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Home } from "./config";
import { ExitCode, PlogError } from "./exit";
import { isPlainObject, parseJsonQuietly } from "./json";

/**
 * The noise list: loggers whose events --split-noise moves from events.jsonl to noise.jsonl.
 * Off by default: plog's files hold every event the tenant returned (2026-12-21 decision; pctl and
 * frodo-cli's log commands always drop these, frodo's newer searchEvents never does). An event is
 * noise when its JSON payload's logger is on the list, an exact match; text payloads never are
 * (frodo's own reason: that would hide IDM script logging).
 *
 * The list is pctl's (core/conn/log_models.py), which is frodo's default list, unchanged since at
 * least January 2023: names of AM's own Java loggers. Six loggers seen flooding a debug-level
 * dev tenant's am-core that aren't on it are added. In a 3,000-event sample of that tenant the
 * 97 covered 35% of the events and the six another 19%; on a WARN-level tenant, none appeared.
 */

/** pctl and frodo: general AM debug chatter (pctl core/conn/log_models.py, MISC_NOISE). */
const AM_NOISE = [
  "com.iplanet.dpro.session.operations.ServerSessionOperationStrategy",
  "com.iplanet.dpro.session.SessionIDFactory",
  "com.iplanet.dpro.session.share.SessionEncodeURL",
  "com.iplanet.services.naming.WebtopNaming",
  "com.iplanet.sso.providers.dpro.SSOProviderImpl",
  "com.sun.identity.authentication.AuthContext",
  "com.sun.identity.authentication.client.AuthClientUtils",
  "com.sun.identity.authentication.config.AMAuthConfigType",
  "com.sun.identity.authentication.config.AMAuthenticationManager",
  "com.sun.identity.authentication.config.AMAuthLevelManager",
  "com.sun.identity.authentication.config.AMConfiguration",
  "com.sun.identity.authentication.jaas.LoginContext",
  "com.sun.identity.authentication.modules.application.Application",
  "com.sun.identity.authentication.server.AuthContextLocal",
  "com.sun.identity.authentication.service.AMLoginContext",
  "com.sun.identity.authentication.service.AuthContextLookup",
  "com.sun.identity.authentication.service.AuthD",
  "com.sun.identity.authentication.service.AuthUtils",
  "com.sun.identity.authentication.service.DSAMECallbackHandler",
  "com.sun.identity.authentication.service.LoginState",
  "com.sun.identity.authentication.spi.AMLoginModule",
  "com.sun.identity.delegation.DelegationEvaluatorImpl",
  "com.sun.identity.idm.plugins.internal.AgentsRepo",
  "com.sun.identity.idm.server.IdCachedServicesImpl",
  "com.sun.identity.idm.server.IdRepoPluginsCache",
  "com.sun.identity.idm.server.IdServicesImpl",
  "com.sun.identity.log.spi.ISDebug",
  "com.sun.identity.shared.encode.CookieUtils",
  "com.sun.identity.sm.ldap.SMSLdapObject",
  "com.sun.identity.sm.CachedSMSEntry",
  "com.sun.identity.sm.CachedSubEntries",
  "com.sun.identity.sm.DNMapper",
  "com.sun.identity.sm.ServiceConfigImpl",
  "com.sun.identity.sm.ServiceConfigManagerImpl",
  "com.sun.identity.sm.SMSEntry",
  "com.sun.identity.sm.SMSUtils",
  "com.sun.identity.sm.SmsWrapperObject",
  "oauth2",
  "org.apache.http.client.protocol.RequestAuthCache",
  "org.apache.http.impl.conn.PoolingHttpClientConnectionManager",
  "org.apache.http.impl.nio.client.InternalHttpAsyncClient",
  "org.apache.http.impl.nio.client.InternalIODispatch",
  "org.apache.http.impl.nio.client.MainClientExec",
  "org.apache.http.impl.nio.conn.ManagedNHttpClientConnectionImpl",
  "org.apache.http.impl.nio.conn.PoolingNHttpClientConnectionManager",
  "org.forgerock.audit.AuditServiceImpl",
  "org.forgerock.oauth2.core.RealmOAuth2ProviderSettings",
  "org.forgerock.openam.authentication.service.JAASModuleDetector",
  "org.forgerock.openam.authentication.service.LoginContextFactory",
  "org.forgerock.openam.blacklist.BloomFilterBlacklist",
  "org.forgerock.openam.blacklist.CTSBlacklist",
  "org.forgerock.openam.core.realms.impl.CachingRealmLookup",
  "org.forgerock.openam.core.rest.authn.RestAuthCallbackHandlerManager",
  "org.forgerock.openam.core.rest.authn.trees.AuthTrees",
  "org.forgerock.openam.cors.CorsFilter",
  "org.forgerock.openam.cts.CTSPersistentStoreImpl",
  "org.forgerock.openam.cts.impl.CoreTokenAdapter",
  "org.forgerock.openam.cts.impl.queue.AsyncResultHandler",
  "org.forgerock.openam.cts.reaper.ReaperDeleteOnQueryResultHandler",
  "org.forgerock.openam.headers.DisableSameSiteCookiesFilter",
  "org.forgerock.openam.idrepo.ldap.DJLDAPv3Repo",
  "org.forgerock.openam.rest.CsrfFilter",
  "org.forgerock.openam.rest.restAuthenticationFilter",
  "org.forgerock.openam.rest.fluent.CrestLoggingFilter",
  "org.forgerock.openam.session.cts.CtsOperations",
  "org.forgerock.openam.session.stateless.StatelessSessionManager",
  "org.forgerock.openam.sm.datalayer.impl.ldap.ExternalLdapConfig",
  "org.forgerock.openam.sm.datalayer.impl.ldap.LdapQueryBuilder",
  "org.forgerock.openam.sm.datalayer.impl.SeriesTaskExecutor",
  "org.forgerock.openam.sm.datalayer.impl.SeriesTaskExecutorThread",
  "org.forgerock.openam.sm.datalayer.providers.LdapConnectionFactoryProvider",
  "org.forgerock.openam.sm.file.ConfigFileSystemHandler",
  "org.forgerock.openam.social.idp.SocialIdentityProviders",
  "org.forgerock.openam.utils.ClientUtils",
  "org.forgerock.opendj.ldap.CachedConnectionPool",
  "org.forgerock.opendj.ldap.LoadBalancer",
  "org.forgerock.secrets.keystore.KeyStoreSecretStore",
  "org.forgerock.secrets.propertyresolver.PropertyResolverSecretStore",
  "org.forgerock.secrets.SecretsProvider",
];

/** pctl and frodo: SAML federation and XML signature chatter (SAML_NOISE). */
const SAML_NOISE = [
  "com.sun.identity.cot.COTCache",
  "com.sun.identity.plugin.configuration.impl.ConfigurationInstanceImpl",
  "com.sun.identity.saml2.meta.SAML2MetaCache",
  "com.sun.identity.saml2.profile.CacheCleanUpRunnable",
  "org.apache.xml.security.keys.KeyInfo",
  "org.apache.xml.security.signature.XMLSignature",
  "org.apache.xml.security.utils.SignerOutputStream",
  "org.apache.xml.security.utils.resolver.ResourceResolver",
  "org.apache.xml.security.utils.resolver.implementations.ResolverFragment",
  "org.apache.xml.security.algorithms.JCEMapper",
  "org.apache.xml.security.algorithms.implementations.SignatureBaseRSA",
  "org.apache.xml.security.algorithms.SignatureAlgorithm",
  "org.apache.xml.security.utils.ElementProxy",
  "org.apache.xml.security.transforms.Transforms",
  "org.apache.xml.security.utils.DigesterOutputStream",
  "org.apache.xml.security.signature.Reference",
  "org.apache.xml.security.signature.Manifest",
];

/** pctl and frodo: the journey engine (JOURNEYS_NOISE). */
const JOURNEY_NOISE = ["org.forgerock.openam.auth.trees.engine.AuthTreeExecutor"];

/** Seen flooding a debug-level am-core (dev tenant, 2026-12-21), not on pctl's list. */
const OBSERVED_NOISE = [
  "org.forgerock.am.health.LivenessCheckEndpoint",
  "org.forgerock.secrets.ValidSecretsReference",
  "org.forgerock.secrets.propertyresolver.FileSystemSecretStore",
  "com.iplanet.services.ldap.event.LDAPv3PersistentSearch",
  "org.forgerock.secrets.gcp.sm.GoogleSecretManagerSecretStore",
  "org.forgerock.openam.secrets.SecretsProviderFacade",
];

export const BUILT_IN_NOISE: readonly string[] = [
  ...AM_NOISE,
  ...SAML_NOISE,
  ...JOURNEY_NOISE,
  ...OBSERVED_NOISE,
];

export const NOISE_FILE = "noise.json";

export interface Noise {
  /** The loggers moved to noise.jsonl: the built-in list with noise.json's changes. Empty when off. */
  loggers: ReadonlySet<string>;
  /** Where the list came from, for -v. */
  from: string;
}

/**
 * The noise list for this run. `<home>/noise.json` (format 1) changes the built-in list:
 * `{"version": 1, "add": ["logger", …], "remove": ["logger", …]}`.
 */
export function loadNoise(home: Home, on: boolean): Noise {
  if (!on) return { loggers: new Set(), from: "off (--split-noise turns it on)" };
  const file = join(home.dir, NOISE_FILE);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      return { loggers: new Set(BUILT_IN_NOISE), from: `built in (${BUILT_IN_NOISE.length})` };
    }
    throw new PlogError(ExitCode.Failure, {
      message: `can't read ${file} (${(e as NodeJS.ErrnoException).code ?? String(e)}).`,
    });
  }
  const parsed = parseJsonQuietly(text);
  const body = parsed.ok ? parsed.value : undefined;
  const list = (k: string): string[] | undefined => {
    const v = isPlainObject(body) ? body[k] : undefined;
    if (v === undefined) return [];
    return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : undefined;
  };
  const add = list("add");
  const remove = list("remove");
  if (!isPlainObject(body) || body.version !== 1 || !add || !remove) {
    throw new PlogError(ExitCode.Failure, {
      message: `${file} ${parsed.ok ? "isn't a noise list plog can read" : parsed.problem}.`,
      why: 'It should be {"version": 1, "add": ["<logger>", …], "remove": ["<logger>", …]}; plog won\'t guess at a damaged one.',
      tries: ["plog search <conn> … (without --split-noise)"],
    });
  }
  const loggers = new Set(BUILT_IN_NOISE);
  for (const l of remove) loggers.delete(l);
  for (const l of add) loggers.add(l);
  return {
    loggers,
    from: `built in (${BUILT_IN_NOISE.length}), with ${file}: +${add.length} −${remove.length}`,
  };
}

/** pctl's rule without its no-op check of the event type: a JSON payload whose logger is listed. */
export function isNoise(
  event: { payload?: unknown; [field: string]: unknown },
  noise: Noise,
): boolean {
  if (noise.loggers.size === 0 || !isPlainObject(event.payload)) return false;
  const logger = event.payload.logger;
  return typeof logger === "string" && noise.loggers.has(logger);
}
