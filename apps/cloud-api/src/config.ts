import { z } from 'zod';
import { isRegion, REGIONS } from './shared/region.js';
import type { Region } from './shared/region.js';

/**
 * Consola's GitHub App: its client ID (which also names the app in the tokens it signs, as
 * GitHub recommends), its client secret, the slug in its public address, and where its private
 * key's `.pem` file is. The key itself is read when the service is built.
 */
export type GitHubAppConfig = {
  clientId: string;
  clientSecret: string;
  slug: string;
  privateKeyPath: string;
};

/** What the shared pool is held to (`SHARED_POOL_*`, `RUNNER_LEASE_SECONDS`). */
export type PoolConfig = {
  /** `SHARED_POOL_MAX_SESSIONS`: how many sessions of one workspace the pool runs at once. */
  maxSessionsPerWorkspace: number;
  /** `SHARED_POOL_START_WAIT_MINUTES`, in seconds: how long a session may wait for a runner. */
  startWaitSeconds: number;
  /** `RUNNER_LEASE_SECONDS`: how long a runner holds a session without renewing it. */
  leaseSeconds: number;
};

/**
 * The shared pool's runners: their tokens, what the pool is held to, and the key its sessions'
 * passes are signed with. Neither a token nor a key is ever logged.
 */
export type RunnerConfig = {
  /**
   * `RUNNER_SECRET` first, then `RUNNER_SECRET_PREVIOUS` while it is rotated out: the pool's
   * tokens.
   */
  secrets: readonly [string, ...string[]];
  /** The shared pool's settings, each at its default when unset. */
  pool: PoolConfig;
  /**
   * `PASS_PRIVATE_KEY`, the JSON object it holds. This parser checks no more than that, since it
   * may use no cryptography; `company/adapters/token` refuses one that is not an Ed25519 private
   * key.
   */
  passPrivateKey: Record<string, unknown>;
  /**
   * `SESSION_SECRETS_KEY`: 32 bytes in base64, the AES-256-GCM key that seals what a session's
   * host needs to be reached (a locked sandbox's credential, which its runner reports). A key of
   * its own, not `CONNECTION_SECRETS_KEY`: a sandbox's credential lives as long as its session,
   * so changing this key costs at most the sessions running then, where changing that one loses
   * every factory's Slack app. Never logged.
   */
  sessionSecretsKey: string;
};

/**
 * The session gateway (`apps/session-gateway`), through which the browser reaches a session's
 * host: the secret it presents to the app's gateway routes, and where it serves each session.
 * Neither is set without the other. The secret is never logged.
 */
export type GatewayConfig = {
  /** `GATEWAY_SECRET`: what the gateway presents (`Authorization: Bearer`). */
  secret: string;
  /**
   * `SESSION_GATEWAY_URL`: the origin a session is reached at, with `{session}` as the first label
   * of its host, such as `https://{session}.sessions.consola.dev` or
   * `http://{session}.sessions.localhost:3200`.
   */
  addressTemplate: string;
  /**
   * `APP_DOCUMENTS_URL` (42.45, CON-213): the origin the gateway serves a session's saved MCP app
   * documents at, with `{session}` as the first label of its host, under a host name of its own,
   * such as `https://{session}.apps.consola.dev` or `http://{session}.apps.localhost:3200`. Null
   * when unset: then no page is given an app document's address.
   */
  appDocumentsTemplate: string | null;
  /**
   * `SANDBOX_LINKS_URL` (42.49, CON-217): the origin the gateway serves each sandbox link at, with
   * `{link}` as the first label of its host (`<session id>-<port>`, the protocol's
   * `sandboxLinkLabel`), under a host name of its own: in production a registrable domain of its
   * own (or a Public Suffix List entry), never one site with the web app or the API, such as
   * `https://{link}.sprocket-links.dev` beside `https://app.sprocket.dev`, since a link's page can
   * set cookies for its parent domain (`apps/session-gateway/AGENTS.md`, "How a sandbox link
   * goes"); `http://{link}.links.localhost:3200` in development. Null when unset: then no page is
   * given a link.
   */
  sandboxLinksTemplate: string | null;
};

/**
 * The relay (`apps/relay`), which carries a cloud run's MCP calls out to the servers its factory
 * connects, with their credentials: the secret it presents to the app's relay routes and the app
 * presents to its internal door, where its run door is, and where its internal door is. None is
 * set without the others. The secret is never logged. Beside them, how the app signs its calls to
 * the internal door when the platform in front of it asks (`RELAY_INTERNAL_ID_TOKEN`).
 */
export type RelayConfig = {
  /** `RELAY_SECRET`: what the relay presents (`Authorization: Bearer`), and the app presents it. */
  secret: string;
  /**
   * `RELAY_URL`: the run door's origin, as a run's sandbox reaches it, which every run whose agents
   * name a server is given: https, or http on this machine (sandboxes that run here). In
   * development the tunnel's, `https://relay-dev.consola.dev`.
   */
  url: string;
  /** `RELAY_INTERNAL_URL`: the internal door's origin, the one address the app calls for MCP. */
  internalUrl: string;
  /**
   * `RELAY_INTERNAL_ID_TOKEN`: `google` when the internal door is a Cloud Run service that only the
   * API's service account may invoke. Then every call to it also carries a Google ID token from
   * the metadata server, for the door's own origin, in `X-Serverless-Authorization`, beside
   * `Authorization: Bearer <RELAY_SECRET>`. Null when unset: the calls carry the secret alone. It
   * names a kind of token and holds none.
   */
  internalIdToken: 'google' | null;
  /**
   * Why a run's sandbox cannot reach `url` (one on this machine while sandboxes run elsewhere), or
   * null when it can: then no run whose agents use an MCP server starts.
   */
  runDoorProblem: string | null;
};

/**
 * Which session host addresses the app calls itself (a follow-up): the host names a session's host
 * may be under, and whether its runner's sandboxes run on this machine. The rule that reads them is
 * company's `hostAddressAllowed`.
 */
export type SandboxHostsConfig = {
  /** `SANDBOX_HOST_SUFFIXES`, lowercase: `e2b.app` when unset. */
  suffixes: string[];
  /** `LOCAL_SANDBOXES`: whether `http:` on loopback is a session's host. False when unset. */
  local: boolean;
};

/**
 * A client registered by hand at one MCP authorization server (`MCP_OAUTH_CLIENTS`), for servers
 * whose issuer takes neither Consola's Client ID Metadata Document nor a registration: bound to
 * its issuer, compared as text, so its secret goes to that issuer and no other.
 */
export type McpOAuthClientConfig = {
  issuer: string;
  clientId: string;
  clientSecret: string | null;
  authMethod: 'none' | 'client_secret_basic' | 'client_secret_post';
};

