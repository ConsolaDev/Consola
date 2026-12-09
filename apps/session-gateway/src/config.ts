import { SANDBOX_LINK_PLACEHOLDER } from './domain/sandboxLinks.js';
import { hostSuffixOf, SESSION_PLACEHOLDER } from './domain/sessionHost.js';

/**
 * The gateway's configuration, from the environment. It is a pure parser: it reads no file and
 * touches nothing, and no problem it names quotes the secret.
 */
export type GatewayConfig = {
  /** `GATEWAY_SECRET`: what the gateway presents to the API's gateway routes. Never logged. */
  secret: string;
  /** `API_URL`: the API's origin, `http://127.0.0.1:3100` in development. */
  apiUrl: string;
  /**
   * `SESSION_GATEWAY_URL`, the same template the API names sessions' addresses with, and the host
   * name every one ends with, read from it (`.sessions.localhost`).
   */
  addressTemplate: string;
  hostSuffix: string;
  /** `PASS_PUBLIC_KEY`: the public half of the API's pass key, a JSON Web Key on one line. */
  passPublicKey: Record<string, unknown>;
  /**
   * Saved MCP app documents (42.45, CON-213), or null when the gateway serves none:
   * `APP_DOCUMENTS_URL`, the API's own, whose host after `{session}` is the suffix every session's
   * app origin ends with (`.apps.localhost`), never the sessions'; and `WEB_URL`, the web app's
   * origin (the API's `PUBLIC_URL`), the one page that may frame a document. Both, or neither.
   */
  appDocuments: { template: string; hostSuffix: string; webOrigin: string } | null;
  /**
   * Sandbox links (42.49, CON-217), or null when the gateway serves none: `SANDBOX_LINKS_URL`, the
   * API's own, whose host after `{link}` is the suffix every link's origin ends with
   * (`.links.localhost`), never the sessions' or the app documents'; and `WEB_URL`, the web app's
   * origin, where a visit with no cookie is sent to be granted one.
   */
  links: { template: string; hostSuffix: string; webOrigin: string } | null;
  /**
   * `FORWARDED_HOST_HEADER`, lowercase: the header a proxy in front of the gateway always sets to
   * the host the browser asked for, overwriting whatever the client sent (Cloudflare's Worker in
   * front of Cloud Run, where `Host` is the service's own run.app name). When set, the gateway reads
   * a request's host from it alone, never from `Host`, and a request without it names no session.
   * Null when unset: the host is `Host`'s.
   */
  forwardedHostHeader: string | null;
  /** `PORT` (3200 when unset) and `HOST` (`127.0.0.1` when unset): where the gateway listens. */
  port: number;
  host: string;
};

/** Where the API's `SESSION_GATEWAY_URL` expects the gateway in development. */
export const DEFAULT_PORT = 3200;
export const DEFAULT_HOST = '127.0.0.1';

