// @effect-diagnostics nodeBuiltinImport:off - It starts the cloud app and the runner on this machine.
// @effect-diagnostics globalFetch:off - It calls the cloud app's API as the web app would.
// @effect-diagnostics globalTimers:off - Its waits poll outside any Effect runtime.
// @effect-diagnostics globalDate:off - Its waits and the session it writes read the wall clock.
/**
 * A Consola cloud session end to end, with no Google, no credential and no provider: the cloud
 * app as it is built (`@consola/cloud-api`'s `dist/main.js`) on a PGlite folder of the test's own;
 * the runner over local sandboxes (`@consola/runner`'s `src/testing/localRunner.ts`), whose
 * sandboxes run the host's session command over a replayed Claude (`@consola/host`'s
 * `src/testing/replaySession.ts`); and t3's own client, connected to the session's host with the
 * pass the app signed. A person is signed in by a session the test writes into the app's
 * database, and every request carries its cookie, signed as Better Auth signs one.
 *
 * Every process runs on a machine of the test's own (`@consola/host`'s `src/testing/machine.ts`):
 * a temporary home, no CLI or API-key variable, none of the runner's secrets (an E2B key, a git
 * token) and no `CONSOLA_` setting from the developer's shell, and a `PATH` of fake CLIs before
 * `/usr/bin:/bin`. A fake records its call and exits 1, so no CLI of the developer's can run; after
 * each test every recorded call must have seen that home and no config folder.
 */
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import type { JsonWebKey } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { lookup } from 'node:dns/promises';
import { createServer as createNetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  cliVariablesIn,
  homeVariables,
  pathWith,
  readCalls,
  writeFakeClis,
} from '@consola/host/src/testing/machine.ts';
import { loadReplay, REPLAY_TITLE, sendMessage } from '@consola/host/src/testing/replay.ts';
import { connectHost, connectT3Client, hostSocketUrl } from '@consola/host/src/testing/t3Client.ts';
import {
  RUNNER_SECRET_VARIABLES,
  STAND_IN_HOST,
} from '@consola/runner/src/testing/localProvider.ts';
import {
  STAND_IN_RECORD_EVENTS,
  STAND_IN_RECORD_STARTED_AT,
} from '@consola/runner/src/testing/standInRecord.ts';
import { WS_METHODS } from '@t3tools/contracts';
import { ORCHESTRATION_V2_WS_METHODS, ThreadId } from '@consola/conversation';
import type { OrchestrationV2ThreadStreamItem } from '@consola/conversation';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

const resolve = createRequire(import.meta.url).resolve;
/** The cloud app as `pnpm --filter @consola/cloud-api build` writes it (turbo's `^build` does). */
const APP_MAIN = join(dirname(resolve('@consola/cloud-api/package.json')), 'dist', 'main.js');
/** The runner, its sandboxes local processes (test-only). */
const LOCAL_RUNNER = join(
  dirname(resolve('@consola/runner/package.json')),
  'src',
  'testing',
  'localRunner.ts',
);
/**
 * What each local sandbox's start script runs (`CONSOLA_TEST_SESSION_HOST`): the host's session
 * command, its Claude replaying t3's `simple` fixture, recorded in `full-access`.
 */
const REPLAY_SESSION_HOST = [
  join(dirname(resolve('@consola/host/package.json')), 'src', 'testing', 'replaySession.ts'),
  'simple',
  'full-access',
];
/** The session gateway as `pnpm --filter @consola/session-gateway build` writes it. */
const GATEWAY_MAIN = join(
  dirname(resolve('@consola/session-gateway/package.json')),
  'dist',
  'main.js',
);

// Stand-ins, never real credentials. The runner's secret is the app's `RUNNER_SECRET` (at least
// 32 printable characters); the API key and the git token are the runner's, which it hands a
// sandbox and scrubs from everything it says. Better Auth signs session cookies with the app's
// `BETTER_AUTH_SECRET`, and so does the test.
const RUNNER_SECRET = 'runner-secret-sprocket-0123456789abcdef';
/** The key the app seals what reaches a session's host with: made for the run. */
const SESSION_SECRETS_KEY = randomBytes(32).toString('base64');
const AUTH_SECRET = 'auth-secret-sprocket-e2e-0123456789abcdef';
/** The secret the gateway presents to the app's gateway routes: the app's `GATEWAY_SECRET`. */
const GATEWAY_SECRET = 'gateway-secret-sprocket-e2e-0123456789abcdef';
const RUNNER_ID = 'r-1';
const REPOSITORY = 'sprocket/catalog-portal';
/** Acme's person, whom the test signs in. */
const PERSON = { id: 'person-acme-1', name: 'Ada Acme', email: 'ada@acme.test' } as const;
/** The workspace the person makes, the one the runner serves. */
const WORKSPACE = { name: 'Sprocket', slug: 'sprocket' } as const;
/** The web app's origin (`PUBLIC_URL`), which every change must come from, as a browser's does. */
const WEB_ORIGIN = 'http://localhost:5175';
/**
 * Better Auth's session cookie: its default name, with no `__Secure-` prefix since `PUBLIC_URL`
 * is http (`createCookieGetter` in better-auth's `cookies/index.mjs`).
 */