export type CloudConfig = {
  databaseUrl: string;
  authSecret: string;
  publicUrl: string;
  /** `API_HOST` (`127.0.0.1` when unset): the address the API listens on. */
  host: string;
  port: number;
  /**
   * `TRUSTED_PROXIES`: the addresses and ranges of the proxies in front of the API, whose word for
   * who a request came from counts (accounts' `forwardedFor`). Each must hold proxies alone, never
   * an address one of them sees callers from. Empty when unset. Loopback is trusted too, and is
   * never listed here (`LOOPBACK_PROXIES`).
   */
  trustedProxies: string[];
  /** The deployment's region (`REGION`), which every new workspace is made in. */
  region: Region;
  /**
   * `ALLOWED_EMAIL_DOMAINS`: during early access, the domains whose addresses may sign in,
   * lowercase, each matched exactly (accounts' `joinRefusal`). Null when unset: then every
   * verified address may.
   */
  allowedEmailDomains: readonly string[] | null;
  google: { clientId: string; clientSecret: string };
  /**
   * The GitHub OAuth app people sign in with (`GITHUB_SIGN_IN_CLIENT_ID`,
   * `GITHUB_SIGN_IN_CLIENT_SECRET`): an app of its own, not Consola's GitHub App, which connects
   * a workspace's repositories. Null when neither is set: then nobody signs in with GitHub. The
   * secret is never logged.
   */
  githubSignIn: { clientId: string; clientSecret: string } | null;
  /** Null when none of its settings is set: then nothing can be connected to GitHub. */
  github: GitHubAppConfig | null;
  /**
   * The secret GitHub signs the app's webhook deliveries with (`X-Hub-Signature-256`), the same
   * value as in the app's webhook settings. Null when unset: then every delivery is refused. It
   * is never logged.
   */
  githubWebhookSecret: string | null;
  /**
   * `GITHUB_API_URL`: the origin GitHub's REST API is called at, for tests that run a stand-in
   * GitHub, and only with `LOCAL_SANDBOXES=true`. Null when unset: then `https://api.github.com`. Only the REST API moves, never
   * `github.com` (sign-in, the install page, the code exchange).
   */
  githubApiUrl: string | null;
  /**
   * `GITHUB_PUBLIC_CATALOG_TOKEN`: an optional GitHub token used for the public plugin catalog's
   * REST metadata calls (`api.github.com` alone; archive downloads stay unauthenticated so public
   * visibility is still proved). Null when unset. Never logged.
   */
  githubPublicCatalogToken: string | null;
  /** Null when none of the runner's settings is set: no runner is admitted, nor session starts. */
  runner: RunnerConfig | null;
  /**
   * Null when neither of the gateway's settings is set: then no gateway is admitted, and a pass
   * names the session's host as its runner reported it.
   */
  gateway: GatewayConfig | null;
  /**
   * Null when none of the relay's settings is set: then no relay is admitted, and an MCP
   * connection is saved `unchecked`, its check answering `relay_not_configured`.
   */
  relay: RelayConfig | null;
  /**
   * Null when neither of `RESEND_API_KEY` and `EMAIL_FROM` is set: then no invitation email is
   * sent, and nobody signs in with an emailed code. The key is never logged.
   */
  email: { resendApiKey: string; from: string } | null;
  /**
   * `CONNECTION_SECRETS_KEY`: 32 bytes in base64, the AES-256-GCM key that seals the secrets
   * Consola keeps for its connections (Slack's). Null when unset: then Slack is off. It is never
   * logged.
   */
  connectionSecretsKey: string | null;
  /**
   * Where Slack reaches the API: its events and the redirect after "Add to Slack", which every
   * factory's manifest names. `SLACK_PUBLIC_URL` when set (a tunnel's address, in development),
   * else `PUBLIC_URL`.
   */
  slackPublicUrl: string;
  /** Where the app may call a session's host itself. */
  sandboxHosts: SandboxHostsConfig;
  /**
   * `RELAY_ALLOW_LOOPBACK`: whether an MCP connection's address may be `http` on loopback, for
   * development against a stub server. False when unset.
   */
  relayLoopback: boolean;
  /** `MCP_OAUTH_CLIENTS`: the MCP sign-in clients registered by hand, none when unset. */
  mcpOAuthClients: McpOAuthClientConfig[];
};

/** Where the web app's dev proxy and the runner expect the API. */
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 3100;

/** The region of a deployment that names none. */
export const DEFAULT_REGION: Region = 'eu';

