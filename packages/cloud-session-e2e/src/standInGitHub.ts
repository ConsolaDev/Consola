// @effect-diagnostics nodeBuiltinImport:off - It is a server on this machine's loopback.
// @effect-diagnostics globalDate:off - Its tokens expire from the wall clock, as GitHub's.
/**
 * Stand-ins on loopback for the upstream services `cloud-api` and `apps/relay` call in the
 * end-to-end test:
 *
 * - GitHub REST API (`GITHUB_API_URL` and `RELAY_GITHUB_API_URL`):
 *   - `POST /app/installations/:id/access_tokens`, with the app's own RS256 JWT: mints a made-up
 *     `ghs_` token scoped to the asked repositories and permissions (for GitHub's hour, or the
 *     `tokenLifetimeMs` a test names).
 *   - `GET /app/installations/:id`, with the app's own token: what the installation granted
 *     (`contents`, `pull_requests` and `workflows` at `write`, and `metadata: read`).
 *   - `GET /installation/repositories`, with a token it minted: `sprocket/catalog-portal`.
 *   - `GET /repos/sprocket/catalog-portal/pulls`, with a session token it minted (`Bearer`):
 *     records the call and returns a made-up pull request list, so the test verifies GitHub REST
 *     API requests proxied through `apps/relay`.
 *   - `POST /graphql`, with a session token it minted (`Bearer`): records the call and returns a
 *     made-up GraphQL response, verifying `gh` GraphQL requests proxied through `apps/relay`.
 * - Git Smart HTTP (`RELAY_GITHUB_GIT_URL`), on its own loopback port:
 *   - `GET /sprocket/catalog-portal.git/info/refs?service=git-upload-pack`, with Basic auth
 *     `x-access-token:<minted session token>`: records the call and returns a Git Smart HTTP
 *     ref advertisement, verifying Git Smart HTTP requests proxied through `apps/relay`.
 * - Anthropic Messages API (`startStandInAnthropic`, `RELAY_ANTHROPIC_URL`), on its own loopback
 *   port:
 *   - `POST /v1/messages`, with `x-api-key: <expectedApiKey>` and no `authorization` header:
 *     records the call and returns a stub message response, verifying Claude model requests proxied
 *     through `apps/relay` inject the workspace's model key and leak no relay token upstream.
 * - OpenAI Responses API (`startStandInOpenAI`, `RELAY_OPENAI_URL`), on its own loopback port:
 *   - `POST /v1/responses`, with `authorization: Bearer <expectedApiKey>` and no `x-api-key`
 *     header: records the call and returns a stub JSON or SSE response, verifying Codex model
 *     requests proxied through `apps/relay` inject the workspace's Codex key and leak no relay
 *     token upstream.
 * - Runner API tap (`startRunnerApiTap`), a transparent loopback HTTP proxy between the runner and
 *   `cloud-api` that captures every `/api/runner/*` HTTP response header and body for secret checks.
 *
 * Every refusal is kept (`refused`), and so is every token minted (`mints`), for the test's
 * secret check. Every id and token is made up.
 */
import { generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { join } from 'node:path';

/** The installation of Consola's GitHub App the workspace holds: `sprocket`'s. */
export const STAND_IN_INSTALLATION = {
  id: 4_242_001,
  account: { id: 9_042_001, login: 'sprocket', type: 'Organization' },
} as const;

/** The one repository the installation covers. */
export const STAND_IN_REPOSITORY = { id: 4_242_101, fullName: 'sprocket/catalog-portal' } as const;

/** What the installation granted, as GitHub lists an installation's permissions. */
export const STAND_IN_GRANTED = {
  contents: 'write',
  pull_requests: 'write',
  workflows: 'write',
  metadata: 'read',
} as const;

/** The level the installation granted a permission at, by GitHub's name for it. */
const GRANTED = new Map<string, string>(Object.entries(STAND_IN_GRANTED));

/** GitHub's permission levels, lowest first: one grants every level below it. */
const LEVELS = ['read', 'write', 'admin'];

/**
 * Whether the installation grants `name` at `level` or a higher one, as GitHub and the app's
 * `grants` rank them. A level either side names that is not one of GitHub's grants nothing.
 */
const grantedAt = (name: string, level: string): boolean => {
  const have = LEVELS.indexOf(GRANTED.get(name) ?? '');
  const asked = LEVELS.indexOf(level);
  return have >= 0 && asked >= 0 && have >= asked;
};

/** How far ahead GitHub takes an app token's expiry: ten minutes. */
const APP_TOKEN_MAX_LIFETIME_MS = 10 * 60 * 1000;
/** The allowance for clock drift on an app token's times: a minute, as GitHub advises. */
const CLOCK_DRIFT_MS = 60 * 1000;

/** The GitHub App's settings the cloud app is given, its key the one the stand-in made. */
export type StandInGitHubApp = {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly slug: string;
  /** Where the app's private key is written (`GITHUB_APP_PRIVATE_KEY_PATH`). */
  readonly privateKeyPath: string;
  /** The key itself, as the file holds it, for the secret check. */
  readonly privateKeyPem: string;
};

/** A token the stand-in minted: for the app to list repositories, or for a session's work. */
export type StandInMint = {
  readonly token: string;
  /** Null for a token asked for no repositories: the app's own, to list them. */
  readonly repositoryIds: readonly number[] | null;
  readonly permissions: Readonly<Record<string, string>>;
};

/** A GitHub REST API call proxied through the relay and accepted by the stand-in. */
export type StandInRestCall = {
  readonly method: string;
  readonly pathname: string;
  readonly token: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
};

/** A GitHub GraphQL API call proxied through the relay and accepted by the stand-in. */
export type StandInGraphqlCall = {
  readonly method: string;
  readonly pathname: string;
  readonly token: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
};

/** A Git Smart HTTP call proxied through the relay and accepted by the stand-in. */
export type StandInGitCall = {
  readonly method: string;
  readonly pathname: string;
  readonly search: string;
  readonly token: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
};

export type StandInGitHub = {
  /** Its REST API origin, for `GITHUB_API_URL` and `RELAY_GITHUB_API_URL`. */
  readonly url: string;
  /** Its Git Smart HTTP origin, for `RELAY_GITHUB_GIT_URL`. */
  readonly gitUrl: string;
  readonly app: StandInGitHubApp;
  /** Every token it minted, in order. */
  readonly mints: readonly StandInMint[];
  /** Every proxied GitHub REST API call accepted, in order. */
  readonly restCalls: readonly StandInRestCall[];
  /** Every proxied GitHub GraphQL API call accepted, in order. */
  readonly graphqlCalls: readonly StandInGraphqlCall[];
  /** Every proxied Git Smart HTTP call accepted, in order. */
  readonly gitCalls: readonly StandInGitCall[];
  /** Every call either server refused, as `<method> <path> <status>`. */
  readonly refused: readonly string[];
  readonly close: () => Promise<void>;
};

/** A proxied Anthropic API call accepted by the stand-in. */
export type StandInAnthropicCall = {
  readonly method: string;
  readonly pathname: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
};

export type StandInAnthropic = {
  /** Its origin, for `RELAY_ANTHROPIC_URL`. */
  readonly url: string;
  /** Every accepted request, in order. */
  readonly calls: readonly StandInAnthropicCall[];
  /** Every call it refused, as `<method> <path> <status>`. */
  readonly refused: readonly string[];
  readonly close: () => Promise<void>;
};

/** A proxied OpenAI API call accepted by the stand-in. */
export type StandInOpenAICall = {
  readonly method: string;
  readonly pathname: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
};

export type StandInOpenAI = {
  /** Its origin, for `RELAY_OPENAI_URL`. */
  readonly url: string;
  /** Every accepted request, in order. */
  readonly calls: readonly StandInOpenAICall[];
  /** Every call it refused, as `<method> <path> <status>`. */
  readonly refused: readonly string[];
  readonly close: () => Promise<void>;
};

/** One HTTP response captured between the runner and `cloud-api`. */
export type CapturedRunnerResponse = {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
};

/** A transparent loopback HTTP proxy capturing every `/api/runner/*` response. */
export type RunnerApiTap = {
  readonly url: string;
  readonly responses: readonly CapturedRunnerResponse[];
  readonly close: () => Promise<void>;
};

/** How long a minted token lasts unless a test names another: GitHub's hour. */
const TOKEN_LIFETIME_MS = 60 * 60 * 1000;

/** What a test may change about the stand-in. */
export type StandInGitHubOptions = {
  /**
   * How long each token it mints lasts, from now: `TOKEN_LIFETIME_MS` unless named. Under the
   * cloud app's `GIT_TOKEN_REFRESH_SECONDS` (fifteen minutes), every renewal of a session's lease
   * mints a fresh one, so a test sees its token rotated.
   */
  readonly tokenLifetimeMs?: number | undefined;
};

const ACCESS_TOKENS = /^\/app\/installations\/(\d+)\/access_tokens$/;
const INSTALLATION = /^\/app\/installations\/(\d+)$/;

/** A token as GitHub spells an installation's: `ghs_` and 36 characters. Made up. */
const madeUpToken = () => `ghs_${randomBytes(18).toString('hex')}`;

/** The bearer token of a request, or null. */
const bearerOf = (request: IncomingMessage): string | null => {
  const header = request.headers.authorization ?? '';
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
};

/** The token from `Authorization: Basic base64(x-access-token:<token>)`, or null. */
const gitBasicTokenOf = (request: IncomingMessage): string | null => {
  const header = request.headers.authorization ?? '';
  if (!header.startsWith('Basic ')) return null;
  const decoded = Buffer.from(header.slice('Basic '.length), 'base64').toString('utf8');
  return decoded.startsWith('x-access-token:') ? decoded.slice('x-access-token:'.length) : null;
};

/** A JWT part's JSON object, or null when it is none. */
const jwtPart = (part: string): object | null => {
  try {
    const read: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return typeof read === 'object' && read !== null ? read : null;
  } catch {
    return null;
  }
};

/**
 * Whether `token` is the app's own: an RS256 JWT whose issuer is the app's client ID, issued no
 * later than now, not expired, expiring at most ten minutes ahead, and signed with the app's
 * private key.
 */
const isAppToken = (token: string | null, publicKey: KeyObject, clientId: string): boolean => {
  const [header, payload, signature, ...rest] = (token ?? '').split('.');
  if (header === undefined || payload === undefined || signature === undefined) return false;
  if (rest.length > 0) return false;
  const head = jwtPart(header);
  const claims = jwtPart(payload);
  if (head === null || claims === null) return false;
  if (!('alg' in head) || head.alg !== 'RS256') return false;
  if (!('iss' in claims) || claims.iss !== clientId) return false;
  if (!('iat' in claims) || typeof claims.iat !== 'number') return false;
  if (!('exp' in claims) || typeof claims.exp !== 'number') return false;
  const now = Date.now();
  // Issued no later than now, and not expired, but expiring at most ten minutes from now: each
  // bound of the future with a minute's allowance for clock drift.
  if (claims.iat * 1000 > now + CLOCK_DRIFT_MS) return false;
  if (claims.exp * 1000 <= now) return false;
  if (claims.exp * 1000 > now + APP_TOKEN_MAX_LIFETIME_MS + CLOCK_DRIFT_MS) return false;
  try {
    return verify(
      'sha256',
      Buffer.from(`${header}.${payload}`),
      publicKey,
      Buffer.from(signature, 'base64url'),
    );
  } catch {
    return false;
  }
};

/** What a mint's body asks for: repositories by id (none for the app's own), and permissions. */
type MintAsked = {
  readonly repositoryIds: readonly number[] | null;
  readonly permissions: Readonly<Record<string, string>>;
};

/** A mint's answer, as GitHub's: the repositories only when some were asked for. */
type MintAnswer = {
  readonly token: string;
  readonly expires_at: string;
  readonly permissions: Readonly<Record<string, string>>;
  readonly repository_selection: 'selected';
  repositories?: ReadonlyArray<{ readonly id: number; readonly full_name: string }>;
};

/** A mint's body, read as GitHub reads one, or null when it is not one. */
const readMint = (text: string): MintAsked | null => {
  let body: unknown;
  try {
    body = text === '' ? {} : JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof body !== 'object' || body === null) return null;
  const ids: unknown = 'repository_ids' in body ? body.repository_ids : undefined;
  const asked: unknown = 'permissions' in body ? body.permissions : {};
  const isId = (id: unknown): id is number => typeof id === 'number' && Number.isInteger(id);
  if (ids !== undefined && !(Array.isArray(ids) && ids.every(isId))) return null;
  if (typeof asked !== 'object' || asked === null) return null;
  const permissions: Record<string, string> = {};
  for (const [name, level] of Object.entries(asked)) {
    if (typeof level !== 'string') return null;
    permissions[name] = level;
  }
  return { repositoryIds: ids === undefined ? null : ids, permissions };
};

/**
 * Starts the stand-in on a free port of loopback, its app's private key made now and written to
 * `folder` (the test's own).
 */
export const startStandInGitHub = async (
  folder: string,
  options: StandInGitHubOptions = {},
): Promise<StandInGitHub> => {
  const tokenLifetimeMs = options.tokenLifetimeMs ?? TOKEN_LIFETIME_MS;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyPem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
  const privateKeyPath = join(folder, 'github-app.pem');
  writeFileSync(privateKeyPath, privateKeyPem, { mode: 0o600 });
  const app: StandInGitHubApp = {
    clientId: 'Iv23liSprocketE2eStandIn',
    clientSecret: 'sprocket-e2e-github-app-client-secret-0123456789',
    slug: 'consola-sprocket-e2e',
    privateKeyPath,
    privateKeyPem,
  };
  const mints: StandInMint[] = [];
  const restCalls: StandInRestCall[] = [];
  const graphqlCalls: StandInGraphqlCall[] = [];
  const gitCalls: StandInGitCall[] = [];
  const refused: string[] = [];

  const isSessionMint = (token: string | null): token is string =>
    token !== null && mints.some((mint) => mint.repositoryIds !== null && mint.token === token);

  const answer = (
    request: IncomingMessage,
    response: ServerResponse,
    status: number,
    body: unknown,
  ) => {
    if (status >= 400) refused.push(`${request.method ?? '?'} ${request.url ?? '?'} ${status}`);
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(body));
  };

  const handle = (request: IncomingMessage, response: ServerResponse, text: string) => {
    const { pathname } = new URL(request.url ?? '/', 'http://github.invalid');
    const method = request.method ?? 'GET';
    const notFound = () => answer(request, response, 404, { message: 'Not Found' });
    const badCredentials = () => answer(request, response, 401, { message: 'Bad credentials' });
    const bearer = bearerOf(request);

    const minting = ACCESS_TOKENS.exec(pathname);
    if (method === 'POST' && minting !== null) {
      if (!isAppToken(bearer, publicKey, app.clientId)) return badCredentials();
      if (Number(minting[1]) !== STAND_IN_INSTALLATION.id) return notFound();
      const asked = readMint(text);
      if (asked === null) {
        return answer(request, response, 400, { message: 'Problems parsing JSON' });
      }
      const { repositoryIds, permissions } = asked;
      const ungranted = Object.entries(permissions).some(
        ([name, level]) => !grantedAt(name, level),
      );
      const uncovered = (repositoryIds ?? []).some((id) => id !== STAND_IN_REPOSITORY.id);
      if (ungranted || uncovered) {
        return answer(request, response, 422, {
          message:
            'The permissions or repositories requested are not granted to this installation.',
        });
      }
      const token = madeUpToken();
      mints.push({ token, repositoryIds, permissions });
      const minted: MintAnswer = {
        token,
        expires_at: new Date(Date.now() + tokenLifetimeMs).toISOString(),
        permissions: { ...permissions, metadata: 'read' },
        repository_selection: 'selected',
      };
      // Asked for repositories, the answer lists them, as GitHub's does.
      if (repositoryIds !== null) {
        minted.repositories = repositoryIds.map((id) => ({
          id,
          full_name: STAND_IN_REPOSITORY.fullName,
        }));
      }
      return answer(request, response, 201, minted);
    }

    const reading = INSTALLATION.exec(pathname);
    if (method === 'GET' && reading !== null) {
      if (!isAppToken(bearer, publicKey, app.clientId)) return badCredentials();
      if (Number(reading[1]) !== STAND_IN_INSTALLATION.id) return notFound();
      return answer(request, response, 200, {
        id: STAND_IN_INSTALLATION.id,
        account: STAND_IN_INSTALLATION.account,
        repository_selection: 'selected',
        permissions: STAND_IN_GRANTED,
        suspended_at: null,
      });
    }

    if (method === 'GET' && pathname === '/installation/repositories') {
      if (bearer === null || !mints.some((mint) => mint.token === bearer)) return badCredentials();
      return answer(request, response, 200, {
        total_count: 1,
        repositories: [
          {
            id: STAND_IN_REPOSITORY.id,
            full_name: STAND_IN_REPOSITORY.fullName,
            private: true,
            html_url: `https://github.com/${STAND_IN_REPOSITORY.fullName}`,
          },
        ],
      });
    }

    if (method === 'GET' && pathname === `/repos/${STAND_IN_REPOSITORY.fullName}/pulls`) {
      if (!isSessionMint(bearer)) return badCredentials();
      restCalls.push({ method, pathname, token: bearer, headers: { ...request.headers } });
      return answer(request, response, 200, [
        { number: 12, title: 'Sprocket catalog refresh', state: 'open' },
      ]);
    }

    if (method === 'POST' && pathname === '/graphql') {
      if (!isSessionMint(bearer)) return badCredentials();
      graphqlCalls.push({
        method,
        pathname,
        token: bearer,
        headers: { ...request.headers },
        body: text,
      });
      return answer(request, response, 200, {
        data: { repository: { nameWithOwner: STAND_IN_REPOSITORY.fullName } },
      });
    }

    return notFound();
  };

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => handle(request, response, Buffer.concat(chunks).toString('utf8')));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The stand-in GitHub listens on no port.');
  }

  const gitServer = createServer((request, response) => {
    request.resume();
    const { pathname, search } = new URL(request.url ?? '/', 'http://github.invalid');
    const method = request.method ?? 'GET';
    if (
      method === 'GET' &&
      pathname === `/${STAND_IN_REPOSITORY.fullName}.git/info/refs` &&
      search === '?service=git-upload-pack'
    ) {
      const token = gitBasicTokenOf(request);
      if (!isSessionMint(token)) {
        refused.push(`git ${method} ${request.url ?? '?'} 401`);
        response.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('Unauthorized');
        return;
      }
      gitCalls.push({ method, pathname, search, token, headers: { ...request.headers } });
      response.writeHead(200, { 'content-type': 'application/x-git-upload-pack-advertisement' });
      response.end('001e# service=git-upload-pack\n0000');
      return;
    }
    refused.push(`git ${method} ${request.url ?? '?'} 404`);
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Not Found');
  });
  await new Promise<void>((done) => gitServer.listen(0, '127.0.0.1', done));
  const gitAddress = gitServer.address();
  if (gitAddress === null || typeof gitAddress === 'string') {
    throw new Error('The stand-in Git server listens on no port.');
  }

  const closeServer = (target: ReturnType<typeof createServer>) =>
    new Promise<void>((done) => {
      target.closeAllConnections();
      target.close(() => done());
    });

  return {
    url: `http://127.0.0.1:${address.port}`,
    gitUrl: `http://127.0.0.1:${gitAddress.port}`,
    app,
    mints,
    restCalls,
    graphqlCalls,
    gitCalls,
    refused,
    close: async () => {
      await Promise.all([closeServer(server), closeServer(gitServer)]);
    },
  };
};