const SESSION_COOKIE = 'better-auth.session_token';
/** The workspace the page shows, which every company request carries (the app's `caller.ts`). */
const WORKSPACE_HEADER = 'x-consola-workspace';
/** As long as Better Auth's own sessions last (seven days), from when the test writes one. */
const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
/** What the `simple` fixture's Claude answers (`claude_transcript.ndjson`). */
const ASSISTANT_TEXT = 'fixture simple ok';

/** Starting node and loading t3 takes seconds; under load, far more. */
const WAIT_MS = 90_000;
const TEST_TIMEOUT_MS = 240_000;
/** How long the app is given to stop on SIGTERM before it is killed. */
const APP_STOP_GRACE_MS = 10_000;

type Exited = { readonly code: number | null; readonly signal: NodeJS.Signals | null };

/** A process the test started: what it printed, and how it ended. */
type Started = {
  readonly child: ChildProcess;
  readonly stdout: () => string;
  readonly stderr: () => string;
  readonly exited: Promise<Exited>;
};

/** The cloud app, started and listening. */
type App = Started & { readonly url: string; readonly port: number };

/** The app's answer to a request: its status and its JSON body. */
type Answer<A> = { readonly status: number; readonly body: A };

/** A cloud session as the app answers it (`CloudSession` in its contract). */
type CloudSession = {
  readonly id: string;
  readonly status: 'starting' | 'running' | 'stopped' | 'failed';
  readonly hostUrl: string | null;
  readonly title: string | null;
  readonly error: string | null;
  readonly errorCode: string | null;
};

type CloudSessionPass = { readonly pass: string; readonly hostUrl: string };

/** One test's machine: its folder, its home, the fake CLIs' record and the environment. */
type Machine = {
  readonly root: string;
  readonly home: string;
  readonly record: string;
  readonly env: NodeJS.ProcessEnv;
  /** The app's PGlite folder. */
  readonly database: string;
};

/** The person signed in: their session's token, and the workspace they made, active in it. */
type SignedIn = { readonly token: string; readonly workspaceId: string };

/** Everything one test runs on: its machine, the person signed in, the app and the runner. */
type Cloud = {
  readonly machine: Machine;
  readonly signedIn: SignedIn;
  readonly passPrivateKey: JsonWebKey;
  readonly app: App;
  readonly runner: Started;
  /** Every process a sandbox ran, for the teardown should a test end early. */
  readonly sandboxPids: number[];
};

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** `probe`'s first answer that is not undefined, asked every 100 ms until `timeoutMs`. */
const waitFor = async <A>(
  probe: () => A | undefined | Promise<A | undefined>,
  what: string,
  timeoutMs: number = WAIT_MS,
): Promise<A> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const answer = await probe();
    if (answer !== undefined) return answer;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
};

/** Starts `node <script> <args>` with `env`, collecting what it prints. */
const startNode = (script: string, args: readonly string[], env: NodeJS.ProcessEnv) => {
  // The machine's PATH holds only fake CLIs and /usr/bin:/bin, so node is named by its path.
  const child = spawn(process.execPath, [script, ...args], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const exited = new Promise<Exited>((done) =>
    child.on('exit', (code, signal) => done({ code, signal })),
  );
  const started: Started = { child, stdout: () => stdout, stderr: () => stderr, exited };
  return started;
};

const isRunning = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Every process below `pid`: a runner's sandboxes are its children. */
const descendantsOf = (pid: number): number[] => {
  const table = execFileSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid='], { encoding: 'utf8' })
    .split('\n')
    .map((row) => row.trim().split(/\s+/).map(Number))
    .filter((row): row is [number, number] => row.length === 2 && row.every(Number.isFinite));
  const found: number[] = [];
  const queue = [pid];
  while (queue.length > 0) {
    const parent = queue.shift();
    for (const [child, ppid] of table) {
      if (ppid === parent && !found.includes(child)) {
        found.push(child);
        queue.push(child);
      }
    }
  }
  return found;
};

/** A port nothing listens on just now, for the app (its `PORT` takes no 0). */
const freePort = () =>
  new Promise<number>((done, fail) => {
    const server = createNetServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => done(port));
    });
  });

let machine: Machine | undefined;
/** Every app process the test started, those that only prepared its database included. */
let apps: Started[] = [];
/** Every gateway process the test started. */
let gateways: Started[] = [];
let cloud: Cloud | undefined;

const current = (): Cloud => {
  if (cloud === undefined) throw new Error('no cloud is running');
  return cloud;
};