export class ConfigError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`The configuration is not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/**
 * Every secret value the configuration holds, longest first, so a secret inside another is hidden
 * by the longer one: the database's address and any password in it (as written and decoded),
 * `BETTER_AUTH_SECRET`, the Google and GitHub client secrets (the GitHub App's and the sign-in
 * app's), the webhook secret, `CONNECTION_SECRETS_KEY`, the gateway's and the relay's secrets,
 * the email's API key, the runner's secrets (the rotated-out one too), `SESSION_SECRETS_KEY`,
 * the pass key's private part and the client secrets of `MCP_OAUTH_CLIENTS`. The logger scrubs each from every line, and a failure to start
 * hides each (`startupError.ts`).
 */
export function secretsOf(config: CloudConfig): string[] {
  const secrets = [
    config.databaseUrl,
    config.authSecret,
    config.google.clientSecret,
    config.github?.clientSecret ?? '',
    config.githubSignIn?.clientSecret ?? '',
    config.githubWebhookSecret ?? '',
    config.githubPublicCatalogToken ?? '',
    config.connectionSecretsKey ?? '',
  ];
  try {
    const { password } = new URL(config.databaseUrl);
    if (password) secrets.push(password, decodeURIComponent(password));
  } catch {
    // A pglite: address has no password.
  }
  if (config.gateway) secrets.push(config.gateway.secret);
  if (config.relay) secrets.push(config.relay.secret);
  if (config.email) secrets.push(config.email.resendApiKey);
  for (const client of config.mcpOAuthClients) {
    if (client.clientSecret !== null) secrets.push(client.clientSecret);
  }
  if (config.runner) {
    secrets.push(...config.runner.secrets, config.runner.sessionSecretsKey);
    // The pass key's private part, however the rest of the key is written out.
    const { d } = config.runner.passPrivateKey;
    if (typeof d === 'string') secrets.push(d);
  }
  return secrets.filter((secret) => secret !== '').sort((a, b) => b.length - a.length);
}

const DATABASE_SCHEMES = ['postgres://', 'postgresql://', 'pglite:'];

/** An http(s) address with no path, query or hash beyond a single `/`, returned without it. */
function originOf(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return null;
  return url.origin;
}

/**
 * The hosts that are this machine: the relay's run door may be one over `http:`, and
 * `GITHUB_API_URL` too, only with `LOCAL_SANDBOXES=true`.
 */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Whether an origin may be the relay's run door, which every run whose agents name a server is
 * handed with its token: https, or http on this machine (sandboxes that run here), as the
 * protocol's reader of a run reads it.
 */
function isRunDoorOrigin(origin: string): boolean {
  const url = new URL(origin);
  return url.protocol === 'https:' || LOOPBACK_HOSTS.has(url.hostname);
}

const required = (what: string, hint?: string) => {
  const message = hint ? `${what} is required (${hint})` : `${what} is required`;
  return z.string({ error: message }).min(1, message);
};

/** 32 bytes in base64, as `openssl rand -base64 32` and `secrets-key:generate` write them. */
const SECRETS_KEY = /^[A-Za-z0-9+/]{43}=$/;
const MAKE_A_SECRETS_KEY = '`pnpm --filter @consola/cloud-api secrets-key:generate` makes one';

/**
 * The runner's three settings, which go together: a runner needs the pass key, and its sessions'
 * hosts the key that seals what reaches them; neither key means anything without a runner.
 */
const RUNNER_SETTINGS = ['RUNNER_SECRET', 'PASS_PRIVATE_KEY', 'SESSION_SECRETS_KEY'] as const;
type RunnerSetting = (typeof RUNNER_SETTINGS)[number];

/** The shared pool's own settings, read beside the runner's three. */
const POOL_SETTINGS = [
  'RUNNER_SECRET_PREVIOUS',
  'SHARED_POOL_MAX_SESSIONS',
  'SHARED_POOL_START_WAIT_MINUTES',
  'RUNNER_LEASE_SECONDS',
] as const;
const DEFAULT_POOL_MAX_SESSIONS = 5;
const DEFAULT_POOL_START_WAIT_MINUTES = 15;
const DEFAULT_LEASE_SECONDS = 90;

/** The gateway's two settings, which go together. */
const GATEWAY_SETTINGS = ['GATEWAY_SECRET', 'SESSION_GATEWAY_URL'] as const;
type GatewaySetting = (typeof GATEWAY_SETTINGS)[number];

/** The relay's three settings, which go together. */
const RELAY_SETTINGS = ['RELAY_SECRET', 'RELAY_URL', 'RELAY_INTERNAL_URL'] as const;
type RelaySetting = (typeof RELAY_SETTINGS)[number];

/** The email settings, which go together. */
const EMAIL_SETTINGS = ['RESEND_API_KEY', 'EMAIL_FROM'] as const;
type EmailSetting = (typeof EMAIL_SETTINGS)[number];

/** The GitHub sign-in app's settings, which go together. */
const GITHUB_SIGN_IN_SETTINGS = [
  'GITHUB_SIGN_IN_CLIENT_ID',
  'GITHUB_SIGN_IN_CLIENT_SECRET',
] as const;
type GitHubSignInSetting = (typeof GITHUB_SIGN_IN_SETTINGS)[number];

/** What stands for a session's id in `SESSION_GATEWAY_URL`. */
export const SESSION_PLACEHOLDER = '{session}';

/** What stands for a sandbox link's label in `SANDBOX_LINKS_URL` (the protocol's placeholder). */
export const LINK_PLACEHOLDER = '{link}';

/** As long as `BETTER_AUTH_SECRET` must be: the secret is all that admits a runner. */
const MIN_RUNNER_SECRET_LENGTH = 32;
const MAKE_A_SECRET = '`openssl rand -base64 32` makes one';
const MAKE_A_PASS_KEY = '`pnpm --filter @consola/cloud-api pass-key:generate` makes one';
/** What a header carries: printable ASCII and no space, since `Bearer <secret>` splits on one. */
const HEADER_SAFE = /^[\x21-\x7e]+$/;

/** The zone of an IPv6 address, the interface it is on (`fe80::1%eth0`), as `net.isIP` takes it. */
const IPV6_ZONE = /%[0-9a-z.:-]+$/i;

/**
 * Whether `value` is an IPv4 address, or an IPv6 one, with its zone or none: what `net.isIP` says
 * of it, which this parser may not import. Zod's `ipv4` takes only the plain four decimals, so no
 * other spelling of one (`127.1`, `010.0.0.1`, `0x7f.1`) is an address here.
 */
const isIpAddress = (value: string) =>
  z.ipv4().safeParse(value).success || z.ipv6().safeParse(value.replace(IPV6_ZONE, '')).success;

/** One label of a host name. Underscores count, as container networks' names have them. */
const HOST_LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i;

/** A label that reads as a number: a name that ends in one is another spelling of an IPv4. */
const NUMERIC_LABEL = /^(?:\d+|0x[0-9a-f]*)$/i;

/**
 * Whether `value` (already trimmed) is a host to listen on: an IP address, IPv6 with no brackets,
 * or a host name, which may end in one dot. A name whose last label is a number is refused, since
 * the resolver reads it as an address (`0` is `0.0.0.0`).
 */
function isBindHost(value: string): boolean {
  if (isIpAddress(value)) return true;
  const labels = value.replace(/\.$/, '').split('.');
  return (
    labels.every((label) => HOST_LABEL.test(label)) && !NUMERIC_LABEL.test(labels.at(-1) ?? '')
  );
}

/** `host` (`API_HOST`) as an address writes it: IPv6 in brackets, its zone's `%` escaped. */
export const hostInUrl = (host: string): string =>
  host.includes(':') ? `[${host.replaceAll('%', '%25')}]` : host;

/** An address, or a range of them (`10.0.4.0/28`), as Better Auth reads a trusted proxy. */
const ADDRESS_OR_RANGE = z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]);

/**
 * An address in the one spelling it has (`2001:db8::ffff:102:304`), since Better Auth takes some
 * spellings of an IPv6 address that end in an IPv4 (`2001:db8:0:0:0:ffff:1.2.3.4`) for that IPv4.
 */
const oneSpelling = (address: string) =>
  address.includes(':') ? new URL(`http://[${address}]`).hostname.slice(1, -1) : address;

/** An IPv4 address written as IPv6 (`::ffff:10.0.0.1`), in its one spelling (`::ffff:a00:1`). */
const IPV4_AS_IPV6 = /^::ffff:[^:]+:[^:]+$/;

/** A domain as an address ends: dotted labels of letters, digits and inner hyphens. */
const EMAIL_DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** One entry of `ALLOWED_EMAIL_DOMAINS`, lowercase, or what is wrong with it. */
function readEmailDomain(entry: string): { domain: string } | { problem: string } {
  const domain = entry.toLowerCase();
  if (domain.includes('@')) return { problem: 'is an address: write its domain alone' };
  if (!EMAIL_DOMAIN.test(domain)) return { problem: 'is not a domain such as example.com' };
  return { domain };
}