/**
 * Starts a loopback stand-in for Anthropic's Messages API (`RELAY_ANTHROPIC_URL`): accepts only
 * `POST /v1/messages` carrying `x-api-key: <expectedApiKey>` and no `authorization` header, so the
 * test verifies `apps/relay` injects the workspace's model key and strips the client relay token.
 */
export const startStandInAnthropic = async (expectedApiKey: string): Promise<StandInAnthropic> => {
  const calls: StandInAnthropicCall[] = [];
  const refused: string[] = [];

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const { pathname } = new URL(request.url ?? '/', 'http://anthropic.invalid');
      const method = request.method ?? 'GET';
      const body = Buffer.concat(chunks).toString('utf8');
      const respond = (status: number, json: unknown) => {
        if (status >= 400) refused.push(`${method} ${request.url ?? '?'} ${status}`);
        response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify(json));
      };
      if (method !== 'POST' || pathname !== '/v1/messages') {
        return respond(404, { error: { type: 'not_found_error', message: 'Not Found' } });
      }
      if (request.headers.authorization !== undefined) {
        return respond(400, {
          error: { type: 'invalid_request_error', message: 'Unexpected Authorization header' },
        });
      }
      if (request.headers['x-api-key'] !== expectedApiKey) {
        return respond(401, {
          error: { type: 'authentication_error', message: 'Invalid x-api-key' },
        });
      }
      calls.push({ method, pathname, headers: { ...request.headers }, body });
      return respond(200, {
        id: 'msg_sprocket_e2e_1',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: 'proxied via relay' }],
      });
    });
  });

  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The stand-in Anthropic API listens on no port.');
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    calls,
    refused,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
};