export class ConfigError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`The configuration is not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/** What a header carries: printable ASCII and no space, since `Bearer <secret>` splits on one. */
const HEADER_SAFE = /^[\x21-\x7e]+$/;
/** A header's name, lowercase: an RFC 9110 token. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;
const MIN_SECRET_LENGTH = 32;

/**
 * Whether two hosts' suffixes (each starting with a dot) are one or one sits under the other: a
 * host under both would be read as either's, so one of them would never be reached.
 */
function nests(suffix: string, other: string | null): boolean {
  return other !== null && (suffix.endsWith(other) || other.endsWith(suffix));
}

/** An http(s) origin with no path, query or hash beyond a single `/`, returned without it. */
function originOf(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '' || url.username !== '') {
    return null;
  }
  return url.origin;
}

/** The JSON object `value` holds, or null. Never `JSON.parse`'s own words, which quote it. */
function jsonObjectOf(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** The configuration, or a `ConfigError` naming every problem at once. */
export function loadConfig(env: Record<string, string | undefined>): GatewayConfig {
  const problems: string[] = [];
  const value = (name: string) => env[name]?.trim() ?? '';

  const secret = env.GATEWAY_SECRET ?? '';
  if (secret === '') {
    problems.push('GATEWAY_SECRET: is required (the same value as the API’s GATEWAY_SECRET)');
  } else if (secret.length < MIN_SECRET_LENGTH || !HEADER_SAFE.test(secret)) {
    problems.push(
      'GATEWAY_SECRET: must be at least 32 printable characters with no spaces (openssl rand -base64 32 makes one)',
    );
  }

  const apiUrl = originOf(value('API_URL'));
  if (apiUrl === null) {
    problems.push(
      'API_URL: must be the API’s address, an http or https origin such as http://127.0.0.1:3100',
    );
  }

  const template = value('SESSION_GATEWAY_URL').replace(/\/$/, '');
  const hostSuffix = hostSuffixOf(template);
  if (hostSuffix === null) {
    problems.push(
      `SESSION_GATEWAY_URL: must be the API’s SESSION_GATEWAY_URL, an http or https origin whose host starts with ${SESSION_PLACEHOLDER}., such as http://${SESSION_PLACEHOLDER}.sessions.localhost:3200`,
    );
  }

  const passPublicKey = jsonObjectOf(value('PASS_PUBLIC_KEY'));
  if (
    passPublicKey === null ||
    passPublicKey.kty !== 'OKP' ||
    passPublicKey.crv !== 'Ed25519' ||
    typeof passPublicKey.x !== 'string' ||
    'd' in passPublicKey
  ) {
    problems.push(
      'PASS_PUBLIC_KEY: must be the public half of the API’s PASS_PRIVATE_KEY, a JSON Web Key on one line with no "d" (`pnpm --filter @consola/session-gateway pass-key:public` prints it from apps/cloud-api/.env)',
    );
  }

  const documentsTemplate = value('APP_DOCUMENTS_URL').replace(/\/$/, '');
  const linksTemplate = value('SANDBOX_LINKS_URL').replace(/\/$/, '');
  const webText = value('WEB_URL');
  const webOrigin = originOf(webText);
  let appDocuments: GatewayConfig['appDocuments'] = null;
  let links: GatewayConfig['links'] = null;
  if (documentsTemplate === '' && linksTemplate === '' && webText !== '') {
    problems.push(
      'APP_DOCUMENTS_URL: is required when WEB_URL is set: app documents need both (or SANDBOX_LINKS_URL, for sandbox links)',
    );
  }
  const documentsSuffix =
    documentsTemplate === '' ? null : hostSuffixOf(documentsTemplate, SESSION_PLACEHOLDER);
  if (documentsTemplate !== '') {
    if (documentsSuffix === null) {
      problems.push(
        `APP_DOCUMENTS_URL: must be the API’s APP_DOCUMENTS_URL, an http or https origin whose host starts with ${SESSION_PLACEHOLDER}., such as http://${SESSION_PLACEHOLDER}.apps.localhost:3200`,
      );
    } else if (documentsSuffix === hostSuffix) {
      problems.push(
        'APP_DOCUMENTS_URL: must name another host than SESSION_GATEWAY_URL: app documents need an origin of their own',
      );
    }
    if (documentsSuffix !== null && webOrigin !== null) {
      appDocuments = { template: documentsTemplate, hostSuffix: documentsSuffix, webOrigin };
    }
  }
  if (linksTemplate !== '') {
    const linksSuffix = hostSuffixOf(linksTemplate, SANDBOX_LINK_PLACEHOLDER);
    if (linksSuffix === null) {
      problems.push(
        `SANDBOX_LINKS_URL: must be the API’s SANDBOX_LINKS_URL, an http or https origin whose host starts with ${SANDBOX_LINK_PLACEHOLDER}., such as http://${SANDBOX_LINK_PLACEHOLDER}.links.localhost:3200`,
      );
    } else if (nests(linksSuffix, hostSuffix) || nests(linksSuffix, documentsSuffix)) {
      problems.push(
        'SANDBOX_LINKS_URL: must name another host than SESSION_GATEWAY_URL and APP_DOCUMENTS_URL, neither under nor above theirs: sandbox links need origins of their own',
      );
    } else if (webOrigin !== null && `.${new URL(webOrigin).hostname}`.endsWith(linksSuffix)) {
      problems.push(
        'SANDBOX_LINKS_URL: must not hold the web app’s host (WEB_URL) under it: a link’s page is the sandbox’s, never the web app’s',
      );
    } else if (webOrigin !== null) {
      links = { template: linksTemplate, hostSuffix: linksSuffix, webOrigin };
    }
  }
  if ((documentsTemplate !== '' || linksTemplate !== '') && webOrigin === null) {
    problems.push(
      'WEB_URL: must be the web app’s origin (the API’s PUBLIC_URL), an http or https origin such as http://localhost:5175: the one page that may frame an app document, and where a sandbox link sends a visit to be granted one',
    );
  }

  const portText = value('PORT');
  const port = portText === '' ? DEFAULT_PORT : Number(portText);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    problems.push('PORT: must be a whole number from 0 to 65535');
  }
  const host = value('HOST') || DEFAULT_HOST;

  const forwardedText = value('FORWARDED_HOST_HEADER').toLowerCase();
  if (forwardedText !== '' && !HEADER_NAME.test(forwardedText)) {
    problems.push(
      'FORWARDED_HOST_HEADER: must be the name of a header, such as x-consola-host, with no colon, space or value',
    );
  } else if (forwardedText === 'host') {
    problems.push(
      'FORWARDED_HOST_HEADER: must not be host: name the header the proxy in front of the gateway sets to the host the browser asked for, such as x-consola-host, or leave it unset to read Host',
    );
  }

  if (problems.length > 0) throw new ConfigError(problems);
  return {
    secret,
    apiUrl: apiUrl as string,
    addressTemplate: template,
    hostSuffix: hostSuffix as string,
    passPublicKey: passPublicKey as Record<string, unknown>,
    appDocuments,
    links,
    forwardedHostHeader: forwardedText === '' ? null : forwardedText,
    port,
    host,
  };
}