/**
 * The session cookie's value for `token`, signed as Better Auth signs it: better-call's
 * `signCookieValue` (its `crypto.mjs`), which `setSignedCookie` runs when Better Auth sets
 * `better-auth.session_token` (`setSessionCookie`): the token, a dot and the base64 HMAC-SHA256
 * of the token under the secret, URI-encoded. `getSignedCookie` checks it the same way.
 */
const signedCookie = (token: string) =>
  encodeURIComponent(
    `${token}.${createHmac('sha256', AUTH_SECRET).update(token).digest('base64')}`,
  );

/** What the web app's page sends: the session cookie, its origin, and the workspace it shows. */
const fromPage = (token: string, workspaceId?: string): Headers => {
  const headers = new Headers({
    cookie: `${SESSION_COOKIE}=${signedCookie(token)}`,
    origin: WEB_ORIGIN,
  });
  if (workspaceId !== undefined) headers.set(WORKSPACE_HEADER, workspaceId);
  return headers;
};

/** The runner the app admits: the one workspace it serves, and the key passes are signed with. */
type AppRunner = { readonly workspaceId: string; readonly passPrivateKey: JsonWebKey };

/** Where the session gateway listens, when the app names sessions' hosts by it. */
type AppGateway = { readonly port: number };

/** The gateway's address for sessions, as the app fills it in (`SESSION_GATEWAY_URL`). */
const gatewayTemplate = (gateway: AppGateway) =>
  `http://{session}.sessions.localhost:${gateway.port}`;

/**
 * Every variable the app reads (`config.ts`), set here: `main.ts` loads `apps/cloud-api/.env`
 * for any left unset, and a worktree's is the developer's own. An empty one is unset to the app,
 * yet set to `.env`'s loader, so it stays empty: no GitHub App, no webhook secret, and with
 * `runner` null no runner.
 */
const appEnvironment = (
  { env, database }: Machine,
  port: number,
  runner: AppRunner | null,
  gateway: AppGateway | null,
): NodeJS.ProcessEnv => ({
  ...env,
  DATABASE_URL: `pglite:${database}`,
  BETTER_AUTH_SECRET: AUTH_SECRET,
  // Better Auth signs with this list's first secret, when it has one, before `BETTER_AUTH_SECRET`.
  BETTER_AUTH_SECRETS: '',
  PUBLIC_URL: WEB_ORIGIN,
  GOOGLE_CLIENT_ID: 'sprocket-e2e.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'sprocket-e2e-google-client-secret',
  REGION: 'eu',
  PORT: String(port),
  GITHUB_APP_CLIENT_ID: '',
  GITHUB_APP_CLIENT_SECRET: '',
  GITHUB_APP_SLUG: '',
  GITHUB_APP_PRIVATE_KEY_PATH: '',
  GITHUB_WEBHOOK_SECRET: '',
  RUNNER_SECRET: runner === null ? '' : RUNNER_SECRET,
  RUNNER_WORKSPACE_ID: runner === null ? '' : runner.workspaceId,
  PASS_PRIVATE_KEY: runner === null ? '' : JSON.stringify(runner.passPrivateKey),
  SESSION_SECRETS_KEY: runner === null ? '' : SESSION_SECRETS_KEY,
  // A local sandbox's host is on loopback: only then does the app give the gateway its route.
  LOCAL_SANDBOXES: 'true',
  SANDBOX_HOST_SUFFIXES: '',
  GATEWAY_SECRET: gateway === null ? '' : GATEWAY_SECRET,
  SESSION_GATEWAY_URL: gateway === null ? '' : gatewayTemplate(gateway),
});

/** Starts the app on `port` (a free one when not named), once it listens. */
const startApp = async (
  on: Machine,
  runner: AppRunner | null,
  options: { port?: number; gateway?: AppGateway } = {},
): Promise<App> => {
  const port = options.port ?? (await freePort());
  const started = startNode(
    APP_MAIN,
    [],
    appEnvironment(on, port, runner, options.gateway ?? null),
  );
  apps.push(started);
  await waitFor(() => {
    if (!isRunning(started.child)) {
      throw new Error(`the app exited; its stderr:\n${started.stderr()}`);
    }
    return started.stdout().includes(`on http://127.0.0.1:${port}`) ? true : undefined;
  }, 'the app to listen');
  return { ...started, url: `http://127.0.0.1:${port}`, port };
};

/** Stops the app as `main.ts` has it on SIGTERM, killing it once the grace is over. */
const stopApp = async (app: Started): Promise<Exited> => {
  if (isRunning(app.child)) app.child.kill('SIGTERM');
  let timer: NodeJS.Timeout | undefined;
  const graceOver = new Promise<'grace over'>((done) => {
    timer = setTimeout(() => done('grace over'), APP_STOP_GRACE_MS);
  });
  const ended = await Promise.race([app.exited, graceOver]);
  clearTimeout(timer);
  if (ended !== 'grace over') return ended;
  app.child.kill('SIGKILL');
  return app.exited;
};