/**
 * Starts a loopback stand-in for OpenAI's Responses API (`RELAY_OPENAI_URL`): accepts only
 * `POST /v1/responses` carrying `authorization: Bearer <expectedApiKey>` and no `x-api-key`
 * header, returning SSE when `accept` asks for `text/event-stream` and JSON otherwise, so the test
 * verifies `apps/relay` injects the workspace's Codex model key and strips the relay token.
 */
export const startStandInOpenAI = async (expectedApiKey: string): Promise<StandInOpenAI> => {
  const calls: StandInOpenAICall[] = [];
  const refused: string[] = [];

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const { pathname } = new URL(request.url ?? '/', 'http://openai.invalid');
      const method = request.method ?? 'GET';
      const body = Buffer.concat(chunks).toString('utf8');
      const respondJson = (status: number, json: unknown) => {
        if (status >= 400) refused.push(`${method} ${request.url ?? '?'} ${status}`);
        response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify(json));
      };
      if (method !== 'POST' || pathname !== '/v1/responses') {
        return respondJson(404, { error: { type: 'not_found_error', message: 'Not Found' } });
      }
      if (request.headers['x-api-key'] !== undefined) {
        return respondJson(400, {
          error: { type: 'invalid_request_error', message: 'Unexpected x-api-key header' },
        });
      }
      if (request.headers.authorization !== `Bearer ${expectedApiKey}`) {
        return respondJson(401, {
          error: { type: 'authentication_error', message: 'Invalid Authorization header' },
        });
      }
      calls.push({ method, pathname, headers: { ...request.headers }, body });
      if ((request.headers.accept ?? '').includes('text/event-stream')) {
        response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        response.end(
          'event: response.completed\ndata: {"id":"resp_sprocket_e2e_1","status":"completed"}\n\n',
        );
        return;
      }
      return respondJson(200, {
        id: 'resp_sprocket_e2e_1',
        object: 'response',
        status: 'completed',
        output_text: 'proxied via relay',
      });
    });
  });

  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The stand-in OpenAI API listens on no port.');
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    calls,
    refused,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
};