/** One entry of `TRUSTED_PROXIES`, in its one spelling, or what is wrong with it. */
function readTrustedProxy(entry: string): { proxy: string } | { problem: string } {
  if (!ADDRESS_OR_RANGE.safeParse(entry).success) {
    return { problem: 'is not an IP address or a range of them (such as 10.0.4.0/28)' };
  }
  const [written = '', prefix] = entry.split('/');
  if (prefix === '0') {
    return { problem: 'trusts every address: name your own proxies alone' };
  }
  const address = oneSpelling(written);
  // Better Auth reads one as the IPv4, so a range of them would not mean what it says.
  if (IPV4_AS_IPV6.test(address)) {
    return { problem: 'is an IPv4 address written as IPv6: write it as IPv4' };
  }
  return { proxy: prefix === undefined ? address : `${address}/${prefix}` };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The JSON object `value` holds, or null. Never `JSON.parse`'s own words, which quote it. */
function jsonObjectOf(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * One problem for each setting of `group` missing beside one that is set; none when all or none
 * are. `needs` says why they go together: "a runner needs all four, or none".
 */
function togetherProblems<Name extends string>(
  group: readonly Name[],
  values: Record<Name, string | undefined>,
  needs: string,
): string[] {
  const set = group.filter((name) => values[name] !== undefined);
  if (set.length === 0 || set.length === group.length) return [];
  const given = `${set.join(' and ')} ${set.length === 1 ? 'is' : 'are'} set`;
  return group
    .filter((name) => values[name] === undefined)
    .map((name) => `${name}: is required when ${given}: ${needs}`);
}

/** One problem for each runner setting missing beside one that is set; none when all or none are. */
function runnerSettingProblems(values: Record<RunnerSetting, string | undefined>): string[] {
  return togetherProblems(RUNNER_SETTINGS, values, 'a runner needs all three, or none');
}

/**
 * The problems of the shared pool's settings: a leftover `RUNNER_WORKSPACE_ID`, which nothing
 * reads, a previous secret with no current one, and, with a runner, no `CONNECTION_SECRETS_KEY`,
 * which opens each claim's sealed model key. Never quotes a value.
 */
function poolProblems(input: Record<string, string | undefined>): string[] {
  const problems: string[] = [];
  if (input.RUNNER_WORKSPACE_ID !== undefined) {
    problems.push(
      'RUNNER_WORKSPACE_ID: no longer read: the shared pool serves every workspace (remove it)',
    );
  }
  if (input.RUNNER_SECRET_PREVIOUS !== undefined && input.RUNNER_SECRET === undefined) {
    problems.push(
      'RUNNER_SECRET_PREVIOUS: is required beside RUNNER_SECRET: it is the one rotated out',
    );
  }
  const runnerSet = RUNNER_SETTINGS.every((name) => input[name] !== undefined);
  if (runnerSet && input.CONNECTION_SECRETS_KEY === undefined) {
    problems.push(
      "CONNECTION_SECRETS_KEY: is required beside the runner's settings: each claim of the shared pool opens its workspace's sealed model key",
    );
  }
  return problems;
}

/** One problem for each gateway setting missing beside the other; none when both or none are. */
function gatewaySettingProblems(values: Record<GatewaySetting, string | undefined>): string[] {
  return togetherProblems(GATEWAY_SETTINGS, values, 'a gateway needs both, or neither');
}

/**
 * What is wrong with `APP_DOCUMENTS_URL` beside the gateway's settings: the session gateway serves
 * app documents, so it needs both of them, and on a host name of their own, never the one sessions
 * are reached under (`SESSION_GATEWAY_URL`), so an app's document never shares an origin with a
 * session's host. A template that is no template is the parser's to name, not this.
 */
function appDocumentsProblems(input: Record<string, string | undefined>): string[] {
  if (input.APP_DOCUMENTS_URL === undefined) return [];
  if (input.GATEWAY_SECRET === undefined || input.SESSION_GATEWAY_URL === undefined) {
    return [
      'APP_DOCUMENTS_URL: needs GATEWAY_SECRET and SESSION_GATEWAY_URL: the session gateway serves app documents',
    ];
  }
  const appDocuments = gatewayTemplateOf(input.APP_DOCUMENTS_URL.trim());
  const sessions = gatewayTemplateOf(input.SESSION_GATEWAY_URL.trim());
  if (appDocuments === null || sessions === null) return [];
  // The host after `{session}`, without its port: one host name is one set of addresses.
  const hostAfter = (template: string) =>
    new URL(template.replace(SESSION_PLACEHOLDER, 'session')).hostname;
  if (hostAfter(appDocuments) === hostAfter(sessions)) {
    return [
      'APP_DOCUMENTS_URL: must name another host than SESSION_GATEWAY_URL (such as {session}.apps.… beside {session}.sessions.…): app documents need an origin of their own',
    ];
  }
  return [];
}

/**
 * What is wrong with `SANDBOX_LINKS_URL` beside the gateway's settings (42.49, CON-217): the session
 * gateway serves sandbox links, so it needs both of them, and on a host name of their own, never
 * the one sessions are reached under nor app documents' (`APP_DOCUMENTS_URL`), so a server in a
 * sandbox never shares an origin with a session's host or an app's document. A template that is no
 * template is the parser's to name, not this.
 */
function sandboxLinksProblems(input: Record<string, string | undefined>): string[] {
  if (input.SANDBOX_LINKS_URL === undefined) return [];
  if (input.GATEWAY_SECRET === undefined || input.SESSION_GATEWAY_URL === undefined) {
    return [
      'SANDBOX_LINKS_URL: needs GATEWAY_SECRET and SESSION_GATEWAY_URL: the session gateway serves sandbox links',
    ];
  }
  const links = gatewayTemplateOf(input.SANDBOX_LINKS_URL.trim(), LINK_PLACEHOLDER);
  const sessions = gatewayTemplateOf(input.SESSION_GATEWAY_URL.trim());
  if (links === null || sessions === null) return [];
  const hostAfter = (template: string, placeholder: string) =>
    new URL(template.replace(placeholder, 'label')).hostname;
  const linksHost = hostAfter(links, LINK_PLACEHOLDER);
  const others = [hostAfter(sessions, SESSION_PLACEHOLDER)];
  const appDocuments =
    input.APP_DOCUMENTS_URL === undefined
      ? null
      : gatewayTemplateOf(input.APP_DOCUMENTS_URL.trim());
  if (appDocuments !== null) others.push(hostAfter(appDocuments, SESSION_PLACEHOLDER));
  if (others.includes(linksHost)) {
    return [
      'SANDBOX_LINKS_URL: must name another host than SESSION_GATEWAY_URL and APP_DOCUMENTS_URL (such as {link}.links.… beside {session}.sessions.…): sandbox links need origins of their own',
    ];
  }
  return [];
}

/** One problem for each relay setting missing beside one that is set; none when all or none are. */
function relaySettingProblems(values: Record<RelaySetting, string | undefined>): string[] {
  return togetherProblems(RELAY_SETTINGS, values, 'a relay needs all three, or none');
}

/**
 * One problem when `RELAY_INTERNAL_ID_TOKEN` is set with no `RELAY_INTERNAL_URL`: it says how the
 * app signs its calls to the relay's internal door, so it means nothing without one.
 */
function relayIdTokenProblems(input: Record<string, string | undefined>): string[] {
  if (input.RELAY_INTERNAL_ID_TOKEN === undefined || input.RELAY_INTERNAL_URL !== undefined) {
    return [];
  }
  return [
    "RELAY_INTERNAL_ID_TOKEN: needs RELAY_INTERNAL_URL (and the relay's other two settings): it says how the API signs its calls to the relay's internal door",
  ];
}

/**
 * One problem when `RELAY_SECRET` is the very value of another caller's secret: the gateway faces
 * the internet and the runner a sandbox, and a shared value would let either use the relay's
 * routes. Never quotes a value.
 */
function relaySecretProblems(input: Record<string, string | undefined>): string[] {
  const relay = input.RELAY_SECRET;
  if (relay === undefined) return [];
  return (['GATEWAY_SECRET', 'RUNNER_SECRET', 'RUNNER_SECRET_PREVIOUS'] as const)
    .filter((name) => input[name] === relay)
    .map((name) => `RELAY_SECRET: must not be the same value as ${name}: make one for each`);
}

/**
 * One problem when `RUNNER_SECRET_PREVIOUS` is the value of `RUNNER_SECRET` (the rotation would
 * change nothing) or of the gateway's or the relay's secret (a caller of theirs would be a
 * runner). Never quotes a value.
 */
function previousSecretProblems(input: Record<string, string | undefined>): string[] {
  const previous = input.RUNNER_SECRET_PREVIOUS;
  if (previous === undefined) return [];
  return (['RUNNER_SECRET', 'GATEWAY_SECRET', 'RELAY_SECRET'] as const)
    .filter((name) => input[name] === previous)
    .map(
      (name) => `RUNNER_SECRET_PREVIOUS: must not be the same value as ${name}: make one for each`,
    );
}

/** One problem for each email setting missing beside the other; none when both or none are. */
function emailSettingProblems(values: Record<EmailSetting, string | undefined>): string[] {
  return togetherProblems(EMAIL_SETTINGS, values, 'sending email needs both, or neither');
}

/** One problem for each GitHub sign-in setting missing beside the other; none when both or none are. */
function gitHubSignInSettingProblems(
  values: Record<GitHubSignInSetting, string | undefined>,
): string[] {
  return togetherProblems(
    GITHUB_SIGN_IN_SETTINGS,
    values,
    'signing in with GitHub needs both, or neither',
  );
}

/**
 * `SESSION_GATEWAY_URL` as a template, or null when it is not one: an http or https origin, with
 * no path, query or fragment, whose host starts with `{session}.` (or `placeholder`) and names it
 * once. So every session's address is the same origin but for its first label.
 */
function gatewayTemplateOf(value: string, placeholder = SESSION_PLACEHOLDER): string | null {
  const parts = value.split(placeholder);
  if (parts.length !== 2) return null;
  const [scheme = '', rest = ''] = parts;
  if ((scheme !== 'https://' && scheme !== 'http://') || !rest.startsWith('.')) return null;
  // Any session's address must be that origin exactly: a label in its place, and nothing after.
  const sample = `${scheme}s${rest}`;
  const origin = originOf(sample);
  if (origin === null || origin !== sample.replace(/\/$/, '')) return null;
  return `${scheme}${placeholder}${rest.replace(/\/$/, '')}`;
}

/** The most clients `MCP_OAUTH_CLIENTS` may name. */
const MCP_OAUTH_CLIENTS_MAX = 50;
const VISIBLE = /^[\x21-\x7e]+$/;
const MCP_OAUTH_CLIENT = z.strictObject({
  issuer: z
    .string()
    .max(2048)
    .refine((value) => {
      try {
        const url = new URL(value);
        return (
          url.protocol === 'https:' && url.hash === '' && url.search === '' && VISIBLE.test(value)
        );
      } catch {
        return false;
      }
    }),
  clientId: z.string().min(1).max(2048).regex(VISIBLE),
  clientSecret: z
    .string()
    .min(1)
    .max(8192)
    .regex(/^[\x20-\x7e]+$/)
    .optional(),
  authMethod: z.enum(['none', 'client_secret_basic', 'client_secret_post']).optional(),
});

/**
 * `MCP_OAUTH_CLIENTS`, a JSON array of `{ issuer, clientId, clientSecret?, authMethod? }`: an
 * issuer at most once, an https address with no query or fragment, written exactly as its
 * metadata's `issuer`; `authMethod` is `client_secret_basic` with a secret and `none` without.
 * No message quotes the value: it holds secrets.
 */
function readMcpOAuthClients(text: string, context: z.RefinementCtx): McpOAuthClientConfig[] {
  const fail = (why: string) => {
    context.addIssue({ code: 'custom', message: why });
    return z.NEVER;
  };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return fail('must be a JSON array of { issuer, clientId, clientSecret?, authMethod? }');
  }
  if (!Array.isArray(value) || value.length > MCP_OAUTH_CLIENTS_MAX) {
    return fail(`must be a JSON array of at most ${MCP_OAUTH_CLIENTS_MAX} clients`);
  }
  const clients: McpOAuthClientConfig[] = [];
  for (const [index, each] of (value as unknown[]).entries()) {
    const read = MCP_OAUTH_CLIENT.safeParse(each);
    if (!read.success) {
      return fail(
        `client ${index + 1} must be exactly { issuer (an https address), clientId, clientSecret?, authMethod? }`,
      );
    }
    const { issuer, clientId, clientSecret, authMethod } = read.data;
    const method = authMethod ?? (clientSecret === undefined ? 'none' : 'client_secret_basic');
    if ((method === 'none') !== (clientSecret === undefined)) {
      return fail(
        `client ${index + 1}: a secret goes with client_secret_basic or _post, and none with none`,
      );
    }
    if (clients.some((client) => client.issuer === issuer)) {
      return fail(`client ${index + 1}: names an issuer another client names`);
    }
    clients.push({ issuer, clientId, clientSecret: clientSecret ?? null, authMethod: method });
  }
  return clients;
}

const rawEnv = z.object({
  DATABASE_URL: required('a database URL').refine(
    (value) => DATABASE_SCHEMES.some((scheme) => value.startsWith(scheme)),
    'must start with postgres://, postgresql:// or pglite:',
  ),
  BETTER_AUTH_SECRET: required('a secret').min(32, 'must be at least 32 characters'),
  PUBLIC_URL: required('the public address')
    .refine(
      (value) => originOf(value) !== null,
      'must be an http or https address with no path, query or fragment',
    )
    .transform((value) => originOf(value) as string),
  GOOGLE_CLIENT_ID: required('a Google client ID'),
  GOOGLE_CLIENT_SECRET: required('a Google client secret'),
  REGION: z
    .string()
    .refine(isRegion, `must be one of ${REGIONS.join(', ')}`)
    .optional(),
  API_HOST: z
    .string()
    .transform((value, context) => {
      const trimmed = value.trim();
      if (trimmed === '') return undefined;
      if (isBindHost(trimmed)) return trimmed;
      context.addIssue({
        code: 'custom',
        message: 'must be a host name or IP address with no scheme, port or spaces',
      });
      return z.NEVER;
    })
    .optional(),
  TRUSTED_PROXIES: z
    .string()
    .transform((value, context) => {
      const entries = value
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry !== '');
      return entries.flatMap((entry) => {
        const read = readTrustedProxy(entry);
        if ('proxy' in read) return [read.proxy];
        context.addIssue({ code: 'custom', message: `"${entry}" ${read.problem}` });
        return [];
      });
    })
    .optional(),
  ALLOWED_EMAIL_DOMAINS: z
    .string()
    .transform((value, context) => {
      const entries = value
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry !== '');
      if (entries.length === 0) {
        context.addIssue({
          code: 'custom',
          message:
            'names no domain: list one at least, or leave it unset to let every verified address in',
        });
        return z.NEVER;
      }
      return entries.flatMap((entry) => {
        const read = readEmailDomain(entry);
        if ('domain' in read) return [read.domain];
        context.addIssue({ code: 'custom', message: `"${entry}" ${read.problem}` });
        return [];
      });
    })
    .optional(),
  PORT: z.coerce
    .number({ error: 'must be a whole number' })
    .int('must be a whole number')
    .min(1, 'must be between 1 and 65535')
    .max(65_535, 'must be between 1 and 65535')
    .optional(),
  // No message below quotes the value: these are a secret and a private key.
  RUNNER_SECRET: z
    .string()
    .min(MIN_RUNNER_SECRET_LENGTH, `must be at least 32 characters (${MAKE_A_SECRET})`)
    .regex(
      HEADER_SAFE,
      'must be printable ASCII with no spaces, since a runner sends it in a header',
    )
    .optional(),
  // No message quotes the value: it is a secret.
  RUNNER_SECRET_PREVIOUS: z
    .string()
    .min(MIN_RUNNER_SECRET_LENGTH, `must be at least 32 characters (${MAKE_A_SECRET})`)
    .regex(
      HEADER_SAFE,
      'must be printable ASCII with no spaces, since a runner sends it in a header',
    )
    .optional(),
  SHARED_POOL_MAX_SESSIONS: z.coerce
    .number({ error: 'must be a whole number' })
    .int('must be a whole number')
    .min(1, 'must be between 1 and 100')
    .max(100, 'must be between 1 and 100')
    .optional(),
  SHARED_POOL_START_WAIT_MINUTES: z.coerce
    .number({ error: 'must be a whole number' })
    .int('must be a whole number')
    .min(1, 'must be between 1 and 120')
    .max(120, 'must be between 1 and 120')
    .optional(),
  RUNNER_LEASE_SECONDS: z.coerce
    .number({ error: 'must be a whole number' })
    .int('must be a whole number')
    .min(6, 'must be between 6 and 600')
    .max(600, 'must be between 6 and 600')
    .optional(),
  PASS_PRIVATE_KEY: z
    .string()
    .transform((value, context) => {
      const key = jsonObjectOf(value);
      if (key) return key;
      context.addIssue({
        code: 'custom',
        message: `must be a JSON Web Key on one line (${MAKE_A_PASS_KEY})`,
      });
      return z.NEVER;
    })
    .optional(),
  SLACK_PUBLIC_URL: z
    .string()
    .refine(
      (value) => originOf(value) !== null,
      'must be an http or https address with no path, query or fragment',
    )
    .transform((value) => originOf(value) as string)
    .optional(),
  // No message quotes the value: it is a key.
  CONNECTION_SECRETS_KEY: z
    .string()
    .regex(SECRETS_KEY, `must be 32 random bytes in base64 (${MAKE_A_SECRETS_KEY})`)
    .optional(),
  // No message quotes the value: it is a key.
  RELAY_ALLOW_LOOPBACK: z.enum(['true', 'false'], { error: 'must be true or false' }).optional(),
  SESSION_SECRETS_KEY: z
    .string()
    .regex(SECRETS_KEY, `must be 32 random bytes in base64 (${MAKE_A_SECRETS_KEY})`)
    .optional(),
  // No message quotes the value: it is a secret.
  GATEWAY_SECRET: z
    .string()
    .min(MIN_RUNNER_SECRET_LENGTH, `must be at least 32 characters (${MAKE_A_SECRET})`)
    .regex(
      HEADER_SAFE,
      'must be printable ASCII with no spaces, since the gateway sends it in a header',
    )
    .optional(),
  // No message quotes the value: it is a secret.
  RELAY_SECRET: z
    .string()
    .min(MIN_RUNNER_SECRET_LENGTH, `must be at least 32 characters (${MAKE_A_SECRET})`)
    .regex(
      HEADER_SAFE,
      'must be printable ASCII with no spaces, since the relay and the API send it in a header',
    )
    .optional(),
  RELAY_URL: z
    .string()
    .refine(
      (value) => originOf(value) !== null,
      'must be an http or https address with no path, query or fragment',
    )
    .transform((value) => originOf(value) as string)
    .refine(isRunDoorOrigin, 'must be https, or http on this machine: a run sends its token there')
    .optional(),
  RELAY_INTERNAL_URL: z
    .string()
    .refine(
      (value) => originOf(value) !== null,
      'must be an http or https address with no path, query or fragment',
    )
    .transform((value) => originOf(value) as string)
    .optional(),
  RELAY_INTERNAL_ID_TOKEN: z
    .enum(['google'], {
      error:
        "must be google (each call to the relay's internal door then carries the API's Google ID token, for a relay on Cloud Run), or unset",
    })
    .optional(),
  SESSION_GATEWAY_URL: z
    .string()
    .transform((value, context) => {
      const template = gatewayTemplateOf(value.trim());
      if (template) return template;
      context.addIssue({
        code: 'custom',
        message: `must be an http or https origin whose host starts with ${SESSION_PLACEHOLDER}., such as https://${SESSION_PLACEHOLDER}.sessions.example.com, with no path, query or fragment`,
      });
      return z.NEVER;
    })
    .optional(),
  APP_DOCUMENTS_URL: z
    .string()
    .transform((value, context) => {
      const template = gatewayTemplateOf(value.trim());
      if (template) return template;
      context.addIssue({
        code: 'custom',
        message: `must be an http or https origin whose host starts with ${SESSION_PLACEHOLDER}., such as https://${SESSION_PLACEHOLDER}.apps.example.com, with no path, query or fragment`,
      });
      return z.NEVER;
    })
    .optional(),
  SANDBOX_LINKS_URL: z
    .string()
    .transform((value, context) => {
      const template = gatewayTemplateOf(value.trim(), LINK_PLACEHOLDER);
      if (template) return template;
      context.addIssue({
        code: 'custom',
        message: `must be an http or https origin whose host starts with ${LINK_PLACEHOLDER}., such as https://${LINK_PLACEHOLDER}.links.example.com, with no path, query or fragment`,
      });
      return z.NEVER;
    })
    .optional(),
  // No message quotes the value: it holds client secrets.
  MCP_OAUTH_CLIENTS: z.string().transform(readMcpOAuthClients).optional(),
  // No message quotes the value: it is a key.
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  GITHUB_SIGN_IN_CLIENT_ID: z.string().optional(),
  // No message quotes the value: it is a secret.
  GITHUB_SIGN_IN_CLIENT_SECRET: z.string().optional(),
  // No message quotes the value: it is a token.
  GITHUB_PUBLIC_CATALOG_TOKEN: z
    .string()
    .regex(
      HEADER_SAFE,
      'must be printable ASCII with no spaces, since it is sent in an Authorization header',
    )
    .optional(),
});