/** Stops an app that only prepared the database: it must stop on its own, closing its folder. */
const expectStops = async (app: Started) => {
  expect(
    await stopApp(app),
    `the app did not stop on SIGTERM; its stderr:\n${app.stderr()}`,
  ).toEqual({
    code: 0,
    signal: null,
  });
};

/**
 * Writes Acme's person (`user`) and a session of theirs (`session`), with no workspace active,
 * into the app's migrated folder, with the app stopped (PGlite takes one process per folder): the
 * rows Better Auth's own sign-in writes once Google answered. The session's token is random.
 */
const writePerson = async (database: string): Promise<string> => {
  const token = randomBytes(24).toString('base64url');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_LIFETIME_MS);
  const db = new PGlite(database);
  try {
    // The columns are `timestamp` with no time zone, which Drizzle reads as UTC: an ISO time's
    // `Z` is dropped, and its UTC wall time kept.
    await db.query(
      'insert into "user" (id, name, email, email_verified, created_at, updated_at) values ($1, $2, $3, true, $4, $4)',
      [PERSON.id, PERSON.name, PERSON.email, now.toISOString()],
    );
    await db.query(
      'insert into "session" (id, token, user_id, expires_at, created_at, updated_at) values ($1, $2, $3, $4, $5, $5)',
      [randomUUID(), token, PERSON.id, expiresAt.toISOString(), now.toISOString()],
    );
  } finally {
    await db.close();
  }
  return token;
};

/**
 * Signs Acme's person in without Google. The app, started once with no runner, makes and migrates
 * its PGlite folder; with it stopped, the test writes the person and their session
 * (`writePerson`). Started again, the app makes their workspace through `POST /api/workspaces`,
 * as the web app asks, so it is born whole (its owner's `member` row, its first team) and is
 * the session's active workspace.
 */
const signIn = async (on: Machine): Promise<SignedIn> => {
  await expectStops(await startApp(on, null));
  const token = await writePerson(on.database);
  const app = await startApp(on, null);
  const headers = fromPage(token);
  headers.set('content-type', 'application/json');
  const made = await fetch(`${app.url}/api/workspaces`, {
    method: 'POST',
    headers,
    body: JSON.stringify(WORKSPACE),
  });
  const workspace = (await made.json()) as { readonly id: string; readonly slug: string };
  expect(made.status).toBe(201);
  expect(workspace.slug).toBe(WORKSPACE.slug);
  const me = await fetch(`${app.url}/api/me`, { headers: fromPage(token) });
  expect(me.status).toBe(200);
  expect(await me.json()).toMatchObject({
    user: { id: PERSON.id },
    workspace: { id: workspace.id, role: 'owner', region: 'eu' },
  });
  await expectStops(app);
  return { token, workspaceId: workspace.id };
};

