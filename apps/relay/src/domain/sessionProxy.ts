import { LIMITS } from './limits.js';

/**
 * Pure domain rules for the run door's session credential proxy:
 *
 * - Claude model proxy: `/model/claude/v1/*` -> `https://api.anthropic.com/v1/*`
 * - Codex model proxy: `/model/codex/v1/*` -> `https://api.openai.com/v1/*`
 * - Git Smart HTTP proxy: `/git/{owner}/{repo}[.git]/(info/refs|git-upload-pack|git-receive-pack)`
 * - GitHub REST & GraphQL API proxy: `/api/v3/*` & `/api/graphql`
 *
 * Pure module: no Node builtins, no packages, no machine globals (`boundary.test.ts`).
 */

export type ModelHarness = 'claude' | 'codex';
export type GitEndpoint = 'info/refs' | 'git-upload-pack' | 'git-receive-pack';

export type SessionUpstreams = {
  anthropic: string;
  openai: string;
  githubGit: string;
  githubApi: string;
};

export const DEFAULT_SESSION_UPSTREAMS: SessionUpstreams = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com',
  githubGit: 'https://github.com',
  githubApi: 'https://api.github.com',
};

export type ModelProxyRoute = {
  kind: 'model';
  harness: ModelHarness;
  upstreamPath: string;
  search: string;
};

export type GitProxyRoute = {
  kind: 'git';
  repository: string;
  endpoint: GitEndpoint;
  query: string;
};

export type GitHubRestProxyRoute = {
  kind: 'github-rest';
  upstreamPath: string;
  search: string;
  /** Non-null when the path targets `/repos/{owner}/{repo}(/...)?`, enforcing repo isolation. */
  scopedRepo: string | null;
};

export type GitHubGraphqlProxyRoute = {
  kind: 'github-graphql';
  upstreamPath: '/graphql';
  search: string;
};

export type MatchedSessionProxyRoute =
  | ModelProxyRoute
  | GitProxyRoute
  | GitHubRestProxyRoute
  | GitHubGraphqlProxyRoute;

export type ParsedSessionProxyRoute =
  | MatchedSessionProxyRoute
  | { kind: 'invalid' }
  | { kind: 'method_not_allowed'; allow: string }
  | { kind: 'not_found' };

/** Raised by the streaming proxy when an incoming chunked request body passes its door cap. */
export class RequestBodyTooLarge extends Error {
  constructor() {
    super('The request body is larger than the relay reads.');
    this.name = 'RequestBodyTooLarge';
  }
}

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const ENCODED_TRAVERSAL = /%(?:00|2e|2f|5c)/i;
const REPO_SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/;
const MCP_PATH = /^\/mcp\/[^/]+$/;
const GIT_PATH = /^\/git\/([^/]+)\/([^/]+)\/(info\/refs|git-upload-pack|git-receive-pack)$/;
const GITHUB_REPOS_PREFIX = /^\/repos(?:\/|$)/i;
const GITHUB_REPOS_SCOPED = /^\/repos\/([^/]+)\/([^/]+)(?:\/|$)/i;

const MODEL_METHODS = new Set(['GET', 'POST', 'DELETE', 'PUT', 'PATCH']);
const MODEL_ALLOW = 'GET, POST, PUT, PATCH, DELETE';
const GITHUB_REST_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const GITHUB_REST_ALLOW = 'GET, HEAD, POST, PUT, PATCH, DELETE';
const GIT_INFO_REFS_QUERIES = new Set(['?service=git-upload-pack', '?service=git-receive-pack']);

/**
 * Rejects raw pathnames that could smuggle path traversal, scheme confusion, or prefix bypasses:
 * - Must start with a single `/` (never `//`).
 * - No NUL or ASCII control characters (`0x00-0x1f`, `0x7f`).
 * - No backslashes (`\`) or empty double-slash segments (`//`).
 * - No dot segments (`/.` or `/..`).
 * - No percent-encoded NUL, `.`, `/`, or `\` (`%00`, `%2e`, `%2f`, `%5c`, case-insensitive).
 */