/** An optional variable set to nothing is unset, as `.env.example` leaves one. */
const unsetWhenEmpty = (value: string | undefined) => (value === '' ? undefined : value);

/** The variables that are optional one by one, each unset when empty. */
const OPTIONAL = [
  'REGION',
  'API_HOST',
  'TRUSTED_PROXIES',
  'ALLOWED_EMAIL_DOMAINS',
  'PORT',
  ...RUNNER_SETTINGS,
  // Read only to be refused: a blank one, as an older `.env` leaves it, is unset.
  'RUNNER_WORKSPACE_ID',
  ...POOL_SETTINGS,
  ...GATEWAY_SETTINGS,
  ...RELAY_SETTINGS,
  'RELAY_INTERNAL_ID_TOKEN',
  ...EMAIL_SETTINGS,
  ...GITHUB_SIGN_IN_SETTINGS,
  'GITHUB_PUBLIC_CATALOG_TOKEN',
  'CONNECTION_SECRETS_KEY',
  'SLACK_PUBLIC_URL',
  'RELAY_ALLOW_LOOPBACK',
  'APP_DOCUMENTS_URL',
  'SANDBOX_LINKS_URL',
  'MCP_OAUTH_CLIENTS',
] as const;

/** The GitHub App's settings: all of them or none, so a half-made app never starts. */
const GITHUB_SETTINGS = [
  'GITHUB_APP_CLIENT_ID',
  'GITHUB_APP_CLIENT_SECRET',
  'GITHUB_APP_SLUG',
  'GITHUB_APP_PRIVATE_KEY_PATH',
] as const;