/** Asks the app's API as the person signed in, from the page of their workspace. */
const askApp = async <A>(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<Answer<A>> => {
  const { app, signedIn } = current();
  const headers = fromPage(signedIn.token, signedIn.workspaceId);
  const request: RequestInit = { method, headers };
  if (body !== undefined) {
    headers.set('content-type', 'application/json');
    request.body = JSON.stringify(body);
  }
  const response = await fetch(`${app.url}${path}`, request);
  return { status: response.status, body: (await response.json()) as A };
};

const readSession = async (sessionId: string): Promise<CloudSession> => {
  const answer = await askApp<CloudSession>('GET', `/api/cloud-sessions/${sessionId}`);
  expect(answer.status).toBe(200);
  return answer.body;
};

/** Starts a Claude session on the runner's repository; it is `starting` until the runner says. */
const startSession = async (): Promise<CloudSession> => {
  const answer = await askApp<CloudSession>('POST', '/api/cloud-sessions', {
    repository: REPOSITORY,
    harness: 'claude',
  });
  expect(answer.status).toBe(201);
  expect(answer.body).toMatchObject({
    status: 'starting',
    repository: REPOSITORY,
    harness: 'claude',
    personId: PERSON.id,
    workspaceId: current().signedIn.workspaceId,
    runnerId: RUNNER_ID,
  });
  return answer.body;
};

/** The session once its status is no longer `from`. */
const sessionOnceNot = (sessionId: string, from: CloudSession['status']) =>
  waitFor(async () => {
    const session = await readSession(sessionId);
    return session.status === from ? undefined : session;
  }, `session ${sessionId} to leave ${from}`);

/** The sandbox processes the runner runs just now, kept for the teardown too. */
const sandboxProcesses = (): number[] => {
  const running = current();
  const pids = descendantsOf(running.runner.child.pid ?? -1);
  running.sandboxPids.push(...pids);
  return pids;
};

const noneAlive = (pids: readonly number[], what: string) =>
  waitFor(() => (pids.every((pid) => !isAlive(pid)) ? true : undefined), what);

/** The answer's text, when `item` carries the `simple` fixture's complete answer. */
const answerIn = (item: OrchestrationV2ThreadStreamItem): string | undefined => {
  if (item.kind === 'snapshot') {
    for (const turnItem of item.projection.turnItems) {
      if (turnItem.type === 'assistant_message' && turnItem.text.includes(ASSISTANT_TEXT)) {
        return turnItem.text;
      }
    }
    return undefined;
  }
  if (
    item.kind === 'event' &&
    item.event.type === 'turn-item.updated' &&
    item.event.payload.type === 'assistant_message' &&
    item.event.payload.text.includes(ASSISTANT_TEXT)
  ) {
    return item.event.payload.text;
  }
  return undefined;
};

/**
 * Sends the `simple` fixture's first message to the session's host as t3's chat sends it, through
 * t3's own client (a socket ticket for the pass, then the socket), and answers with the reply's
 * text: from the thread's snapshot or its live events, whichever holds it first.
 */
const chat = Effect.fn('chat')(function* (hostPort: number, pass: string, sessionId: string) {
  const { variant, text } = yield* loadReplay('simple');
  const { client } = yield* connectHost(hostPort, pass);
  const answered = yield* client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
    threadId: ThreadId.make(sessionId),
  }).pipe(
    Stream.map(answerIn),
    Stream.filter((answer): answer is string => answer !== undefined),
    Stream.runHead,
    Effect.forkScoped,
  );
  yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
    sendMessage({ sessionId, harness: 'claude', cwd: '' }, text, variant.modelSelection),
  );
  const answer = yield* Fiber.join(answered).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(WAIT_MS),
      orElse: () => Effect.die(new Error('the host sent no answer in time')),
    }),
  );
  return Option.getOrElse(answer, () => '');
}, Effect.scoped);

/** Every secret the test made: none may show in what any app process or the runner printed. */
const expectNothingSecretPrinted = (passes: readonly string[]) => {
  const { runner, passPrivateKey, signedIn } = current();
  const printed = [
    ...[...apps, ...gateways].flatMap((app) => [app.stdout(), app.stderr()]),
    runner.stdout(),
    runner.stderr(),
  ].join('\n');
  const secrets = [
    RUNNER_SECRET,
    AUTH_SECRET,
    GATEWAY_SECRET,
    SESSION_SECRETS_KEY,
    String(passPrivateKey.d),
    signedIn.token,
    ...passes,
  ];
  for (const secret of secrets) {
    expect(printed).not.toContain(secret);
  }
  // The runner's stdout is empty: everything it says goes to the app, its log to stderr.
  expect(runner.stdout()).toBe('');
};

/**
 * The runner over local sandboxes, dialling `app`, with only the test's stand-ins for its
 * secrets; its sandboxes' start script runs `sessionHost` (`CONSOLA_TEST_SESSION_HOST`).
 */
const startRunner = (on: Machine, app: App, sessionHost: readonly string[]): Started =>
  startNode(
    LOCAL_RUNNER,
    ['--cell-url', `ws://127.0.0.1:${app.port}/api/runner`, '--runner-id', RUNNER_ID],
    {
      ...on.env,
      CONSOLA_RUNNER_SECRET: RUNNER_SECRET,
      CONSOLA_RUNNER_REPOSITORIES: REPOSITORY,
      ANTHROPIC_API_KEY: 'test',
      GIT_TOKEN: 'test',
      CONSOLA_TEST_SESSION_HOST: JSON.stringify(sessionHost),
    },
  );

/** The runner has said hello once the app offers its repository and harness to the person. */
const untilRunnerConnected = async (runner: Started) => {
  const options = await waitFor(async () => {
    if (!isRunning(runner.child)) {
      throw new Error(`the runner exited; its stderr:\n${runner.stderr()}`);
    }
    const answer = await askApp<unknown>('GET', '/api/cloud-sessions/options');
    return answer.status === 200 ? answer.body : undefined;
  }, 'the runner to connect');
  expect(options).toEqual({ repositories: [REPOSITORY], harnesses: ['claude'] });
};