export function hasUnsafeRawPath(rawPathname: string): boolean {
  if (!rawPathname.startsWith('/') || rawPathname.includes('//')) return true;
  if (CONTROL_CHARS.test(rawPathname)) return true;
  if (rawPathname.includes('\\')) return true;
  if (ENCODED_TRAVERSAL.test(rawPathname)) return true;
  for (const segment of rawPathname.split('/')) {
    if (segment === '.' || segment === '..') return true;
  }
  return false;
}

/** Whether `rawPathname` targets one of the session proxy's route prefixes. */
export function isSessionProxyPath(rawPathname: string): boolean {
  return (
    rawPathname.startsWith('/model/') ||
    rawPathname.startsWith('/git/') ||
    rawPathname === '/api/v3' ||
    rawPathname.startsWith('/api/v3/') ||
    rawPathname === '/api/graphql'
  );
}

/**
 * Validates and parses `{owner}/{repo}[.git]` for Git Smart HTTP routes.
 * Strips a single optional trailing `.git` from `rawRepo`, and requires strict GitHub segment
 * characters (`^[A-Za-z0-9._-]+$`, never `.` or `..`, never starting with `.`).
 */
function parseGitRepository(owner: string, rawRepo: string): string | null {
  const repo = rawRepo.endsWith('.git') ? rawRepo.slice(0, -4) : rawRepo;
  if (!REPO_SEGMENT.test(owner) || !REPO_SEGMENT.test(repo)) return null;
  return `${owner}/${repo}`;
}

/** Parses and validates a run-door session proxy request before auth or upstream routing. */
export function parseSessionProxyRoute(
  method: string,
  rawPathname: string,
  rawSearch = '',
): ParsedSessionProxyRoute {
  if (hasUnsafeRawPath(rawPathname) || CONTROL_CHARS.test(rawSearch)) {
    return { kind: 'invalid' };
  }
  const upperMethod = method.toUpperCase();

  // 1. Model proxy: /model/claude/v1/* and /model/codex/v1/*
  if (rawPathname.startsWith('/model/')) {
    let harness: ModelHarness | null = null;
    let prefix = '';
    if (rawPathname.startsWith('/model/claude/v1/')) {
      harness = 'claude';
      prefix = '/model/claude';
    } else if (rawPathname.startsWith('/model/codex/v1/')) {
      harness = 'codex';
      prefix = '/model/codex';
    }
    if (harness === null) return { kind: 'not_found' };
    const upstreamPath = rawPathname.slice(prefix.length);
    if (upstreamPath === '/v1/') return { kind: 'not_found' };
    if (!MODEL_METHODS.has(upperMethod)) {
      return { kind: 'method_not_allowed', allow: MODEL_ALLOW };
    }
    return { kind: 'model', harness, upstreamPath, search: rawSearch };
  }

  // 2. Git Smart HTTP proxy: /git/{owner}/{repo}[.git]/(info/refs|git-upload-pack|git-receive-pack)
  if (rawPathname.startsWith('/git/')) {
    const match = GIT_PATH.exec(rawPathname);
    if (match === null) return { kind: 'not_found' };
    const owner = match[1] ?? '';
    const rawRepo = match[2] ?? '';
    const endpoint = match[3];
    if (
      endpoint !== 'info/refs' &&
      endpoint !== 'git-upload-pack' &&
      endpoint !== 'git-receive-pack'
    ) {
      return { kind: 'not_found' };
    }
    const repository = parseGitRepository(owner, rawRepo);
    if (repository === null) return { kind: 'invalid' };
    if (endpoint === 'info/refs') {
      if (upperMethod !== 'GET') return { kind: 'method_not_allowed', allow: 'GET' };
      if (!GIT_INFO_REFS_QUERIES.has(rawSearch)) return { kind: 'invalid' };
      return { kind: 'git', repository, endpoint, query: rawSearch };
    }
    if (upperMethod !== 'POST') return { kind: 'method_not_allowed', allow: 'POST' };
    if (rawSearch !== '') return { kind: 'invalid' };
    return { kind: 'git', repository, endpoint, query: '' };
  }

  // 3. GitHub REST API proxy: /api/v3 and /api/v3/*
  if (rawPathname === '/api/v3' || rawPathname.startsWith('/api/v3/')) {
    if (!GITHUB_REST_METHODS.has(upperMethod)) {
      return { kind: 'method_not_allowed', allow: GITHUB_REST_ALLOW };
    }
    const upstreamPath = rawPathname === '/api/v3' ? '/' : rawPathname.slice('/api/v3'.length);
    let scopedRepo: string | null = null;
    if (GITHUB_REPOS_PREFIX.test(upstreamPath)) {
      const repoMatch = GITHUB_REPOS_SCOPED.exec(upstreamPath);
      if (repoMatch === null) return { kind: 'invalid' };
      const owner = repoMatch[1] ?? '';
      const repo = repoMatch[2] ?? '';
      if (!REPO_SEGMENT.test(owner) || !REPO_SEGMENT.test(repo)) return { kind: 'invalid' };
      scopedRepo = `${owner}/${repo}`;
    }
    return { kind: 'github-rest', upstreamPath, search: rawSearch, scopedRepo };
  }

  // 4. GitHub GraphQL API proxy: POST /api/graphql
  if (rawPathname === '/api/graphql') {
    if (upperMethod !== 'POST') return { kind: 'method_not_allowed', allow: 'POST' };
    return { kind: 'github-graphql', upstreamPath: '/graphql', search: rawSearch };
  }

  return { kind: 'not_found' };
}