/** The shortest webhook secret taken: `openssl rand -hex 32` makes one of 64 characters. */
const WEBHOOK_SECRET_MIN = 32;

/**
 * The webhook secret, null when unset or empty, or what is wrong with it, never quoting it. It
 * is taken exactly as written, since GitHub signs with it byte for byte.
 */
function readWebhookSecret(
  value: string | undefined,
): { ok: true; secret: string | null } | { ok: false; problem: string } {
  if (value === undefined || value === '') return { ok: true, secret: null };
  if (value.length < WEBHOOK_SECRET_MIN) {
    return {
      ok: false,
      problem: `GITHUB_WEBHOOK_SECRET: must be at least ${WEBHOOK_SECRET_MIN} characters (make one with \`openssl rand -hex 32\`, and set the same value in the GitHub App's webhook settings)`,
    };
  }
  return { ok: true, secret: value };
}

/** E2B's exposed ports, `https://<port>-<sandbox>.e2b.app`: the suffix a deployment expects. */
const DEFAULT_SANDBOX_HOST_SUFFIXES = ['e2b.app'];

/** A host name of two labels or more, whose last is no number: never an IP address or a URL. */
const HOST_SUFFIX =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * `SANDBOX_HOST_SUFFIXES` (a comma list of host names, lowercased; `e2b.app` when unset or empty)
 * and `LOCAL_SANDBOXES` (`true` or `false`; false when unset or empty), or what is wrong with them.
 */