beforeEach(async () => {
  if (!existsSync(APP_MAIN)) {
    throw new Error(
      `${APP_MAIN} is not built: run \`pnpm exec turbo run test --filter=@consola/cloud-session-e2e\`, which builds it first.`,
    );
  }
  // The machine: a home of its own, and fake CLIs first on the PATH.
  const root = mkdtempSync(join(tmpdir(), 'consola-cloud-session-'));
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const record = join(root, 'cli-calls.tsv');
  for (const dir of [home, bin]) mkdirSync(dir, { recursive: true });
  writeFileSync(record, '');
  writeFakeClis(bin, record);
  // No CLI's variable, none of the runner's secrets and no Consola setting comes from the
  // developer's shell: the runner gets only the stand-ins the test gives it below.
  const env: NodeJS.ProcessEnv = { ...process.env };
  const consolaVariables = Object.keys(env).filter((name) => name.startsWith('CONSOLA_'));
  for (const name of [...cliVariablesIn(env), ...RUNNER_SECRET_VARIABLES, ...consolaVariables]) {
    delete env[name];
  }
  Object.assign(env, homeVariables(home), { PATH: pathWith(bin) });
  const on: Machine = { root, home, record, env, database: join(root, 'cloud-db') };
  machine = on;

  const signedIn = await signIn(on);
  // The app's own key for passes (`pass-key:generate` makes one the same way).
  const passPrivateKey = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  const app = await startApp(on, { workspaceId: signedIn.workspaceId, passPrivateKey });
  const runner = startRunner(on, app, REPLAY_SESSION_HOST);
  cloud = { machine: on, signedIn, passPrivateKey, app, runner, sandboxPids: [] };
  await untilRunnerConnected(runner);
}, WAIT_MS * 2);

afterEach(async () => {
  const ended = cloud;
  const endedMachine = machine;
  const endedApps = apps;
  cloud = undefined;
  machine = undefined;
  apps = [];
  // Nothing outlives the test: the runner's sandboxes, the runner, then every app process.
  if (ended !== undefined) {
    const { runner, sandboxPids } = ended;
    const left = isRunning(runner.child) ? descendantsOf(runner.child.pid ?? -1) : [];
    for (const pid of [...sandboxPids, ...left]) {
      if (isAlive(pid)) process.kill(pid, 'SIGKILL');
    }
    if (isRunning(runner.child)) runner.child.kill('SIGKILL');
    await runner.exited;
  }
  for (const app of endedApps) await stopApp(app);
  const endedGateways = gateways;
  gateways = [];
  for (const gateway of endedGateways) await stopApp(gateway);
  if (endedMachine === undefined) return;
  const calls = readCalls(endedMachine.record);
  rmSync(endedMachine.root, { recursive: true, force: true });
  for (const call of calls) {
    expect(call).toMatchObject({ home: endedMachine.home, claudeConfigDir: '', codexHome: '' });
  }
}, APP_STOP_GRACE_MS * 3);

