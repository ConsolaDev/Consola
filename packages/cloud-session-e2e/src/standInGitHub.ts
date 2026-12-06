// @effect-diagnostics nodeBuiltinImport:off - It is a server on this machine's loopback.
// @effect-diagnostics globalDate:off - Its tokens expire from the wall clock, as GitHub's.
/**
 * A stand-in for GitHub's REST API, for the end-to-end test: a `node:http` server on loopback,
 * which the cloud app calls at `GITHUB_API_URL` (taken only with `LOCAL_SANDBOXES=true`), answering
 * the calls a cloud session's repository and git token make, as GitHub answers them
 * (`@consola/cloud-api`'s `company/adapters/github/gitHubApp.ts`):
 *
 * - `POST /app/installations/:id/access_tokens`, with the app's own token: a made-up `ghs_` token,
 *   for an hour, as GitHub's, or for the lifetime a test names (`tokenLifetimeMs`: under the
 *   cloud app's fifteen minutes, every renewal of a session's lease brings a fresh one). Asked for
 *   repositories (a session's token), its answer carries exactly the
 *   repositories and permissions asked, and GitHub's `metadata: read`, so the app's
 *   `grantedAsAsked` takes it; a repository the installation does not cover, or a permission it
 *   was not granted at the level asked or a higher one (`read` < `write` < `admin`, as GitHub and
 *   the app's `grants` rank them), is 422, as GitHub refuses one. Asked for none (the app's own
 *   token to list the installation's repositories), it carries what was asked.
 * - `GET /app/installations/:id`, with the app's own token: what the installation granted
 *   (`contents`, `pull_requests` and `workflows` at `write`, and `metadata: read`).
 * - `GET /installation/repositories`, with a token it minted: the installation's one repository,
 *   `sprocket/catalog-portal`.
 *
 * The app's own token is checked as GitHub checks it: an RS256 JWT, issued by the app's client ID,
 * issued (`iat`) no later than now, not expired (`exp`) and expiring at most ten minutes from now
 * (each bound of the future with a minute's allowance for clock drift), and signed with the
 * private key the stand-in made and wrote for the app (`GITHUB_APP_PRIVATE_KEY_PATH`). A call
 * without the right token is 401; any other call, or an installation it does not know, is 404.
 * Every refusal is kept (`refused`), and so is every token it minted (`mints`), for the test's
 * secret check. Every id and token is made up.
 */
import { generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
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

export type StandInGitHub = {
  /** Its origin, for `GITHUB_API_URL`. */
  readonly url: string;
  readonly app: StandInGitHubApp;
  /** Every token it minted, in order. */
  readonly mints: readonly StandInMint[];
  /** Every call it refused, as `<method> <path> <status>`. */
  readonly refused: readonly string[];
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
  const refused: string[] = [];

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
  return {
    url: `http://127.0.0.1:${address.port}`,
    app,
    mints,
    refused,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
};