/**
 * Static access log route template for the run door: never includes a server name, repository,
 * file path, or query string.
 */
export function runDoorRoute(path: string): string {
  if (hasUnsafeRawPath(path)) return 'unknown';
  if (MCP_PATH.test(path)) return '/mcp/{server}';
  if (path.startsWith('/model/claude/v1/') && path.length > '/model/claude/v1/'.length) {
    return '/model/claude/v1/*';
  }
  if (path.startsWith('/model/codex/v1/') && path.length > '/model/codex/v1/'.length) {
    return '/model/codex/v1/*';
  }
  const gitMatch = GIT_PATH.exec(path);
  if (gitMatch !== null && parseGitRepository(gitMatch[1] ?? '', gitMatch[2] ?? '') !== null) {
    return '/git/{repo}';
  }
  if (path === '/api/v3' || path.startsWith('/api/v3/')) return '/api/v3/*';
  if (path === '/api/graphql') return '/api/graphql';
  return 'unknown';
}

/** Maximum incoming request body size for a run-door pathname. */
export function runDoorMaxBytes(pathname: string): number {
  if (pathname.startsWith('/mcp/')) return LIMITS.messageBytes;
  if (pathname.startsWith('/git/')) return LIMITS.gitBodyBytes;
  if (
    pathname.startsWith('/model/') ||
    pathname === '/api/v3' ||
    pathname.startsWith('/api/v3/') ||
    pathname === '/api/graphql'
  ) {
    return LIMITS.sessionProxyBodyBytes;
  }
  return LIMITS.initializeBytes;
}

/** Maximum upstream response body size for a matched session proxy route. */
export function routeMaxResponseBytes(route: MatchedSessionProxyRoute): number {
  return route.kind === 'git' ? LIMITS.gitResponseBytes : LIMITS.sessionProxyResponseBytes;
}

// --- Pure RFC 4648 base64 codec (no Node Buffer, pure domain layer) ---

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = new Int16Array(128).fill(-1);
for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(index)] = index;
}