describe('a cloud session', () => {
  it(
    'starts on the runner, answers through a pass, and stops with no sandbox process left',
    async () => {
      const { id } = await startSession();
      const running = await sessionOnceNot(id, 'starting');
      expect(running).toMatchObject({ status: 'running', error: null, errorCode: null });
      const hostUrl = String(running.hostUrl);
      expect(hostUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      const sandbox = sandboxProcesses();
      expect(sandbox.length).toBeGreaterThan(0);

      const issued = await askApp<CloudSessionPass>('POST', `/api/cloud-sessions/${id}/pass`);
      expect(issued.status).toBe(200);
      expect(issued.body.hostUrl).toBe(hostUrl);
      const { pass } = issued.body;
      const answer = await Effect.runPromise(chat(Number(new URL(hostUrl).port), pass, id));
      expect(answer).toContain(ASSISTANT_TEXT);
      // The host titled the thread, and the title reached the app through the runner.
      await waitFor(
        async () => ((await readSession(id)).title === REPLAY_TITLE ? true : undefined),
        "the thread's title to reach the app",
      );

      const stopped = await askApp<CloudSession>('POST', `/api/cloud-sessions/${id}/stop`);
      expect(stopped.status).toBe(202);
      expect(stopped.body).toMatchObject({ status: 'stopped' });
      // The app told the runner, which stopped the sandbox: its replayed host is gone.
      await noneAlive(sandbox, "the sandbox's processes to end");
      expect(await readSession(id)).toMatchObject({
        status: 'stopped',
        error: null,
        errorCode: null,
      });
      expect(isRunning(current().runner.child)).toBe(true);
      expectNothingSecretPrinted([pass]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'is held stopped once its runner stops on SIGTERM while it runs',
    async () => {
      const { id } = await startSession();
      expect(await sessionOnceNot(id, 'starting')).toMatchObject({ status: 'running' });
      const sandbox = sandboxProcesses();
      expect(sandbox.length).toBeGreaterThan(0);

      const { runner } = current();
      runner.child.kill('SIGTERM');
      // The runner says each session's end on its socket, stops its sandboxes, then closes.
      expect(await runner.exited).toEqual({ code: 0, signal: null });
      await noneAlive(sandbox, "the sandbox's processes to end");
      // The app kept the end the runner said before it closed: not running, not failed.
      expect(await sessionOnceNot(id, 'running')).toMatchObject({
        status: 'stopped',
        error: null,
        errorCode: null,
      });
      expectNothingSecretPrinted([]);
    },
    TEST_TIMEOUT_MS,
  );
});

/** A session's record as the app answers it (`CloudSessionRecord` in its contract). */
type CloudSessionRecord = { readonly state: 'none' | 'copying' | 'sealed' | 'unreadable' };

const readRecord = async (sessionId: string): Promise<CloudSessionRecord> => {
  const answer = await askApp<CloudSessionRecord>('GET', `/api/cloud-sessions/${sessionId}/record`);
  expect(answer.status).toBe(200);
  return answer.body;
};

describe("a cloud session's record", () => {
  it(
    'is copied out by the runner while the session runs, sealed by it when the session stops, and read back from the app',
    async () => {
      // The real host prints its record from 42.23 (CON-191): until then this case's sandboxes run
      // the runner's stand-in host, which prints one as the protocol says a host does.
      const before = current().runner;
      before.child.kill('SIGTERM');
      expect(await before.exited).toEqual({ code: 0, signal: null });
      const { machine: on, app } = current();
      const runner = startRunner(on, app, [...STAND_IN_HOST, '--record']);
      cloud = { ...current(), runner };
      await untilRunnerConnected(runner);

      const { id } = await startSession();
      expect(await sessionOnceNot(id, 'starting')).toMatchObject({ status: 'running' });
      const sandbox = sandboxProcesses();
      // The record's first batch, its head and events, kept while the session runs.
      await waitFor(
        async () => ((await readRecord(id)).state === 'copying' ? true : undefined),
        'the record to be copying',
      );

      const stopped = await askApp<CloudSession>('POST', `/api/cloud-sessions/${id}/stop`);
      expect(stopped.status).toBe(202);
      await noneAlive(sandbox, "the sandbox's processes to end");
      // The host's last word came as it stopped, then the runner's seal.
      const sealed = await waitFor(async () => {
        const record = await readRecord(id);
        return record.state === 'sealed' ? record : undefined;
      }, 'the record to be sealed');
      expect(sealed).toEqual({
        state: 'sealed',
        sealedBy: 'runner',
        refusal: null,
        droppedAppDocuments: [],
        record: {
          format: 'consola.conversation-record',
          version: 1,
          threadId: id,
          startedAt: STAND_IN_RECORD_STARTED_AT,
          events: STAND_IN_RECORD_EVENTS,
          appDocuments: [],
          endedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
          cutOff: null,
        },
      });
      expectNothingSecretPrinted([]);
    },
    TEST_TIMEOUT_MS,
  );
});

/**
 * Whether a session's gateway address reaches this machine: browsers send every `*.localhost`
 * name to loopback, and so does the resolver of most systems (macOS's, systemd-resolved's), with
 * no DNS. Where it does not, the gateway's case cannot run, and says so.
 */
const LOCALHOST_RESOLVES = await lookup('probe.sessions.localhost').then(
  ({ address }) => address === '127.0.0.1' || address === '::1',
  () => false,
);
if (!LOCALHOST_RESOLVES) {
  process.stderr.write(
    'Skipped the cloud session through the gateway: *.localhost does not resolve to loopback here.\n',
  );
}

/** Stops the app and starts it again on its port, as a deploy does; the runner dials it again. */
const restartApp = async (gateway: AppGateway): Promise<App> => {
  const running = current();
  await stopApp(running.app);
  const app = await startApp(
    running.machine,
    { workspaceId: running.signedIn.workspaceId, passPrivateKey: running.passPrivateKey },
    { port: running.app.port, gateway },
  );
  cloud = { ...running, app };
  await waitFor(async () => {
    const answer = await askApp<unknown>('GET', '/api/cloud-sessions/options');
    return answer.status === 200 ? true : undefined;
  }, 'the runner to connect to the app again');
  return app;
};

/**
 * Starts the session gateway as it is built, on `gateway.port`, for the app: every variable it
 * reads set here, so `apps/session-gateway/.env`, the developer's own, fills none. It takes the
 * public half of the app's pass key alone.
 */
const startGatewayProcess = async (gateway: AppGateway): Promise<Started> => {
  const { machine: on, app, passPrivateKey } = current();
  const started = startNode(GATEWAY_MAIN, [], {
    ...on.env,
    GATEWAY_SECRET,
    API_URL: app.url,
    SESSION_GATEWAY_URL: gatewayTemplate(gateway),
    PASS_PUBLIC_KEY: JSON.stringify({
      kty: passPrivateKey.kty,
      crv: passPrivateKey.crv,
      x: passPrivateKey.x,
    }),
    PORT: String(gateway.port),
    HOST: '127.0.0.1',
  });
  gateways.push(started);
  await waitFor(() => {
    if (!isRunning(started.child)) {
      throw new Error(`the gateway exited; its stderr:\n${started.stderr()}`);
    }
    return started.stdout().includes('Consola session gateway on') ? true : undefined;
  }, 'the gateway to listen');
  return started;
};

/** A ticket's request, as t3's client sends it, to `origin`: its status and body. */
const askTicket = async (origin: string, pass: string | null) => {
  const response = await fetch(`${origin}/api/auth/websocket-ticket/rpc`, {
    method: 'POST',
    headers: pass === null ? {} : { authorization: `Bearer ${pass}` },
  });
  return { status: response.status, body: await response.text() };
};

/** A ticket's answer, as t3's client reads one. */
const decodeTicket = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ ticket: Schema.String })),
);