/**
 * Starts a transparent loopback HTTP proxy in front of `cloud-api` on `targetPort` for runners,
 * recording every `/api/runner/*` HTTP response header and body so tests can prove no upstream
 * model key or minted GitHub token ever crosses the runner API wire.
 */
export const startRunnerApiTap = async (targetPort: number): Promise<RunnerApiTap> => {
  const responses: CapturedRunnerResponse[] = [];

  const server = createServer((request, response) => {
    const method = request.method ?? 'GET';
    const path = request.url ?? '/';
    const forwardHeaders: OutgoingHttpHeaders = {
      ...request.headers,
      host: `127.0.0.1:${targetPort}`,
    };
    const upstream = httpRequest(
      {
        hostname: '127.0.0.1',
        port: targetPort,
        method,
        path,
        headers: forwardHeaders,
        agent: false,
      },
      (upstreamRes) => {
        const chunks: Buffer[] = [];
        upstreamRes.on('data', (chunk: Buffer) => chunks.push(chunk));
        upstreamRes.on('end', () => {
          const bodyBuffer = Buffer.concat(chunks);
          const status = upstreamRes.statusCode ?? 502;
          responses.push({
            method,
            path,
            status,
            headers: { ...upstreamRes.headers },
            body: bodyBuffer.toString('utf8'),
          });
          if (response.destroyed || response.writableEnded) return;
          const replyHeaders: OutgoingHttpHeaders = {};
          for (const [name, value] of Object.entries(upstreamRes.headers)) {
            const lower = name.toLowerCase();
            if (lower === 'transfer-encoding' || lower === 'content-length') continue;
            if (value !== undefined) replyHeaders[name] = value;
          }
          if (status === 204 || status === 304) {
            response.writeHead(status, replyHeaders);
            response.end();
            return;
          }
          replyHeaders['content-length'] = String(bodyBuffer.byteLength);
          response.writeHead(status, replyHeaders);
          response.end(bodyBuffer);
        });
      },
    );
    response.on('close', () => {
      if (!response.writableEnded) upstream.destroy();
    });
    upstream.on('error', () => {
      if (response.destroyed || response.writableEnded) return;
      if (!response.headersSent) {
        response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('Bad gateway');
      } else {
        response.destroy();
      }
    });
    request.pipe(upstream);
  });

  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The runner API tap listens on no port.');
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    responses,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
};