/** Encodes a UTF-8 string to standard padded base64. */
export function encodeBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = has2 ? (bytes[i + 2] ?? 0) : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triple >> 18) & 0x3f];
    out += BASE64_ALPHABET[(triple >> 12) & 0x3f];
    out += has1 ? BASE64_ALPHABET[(triple >> 6) & 0x3f] : '=';
    out += has2 ? BASE64_ALPHABET[triple & 0x3f] : '=';
  }
  return out;
}

/** Decodes standard padded base64 to a UTF-8 string, or null when malformed. */
export function decodeBase64Utf8(encoded: string): string | null {
  if (encoded.length === 0 || encoded.length % 4 !== 0) return null;
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  const byteLength = (encoded.length / 4) * 3 - padding;
  const out = new Uint8Array(byteLength);
  let writeAt = 0;
  for (let i = 0; i < encoded.length; i += 4) {
    const c0 = encoded.charCodeAt(i);
    const c1 = encoded.charCodeAt(i + 1);
    const c2 = encoded.charCodeAt(i + 2);
    const c3 = encoded.charCodeAt(i + 3);
    const isLast = i + 4 === encoded.length;
    const v0 = c0 < 128 ? (BASE64_LOOKUP[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (BASE64_LOOKUP[c1] ?? -1) : -1;
    const pad2 = isLast && padding === 2 && c2 === 61;
    const pad3 = isLast && padding >= 1 && c3 === 61;
    const v2 = pad2 ? 0 : c2 < 128 ? (BASE64_LOOKUP[c2] ?? -1) : -1;
    const v3 = pad3 ? 0 : c3 < 128 ? (BASE64_LOOKUP[c3] ?? -1) : -1;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null;
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[writeAt] = (triple >> 16) & 0xff;
    writeAt += 1;
    if (!pad2) {
      out[writeAt] = (triple >> 8) & 0xff;
      writeAt += 1;
    }
    if (!pad3) {
      out[writeAt] = triple & 0xff;
      writeAt += 1;
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(out);
  } catch {
    return null;
  }
}

/** Builds the upstream GitHub Smart HTTP Basic authorization header value. */
export function gitBasicAuthHeader(gitToken: string): string {
  return `Basic ${encodeBase64Utf8(`x-access-token:${gitToken}`)}`;
}

// --- Client relay token extraction ---

const BEARER_AUTH = /^Bearer\s+(\S+)$/i;
const TOKEN_AUTH = /^token\s+(\S+)$/i;
const BASIC_AUTH = /^Basic\s+(\S+)$/i;

/** Extracts the client's relay run token from request headers according to the route's auth scheme. */
export function extractSessionToken(
  route: MatchedSessionProxyRoute,
  headers: Headers,
): string | null {
  const auth = headers.get('authorization')?.trim() ?? '';
  switch (route.kind) {
    case 'model': {
      const bearer = BEARER_AUTH.exec(auth)?.[1];
      if (bearer !== undefined) return bearer;
      if (route.harness === 'claude') {
        const apiKey = headers.get('x-api-key')?.trim() ?? '';
        if (apiKey !== '' && !/\s/.test(apiKey)) return apiKey;
      }
      return null;
    }
    case 'git': {
      const bearer = BEARER_AUTH.exec(auth)?.[1];
      if (bearer !== undefined) return bearer;
      const basic = BASIC_AUTH.exec(auth)?.[1];
      if (basic === undefined) return null;
      const decoded = decodeBase64Utf8(basic);
      if (decoded === null) return null;
      const colon = decoded.indexOf(':');
      if (colon === -1) return null;
      const password = decoded.slice(colon + 1);
      return password !== '' ? password : null;
    }
    case 'github-rest':
    case 'github-graphql': {
      const bearer = BEARER_AUTH.exec(auth)?.[1];
      if (bearer !== undefined) return bearer;
      const token = TOKEN_AUTH.exec(auth)?.[1];
      return token ?? null;
    }
  }
}

// --- Header sanitization & forwarding allowlists ---

const ALWAYS_STRIPPED_REQUEST = new Set([
  'authorization',
  'x-api-key',
  'cookie',
  'host',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'x-serverless-authorization',
  'x-request-id',
  'pragma',
  'cache-control',
]);

const STRIPPED_REQUEST_PREFIXES = ['proxy-', 'x-forwarded-', 'cf-'] as const;

const COMMON_ALLOWED_REQUEST = new Set([
  'content-type',
  'content-encoding',
  'content-length',
  'accept',
  'accept-encoding',
  'accept-language',
  'user-agent',
]);

const CLAUDE_ALLOWED_REQUEST = new Set([
  'anthropic-version',
  'anthropic-beta',
  'anthropic-dangerous-direct-browser-access',
  'x-app',
]);

const CODEX_ALLOWED_REQUEST = new Set([
  'openai-beta',
  'originator',
  'session_id',
  'conversation_id',
  'version',
]);

const GIT_ALLOWED_REQUEST = new Set(['git-protocol']);

const GITHUB_ALLOWED_REQUEST = new Set([
  'x-github-api-version',
  'if-none-match',
  'if-modified-since',
  'if-match',
  'if-unmodified-since',
  'range',
  'graphql-features',
  'x-github-next-global-id',
]);

const SAFE_HEADER_NAME = /^[a-z0-9_-]{1,64}$/;
const HEADER_CONTROL = /[\r\n\x00]/;
const DIGITS_ONLY = /^\d+$/;

function connectionNamedHeaders(headers: Iterable<[string, string]>): Set<string> {
  const named = new Set<string>();
  for (const [name, value] of headers) {
    if (name.toLowerCase() !== 'connection') continue;
    for (const token of value.split(',')) {
      const lower = token.trim().toLowerCase();
      if (lower !== '') named.add(lower);
    }
  }
  return named;
}

function isAllowedRequestHeader(route: MatchedSessionProxyRoute, lower: string): boolean {
  if (!SAFE_HEADER_NAME.test(lower)) return false;
  if (ALWAYS_STRIPPED_REQUEST.has(lower)) return false;
  if (STRIPPED_REQUEST_PREFIXES.some((prefix) => lower.startsWith(prefix))) return false;
  if (COMMON_ALLOWED_REQUEST.has(lower)) return true;
  switch (route.kind) {
    case 'model':
      if (lower.startsWith('x-stainless-')) return true;
      return route.harness === 'claude'
        ? CLAUDE_ALLOWED_REQUEST.has(lower)
        : CODEX_ALLOWED_REQUEST.has(lower);
    case 'git':
      return GIT_ALLOWED_REQUEST.has(lower);
    case 'github-rest':
    case 'github-graphql':
      return GITHUB_ALLOWED_REQUEST.has(lower);
  }
}

/**
 * Produces the sanitized outgoing request headers for `route`. Strips all client credentials,
 * hop-by-hop headers, forwarding/edge headers, and anything outside the route's allowlist.
 */
export function sanitizeRequestHeaders(
  route: MatchedSessionProxyRoute,
  incoming: Headers,
  method: string,
): Record<string, string> {
  const connNamed = connectionNamedHeaders(incoming.entries());
  const upperMethod = method.toUpperCase();
  const entries: Array<[string, string]> = [];
  for (const [name, value] of incoming.entries()) {
    const lower = name.toLowerCase();
    if (connNamed.has(lower)) continue;
    if (!isAllowedRequestHeader(route, lower)) continue;
    if (HEADER_CONTROL.test(value)) continue;
    if (lower === 'content-length') {
      if (upperMethod === 'GET' || upperMethod === 'HEAD') continue;
      if (!DIGITS_ONLY.test(value.trim())) continue;
    }
    entries.push([lower, value]);
  }
  return Object.fromEntries(entries);
}

const ALWAYS_STRIPPED_RESPONSE = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'set-cookie',
  'www-authenticate',
  'x-request-id',
]);

/**
 * Sanitizes upstream response headers: strips hop-by-hop headers, `proxy-*`, `set-cookie`,
 * `www-authenticate`, `x-request-id` (so the relay's own request id stays authoritative), and
 * `location` (handled explicitly by redirect policy). On `/git/*`, also strips `content-length`
 * so responses stream chunked cleanly past 32 MiB.
 */
export function sanitizeResponseHeaders(
  route: MatchedSessionProxyRoute,
  upstream: ReadonlyArray<readonly [string, string]>,
): Headers {
  const connNamed = connectionNamedHeaders(
    upstream.map(([name, value]): [string, string] => [name, value]),
  );
  const out = new Headers();
  for (const [name, value] of upstream) {
    const lower = name.toLowerCase();
    if (ALWAYS_STRIPPED_RESPONSE.has(lower) || connNamed.has(lower)) continue;
    if (lower.startsWith('proxy-')) continue;
    if (lower === 'location') continue;
    if (route.kind === 'git' && lower === 'content-length') continue;
    if (HEADER_CONTROL.test(value)) continue;
    out.append(lower, value);
  }
  return out;
}

// --- GitHub REST redirect policy ---

const ALLOWED_GITHUB_DOWNLOAD_HOSTS = new Set([
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
  'codeload.github.com',
]);

const ACTIONS_DOWNLOAD_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.actions\.githubusercontent\.com$/;

/** Whether `url` is a known GitHub external signed-download host (safe for unauthenticated 302). */
export function isAllowedGitHubDownloadUrl(url: URL): boolean {
  if (url.protocol !== 'https:') return false;
  if (url.username !== '' || url.password !== '') return false;
  const host = url.hostname.toLowerCase();
  return ALLOWED_GITHUB_DOWNLOAD_HOSTS.has(host) || ACTIONS_DOWNLOAD_HOST.test(host);
}

/**
 * Evaluates a 3xx redirect (`status !== 304`) from the GitHub REST upstream:
 * - Same origin as `githubApiOrigin`: rewrites `Location` to `/api/v3...` (refusing unsafe paths).
 * - `302` to a known GitHub external signed download host: passes `Location` through untouched.
 * - Anything else: returns `null` (caller refuses with `502`).
 */
export function rewriteGitHubRedirectLocation(
  status: number,
  rawLocation: string | null,
  upstreamUrl: string,
  githubApiOrigin: string,
): string | null {
  if (rawLocation === null || rawLocation.trim() === '' || HEADER_CONTROL.test(rawLocation)) {
    return null;
  }
  const trimmed = rawLocation.trim();
  let target: URL;
  try {
    target = new URL(trimmed, upstreamUrl);
  } catch {
    return null;
  }
  if (target.origin === githubApiOrigin) {
    if (target.username !== '' || target.password !== '') return null;
    // Check raw path before URL normalization collapsed dot segments, backslashes, or `%2e`/`%2f`/`%5c`.
    const afterScheme = trimmed.indexOf('://');
    const pathStart = afterScheme === -1 ? 0 : trimmed.indexOf('/', afterScheme + 3);
    const rawPathAndQuery = pathStart === -1 ? '/' : trimmed.slice(pathStart);
    const rawPath = rawPathAndQuery.split(/[?#]/)[0] ?? '/';
    const normalizedRawPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    if (
      hasUnsafeRawPath(normalizedRawPath) ||
      hasUnsafeRawPath(target.pathname) ||
      CONTROL_CHARS.test(target.search)
    ) {
      return null;
    }
    return target.pathname === '/'
      ? `/api/v3${target.search}`
      : `/api/v3${target.pathname}${target.search}`;
  }
  if (status === 302 && isAllowedGitHubDownloadUrl(target)) {
    return target.toString();
  }
  return null;
}