function readSandboxHosts(
  env: Record<string, string | undefined>,
): { ok: true; hosts: SandboxHostsConfig } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const listed = (env.SANDBOX_HOST_SUFFIXES ?? '')
    .split(',')
    .map((each) => each.trim().toLowerCase())
    .filter((each) => each !== '');
  if (listed.some((each) => !HOST_SUFFIX.test(each))) {
    problems.push(
      'SANDBOX_HOST_SUFFIXES: must be host names separated by commas, such as e2b.app, with no scheme, port or leading dot',
    );
  }
  const local = (env.LOCAL_SANDBOXES ?? '').trim();
  if (local !== '' && local !== 'true' && local !== 'false') {
    problems.push('LOCAL_SANDBOXES: must be true or false');
  }
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    hosts: {
      suffixes: listed.length > 0 ? listed : [...DEFAULT_SANDBOX_HOST_SUFFIXES],
      local: local === 'true',
    },
  };
}

/**
 * Why a run's sandbox cannot reach `RELAY_URL`, or null when it can: one on this machine, in a
 * deployment whose sandboxes are somewhere else, names the sandbox itself there. It is taken, since
 * compose's own `.env` names one (`tools/compose-env.mjs`), and the relay still checks MCP
 * connections; but no run whose agents use an MCP server starts on it, and the start-up log says
 * why, where whoever set it sees it.
 */
function runDoorProblemOf(
  relayUrl: string | undefined,
  sandboxes: ReturnType<typeof readSandboxHosts>,
): string | null {
  const origin = relayUrl === undefined ? null : originOf(relayUrl);
  if (origin === null || !sandboxes.ok || sandboxes.hosts.local) return null;
  if (!LOOPBACK_HOSTS.has(new URL(origin).hostname)) return null;
  return 'RELAY_URL names this machine, which a sandbox elsewhere cannot reach: give it an address a sandbox reaches (a tunnel in development), or set LOCAL_SANDBOXES=true when sandboxes run on this machine';
}

/**
 * `GITHUB_API_URL` (only with `LOCAL_SANDBOXES=true`: an `https:` origin, or `http:` on loopback; null
 * when unset or empty), or what is wrong with it. The value is never quoted: it could hold
 * credentials.
 */
function readGitHubApiUrl(
  env: Record<string, string | undefined>,
): { ok: true; url: string | null } | { ok: false; problem: string } {
  const raw = (env.GITHUB_API_URL ?? '').trim();
  if (raw === '') return { ok: true, url: null };
  const refuse = (why: string) => ({ ok: false as const, problem: `GITHUB_API_URL: ${why}` });
  if ((env.LOCAL_SANDBOXES ?? '').trim() !== 'true') {
    return refuse(
      'is for tests that run a stand-in GitHub and needs LOCAL_SANDBOXES=true; unset it to call api.github.com',
    );
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return refuse('is not an address');
  }
  if (url.username !== '' || url.password !== '') {
    return refuse('must hold no username or password');
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    return refuse('must be an origin alone, with no path, query or hash');
  }
  if (url.protocol === 'https:') return { ok: true, url: url.origin };
  if (url.protocol === 'http:') {
    if (!LOOPBACK_HOSTS.has(url.hostname)) {
      return refuse('must be https, or http on 127.0.0.1, localhost or [::1]');
    }
    return { ok: true, url: url.origin };
  }
  return refuse('must be an https address');
}

/** Lowercase letters and digits, with single dashes between: how GitHub spells an app's slug. */
const GITHUB_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The GitHub App's settings, null when none is set, or what is wrong with them. An empty value
 * counts as unset, since the example `.env` lists each one empty.
 */
function readGitHubApp(
  env: Record<string, string | undefined>,
): { ok: true; app: GitHubAppConfig | null } | { ok: false; problems: string[] } {
  const value = (name: (typeof GITHUB_SETTINGS)[number]) => env[name]?.trim() ?? '';
  const missing = GITHUB_SETTINGS.filter((name) => value(name) === '');
  if (missing.length === GITHUB_SETTINGS.length) return { ok: true, app: null };

  const problems = missing.map(
    (name) =>
      `${name}: is required once any of the GitHub App's settings is set (set all of ${GITHUB_SETTINGS.join(', ')}, or none)`,
  );
  const slug = value('GITHUB_APP_SLUG');
  if (slug !== '' && !GITHUB_SLUG.test(slug)) {
    problems.push(
      "GITHUB_APP_SLUG: must be the name in the app's address, github.com/apps/<slug> (lowercase letters, digits and dashes)",
    );
  }
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    app: {
      clientId: value('GITHUB_APP_CLIENT_ID'),
      clientSecret: value('GITHUB_APP_CLIENT_SECRET'),
      slug,
      privateKeyPath: value('GITHUB_APP_PRIVATE_KEY_PATH'),
    },
  };
}

/**
 * The configuration, from the environment, or a `ConfigError` naming every problem at once. It
 * is a pure parser: it reads no file and touches nothing, and no problem it names quotes a
 * secret, a key or `JSON.parse`'s own words.
 */