/**
 * t3's client connected through the gateway at `address` (the session's own), as client-runtime
 * connects with a bearer token: a ticket for the pass, then the socket at the same address.
 */
const connectThrough = Effect.fn('connectThrough')(function* (address: string, pass: string) {
  const asked = yield* Effect.promise(() => askTicket(address, pass));
  if (asked.status !== 200) {
    return yield* Effect.die(new Error(`the gateway issued no ticket (${asked.status})`));
  }
  const { ticket } = yield* decodeTicket(asked.body).pipe(Effect.orDie);
  const url = new URL(hostSocketUrl(Number(new URL(address).port), ticket));
  url.hostname = new URL(address).hostname;
  return yield* connectT3Client(url.toString());
});

describe('a cloud session through the session gateway', () => {
  it.skipIf(!LOCALHOST_RESOLVES)(
    'is reached at its own address on the gateway, never its sandbox’s, and its chat outlives an API restart',
    async () => {
      const gateway: AppGateway = { port: await freePort() };
      await restartApp(gateway);
      await startGatewayProcess(gateway);

      const { id } = await startSession();
      const running = await sessionOnceNot(id, 'starting');
      // The page is given the session's gateway address (its id and the app's tag of it), never
      // the sandbox's.
      const address = String(running.hostUrl);
      expect(running.status).toBe('running');
      expect(address).toMatch(
        new RegExp(`^http://${id}-[0-9a-f]{20}\\.sessions\\.localhost:${gateway.port}$`),
      );
      const issued = await askApp<CloudSessionPass>('POST', `/api/cloud-sessions/${id}/pass`);
      expect(issued.status).toBe(200);
      expect(issued.body.hostUrl).toBe(address);
      const { pass } = issued.body;
      const sandbox = sandboxProcesses();

      // The gateway, with its secret, is told where the host is: the local sandbox's own port.
      const routed = await fetch(`${current().app.url}/api/gateway/sessions/${id}/route`, {
        headers: { authorization: `Bearer ${GATEWAY_SECRET}` },
      });
      const route = (await routed.json()) as { hostUrl: string; headers: Record<string, string> };
      expect(route.hostUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(route.headers).toEqual({});

      // A refused pass reads at the gateway exactly as the host words it, for t3's client.
      for (const sent of [null, 'not-a-pass']) {
        const atGateway = await askTicket(address, sent);
        const atHost = await askTicket(route.hostUrl, sent);
        expect(atGateway.status).toBe(401);
        expect(JSON.parse(atGateway.body)).toEqual(JSON.parse(atHost.body));
      }

      const answers = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const { variant, text } = yield* loadReplay('simple');
            const { client } = yield* connectThrough(address, pass);
            const answered = yield* client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
              threadId: ThreadId.make(id),
            }).pipe(
              Stream.map(answerIn),
              Stream.filter((answer): answer is string => answer !== undefined),
              Stream.runHead,
              Effect.forkScoped,
            );
            yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
              sendMessage(
                { sessionId: id, harness: 'claude', cwd: '' },
                text,
                variant.modelSelection,
              ),
            );
            const answer = yield* Fiber.join(answered).pipe(
              Effect.timeoutOrElse({
                duration: Duration.millis(WAIT_MS),
                orElse: () => Effect.die(new Error('the host sent no answer in time')),
              }),
            );
            // The API restarts, as a deploy does, while the chat's socket is open: it stays.
            yield* Effect.promise(() => restartApp(gateway));
            const probed = yield* client[WS_METHODS.serverProbe]({});
            return { answer: Option.getOrElse(answer, () => ''), probed };
          }),
        ),
      );
      expect(answers.answer).toContain(ASSISTANT_TEXT);
      expect(answers.probed).toBeDefined();

      // The session ends: its sandbox stops, and the gateway reaches its host no more.
      const stopped = await askApp<CloudSession>('POST', `/api/cloud-sessions/${id}/stop`);
      expect(stopped.status).toBe(202);
      await noneAlive(sandbox, "the sandbox's processes to end");
      await waitFor(async () => {
        const descriptor = await fetch(`${address}/.well-known/t3/environment`);
        return descriptor.status === 200 ? undefined : descriptor.status;
      }, 'the gateway to stop reaching the ended session');
      expectNothingSecretPrinted([pass]);
    },
    TEST_TIMEOUT_MS,
  );
});