export function loadConfig(env: Record<string, string | undefined>): CloudConfig {
  const input = {
    ...env,
    ...Object.fromEntries(OPTIONAL.map((name) => [name, unsetWhenEmpty(env[name])])),
  };
  const result = rawEnv.safeParse(input);
  const runnerMissing = runnerSettingProblems({
    RUNNER_SECRET: input.RUNNER_SECRET,
    PASS_PRIVATE_KEY: input.PASS_PRIVATE_KEY,
    SESSION_SECRETS_KEY: input.SESSION_SECRETS_KEY,
  });
  const gatewayMissing = gatewaySettingProblems({
    GATEWAY_SECRET: input.GATEWAY_SECRET,
    SESSION_GATEWAY_URL: input.SESSION_GATEWAY_URL,
  });
  const relayMissing = relaySettingProblems({
    RELAY_SECRET: input.RELAY_SECRET,
    RELAY_URL: input.RELAY_URL,
    RELAY_INTERNAL_URL: input.RELAY_INTERNAL_URL,
  });
  const relayWrong = [...relaySecretProblems(input), ...relayIdTokenProblems(input)];
  const runnerPool = [...poolProblems(input), ...previousSecretProblems(input)];
  const appDocumentsWrong = appDocumentsProblems(input);
  const sandboxLinksWrong = sandboxLinksProblems(input);
  const emailMissing = emailSettingProblems({
    RESEND_API_KEY: input.RESEND_API_KEY,
    EMAIL_FROM: input.EMAIL_FROM,
  });
  const gitHubSignInMissing = gitHubSignInSettingProblems({
    GITHUB_SIGN_IN_CLIENT_ID: input.GITHUB_SIGN_IN_CLIENT_ID,
    GITHUB_SIGN_IN_CLIENT_SECRET: input.GITHUB_SIGN_IN_CLIENT_SECRET,
  });
  const github = readGitHubApp(env);
  const webhookSecret = readWebhookSecret(env.GITHUB_WEBHOOK_SECRET);
  const sandboxHosts = readSandboxHosts(env);
  const githubApiUrl = readGitHubApiUrl(env);
  if (
    !result.success ||
    runnerMissing.length > 0 ||
    gatewayMissing.length > 0 ||
    relayMissing.length > 0 ||
    relayWrong.length > 0 ||
    runnerPool.length > 0 ||
    appDocumentsWrong.length > 0 ||
    sandboxLinksWrong.length > 0 ||
    emailMissing.length > 0 ||
    gitHubSignInMissing.length > 0 ||
    !github.ok ||
    !webhookSecret.ok ||
    !sandboxHosts.ok ||
    !githubApiUrl.ok
  ) {
    const issues = result.success ? [] : result.error.issues;
    throw new ConfigError([
      ...issues.map((issue) => `${String(issue.path[0])}: ${issue.message}`),
      ...runnerMissing,
      ...gatewayMissing,
      ...relayMissing,
      ...relayWrong,
      ...runnerPool,
      ...appDocumentsWrong,
      ...sandboxLinksWrong,
      ...emailMissing,
      ...gitHubSignInMissing,
      ...(github.ok ? [] : github.problems),
      ...(webhookSecret.ok ? [] : [webhookSecret.problem]),
      ...(sandboxHosts.ok ? [] : sandboxHosts.problems),
      ...(githubApiUrl.ok ? [] : [githubApiUrl.problem]),
    ]);
  }
  const parsed = result.data;
  const {
    RUNNER_SECRET: secret,
    RUNNER_SECRET_PREVIOUS: previousSecret,
    PASS_PRIVATE_KEY: passPrivateKey,
    SESSION_SECRETS_KEY: sessionSecretsKey,
    GATEWAY_SECRET: gatewaySecret,
    SESSION_GATEWAY_URL: addressTemplate,
    APP_DOCUMENTS_URL: appDocumentsTemplate,
    SANDBOX_LINKS_URL: sandboxLinksTemplate,
    RELAY_SECRET: relaySecret,
    RELAY_URL: relayUrl,
    RELAY_INTERNAL_URL: relayInternalUrl,
    RESEND_API_KEY: resendApiKey,
    EMAIL_FROM: emailFrom,
    GITHUB_SIGN_IN_CLIENT_ID: gitHubSignInId,
    GITHUB_SIGN_IN_CLIENT_SECRET: gitHubSignInSecret,
  } = parsed;
  return {
    databaseUrl: parsed.DATABASE_URL,
    authSecret: parsed.BETTER_AUTH_SECRET,
    publicUrl: parsed.PUBLIC_URL,
    host: parsed.API_HOST ?? DEFAULT_HOST,
    port: parsed.PORT ?? DEFAULT_PORT,
    trustedProxies: parsed.TRUSTED_PROXIES ?? [],
    region: parsed.REGION ?? DEFAULT_REGION,
    allowedEmailDomains: parsed.ALLOWED_EMAIL_DOMAINS ?? null,
    google: { clientId: parsed.GOOGLE_CLIENT_ID, clientSecret: parsed.GOOGLE_CLIENT_SECRET },
    githubSignIn:
      gitHubSignInId !== undefined && gitHubSignInSecret !== undefined
        ? { clientId: gitHubSignInId.trim(), clientSecret: gitHubSignInSecret.trim() }
        : null,
    github: github.app,
    githubApiUrl: githubApiUrl.url,
    githubPublicCatalogToken: parsed.GITHUB_PUBLIC_CATALOG_TOKEN ?? null,
    githubWebhookSecret: webhookSecret.secret,
    runner:
      secret !== undefined && passPrivateKey !== undefined && sessionSecretsKey !== undefined
        ? {
            secrets: previousSecret === undefined ? [secret] : [secret, previousSecret],
            passPrivateKey,
            sessionSecretsKey,
            pool: {
              maxSessionsPerWorkspace: parsed.SHARED_POOL_MAX_SESSIONS ?? DEFAULT_POOL_MAX_SESSIONS,
              startWaitSeconds:
                (parsed.SHARED_POOL_START_WAIT_MINUTES ?? DEFAULT_POOL_START_WAIT_MINUTES) * 60,
              leaseSeconds: parsed.RUNNER_LEASE_SECONDS ?? DEFAULT_LEASE_SECONDS,
            },
          }
        : null,
    gateway:
      gatewaySecret !== undefined && addressTemplate !== undefined
        ? {
            secret: gatewaySecret,
            addressTemplate,
            appDocumentsTemplate: appDocumentsTemplate ?? null,
            sandboxLinksTemplate: sandboxLinksTemplate ?? null,
          }
        : null,
    relay:
      relaySecret !== undefined && relayUrl !== undefined && relayInternalUrl !== undefined
        ? {
            secret: relaySecret,
            url: relayUrl,
            internalUrl: relayInternalUrl,
            internalIdToken: parsed.RELAY_INTERNAL_ID_TOKEN ?? null,
            runDoorProblem: runDoorProblemOf(relayUrl, sandboxHosts),
          }
        : null,
    email:
      resendApiKey !== undefined && emailFrom !== undefined
        ? { resendApiKey, from: emailFrom }
        : null,
    connectionSecretsKey: parsed.CONNECTION_SECRETS_KEY ?? null,
    slackPublicUrl: parsed.SLACK_PUBLIC_URL ?? parsed.PUBLIC_URL,
    sandboxHosts: sandboxHosts.hosts,
    relayLoopback: parsed.RELAY_ALLOW_LOOPBACK === 'true',
    mcpOAuthClients: parsed.MCP_OAUTH_CLIENTS ?? [],
  };
}

/**
 * Why the demo seed (`src/seed.ts`) may not write to the database `databaseUrl` names, or null
 * when it may: only a PGlite folder on this machine, never Postgres (even on localhost, which may
 * be a tunnel to a shared one), and never memory, which the seed's process would take with it.
 */
export function seedRefusal(databaseUrl: string): string | null {
  if (!databaseUrl.startsWith('pglite:')) {
    return 'The demo seed writes only to a local PGlite folder (DATABASE_URL=pglite:<folder>), never to Postgres.';
  }
  const location = databaseUrl.slice('pglite:'.length);
  if (location === '' || location === 'memory') {
    return 'The demo seed needs a PGlite folder (DATABASE_URL=pglite:<folder>): a database in memory ends with the seed.';
  }
  return null;
}

/**
 * The hosts the demo seed asks for a running API, `host` being its own `API_HOST`: both loopbacks
 * whatever that says, since the API may run with other settings than the seed's, then `host`
 * itself when it is one address or name. `0.0.0.0` and `::` are every address, loopback included.
 */
export function seedProbeHosts(host: string): string[] {
  const everyAddress = host === '0.0.0.0' || host === '::';
  return [...new Set(['127.0.0.1', '::1', ...(everyAddress ? [] : [host])])];
}
