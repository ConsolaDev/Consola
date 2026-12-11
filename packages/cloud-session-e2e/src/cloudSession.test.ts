// @effect-diagnostics nodeBuiltinImport:off - It starts the cloud app and the runner on this machine.
// @effect-diagnostics globalFetch:off - It calls the cloud app's API as the web app would.
// @effect-diagnostics globalTimers:off - Its waits poll outside any Effect runtime.
// @effect-diagnostics globalDate:off - Its waits and the session it writes read the wall clock.
/**
 * A Consola cloud session end to end, with no Google, no credential and no provider: the cloud
 * app as it is built (`@consola/cloud-api`'s `dist/main.js`) on a PGlite folder of the test's own,
 * serving the shared pool, its GitHub a stand-in on loopback (`standInGitHub.ts`); the session
 * relay as it is built (`@consola/relay`'s `dist/main.js`) proxying model, Git Smart HTTP and
 * GitHub REST requests to loopback stand-ins; the runner over local sandboxes (`@consola/runner`'s
 * `src/testing/localRunner.ts`), calling the app's runner routes, whose sandboxes run the host's
 * session command over a replayed Claude (`@consola/host`'s `src/testing/replaySession.ts`); and
 * the conversation client Consola's pages draw with (`@consola/conversation-client`), connected to
 * the session's host with the passes the app signs, as a page connects. A person is signed in by a
 * session the test writes into the app's database, with their workspace's GitHub installation, and
 * every request carries its cookie, signed as Better Auth signs one. The person sets the
 * workspace's model key; each session's claim brings a per-session relay token alone, while the
 * model key and minted GitHub tokens stay behind `cloud-api` and `apps/relay` and never enter the
 * runner or sandbox.
 *
 * Every process runs on a machine of the test's own (`@consola/host`'s `src/testing/machine.ts`):
 * a temporary home, no CLI or API-key variable, none of the runner's secrets (its token, an E2B
 * key), none of the variables it no longer reads (a git token, an API key) and no `CONSOLA_`
 * setting from the developer's shell, and a `PATH` of fake CLIs before `/usr/bin:/bin`. A fake
 * records its call and exits 1, so no CLI of the developer's can run; after each test every
 * recorded call must have seen that home and no config folder.
 */
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import type { JsonWebKey } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { lookup } from 'node:dns/promises';
import { createServer as createNetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  cliVariablesIn,
  homeVariables,
  pathWith,
  readCalls,
  writeFakeClis,
} from '@consola/host/src/testing/machine.ts';
import { MCP_APP_REPLAY_FIXTURE } from '@consola/host/src/testing/mcpAppReplay.ts';
import { loadReplay, REPLAY_TITLE } from '@consola/host/src/testing/replay.ts';
import {
  LOCAL_SANDBOX_ENV_FILE,
  NO_LONGER_READ,
  RUNNER_SECRET_VARIABLES,
  SANDBOX_RECORD_FILE,
  STAND_IN_HOST,
} from '@consola/runner/src/testing/localProvider.ts';
import type { LocalSandboxRecord } from '@consola/runner/src/testing/localProvider.ts';
import {
  readStandInLinkPage,
  STAND_IN_LINK_PAGE,
} from '@consola/runner/src/testing/standInLink.ts';
import {
  STAND_IN_RECORD_NOTICE,
  STAND_IN_RECORD_STARTED_AT,
  STAND_IN_RECORD_TITLES,
  standInRecordEvents,
} from '@consola/runner/src/testing/standInRecord.ts';
import { EnvironmentId, MessageId, ThreadId } from '@consola/conversation';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import { mcpAppDocumentResponse } from '@consola/conversation/mcpApp';
import { FORBIDDEN_SANDBOX_ENV_NAMES } from '@consola/sandbox';
import {
  Connectivity,
  ConnectionTransientError,
  EnvironmentSupervisor,
  HostConnection,
  HostConnectionTarget,
  readHostAddress,
  Wakeups,
} from '@consola/conversation-client/connection';
import type { PassProvider } from '@consola/conversation-client/connection';
import { startThreadTurn } from '@consola/conversation-client/operations';
import { HOST_WS_METHODS, request } from '@consola/conversation-client/rpc';
import {
  ConversationRecordReadError,
  openLiveConversation,
  openStoredConversation,
} from '@consola/conversation-client/state/conversation';
import type {
  Conversation,
  ConversationRecordAnswer,
  ConversationRecordSource,
  ConversationState,
} from '@consola/conversation-client/state/conversation';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Logger from 'effect/Logger';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Socket from 'effect/socket/Socket';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import {
  STAND_IN_INSTALLATION,
  STAND_IN_REPOSITORY,
  startRunnerApiTap,
  startStandInAnthropic,
  startStandInGitHub,
  startStandInOpenAI,
} from './standInGitHub.ts';
import type {
  RunnerApiTap,
  StandInAnthropic,
  StandInGitHub,
  StandInOpenAI,
} from './standInGitHub.ts';

const resolve = createRequire(import.meta.url).resolve;
/** The cloud app as `pnpm --filter @consola/cloud-api build` writes it (turbo's `^build` does). */
const APP_MAIN = join(dirname(resolve('@consola/cloud-api/package.json')), 'dist', 'main.js');
/** The relay as `pnpm --filter @consola/relay build` writes it (turbo's `^build` does). */
const RELAY_MAIN = join(dirname(resolve('@consola/relay/package.json')), 'dist', 'main.js');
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
/**
 * The same, its Claude replaying t3's `claude_mcp_tool_presentation` fixture, whose scrape is
 * drawn as an MCP app from the stand-in server `replayScrapeApp` holds (`@consola/host`'s
 * `testing/mcpAppReplay.ts`, which `replaySession.ts` takes for that fixture).
 */
const REPLAY_APP_SESSION_HOST = [
  REPLAY_SESSION_HOST[0] ?? '',
  MCP_APP_REPLAY_FIXTURE,
  'full-access',
];
/**
 * The fixture the takeover's cases replay: t3's `multi_turn`, two messages, each answered in a
 * turn of its own, so the second is answered once another runner took the session over (the one
 * `@consola/host`'s `session/bin.test.ts` takes a session over in). `simple` has one turn.
 */
const TWO_TURNS_FIXTURE = 'multi_turn';
/** What `multi_turn`'s Claude answers each of its messages (`claude_transcript.ndjson`). */
const TWO_TURNS_ANSWERS = ['first fixture turn complete', 'second fixture turn complete'] as const;
/** What each local sandbox's start script runs in the takeover's cases: the same host, on it. */
const REPLAY_TWO_TURNS_HOST = [REPLAY_SESSION_HOST[0] ?? '', TWO_TURNS_FIXTURE, 'full-access'];
/**
 * The host's own command (`@consola/host`'s `src/session/main.ts`), which a local sandbox's follow
 * script runs as `follow --socket <path>` (`CONSOLA_TEST_FOLLOW_HOST`), as the template's
 * `consola-session-follow` runs `consola-host follow`.
 */
const HOST_MAIN = join(dirname(resolve('@consola/host/package.json')), 'src', 'session', 'main.ts');
/**
 * The policy the stand-in's scrape declares, which travels with its document. No `test` in it:
 * the runner's stand-in secrets are `test`, which it scrubs out of an entry as out of any line.
 */
const SCRAPE_POLICY = { connectDomains: ['https://catalog-portal.sprocket.example'] };
/** The session gateway as `pnpm --filter @consola/session-gateway build` writes it. */
const GATEWAY_MAIN = join(
  dirname(resolve('@consola/session-gateway/package.json')),
  'dist',
  'main.js',
);

// Stand-ins, never real credentials. The runner's secret is the pool's token, the app's
// `RUNNER_SECRET` (at least 32 printable characters); `RELAY_SECRET` is shared between `cloud-api`
// and `apps/relay`. The model key is the workspace's, which the person sets; `cloud-api` and
// `apps/relay` hold it and every minted GitHub token behind the relay so neither enters the runner
// or sandbox, while each claim hands the runner a per-session relay token alone, which the runner
// scrubs from everything it says. Better Auth signs session cookies with the app's
// `BETTER_AUTH_SECRET`, and so does the test.
const RUNNER_SECRET = 'runner-secret-sprocket-0123456789abcdef';
const RELAY_SECRET = 'relay-secret-sprocket-e2e-0123456789abcdef';
// Realistic upstream shapes and lengths (at least 32 characters): a short stand-in such as `test`
// turns up in the record's own words (a policy's `.test` domain), and the runner rightly scrubs it
// out of them; realistic `sk-ant-api03-...` and `sk-proj-...` prefixes also exercise the runtime
// sandbox credential guard if any key ever tried to cross the boundary.
const MODEL_KEY = 'sk-ant-api03-sprocket-e2e-model-key-0123456789abcdef';
const CODEX_MODEL_KEY = 'sk-proj-sprocket-e2e-codex-key-0123456789abcdef';
/** The key the app seals what reaches a session's host with: made for the run. */
const SESSION_SECRETS_KEY = randomBytes(32).toString('base64');
/**
 * The key the app seals the workspace's model keys with, which the pool needs: made for the run.
 */
const CONNECTION_SECRETS_KEY = randomBytes(32).toString('base64');
const AUTH_SECRET = 'auth-secret-sprocket-e2e-0123456789abcdef';
/** The secret the gateway presents to the app's gateway routes: the app's `GATEWAY_SECRET`. */
const GATEWAY_SECRET = 'gateway-secret-sprocket-e2e-0123456789abcdef';
/** The repository the workspace's GitHub installation covers. */
const REPOSITORY = STAND_IN_REPOSITORY.fullName;
/** Legacy path where git tokens used to be written: tests assert this file never exists. */
const GIT_TOKEN_FILE = join('workspace', '.consola', 'git-token');
/** Acme's person, whom the test signs in. */
const PERSON = { id: 'person-acme-1', name: 'Ada Acme', email: 'ada@acme.test' } as const;
/** The workspace the person makes, whose sessions the pool's runner runs. */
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

/**
 * How long a token the stand-in GitHub mints lasts in the case that sees it rotated behind the
 * relay: 62 s is under `cloud-api`'s `GIT_TOKEN_REFRESH_SECONDS` (900 s), so every resolve mints a
 * fresh token, and `cloud-api`'s `until` (`expiresAt - 60 s`) lets `apps/relay` cache it for ~2 s
 * before expiring and transparently fetching the next rotated token without touching the sandbox.
 */
const ROTATING_TOKEN_LIFETIME_MS = 62_000;
/**
 * The lease of the case that sees its token rotated (`RUNNER_LEASE_SECONDS`): renewed about every
 * 4 s, each renewal minting (the token's lifetime decides that), with twice the shortest lease's
 * budget before the sweep can take it from a runner a loaded machine holds up.
 */
const ROTATING_LEASE_SECONDS = 12;
/**
 * The lease of the takeover's cases (`RUNNER_LEASE_SECONDS`), as the rotating case's: once a
 * runner went away, its lease runs out within 12 s, the sweep (every 4 s, a third of the lease)
 * offers the session for takeover, and the next runner's poll (`takeovers`) claims it. Twice the
 * shortest lease the app takes, so a runner a loaded machine holds up for a few seconds keeps it
 * (a 6 s lease is lost by a runner stalled about 4 s).
 */
const TAKEOVER_LEASE_SECONDS = 12;
/**
 * How long the page waits, once its turn settled, before the first runner is killed in the case
 * that reads what it had copied: the runner sends a batch within a second of its first line
 * (`RECORD_BATCH_WAIT_MS`), and the page has seen nothing new for a second already. A margin, not
 * a promise: on a loaded machine its last batch may not be taken by then, so that case holds the
 * record to the first answer at least, and to no more than the page saw.
 */
const COPY_CATCH_UP_MS = 5000;

/** Starting node and loading t3 takes seconds; under load, far more. */
const WAIT_MS = 90_000;
const TEST_TIMEOUT_MS = 240_000;
/** A takeover's case runs two runners, two turns and a lease run out: a longer bound. */
const TAKEOVER_TIMEOUT_MS = 420_000;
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
  /** When it ended, in epoch seconds; null while it lives. */
  readonly endedAt: number | null;
};

/**
 * A pass as the app answers it (`CloudSessionPass` in its contract): `via` says where `hostUrl`
 * leads, the session gateway or the host's own address.
 */
type CloudSessionPass = {
  readonly pass: string;
  readonly hostUrl: string;
  readonly via: 'gateway' | 'host';
};

/**
 * Whether the client takes a pass's address as the session gateway's, as cloud-web's page does
 * (its `throughGateway`): only the app's `host` drops the check that the address names the
 * session.
 */
const throughGateway = (pass: CloudSessionPass): boolean => pass.via !== 'host';

/** One test's machine: its folder, its home, the fake CLIs' record and the environment. */
type Machine = {
  readonly root: string;
  readonly home: string;
  readonly record: string;
  readonly env: NodeJS.ProcessEnv;
  /** The app's PGlite folder. */
  readonly database: string;
  /**
   * The runner's temporary folder (its `TMPDIR`), where its local sandboxes are made, so the test
   * can read what it wrote into one. Apart from `root`, and short: a sandbox's host keeps its state
   * under it, and a Unix socket's path holds 103 bytes.
   */
  readonly sandboxes: string;
  /**
   * The temporary folder (`TMPDIR`) of a second runner, which takes the first one's session over:
   * a folder of its own, private and short as the first's, since the host refuses a follow socket
   * in a folder others may open (Linux's `/tmp`).
   */
  readonly secondSandboxes: string;
  /**
   * Where runners that take each other's sessions over make their sandboxes
   * (`CONSOLA_TEST_SANDBOX_ROOT`): each `<root>/<id>/`, with its record (`SANDBOX_RECORD_FILE`),
   * so a second runner process attaches to one by its id.
   */
  readonly sandboxRoot: string;
};

/** The person signed in: their session's token, and the workspace they made, active in it. */
type SignedIn = { readonly token: string; readonly workspaceId: string };

/**
 * Where a runner's sandboxes are, and what their follow script runs:
 *
 * - `own`: in its own temporary folder, their records in its memory, so no other runner reaches
 *   them;
 * - `shared`: on the machine's root (`CONSOLA_TEST_SANDBOX_ROOT`), so another runner takes their
 *   sessions over, the follow script running the host's `follow` (`CONSOLA_TEST_FOLLOW_HOST`);
 * - `shared-before-follow`: on that root, from a template made before the follow script
 *   (`CONSOLA_TEST_FOLLOW=missing`: it exits 127), so a session cannot be taken over.
 */
type RunnerSandboxes = 'own' | 'shared' | 'shared-before-follow';

/**
 * What a case changes about the cloud `beforeEach` makes for it (`itOn`): the lease's term (the
 * app's `RUNNER_LEASE_SECONDS`, its default unless named), how long the stand-in GitHub's tokens
 * last (its hour unless named), and what the first runner's sandboxes run and where they are
 * (`simple` on the real host, in its own folder, unless named).
 */
type CloudSettings = {
  readonly leaseSeconds?: number;
  readonly tokenLifetimeMs?: number;
  readonly sessionHost?: readonly string[];
  readonly sandboxes?: RunnerSandboxes;
};

/** Each case's settings, by its name; a case not here runs on the defaults. */
const caseSettings = new Map<string, CloudSettings>();

/** `it`, whose cloud `beforeEach` makes under `settings`. */
const itOn = (
  settings: CloudSettings,
  name: string,
  body: () => Promise<void>,
  timeoutMs: number,
) => {
  caseSettings.set(name, settings);
  it(name, body, timeoutMs);
};

/** Everything one test runs on: its machine, the person signed in, the app, relay and runner. */
type Cloud = {
  readonly machine: Machine;
  readonly settings: CloudSettings;
  readonly signedIn: SignedIn;
  readonly passPrivateKey: JsonWebKey;
  /** The GitHub the app and relay call: mints session tokens and answers proxied git/REST/GraphQL calls. */
  readonly gitHub: StandInGitHub;
  /** The Anthropic API stand-in the relay calls with the workspace's Claude model key. */
  readonly anthropic: StandInAnthropic;
  /** The OpenAI API stand-in the relay calls with the workspace's Codex model key. */
  readonly openAi: StandInOpenAI;
  /** Where the relay's run and internal doors listen. */
  readonly relay: AppRelay;
  /** Captures every `/api/runner/*` HTTP response between the runner and `cloud-api`. */
  readonly runnerTap: RunnerApiTap;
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

/** Sends `pid` SIGKILL: one that has ended is nothing. */
const killUnlessEnded = (pid: number): void => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Ended: nothing to kill.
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
/** Every relay process the test started. */
let relays: Started[] = [];
/** Every runner process the test started, those it stopped or killed included. */
let runners: Started[] = [];
/** Every gateway process the test started. */
let gateways: Started[] = [];
/** The test's stand-in GitHub, from before the app first starts. */
let gitHub: StandInGitHub | undefined;
/** The test's stand-in Anthropic API, from before the relay starts. */
let anthropic: StandInAnthropic | undefined;
/** The test's stand-in OpenAI API, from before the relay starts. */
let openAi: StandInOpenAI | undefined;
/** The transparent proxy capturing every `/api/runner/*` response. */
let runnerTap: RunnerApiTap | undefined;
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

/** Where the session relay listens: its run door (for sandboxes) and internal door (for the API). */
type AppRelay = { readonly runPort: number; readonly internalPort: number };

/**
 * The shared pool the app serves its runners: the key passes are signed with, the GitHub it
 * mints each session's git token from, the relay it hands sessions to, and its lease's term in
 * seconds (the app's default unless named).
 */
type AppRunner = {
  readonly passPrivateKey: JsonWebKey;
  readonly gitHub: StandInGitHub;
  readonly relay: AppRelay;
  readonly leaseSeconds?: number | undefined;
};

/** Where the session gateway listens, when the app names sessions' hosts by it. */
type AppGateway = { readonly port: number };

/** The gateway's address for sessions, as the app fills it in (`SESSION_GATEWAY_URL`). */
const gatewayTemplate = (gateway: AppGateway) =>
  `http://{session}.sessions.localhost:${gateway.port}`;

/** Where the gateway serves saved app documents, each session's on its own origin. */
const appDocumentsTemplate = (gateway: AppGateway) =>
  `http://{session}.apps.localhost:${gateway.port}`;

/** Where the gateway serves sandbox links, each on its own origin (`<session id>-<port>`). */
const linksTemplate = (gateway: AppGateway) => `http://{link}.links.localhost:${gateway.port}`;

/**
 * Every variable the app reads (`config.ts`), set here: `main.ts` loads `apps/cloud-api/.env`
 * for any left unset, and a worktree's is the developer's own. An empty one is unset to the app,
 * yet set to `.env`'s loader, so it stays empty: no webhook secret, and with `runner` null no
 * runner and no GitHub App.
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
  GITHUB_SIGN_IN_CLIENT_ID: '',
  GITHUB_SIGN_IN_CLIENT_SECRET: '',
  REGION: 'eu',
  API_HOST: '127.0.0.1',
  PORT: String(port),
  TRUSTED_PROXIES: '',
  // The stand-in's app, its key the one the stand-in made, and its REST API on loopback, which
  // the app takes only with `LOCAL_SANDBOXES=true`.
  GITHUB_APP_CLIENT_ID: runner === null ? '' : runner.gitHub.app.clientId,
  GITHUB_APP_CLIENT_SECRET: runner === null ? '' : runner.gitHub.app.clientSecret,
  GITHUB_APP_SLUG: runner === null ? '' : runner.gitHub.app.slug,
  GITHUB_APP_PRIVATE_KEY_PATH: runner === null ? '' : runner.gitHub.app.privateKeyPath,
  GITHUB_API_URL: runner === null ? '' : runner.gitHub.url,
  GITHUB_WEBHOOK_SECRET: '',
  RUNNER_SECRET: runner === null ? '' : RUNNER_SECRET,
  // Blanks a leftover in a developer's `.env`, which the app would refuse to start with.
  RUNNER_WORKSPACE_ID: '',
  RUNNER_SECRET_PREVIOUS: '',
  SHARED_POOL_MAX_SESSIONS: '',
  SHARED_POOL_START_WAIT_MINUTES: '',
  RUNNER_LEASE_SECONDS:
    runner === null || runner.leaseSeconds === undefined ? '' : String(runner.leaseSeconds),
  PASS_PRIVATE_KEY: runner === null ? '' : JSON.stringify(runner.passPrivateKey),
  SESSION_SECRETS_KEY: runner === null ? '' : SESSION_SECRETS_KEY,
  // The pool opens the workspace's sealed model key with it at each claim.
  CONNECTION_SECRETS_KEY: runner === null ? '' : CONNECTION_SECRETS_KEY,
  // A local sandbox's host is on loopback: only then does the app give the gateway its route.
  LOCAL_SANDBOXES: 'true',
  SANDBOX_HOST_SUFFIXES: '',
  GATEWAY_SECRET: gateway === null ? '' : GATEWAY_SECRET,
  SESSION_GATEWAY_URL: gateway === null ? '' : gatewayTemplate(gateway),
  APP_DOCUMENTS_URL: gateway === null ? '' : appDocumentsTemplate(gateway),
  SANDBOX_LINKS_URL: gateway === null ? '' : linksTemplate(gateway),
  // The relay paired with the shared pool; no email and no Slack.
  RELAY_SECRET: runner === null ? '' : RELAY_SECRET,
  RELAY_URL: runner === null ? '' : `http://127.0.0.1:${runner.relay.runPort}`,
  RELAY_INTERNAL_URL: runner === null ? '' : `http://127.0.0.1:${runner.relay.internalPort}`,
  RELAY_ALLOW_LOOPBACK: runner === null ? '' : 'true',
  RESEND_API_KEY: '',
  EMAIL_FROM: '',
  SLACK_PUBLIC_URL: '',
});

/**
 * Starts the built relay on `relay.runPort` and `relay.internalPort` for `app`, pointing its
 * pinned upstream origins at the test's loopback stand-ins so every config variable is explicitly
 * set and `apps/relay/.env` fills none.
 */
const startRelayProcess = async (
  on: Machine,
  app: App,
  relay: AppRelay,
  standInGitHub: StandInGitHub,
  standInAnthropic: StandInAnthropic,
  standInOpenAI: StandInOpenAI,
): Promise<Started> => {
  const started = startNode(RELAY_MAIN, [], {
    ...on.env,
    RELAY_SECRET,
    API_URL: app.url,
    HOST: '127.0.0.1',
    RUN_PORT: String(relay.runPort),
    INTERNAL_HOST: '127.0.0.1',
    INTERNAL_PORT: String(relay.internalPort),
    RELAY_ALLOW_LOOPBACK: 'true',
    RELAY_ANTHROPIC_URL: standInAnthropic.url,
    RELAY_OPENAI_URL: standInOpenAI.url,
    RELAY_GITHUB_GIT_URL: standInGitHub.gitUrl,
    RELAY_GITHUB_API_URL: standInGitHub.url,
  });
  relays.push(started);
  await waitFor(() => {
    if (!isRunning(started.child)) {
      throw new Error(`the relay exited; its stderr:\n${started.stderr()}`);
    }
    return started
      .stdout()
      .includes(`Consola relay: the run door on http://127.0.0.1:${relay.runPort},`)
      ? true
      : undefined;
  }, 'the relay to listen');
  return started;
};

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
 * Writes the workspace's installation of Consola's GitHub App (`github_installation`), the
 * stand-in's, connected by the person, with the app stopped: the row the app's own GitHub callback
 * writes once GitHub answered (`connect` in `installationStore.ts`). The pool lists its
 * repositories for a start, and pins and mints a session's token on it.
 */
const writeInstallation = async (database: string, workspaceId: string): Promise<void> => {
  const db = new PGlite(database);
  try {
    await db.query(
      'insert into github_installation (installation_id, workspace_id, account_id, account_login, account_type, connected_by, connected_at) values ($1, $2, $3, $4, $5, $6, $7)',
      [
        STAND_IN_INSTALLATION.id,
        workspaceId,
        STAND_IN_INSTALLATION.account.id,
        STAND_IN_INSTALLATION.account.login,
        STAND_IN_INSTALLATION.account.type,
        PERSON.id,
        new Date().toISOString(),
      ],
    );
  } finally {
    await db.close();
  }
};

/**
 * Signs Acme's person in without Google. The app, started once with no runner, makes and migrates
 * its PGlite folder; with it stopped, the test writes the person and their session
 * (`writePerson`). Started again, the app makes their workspace through `POST /api/workspaces`,
 * as the web app asks, so it is born whole (its owner's `member` row, its first team) and is
 * the session's active workspace. With the app stopped again, the test writes the workspace's
 * GitHub installation (`writeInstallation`).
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
  await writeInstallation(on.database, workspace.id);
  return { token, workspaceId: workspace.id };
};

/** Every body the app answered the person, as text, for the secret check. */
let answeredBodies: string[] = [];

/** Asks `app` as the person signed in, from the page of their workspace. */
const ask = async <A>(
  { app, signedIn }: { readonly app: App; readonly signedIn: SignedIn },
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
): Promise<Answer<A>> => {
  const headers = fromPage(signedIn.token, signedIn.workspaceId);
  const request: RequestInit = { method, headers };
  if (body !== undefined) {
    headers.set('content-type', 'application/json');
    request.body = JSON.stringify(body);
  }
  const response = await fetch(`${app.url}${path}`, request);
  const text = await response.text();
  answeredBodies.push(text);
  return { status: response.status, body: JSON.parse(text) as A };
};

/** Asks the app's API as the person signed in, from the page of their workspace. */
const askApp = <A>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) =>
  ask<A>(current(), method, path, body);

const readSession = async (sessionId: string): Promise<CloudSession> => {
  const answer = await askApp<CloudSession>('GET', `/api/cloud-sessions/${sessionId}`);
  expect(answer.status).toBe(200);
  return answer.body;
};

/**
 * Starts a session for `harness` on the repository the workspace's installation covers; it is
 * `starting`, its start waiting in the pool's line, until the runner that claims it says.
 */
const startSession = async (harness: 'claude' | 'codex' = 'claude'): Promise<CloudSession> => {
  const answer = await askApp<CloudSession>('POST', '/api/cloud-sessions', {
    repository: REPOSITORY,
    harness,
  });
  expect(answer.status).toBe(201);
  expect(answer.body).toMatchObject({
    status: 'starting',
    repository: REPOSITORY,
    harness,
    personId: PERSON.id,
    workspaceId: current().signedIn.workspaceId,
    // The shared pool names no runner: the one that claims the session's lease runs it.
    runnerId: null,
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

/**
 * What the conversation's client was handed and wrote down: every pass, and every log entry of the
 * program it ran in (the client's fibers and the test's), each whole, as JSON.
 */
type ClientSeen = { readonly passes: string[]; readonly logged: string[] };

const clientSeen = (): ClientSeen => ({ passes: [], logged: [] });

/** A failure of the app's pass route, as the attempt's: retried with backoff, as a page's is. */
const noPass = (detail: string) =>
  new ConnectionTransientError({ reason: 'remote-unavailable', detail });

/**
 * The pass provider a page hands the client: the app's pass route for the session (`POST
 * /api/cloud-sessions/{id}/pass`), asked as the person, as cloud-web asks it, each pass kept for
 * the secret check. The client asks it for each socket, and again once a pass is due for renewal.
 */
const passFromApp = (sessionId: string, seen: ClientSeen): PassProvider =>
  Effect.tryPromise({
    try: () => askApp<CloudSessionPass>('POST', `/api/cloud-sessions/${sessionId}/pass`),
    catch: () => noPass('The app did not answer.'),
  }).pipe(
    Effect.flatMap((answer) =>
      answer.status === 200
        ? Effect.succeed(answer.body.pass)
        : Effect.fail(noPass(`The app gave no pass (${answer.status}).`)),
    ),
    Effect.tap((pass) => Effect.sync(() => seen.passes.push(pass))),
  );

/**
 * Where a page's client reads an ended session's record: the app's record route (`GET
 * /api/cloud-sessions/{id}/record`), its answer handed in as it came.
 */
const recordFromApp = (sessionId: string): ConversationRecordSource => ({
  read: Effect.tryPromise({
    try: () => askApp<ConversationRecordAnswer>('GET', `/api/cloud-sessions/${sessionId}/record`),
    catch: () => new ConversationRecordReadError({ message: 'The app did not answer.' }),
  }).pipe(
    Effect.flatMap((answer) =>
      answer.status === 200
        ? Effect.succeed(answer.body)
        : Effect.fail(
            new ConversationRecordReadError({ message: `The app answered ${answer.status}.` }),
          ),
    ),
  ),
});

/**
 * A logger that keeps every entry whole, as JSON (its message parts, its cause and its
 * annotations), for the secret check, and prints nothing.
 */
const keepLogs = (seen: ClientSeen) =>
  Logger.layer([Logger.make((entry) => seen.logged.push(Logger.formatJson.log(entry)))], {
    mergeWithExisting: false,
  });

/**
 * The client's layers for the session's host at `address` (the sandbox's own, or the session's
 * gateway address with `gateway`), as a page provides them: its `WebSocket` and `fetch` (Node's
 * globals here), the app's pass route and the page's `crypto` (a command's id). Every log of the
 * program it is provided to, the client's own fibers and the test's alike, goes to `keepLogs`.
 */
const clientLayer = (sessionId: string, address: string, gateway: boolean, seen: ClientSeen) =>
  EnvironmentSupervisor.layer(
    new HostConnectionTarget({
      environmentId: EnvironmentId.make(sessionId),
      label: "Sprocket's cloud session",
    }),
  ).pipe(
    Layer.provide(
      HostConnection.layerWebSocket({
        httpBaseUrl: address,
        gateway,
        pass: passFromApp(sessionId, seen),
      }),
    ),
    Layer.provide(
      Layer.mergeAll(
        Connectivity.layerUnknown,
        Wakeups.layerNone,
        Socket.layerWebSocketConstructorGlobal,
        FetchHttpClient.layer,
      ),
    ),
    Layer.provideMerge(Layer.merge(keepLogs(seen), SecureRandom.layerWebCrypto)),
  );

/** The conversation's state once `holds` says so, waited for up to `WAIT_MS`. */
const stateWhere = (
  conversation: Conversation,
  what: string,
  holds: (state: ConversationState) => boolean,
) =>
  SubscriptionRef.changes(conversation.state).pipe(
    Stream.filter(holds),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.timeoutOrElse({
      duration: Duration.millis(WAIT_MS),
      orElse: () => Effect.die(new Error(`timed out waiting for ${what}`)),
    }),
  );

/**
 * A projection less what a host's stop changes in it once the turn has settled: its provider
 * sessions (stopped) and when it last changed.
 */
const lessTheStop = (projection: OrchestrationV2ThreadProjection | null) =>
  projection === null ? null : { ...projection, providerSessions: [], updatedAt: null };

/** Returns once the conversation's stream has stayed at one sequence for a second. */
const settled = Effect.fn('settled')(
  function* (conversation: Conversation) {
    let seen = (yield* SubscriptionRef.get(conversation.state)).stream.sequence;
    while (true) {
      yield* Effect.sleep(Duration.seconds(1));
      const now = (yield* SubscriptionRef.get(conversation.state)).stream.sequence;
      if (now === seen) return;
      seen = now;
    }
  },
  Effect.timeoutOrElse({
    duration: Duration.millis(WAIT_MS),
    orElse: () => Effect.die(new Error('timed out waiting for the conversation to settle')),
  }),
);

/**
 * The answer's text, once the conversation's projection holds an answer with `expected` (the
 * `simple` fixture's unless named).
 */
const answerIn = (state: ConversationState, expected: string = ASSISTANT_TEXT) => {
  for (const item of state.stream.projection?.turnItems ?? []) {
    if (item.type === 'assistant_message' && item.text.includes(expected)) return item.text;
  }
  return undefined;
};

/**
 * A fixture's message (`simple`'s unless named), the `n`th of the conversation, as a page's
 * composer sends it: the fixture's `n`th message, or its first when it has no `n`th; the first
 * seeds the thread's title.
 */
const fixtureMessage = Effect.fn('fixtureMessage')(function* (
  threadId: ThreadId,
  n: number,
  fixture = 'simple',
) {
  const { variant, text, messages } = yield* loadReplay(fixture);
  const said = messages[n - 1] ?? text;
  const turn = {
    threadId,
    message: {
      messageId: MessageId.make(`message:${threadId}:${n}`),
      role: 'user' as const,
      text: said,
      attachments: [],
    },
    modelSelection: variant.modelSelection,
  };
  return startThreadTurn(n === 1 ? { ...turn, titleSeed: said } : turn);
});

/**
 * Sends a fixture's first message in `conversation` once it follows its host live (`simple`'s,
 * answered with `ASSISTANT_TEXT`, unless named), through the conversation's `command` as a page
 * sends one, and answers with the reply's text once the projection holds it.
 */
const chat = Effect.fn('chat')(function* (
  conversation: Conversation,
  fixture = 'simple',
  expected: string = ASSISTANT_TEXT,
) {
  yield* stateWhere(conversation, 'the conversation to follow its host', (state) => {
    return state.thread === 'live';
  });
  yield* conversation.command(yield* fixtureMessage(conversation.threadId, 1, fixture));
  const answered = yield* stateWhere(conversation, "the host's answer", (state) => {
    return answerIn(state, expected) !== undefined;
  });
  return answerIn(answered, expected) ?? '';
});

/**
 * Every encoded form of `secret` that could carry it into a sandbox file, env var, HTTP wire body,
 * or log line: raw, URL-encoded, base64, JSON-escaped, and Git Smart HTTP `Basic` base64
 * (`x-access-token:<secret>`).
 */
const encodedFormsOf = (secret: string): string[] => {
  if (secret === '') return [];
  const gitBasicPayload = Buffer.from(`x-access-token:${secret}`, 'utf8').toString('base64');
  const forms = new Set<string>([
    secret,
    encodeURIComponent(secret),
    Buffer.from(secret, 'utf8').toString('base64'),
    JSON.stringify(secret).slice(1, -1),
    gitBasicPayload,
    `Basic ${gitBasicPayload}`,
  ]);
  return [...forms].filter((form) => form !== '');
};

/** Asserts that `haystack` contains ZERO occurrences of any encoded form of `secrets`. */
const assertNoSecretsInText = (
  haystack: string,
  secrets: readonly string[],
  where: string,
): void => {
  for (let index = 0; index < secrets.length; index += 1) {
    const secret = secrets[index] ?? '';
    for (const form of encodedFormsOf(secret)) {
      expect(
        haystack.includes(form),
        `encoded secret[${index}] (length ${form.length}) leaked in ${where}`,
      ).toBe(false);
    }
  }
};

/** Every upstream credential that must never enter any runner response or sandbox. */
const upstreamSecrets = (): string[] => [
  MODEL_KEY,
  CODEX_MODEL_KEY,
  ...current().gitHub.mints.map((mint) => mint.token),
];

/**
 * Recursively walks EVERY file, subdirectory, and symlink under `sandboxDir` (including
 * `workspace/`, `local-sandbox-env.json`, `sandbox.json`, and hidden files) and asserts ZERO
 * occurrences of ANY encoded form of `secrets`, plus absence of the legacy git-token file.
 */
const assertNoSecretsInSandboxDir = (sandboxDir: string, secrets: readonly string[]): void => {
  expect(existsSync(sandboxDir), `sandbox directory ${sandboxDir} should exist`).toBe(true);
  expect(existsSync(join(sandboxDir, GIT_TOKEN_FILE))).toBe(false);
  const formsBySecret = secrets.map((secret, index) => ({
    index,
    forms: encodedFormsOf(secret).map((text) => ({
      text,
      bytes: Buffer.from(text, 'utf8'),
    })),
  }));
  const scannedFiles: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      const relPath = relative(sandboxDir, fullPath);
      for (const { index, forms } of formsBySecret) {
        for (const { text } of forms) {
          expect(
            relPath.includes(text),
            `encoded secret[${index}] leaked in sandbox path ${relPath}`,
          ).toBe(false);
        }
      }
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (entry.isSymbolicLink()) {
        const target = readlinkSync(fullPath);
        for (const { index, forms } of formsBySecret) {
          for (const { text } of forms) {
            expect(
              target.includes(text),
              `encoded secret[${index}] leaked in sandbox symlink ${relPath}`,
            ).toBe(false);
          }
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const raw = readFileSync(fullPath);
      const utf8 = raw.toString('utf8');
      scannedFiles.push(relPath);
      for (const { index, forms } of formsBySecret) {
        for (const { text, bytes } of forms) {
          expect(
            raw.includes(bytes) || utf8.includes(text),
            `encoded secret[${index}] leaked in sandbox file ${relPath}`,
          ).toBe(false);
        }
      }
    }
  };
  walk(sandboxDir);
  expect(scannedFiles.length, `scanned files inside ${sandboxDir}`).toBeGreaterThan(0);
};

/**
 * Asserts that `variables` holds no forbidden upstream credential variable name (case-insensitive)
 * and no encoded form of `secrets` in any key or value.
 */
const assertNoSecretsInVariables = (
  variables: Readonly<Record<string, string>>,
  secrets: readonly string[],
): void => {
  const upperKeys = Object.keys(variables).map((key) => key.toUpperCase());
  for (const forbidden of FORBIDDEN_SANDBOX_ENV_NAMES) {
    expect(upperKeys).not.toContain(forbidden);
  }
  assertNoSecretsInText(JSON.stringify(variables), secrets, 'sandbox environment variables');
};

/**
 * Every secret the test made or the stand-in GitHub minted: none (in any encoded form) may show in
 * what any app process, the relay, the gateway or the runner printed, nor in any entry logged where
 * the conversation's client ran (`client`, when one connected): its message parts, its cause and
 * its annotations. Nor may any of them but the person's own session and passes show in what the app
 * answered the person (`answeredBodies`), nor may any upstream secret (model keys, GitHub tokens,
 * infrastructure secrets) appear in ANY captured `/api/runner/*` HTTP response. The workspace's
 * model keys and every git token (rotated ones too) stay behind `cloud-api` and `apps/relay`, while
 * each claim's relay token (`extraSecrets`) is scrubbed by the runner.
 */
const expectNothingSecretPrinted = (
  passes: readonly string[],
  client?: ClientSeen,
  extraSecrets: readonly string[] = [],
) => {
  const { passPrivateKey, signedIn, gitHub, runnerTap: tap } = current();
  // Every runner's, one a case stopped or killed and the one that took its session over included.
  const printed = [
    ...[...apps, ...relays, ...gateways, ...runners].flatMap((started) => [
      started.stdout(),
      started.stderr(),
    ]),
    ...(client?.logged ?? []),
  ].join('\n');
  const minted = gitHub.mints.map((mint) => mint.token);
  // Every line of the app's private key's body, so no part of it shows either.
  const appKey = gitHub.app.privateKeyPem
    .split('\n')
    .filter((line) => line !== '' && !line.startsWith('-----'));
  const neverInRunnerResponses = [
    RUNNER_SECRET,
    RELAY_SECRET,
    MODEL_KEY,
    CODEX_MODEL_KEY,
    AUTH_SECRET,
    GATEWAY_SECRET,
    SESSION_SECRETS_KEY,
    CONNECTION_SECRETS_KEY,
    String(passPrivateKey.d),
    gitHub.app.clientSecret,
    ...appKey,
    ...minted,
  ];
  const neverAnswered = [...neverInRunnerResponses, ...extraSecrets];
  // The pool lists the installation's repositories with a token of its own before any start.
  expect(minted.length).toBeGreaterThan(0);
  assertNoSecretsInText(
    printed,
    [...neverAnswered, signedIn.token, ...passes],
    'process stdout/stderr and conversation-client logs',
  );
  assertNoSecretsInText(answeredBodies.join('\n'), neverAnswered, 'app API responses');
  // Every `/api/runner/*` response captured on the wire between `cloud-api` and the runner must be
  // free of all upstream keys, minted GitHub tokens, infrastructure secrets, and user credentials.
  const runnerResponses = tap.responses.filter((entry) => entry.path.startsWith('/api/runner/'));
  expect(runnerResponses.length).toBeGreaterThan(0);
  const runnerWireText = runnerResponses
    .map((entry) => `${JSON.stringify(entry.headers)}\n${entry.body}`)
    .join('\n');
  assertNoSecretsInText(
    runnerWireText,
    [...neverInRunnerResponses, signedIn.token, ...passes],
    '/api/runner/* HTTP responses',
  );
  // Each runner's stdout is empty: everything it says goes to the app, its log to stderr.
  for (const runner of runners) expect(runner.stdout()).toBe('');
};

/**
 * The runner over local sandboxes, calling `apiTarget`'s runner routes (`--api-url`, its origin)
 * with the pool's token alone of its variables, as the test's stand-in: a session's relay address
 * and per-session token come with its claim. Its temporary folder (`TMPDIR`) is `temporary`, the
 * machine's `sandboxes` unless named, where a sandbox's host keeps its state and its follow
 * socket; its sandboxes are made there too, or on the machine's root (`sandboxes`,
 * `RunnerSandboxes`). Their start script runs `sessionHost` (`CONSOLA_TEST_SESSION_HOST`), and
 * each records the variables it was made with in its folder (`CONSOLA_TEST_RECORD_SANDBOX_ENV`),
 * which the test reads (`sandboxVariables`).
 */
const startRunner = (
  on: Machine,
  apiTarget: { readonly url: string },
  sessionHost: readonly string[],
  sandboxes: RunnerSandboxes = 'own',
  temporary: string = on.sandboxes,
): Started => {
  const env: NodeJS.ProcessEnv = {
    ...on.env,
    TMPDIR: temporary,
    CONSOLA_RUNNER_SECRET: RUNNER_SECRET,
    CONSOLA_TEST_SESSION_HOST: JSON.stringify(sessionHost),
    CONSOLA_TEST_RECORD_SANDBOX_ENV: '1',
  };
  if (sandboxes !== 'own') env.CONSOLA_TEST_SANDBOX_ROOT = on.sandboxRoot;
  if (sandboxes === 'shared') env.CONSOLA_TEST_FOLLOW_HOST = JSON.stringify([HOST_MAIN]);
  if (sandboxes === 'shared-before-follow') env.CONSOLA_TEST_FOLLOW = 'missing';
  const started = startNode(LOCAL_RUNNER, ['--api-url', apiTarget.url], env);
  runners.push(started);
  return started;
};

/**
 * The runner is online once the app offers the person a session on the workspace's repository
 * with Claude: a runner asked for work, the workspace has a model key for Claude, and its GitHub
 * installation lists the repository. The pool reads a runner online for a minute after it last
 * asked, so after a runner's restart this may answer before the new one has asked: a start then
 * waits in line for it.
 */
const untilRunnerConnected = async (runner: Started) => {
  const options = await waitFor(async () => {
    if (!isRunning(runner.child)) {
      throw new Error(`the runner exited; its stderr:\n${runner.stderr()}`);
    }
    const answer = await askApp<unknown>('GET', '/api/cloud-sessions/options');
    return answer.status === 200 ? answer.body : undefined;
  }, 'the runner to ask for work');
  expect(options).toEqual({ repositories: [REPOSITORY], harnesses: ['claude'] });
};

/** The folder of the one local sandbox the runner runs, which its stop removes. */
const theSandbox = (): string => {
  const { sandboxes } = current().machine;
  const made = readdirSync(sandboxes).filter((name) => name.startsWith('consola-local-sandbox-'));
  expect(made).toHaveLength(1);
  return join(sandboxes, made[0] ?? '');
};

/**
 * The variables the one local sandbox the runner runs was made with, as the local provider
 * recorded them (`LOCAL_SANDBOX_ENV_FILE`, which `startRunner` asks for). They hold the session
 * relay token: compare them, never print them.
 */
const sandboxVariables = (): Readonly<Record<string, string>> =>
  JSON.parse(readFileSync(join(theSandbox(), LOCAL_SANDBOX_ENV_FILE), 'utf8')) as Record<
    string,
    string
  >;

/** The tokens the stand-in GitHub minted for sessions (not the app's own, to list repositories). */
const sessionMints = () => current().gitHub.mints.filter((mint) => mint.repositoryIds !== null);

/** The records of the sandboxes on `root` (`SANDBOX_RECORD_FILE`), those still there. */
const recordsOn = (root: string): LocalSandboxRecord[] =>
  (existsSync(root) ? readdirSync(root) : []).flatMap((id) => {
    try {
      const text = readFileSync(join(root, id, SANDBOX_RECORD_FILE), 'utf8');
      return [JSON.parse(text) as LocalSandboxRecord];
    } catch {
      // Its stop removed it meanwhile, or this is no sandbox's folder.
      return [];
    }
  });

/** A sandbox on the machine's root: its id, and its session's host, which a runner started. */
type SharedSandbox = { readonly id: string; readonly hostPid: number };

/**
 * The one sandbox on the machine's root, which a second runner attaches to by its id, and its
 * session's host (`hostPid`), which the first runner started there.
 */
const theSharedSandbox = (): SharedSandbox => {
  const records = recordsOn(current().machine.sandboxRoot);
  expect(records.map((record) => record.id)).toEqual([
    expect.stringMatching(/^local-[0-9a-f]{8}$/),
  ]);
  const [record] = records;
  if (record?.hostPid === null || record === undefined) throw new Error('no session host runs');
  return { id: record.id, hostPid: record.hostPid };
};

/**
 * Every process group the sandboxes on `root` recorded (each command a sandbox ran leads one, and
 * outlives the runner that started it), each sent `signal`: one that has ended is nothing.
 */
const signalRecordedGroups = (root: string, signal: NodeJS.Signals | 0): number[] => {
  const leaders = recordsOn(root).flatMap((record) => [
    ...record.pids,
    ...(record.hostPid === null ? [] : [record.hostPid]),
  ]);
  return leaders.filter((pid) => {
    try {
      process.kill(-pid, signal);
      return true;
    } catch {
      // Ended: nothing of it runs.
      return false;
    }
  });
};

/** The processes below `runner` whose command is the host's `follow`: its follow scripts. */
const followsOf = (runner: Started): number[] => {
  const below = descendantsOf(runner.child.pid ?? -1);
  if (below.length === 0) return [];
  const table = execFileSync('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'args='], {
    encoding: 'utf8',
  });
  return table.split('\n').flatMap((row) => {
    const [pid = '', ...args] = row.trim().split(/\s+/);
    const command = args.join(' ');
    return below.includes(Number(pid)) && command.includes(`${HOST_MAIN} follow --socket `)
      ? [Number(pid)]
      : [];
  });
};

beforeEach(async ({ task }) => {
  const settings = caseSettings.get(task.name) ?? {};
  if (!existsSync(APP_MAIN)) {
    throw new Error(
      `${APP_MAIN} is not built: run \`pnpm exec turbo run test --filter=@consola/cloud-session-e2e\`, which builds it first.`,
    );
  }
  if (!existsSync(RELAY_MAIN)) {
    throw new Error(
      `${RELAY_MAIN} is not built: run \`pnpm exec turbo run test --filter=@consola/cloud-session-e2e\`, which builds it first.`,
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
  // No CLI's variable, none of the runner's secrets, none of the variables it no longer reads (a
  // git token, an API key) and no Consola setting comes from the developer's shell: the runner
  // gets only the stand-in the test gives it below.
  const env: NodeJS.ProcessEnv = { ...process.env };
  const consolaVariables = Object.keys(env).filter((name) => name.startsWith('CONSOLA_'));
  for (const name of [
    ...cliVariablesIn(env),
    ...RUNNER_SECRET_VARIABLES,
    ...NO_LONGER_READ,
    ...consolaVariables,
  ]) {
    delete env[name];
  }
  Object.assign(env, homeVariables(home), { PATH: pathWith(bin) });
  const sandboxes = mkdtempSync(join(tmpdir(), 'ccs-'));
  const secondSandboxes = mkdtempSync(join(tmpdir(), 'ccs-'));
  const on: Machine = {
    root,
    home,
    record,
    env,
    database: join(root, 'cloud-db'),
    sandboxes,
    secondSandboxes,
    sandboxRoot: join(root, 'sandboxes'),
  };
  machine = on;
  answeredBodies = [];
  const standIn = await startStandInGitHub(root, { tokenLifetimeMs: settings.tokenLifetimeMs });
  gitHub = standIn;
  const standInAnthropic = await startStandInAnthropic(MODEL_KEY);
  anthropic = standInAnthropic;
  const standInOpenAI = await startStandInOpenAI(CODEX_MODEL_KEY);
  openAi = standInOpenAI;

  const signedIn = await signIn(on);
  // The app's own key for passes (`pass-key:generate` makes one the same way).
  const passPrivateKey = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  const relayRunPort = await freePort();
  let relayInternalPort = await freePort();
  while (relayInternalPort === relayRunPort) relayInternalPort = await freePort();
  const relay: AppRelay = { runPort: relayRunPort, internalPort: relayInternalPort };
  const app = await startApp(on, {
    passPrivateKey,
    gitHub: standIn,
    relay,
    leaseSeconds: settings.leaseSeconds,
  });
  await startRelayProcess(on, app, relay, standIn, standInAnthropic, standInOpenAI);
  const tap = await startRunnerApiTap(app.port);
  runnerTap = tap;
  // The person enters the workspace's Anthropic key in Settings › Model keys before any start:
  // the pool offers Claude only with one, and the relay resolves it on demand for the session.
  const keySet = await ask<unknown>({ app, signedIn }, 'PUT', '/api/model-keys/claude', {
    key: MODEL_KEY,
  });
  expect(keySet).toEqual({
    status: 200,
    body: { harness: 'claude', state: 'set', setAt: expect.any(Number) },
  });
  const runner = startRunner(
    on,
    tap,
    settings.sessionHost ?? REPLAY_SESSION_HOST,
    settings.sandboxes,
  );
  cloud = {
    machine: on,
    settings,
    signedIn,
    passPrivateKey,
    gitHub: standIn,
    anthropic: standInAnthropic,
    openAi: standInOpenAI,
    relay,
    runnerTap: tap,
    app,
    runner,
    sandboxPids: [],
  };
  await untilRunnerConnected(runner);
}, WAIT_MS * 2);

afterEach(async () => {
  const ended = cloud;
  const endedMachine = machine;
  const endedApps = apps;
  const endedRelays = relays;
  const endedRunners = runners;
  const endedGitHub = gitHub;
  const endedAnthropic = anthropic;
  const endedOpenAi = openAi;
  const endedRunnerTap = runnerTap;
  cloud = undefined;
  machine = undefined;
  gitHub = undefined;
  anthropic = undefined;
  openAi = undefined;
  runnerTap = undefined;
  apps = [];
  relays = [];
  runners = [];
  // Nothing outlives the test: every runner, every sandbox's processes, then every relay and app.
  // A sandbox's commands lead process groups of their own, which outlive a runner killed, or one
  // that stopped and left its sessions for another: those on the machine's root are found by their
  // records, every other by the runner it ran under.
  const left = endedRunners.flatMap((runner) =>
    isRunning(runner.child) ? descendantsOf(runner.child.pid ?? -1) : [],
  );
  for (const runner of endedRunners) {
    if (isRunning(runner.child)) runner.child.kill('SIGKILL');
    await runner.exited;
  }
  if (endedMachine !== undefined) signalRecordedGroups(endedMachine.sandboxRoot, 'SIGKILL');
  for (const pid of [...(ended?.sandboxPids ?? []), ...left]) killUnlessEnded(pid);
  await endedRunnerTap?.close();
  for (const relayProcess of endedRelays) await stopApp(relayProcess);
  for (const app of endedApps) await stopApp(app);
  const endedGateways = gateways;
  gateways = [];
  for (const gateway of endedGateways) await stopApp(gateway);
  await endedGitHub?.close();
  await endedAnthropic?.close();
  await endedOpenAi?.close();
  if (endedMachine === undefined) return;
  const calls = readCalls(endedMachine.record);
  rmSync(endedMachine.root, { recursive: true, force: true });
  rmSync(endedMachine.sandboxes, { recursive: true, force: true });
  rmSync(endedMachine.secondSandboxes, { recursive: true, force: true });
  for (const call of calls) {
    expect(call).toMatchObject({ home: endedMachine.home, claudeConfigDir: '', codexHome: '' });
  }
  // The app and relay called the stand-in upstreams only as those upstreams answer.
  expect(endedGitHub?.refused ?? []).toEqual([]);
  expect(endedAnthropic?.refused ?? []).toEqual([]);
  expect(endedOpenAi?.refused ?? []).toEqual([]);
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
      // The claim warmed the session's narrowed GitHub token behind `cloud-api`, and gave the
      // runner only the session relay address and bearer token: no git-token file is written into
      // the sandbox, and neither the workspace model key nor any minted GitHub token enters its
      // environment.
      const sessionToken = sessionMints().at(-1);
      expect(sessionToken).toMatchObject({
        repositoryIds: [STAND_IN_REPOSITORY.id],
        permissions: { contents: 'write', pull_requests: 'write', workflows: 'write' },
      });
      assertNoSecretsInSandboxDir(theSandbox(), upstreamSecrets());
      const variables = sandboxVariables();
      const expectedRelayUrl = `http://127.0.0.1:${current().relay.runPort}`;
      const relayToken = variables.CONSOLA_RELAY_TOKEN ?? '';
      expect(variables.CONSOLA_RELAY_URL).toBe(expectedRelayUrl);
      expect(relayToken).toMatch(/^[A-Za-z0-9_-]{64}$/);
      expect(variables.ANTHROPIC_BASE_URL).toBe(`${expectedRelayUrl}/model/claude`);
      expect(
        variables.ANTHROPIC_AUTH_TOKEN === relayToken,
        'ANTHROPIC_AUTH_TOKEN matches relay',
      ).toBe(true);
      expect(variables.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe('1');
      assertNoSecretsInVariables(variables, upstreamSecrets());

      // Live requests from the sandbox's relay variables go through the real built `apps/relay`,
      // which injects the workspace's model key and minted GitHub token upstream and strips the
      // session relay token.
      const modelResponse = await fetch(`${variables.ANTHROPIC_BASE_URL}/v1/messages`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${variables.ANTHROPIC_AUTH_TOKEN}`,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model: 'claude-sonnet-4-6', max_tokens: 16, messages: [] }),
      });
      expect(modelResponse.status).toBe(200);
      expect(await modelResponse.json()).toMatchObject({ id: 'msg_sprocket_e2e_1' });
      expect(current().anthropic.calls).toHaveLength(1);
      expect(current().anthropic.calls[0]?.headers['x-api-key']).toBe(MODEL_KEY);
      expect(JSON.stringify(current().anthropic.calls[0]?.headers)).not.toContain(relayToken);

      const gitResponse = await fetch(
        `${variables.CONSOLA_RELAY_URL}/git/${REPOSITORY}.git/info/refs?service=git-upload-pack`,
        { headers: { authorization: `Bearer ${relayToken}` } },
      );
      expect(gitResponse.status).toBe(200);
      expect(await gitResponse.text()).toContain('service=git-upload-pack');
      expect(current().gitHub.gitCalls).toHaveLength(1);
      expect(current().gitHub.gitCalls[0]?.token).toBe(sessionToken?.token);
      expect(JSON.stringify(current().gitHub.gitCalls[0]?.headers)).not.toContain(relayToken);

      const restResponse = await fetch(
        `${variables.CONSOLA_RELAY_URL}/api/v3/repos/${REPOSITORY}/pulls`,
        { headers: { authorization: `Bearer ${relayToken}` } },
      );
      expect(restResponse.status).toBe(200);
      expect(await restResponse.json()).toEqual([
        { number: 12, title: 'Sprocket catalog refresh', state: 'open' },
      ]);
      expect(current().gitHub.restCalls).toHaveLength(1);
      expect(current().gitHub.restCalls[0]?.token).toBe(sessionToken?.token);
      expect(JSON.stringify(current().gitHub.restCalls[0]?.headers)).not.toContain(relayToken);

      const issued = await askApp<CloudSessionPass>('POST', `/api/cloud-sessions/${id}/pass`);
      expect(issued.status).toBe(200);
      expect(issued.body.hostUrl).toBe(hostUrl);
      // With no gateway, the app says the address is the host's own.
      expect(issued.body.via).toBe('host');
      const { pass } = issued.body;
      // The page's client takes the address as a host's own (not the gateway's): an origin on
      // loopback, where plain http keeps the pass on this machine.
      expect(throughGateway(issued.body)).toBe(false);
      expect(readHostAddress(hostUrl)).toEqual(Result.succeed(hostUrl));

      const client = clientSeen();
      const threadId = ThreadId.make(id);
      await Effect.runPromise(
        Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const conversation = yield* openLiveConversation(threadId, {
            source: recordFromApp(id),
            interval: '500 millis',
          });
          // Signed in with a pass the app signed (a ticket for it, then the socket), the message
          // sent, and the host's answer followed live.
          const answer = yield* chat(conversation);
          expect(answer).toContain(ASSISTANT_TEXT);
          expect(client.passes.length).toBeGreaterThan(0);
          // The host titled the thread: the client shows the title, and it reached the app
          // through the runner.
          yield* stateWhere(conversation, "the thread's title", (state) => {
            return state.stream.projection?.thread.title === REPLAY_TITLE;
          });
          yield* Effect.promise(() =>
            waitFor(
              async () => ((await readSession(id)).title === REPLAY_TITLE ? true : undefined),
              "the thread's title to reach the app",
            ),
          );

          // The turn has settled on the page: its run completed, and nothing new comes for a while.
          yield* stateWhere(conversation, 'the run to complete', (state) => {
            const runs = state.stream.projection?.runs ?? [];
            return runs.length > 0 && runs.every((run) => run.status === 'completed');
          });
          yield* settled(conversation);

          const stopped = yield* Effect.promise(() =>
            askApp<CloudSession>('POST', `/api/cloud-sessions/${id}/stop`),
          );
          expect(stopped.status).toBe(202);
          expect(stopped.body).toMatchObject({ status: 'stopped' });
          // The page reads the session stopped and says so: the client lets the host go, and the
          // conversation takes no more messages. What it shows until the record is read is what
          // it followed live.
          yield* conversation.ended;
          const seenLive = (yield* SubscriptionRef.get(conversation.state)).stream;
          yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.filter((state) => !state.desired),
            Stream.runHead,
          );
          const refused = yield* conversation
            .command(yield* fixtureMessage(threadId, 2))
            .pipe(Effect.flip);
          expect(refused._tag).toBe('ConversationEndedError');
          // Its record, which the host printed as it went and finished when the runner asked it
          // to, before the sandbox's stop, is read from the app once the runner has sealed it.
          // While it is still being copied the page keeps what it saw live, and reads again;
          // anything else (no record, a failure, a record cut off) is compared at once.
          const ended = yield* stateWhere(conversation, 'the sealed record', (state) => {
            const { record } = state;
            if (record.kind === 'not-read') return false;
            if (record.kind !== 'waiting' || record.error !== null) return true;
            return record.answer !== null && record.answer !== 'copying';
          });
          expect(ended).toMatchObject({
            phase: 'stored',
            thread: null,
            projectionFrom: 'record',
            record: { kind: 'sealed', sealedBy: 'runner', refusal: null, cutOff: null },
          });
          expect(answerIn(ended)).toContain(ASSISTANT_TEXT);
          // The conversation on the page does not change as it switches to the record, which
          // holds the thread to its end: past what the page followed live, only what the host
          // stored as it stopped, after the page let it go (its provider session, stopped).
          expect(ended.stream.sequence).toBeGreaterThanOrEqual(seenLive.sequence);
          expect(lessTheStop(ended.stream.projection)).toEqual(lessTheStop(seenLive.projection));
          expect(ended.stream.projection?.providerSessions.map((each) => each.status)).toEqual([
            'stopped',
          ]);

          // A page opened once the session ended reads the real host's record alone, from the
          // session's end as the app gives it (no host, no pass, as cloud-web's
          // `openStoredSessionChat` opens it), and shows what the page that saw it end shows.
          const { endedAt } = yield* Effect.promise(() => readSession(id));
          expect(endedAt).toEqual(expect.any(Number));
          const passesBefore = client.passes.length;
          const later = yield* openStoredConversation(threadId, {
            source: recordFromApp(id),
            endedAt: DateTime.makeUnsafe(Number(endedAt) * 1000),
          });
          const opened = yield* stateWhere(later, 'the record to be read', (state) => {
            return state.record.kind !== 'not-read' && state.record.kind !== 'waiting';
          });
          expect(opened).toMatchObject({ phase: 'stored', thread: null, projectionFrom: 'record' });
          expect(opened.record).toEqual(ended.record);
          expect(opened.stream.sequence).toBe(ended.stream.sequence);
          expect(opened.stream.projection).toEqual(ended.stream.projection);
          expect(client.passes.length).toBe(passesBefore);
        }).pipe(
          Effect.provide(clientLayer(id, hostUrl, throughGateway(issued.body), client)),
          Effect.scoped,
        ),
      );

      // The runner heard the stop on its poll and stopped the sandbox: its replayed host is gone.
      await noneAlive(sandbox, "the sandbox's processes to end");
      expect(await readSession(id)).toMatchObject({
        status: 'stopped',
        error: null,
        errorCode: null,
      });
      expect(isRunning(current().runner.child)).toBe(true);
      expectNothingSecretPrinted([pass, ...client.passes], client, [relayToken]);
    },
    TEST_TIMEOUT_MS,
  );

  itOn(
    { leaseSeconds: ROTATING_LEASE_SECONDS, tokenLifetimeMs: ROTATING_TOKEN_LIFETIME_MS },
    'rotates the session git token transparently behind cloud-api and relay without writing a token into the sandbox, and prints none',
    async () => {
      const { id } = await startSession();
      expect(await sessionOnceNot(id, 'starting')).toMatchObject({ status: 'running' });
      const sandbox = sandboxProcesses();
      expect(sandbox.length).toBeGreaterThan(0);
      assertNoSecretsInSandboxDir(theSandbox(), upstreamSecrets());
      const variables = sandboxVariables();
      const relayUrl = variables.CONSOLA_RELAY_URL ?? '';
      const relayToken = variables.CONSOLA_RELAY_TOKEN ?? '';
      expect(relayUrl).toBe(`http://127.0.0.1:${current().relay.runPort}`);
      expect(relayToken).toMatch(/^[A-Za-z0-9_-]{64}$/);
      assertNoSecretsInVariables(variables, upstreamSecrets());

      // The first Git Smart HTTP call through the relay uses a freshly minted session token (since
      // the 62 s token is under cloud-api's 15-minute refresh window); relay caches it for ~2 s
      // (`until = expiresAt - 60 s`). Once that cache entry expires, the same `CONSOLA_RELAY_TOKEN`
      // transparently receives a newly minted GitHub token upstream, with no file written into the
      // sandbox.
      const probeGit = async (): Promise<string> => {
        const response = await fetch(
          `${relayUrl}/git/${REPOSITORY}.git/info/refs?service=git-upload-pack`,
          { headers: { authorization: `Bearer ${relayToken}` } },
        );
        expect(response.status).toBe(200);
        const token = current().gitHub.gitCalls.at(-1)?.token;
        if (token === undefined) throw new Error('the stand-in Git server saw no call');
        return token;
      };
      const firstUpstreamToken = await probeGit();
      const rotatedUpstreamToken = await waitFor(async () => {
        const token = await probeGit();
        if (token !== firstUpstreamToken) return token;
        await sleep(250);
        return undefined;
      }, 'a rotated GitHub token behind cloud-api and relay');
      expect(
        rotatedUpstreamToken === firstUpstreamToken,
        'the upstream token stayed the same',
      ).toBe(false);
      const restResponse = await fetch(`${relayUrl}/api/v3/repos/${REPOSITORY}/pulls`, {
        headers: { authorization: `Bearer ${relayToken}` },
      });
      expect(restResponse.status).toBe(200);
      expect(current().gitHub.restCalls.at(-1)?.token).toBe(rotatedUpstreamToken);
      assertNoSecretsInSandboxDir(theSandbox(), upstreamSecrets());

      const stopped = await askApp<CloudSession>('POST', `/api/cloud-sessions/${id}/stop`);
      expect(stopped.status).toBe(202);
      await noneAlive(sandbox, "the sandbox's processes to end");
      expect(await sessionOnceNot(id, 'running')).toMatchObject({
        status: 'stopped',
        error: null,
        errorCode: null,
      });
      // Every token the stand-in minted, the claim's and each rotated one, plus the session relay
      // token, is among what may never show in a log, a record or an answer.
      expect(sessionMints().length).toBeGreaterThanOrEqual(2);
      expectNothingSecretPrinted([], undefined, [relayToken]);
    },
    TEST_TIMEOUT_MS,
  );

  itOn(
    { sessionHost: STAND_IN_HOST },
    'keeps model keys and git tokens out of sandboxes, enforces harness/repo isolation, and revokes on stop',
    async () => {
      // Configure BOTH Claude (sk-ant-api03-...) and Codex (sk-proj-...) workspace keys.
      const claudeKeySet = await askApp<unknown>('PUT', '/api/model-keys/claude', {
        key: MODEL_KEY,
      });
      expect(claudeKeySet).toEqual({
        status: 200,
        body: { harness: 'claude', state: 'set', setAt: expect.any(Number) },
      });
      const codexKeySet = await askApp<unknown>('PUT', '/api/model-keys/codex', {
        key: CODEX_MODEL_KEY,
      });
      expect(codexKeySet).toEqual({
        status: 200,
        body: { harness: 'codex', state: 'set', setAt: expect.any(Number) },
      });
      const offered = await askApp<{ repositories: string[]; harnesses: string[] }>(
        'GET',
        '/api/cloud-sessions/options',
      );
      expect(offered).toEqual({
        status: 200,
        body: { repositories: [REPOSITORY], harnesses: ['claude', 'codex'] },
      });

      const expectedRelayUrl = `http://127.0.0.1:${current().relay.runPort}`;
      const resolveRelaySession = async (token: string, target: 'model' | 'git') => {
        const response = await fetch(`${current().app.url}/api/relay/session/resolve`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${RELAY_SECRET}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ token, target }),
        });
        const body: unknown = await response.json();
        return { status: response.status, body };
      };

      // --- 1. Claude session: zero-secret sandbox, allowed proxy routes, isolation, revocation ---
      const claudeSession = await startSession('claude');
      expect(await sessionOnceNot(claudeSession.id, 'starting')).toMatchObject({
        status: 'running',
        error: null,
        errorCode: null,
      });
      const claudeSandboxPids = sandboxProcesses();
      expect(claudeSandboxPids.length).toBeGreaterThan(0);
      const claudeSandboxDir = theSandbox();
      const claudeSessionMint = sessionMints().at(-1)?.token;
      expect(claudeSessionMint).toMatch(/^ghs_[0-9a-f]{36}$/);

      assertNoSecretsInSandboxDir(claudeSandboxDir, upstreamSecrets());
      const claudeVars = sandboxVariables();
      const claudeRelayToken = claudeVars.CONSOLA_RELAY_TOKEN ?? '';
      expect(claudeVars.CONSOLA_HARNESS).toBe('claude');
      expect(claudeVars.CONSOLA_RELAY_URL).toBe(expectedRelayUrl);
      expect(claudeRelayToken).toMatch(/^[A-Za-z0-9_-]{64}$/);
      expect(claudeVars.ANTHROPIC_BASE_URL).toBe(`${expectedRelayUrl}/model/claude`);
      expect(
        claudeVars.ANTHROPIC_AUTH_TOKEN === claudeRelayToken,
        'Claude ANTHROPIC_AUTH_TOKEN matches CONSOLA_RELAY_TOKEN',
      ).toBe(true);
      expect(claudeVars.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe('1');
      assertNoSecretsInVariables(claudeVars, upstreamSecrets());

      // Claude model proxy succeeds and injects real x-api-key upstream, never leaking relay token.
      const claudeModelRes = await fetch(`${expectedRelayUrl}/model/claude/v1/messages`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${claudeRelayToken}`,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model: 'claude-sonnet-4-6', max_tokens: 16, messages: [] }),
      });
      expect(claudeModelRes.status).toBe(200);
      expect(await claudeModelRes.json()).toMatchObject({ id: 'msg_sprocket_e2e_1' });
      expect(current().anthropic.calls).toHaveLength(1);
      expect(current().anthropic.calls[0]?.headers['x-api-key']).toBe(MODEL_KEY);
      expect(current().anthropic.calls[0]?.headers.authorization).toBeUndefined();
      expect(JSON.stringify(current().anthropic.calls[0]?.headers)).not.toContain(claudeRelayToken);

      // Cross-harness isolation: Claude token is refused (403) on Codex model proxy; OpenAI gets 0 calls.
      const claudeToCodexRes = await fetch(`${expectedRelayUrl}/model/codex/v1/responses`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${claudeRelayToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model: 'gpt-5', input: 'cross-harness probe' }),
      });
      expect(claudeToCodexRes.status).toBe(403);
      expect(current().openAi.calls).toHaveLength(0);

      // Git Smart HTTP succeeds on pinned repo with Basic auth upstream; other repo is refused (403).
      const claudeGitRes = await fetch(
        `${expectedRelayUrl}/git/${REPOSITORY}.git/info/refs?service=git-upload-pack`,
        { headers: { authorization: `Bearer ${claudeRelayToken}` } },
      );
      expect(claudeGitRes.status).toBe(200);
      expect(await claudeGitRes.text()).toContain('service=git-upload-pack');
      expect(current().gitHub.gitCalls).toHaveLength(1);
      expect(current().gitHub.gitCalls[0]?.token).toBe(claudeSessionMint);
      expect(current().gitHub.gitCalls[0]?.headers.authorization).toBe(
        `Basic ${Buffer.from(`x-access-token:${claudeSessionMint ?? ''}`, 'utf8').toString('base64')}`,
      );
      expect(JSON.stringify(current().gitHub.gitCalls[0]?.headers)).not.toContain(claudeRelayToken);

      const otherRepoGitRes = await fetch(
        `${expectedRelayUrl}/git/sprocket/other-repo.git/info/refs?service=git-upload-pack`,
        { headers: { authorization: `Bearer ${claudeRelayToken}` } },
      );
      expect(otherRepoGitRes.status).toBe(403);
      expect(current().gitHub.gitCalls).toHaveLength(1);

      // GitHub REST and GraphQL (`gh`, `Authorization: token ...`) succeed on pinned repo;
      // other repo REST calls are refused (403).
      const claudeRestRes = await fetch(`${expectedRelayUrl}/api/v3/repos/${REPOSITORY}/pulls`, {
        headers: { authorization: `token ${claudeRelayToken}` },
      });
      expect(claudeRestRes.status).toBe(200);
      expect(await claudeRestRes.json()).toEqual([
        { number: 12, title: 'Sprocket catalog refresh', state: 'open' },
      ]);
      expect(current().gitHub.restCalls).toHaveLength(1);
      expect(current().gitHub.restCalls[0]?.token).toBe(claudeSessionMint);
      expect(current().gitHub.restCalls[0]?.headers.authorization).toBe(
        `Bearer ${claudeSessionMint}`,
      );
      expect(JSON.stringify(current().gitHub.restCalls[0]?.headers)).not.toContain(
        claudeRelayToken,
      );

      const claudeGraphqlRes = await fetch(`${expectedRelayUrl}/api/graphql`, {
        method: 'POST',
        headers: {
          authorization: `token ${claudeRelayToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          query: '{ repository(owner:"sprocket",name:"catalog-portal") { nameWithOwner } }',
        }),
      });
      expect(claudeGraphqlRes.status).toBe(200);
      expect(await claudeGraphqlRes.json()).toEqual({
        data: { repository: { nameWithOwner: REPOSITORY } },
      });
      expect(current().gitHub.graphqlCalls).toHaveLength(1);
      expect(current().gitHub.graphqlCalls[0]?.token).toBe(claudeSessionMint);
      expect(current().gitHub.graphqlCalls[0]?.headers.authorization).toBe(
        `Bearer ${claudeSessionMint}`,
      );
      expect(JSON.stringify(current().gitHub.graphqlCalls[0]?.headers)).not.toContain(
        claudeRelayToken,
      );

      const otherRepoRestRes = await fetch(
        `${expectedRelayUrl}/api/v3/repos/sprocket/other-repo/pulls`,
        { headers: { authorization: `token ${claudeRelayToken}` } },
      );
      expect(otherRepoRestRes.status).toBe(403);
      expect(current().gitHub.restCalls).toHaveLength(1);

      // Re-scan sandbox dir after live traffic, then stop and verify immediate revocation.
      assertNoSecretsInSandboxDir(claudeSandboxDir, upstreamSecrets());
      const stoppedClaude = await askApp<CloudSession>(
        'POST',
        `/api/cloud-sessions/${claudeSession.id}/stop`,
      );
      expect(stoppedClaude.status).toBe(202);
      expect(await resolveRelaySession(claudeRelayToken, 'model')).toEqual({
        status: 410,
        body: { error: 'ended' },
      });
      expect(await resolveRelaySession(claudeRelayToken, 'git')).toEqual({
        status: 410,
        body: { error: 'ended' },
      });
      await noneAlive(claudeSandboxPids, "the Claude sandbox's processes to end");
      await waitFor(
        () => (!existsSync(claudeSandboxDir) ? true : undefined),
        'the Claude sandbox folder to be removed',
      );
      expect(await readSession(claudeSession.id)).toMatchObject({
        status: 'stopped',
        error: null,
        errorCode: null,
      });

      // --- 2. Codex session: zero-secret sandbox, OpenAI proxy, cross-harness isolation, revocation ---
      const codexSession = await startSession('codex');
      expect(await sessionOnceNot(codexSession.id, 'starting')).toMatchObject({
        status: 'running',
        error: null,
        errorCode: null,
      });
      const codexSandboxPids = sandboxProcesses();
      expect(codexSandboxPids.length).toBeGreaterThan(0);
      const codexSandboxDir = theSandbox();
      const codexSessionMint = sessionMints().at(-1)?.token;
      expect(codexSessionMint).toMatch(/^ghs_[0-9a-f]{36}$/);

      assertNoSecretsInSandboxDir(codexSandboxDir, upstreamSecrets());
      const codexVars = sandboxVariables();
      const codexRelayToken = codexVars.CONSOLA_RELAY_TOKEN ?? '';
      expect(codexVars.CONSOLA_HARNESS).toBe('codex');
      expect(codexVars.CONSOLA_RELAY_URL).toBe(expectedRelayUrl);
      expect(codexRelayToken).toMatch(/^[A-Za-z0-9_-]{64}$/);
      expect(codexRelayToken === claudeRelayToken, 'Codex relay token is distinct').toBe(false);
      expect(Object.keys(codexVars)).not.toContain('OPENAI_API_KEY');
      expect(Object.keys(codexVars)).not.toContain('ANTHROPIC_BASE_URL');
      expect(Object.keys(codexVars)).not.toContain('ANTHROPIC_AUTH_TOKEN');
      assertNoSecretsInVariables(codexVars, upstreamSecrets());

      // Codex model proxy succeeds (JSON and SSE) and injects Bearer CODEX_MODEL_KEY upstream.
      const codexModelRes = await fetch(`${expectedRelayUrl}/model/codex/v1/responses`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${codexRelayToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model: 'gpt-5', input: 'hello from codex' }),
      });
      expect(codexModelRes.status).toBe(200);
      expect(await codexModelRes.json()).toMatchObject({
        id: 'resp_sprocket_e2e_1',
        status: 'completed',
      });
      const codexSseRes = await fetch(`${expectedRelayUrl}/model/codex/v1/responses`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${codexRelayToken}`,
          accept: 'text/event-stream',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model: 'gpt-5', stream: true, input: 'sse probe' }),
      });
      expect(codexSseRes.status).toBe(200);
      expect(codexSseRes.headers.get('content-type')).toContain('text/event-stream');
      expect(await codexSseRes.text()).toContain('response.completed');
      expect(current().openAi.calls).toHaveLength(2);
      for (const call of current().openAi.calls) {
        expect(call.pathname).toBe('/v1/responses');
        expect(call.headers.authorization).toBe(`Bearer ${CODEX_MODEL_KEY}`);
        expect(call.headers['x-api-key']).toBeUndefined();
        expect(JSON.stringify(call.headers)).not.toContain(codexRelayToken);
      }

      // Cross-harness isolation: Codex token is refused (403) on Claude model proxy.
      const codexToClaudeRes = await fetch(`${expectedRelayUrl}/model/claude/v1/messages`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${codexRelayToken}`,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model: 'claude-sonnet-4-6', max_tokens: 16, messages: [] }),
      });
      expect(codexToClaudeRes.status).toBe(403);
      expect(current().anthropic.calls).toHaveLength(1);

      // Git & repo isolation also hold for Codex sessions.
      const codexGitRes = await fetch(
        `${expectedRelayUrl}/git/${REPOSITORY}.git/info/refs?service=git-upload-pack`,
        {
          headers: {
            authorization: `Basic ${Buffer.from(`x-access-token:${codexRelayToken}`, 'utf8').toString('base64')}`,
          },
        },
      );
      expect(codexGitRes.status).toBe(200);
      expect(current().gitHub.gitCalls).toHaveLength(2);
      expect(current().gitHub.gitCalls[1]?.token).toBe(codexSessionMint);
      const codexOtherRepoRes = await fetch(
        `${expectedRelayUrl}/git/sprocket/other-repo.git/info/refs?service=git-upload-pack`,
        { headers: { authorization: `Bearer ${codexRelayToken}` } },
      );
      expect(codexOtherRepoRes.status).toBe(403);
      expect(current().gitHub.gitCalls).toHaveLength(2);

      // Stop Codex session and verify immediate revocation for both model and git targets.
      assertNoSecretsInSandboxDir(codexSandboxDir, upstreamSecrets());
      const stoppedCodex = await askApp<CloudSession>(
        'POST',
        `/api/cloud-sessions/${codexSession.id}/stop`,
      );
      expect(stoppedCodex.status).toBe(202);
      expect(await resolveRelaySession(codexRelayToken, 'model')).toEqual({
        status: 410,
        body: { error: 'ended' },
      });
      expect(await resolveRelaySession(codexRelayToken, 'git')).toEqual({
        status: 410,
        body: { error: 'ended' },
      });
      await noneAlive(codexSandboxPids, "the Codex sandbox's processes to end");
      expect(await readSession(codexSession.id)).toMatchObject({
        status: 'stopped',
        error: null,
        errorCode: null,
      });

      // Confirm the runner API tap observed BOTH claims and zero upstream secrets leaked anywhere
      // across logs, app answers, or `/api/runner/*` HTTP wire responses.
      const claimResponses = current().runnerTap.responses.filter(
        (entry) => entry.path.endsWith('/claim') && entry.status === 200,
      );
      expect(claimResponses.length).toBeGreaterThanOrEqual(2);
      expectNothingSecretPrinted([], undefined, [claudeRelayToken, codexRelayToken]);
    },
    TEST_TIMEOUT_MS,
  );
});

/**
 * What the takeover's cases start on: the app's shortest lease, and the first runner's sandboxes on
 * the machine's root, replaying `multi_turn` on the real host, whose follow script runs the host's
 * `follow`.
 */
const TAKEOVER_CLOUD: CloudSettings = {
  leaseSeconds: TAKEOVER_LEASE_SECONDS,
  sessionHost: REPLAY_TWO_TURNS_HOST,
  sandboxes: 'shared',
};

/**
 * Probes the session's host over the page's socket (`server.probe`) and checks that it answered on
 * the socket the page opened first (`generation`), with no failure: no runner is on the chat's
 * way, so one going away, or another taking the session over, changes nothing there.
 */
const probedOn = Effect.fn('probedOn')(function* (generation: number) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  expect(yield* request(HOST_WS_METHODS.serverProbe, {})).toBeDefined();
  expect(yield* SubscriptionRef.get(supervisor.state)).toMatchObject({
    phase: 'connected',
    generation,
    lastFailure: null,
  });
});

/** Returns once the conversation has `turns` runs, every one completed, and has settled. */
const turnsSettled = Effect.fn('turnsSettled')(function* (
  conversation: Conversation,
  turns: number,
) {
  yield* stateWhere(conversation, `${turns} runs to complete`, (state) => {
    const runs = state.stream.projection?.runs ?? [];
    return runs.length === turns && runs.every((run) => run.status === 'completed');
  });
  yield* settled(conversation);
});

/**
 * The first turn of a takeover's case: the page follows the session live, sends `multi_turn`'s
 * first message, and sees its answer, the thread's title and the run complete, then nothing new
 * for a second. Answers the socket's generation, which the page keeps from here on.
 */
const firstTurn = Effect.fn('firstTurn')(function* (conversation: Conversation) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const answer = yield* chat(conversation, TWO_TURNS_FIXTURE, TWO_TURNS_ANSWERS[0]);
  expect(answer).toContain(TWO_TURNS_ANSWERS[0]);
  yield* stateWhere(conversation, "the thread's title", (state) => {
    return state.stream.projection?.thread.title === REPLAY_TITLE;
  });
  yield* turnsSettled(conversation, 1);
  const connected = yield* SubscriptionRef.get(supervisor.state);
  expect(connected).toMatchObject({ phase: 'connected', lastFailure: null });
  return connected.generation;
});

/**
 * Waits for `runner` to hold session `id` in its sandbox (`sandboxId`): its log says it attached to
 * that sandbox and took the session over once the host said `ready` to its follow, which runs
 * there, and nothing said it could not take it over. Until `ready` a person's stop would end the
 * takeover with no end said (`runner_lost`), and loading the follow program takes seconds on a
 * loaded machine. Meanwhile, each second, the page's socket answers (`probedOn`) and the session's
 * host (`hostPid`), which the runner before it started, runs on.
 */
const untilTakenOver = Effect.fn('untilTakenOver')(
  function* (
    runner: Started,
    taken: { readonly id: string; readonly sandboxId: string; readonly hostPid: number },
    generation: number,
  ) {
    const { id, sandboxId, hostPid } = taken;
    for (;;) {
      yield* probedOn(generation);
      expect(isAlive(hostPid), "the session's host to run on").toBe(true);
      if (!isRunning(runner.child)) {
        return yield* Effect.die(new Error(`the runner exited; its stderr:\n${runner.stderr()}`));
      }
      const log = runner.stderr();
      expect(log).not.toContain(`session ${id}: it could not be taken over`);
      if (
        log.includes(`session ${id}: taking it over in sandbox ${sandboxId} `) &&
        log.includes(`session ${id}: its sandbox ${sandboxId} attached`) &&
        log.includes(`session ${id}: taken over; its host in sandbox ${sandboxId} said ready`) &&
        followsOf(runner).length > 0
      ) {
        return;
      }
      yield* Effect.sleep(Duration.seconds(1));
    }
  },
  Effect.timeoutOrElse({
    duration: Duration.millis(WAIT_MS),
    orElse: () => Effect.die(new Error('timed out waiting for the runner to take it over')),
  }),
);

/**
 * A session the first runner ran goes on when that runner goes away (`goesAway`: SIGKILL, as a
 * crash, or SIGTERM, as a deploy stops it) and a second runner takes it over: the page's socket to
 * its host stays open throughout, a second message is answered, and once the person stops it the
 * record the second runner sealed is whole, holding both turns.
 */
const takenOverAfter = async (goesAway: 'SIGKILL' | 'SIGTERM') => {
  const { id } = await startSession();
  const running = await sessionOnceNot(id, 'starting');
  expect(running).toMatchObject({ status: 'running', error: null, errorCode: null });
  const hostUrl = String(running.hostUrl);
  expect(hostUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  const sandbox = sandboxProcesses();
  const { id: sandboxId, hostPid } = theSharedSandbox();
  assertNoSecretsInSandboxDir(join(current().machine.sandboxRoot, sandboxId), upstreamSecrets());
  const first = current().runner;
  const issued = await askApp<CloudSessionPass>('POST', `/api/cloud-sessions/${id}/pass`);
  expect(issued.status).toBe(200);
  expect(issued.body).toMatchObject({ hostUrl, via: 'host' });

  const client = clientSeen();
  const threadId = ThreadId.make(id);
  await Effect.runPromise(
    Effect.gen(function* () {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      // The page goes straight to the host (`via: 'host'`), with a pass the app signed.
      const conversation = yield* openLiveConversation(threadId, {
        source: recordFromApp(id),
        interval: '500 millis',
      });
      const generation = yield* firstTurn(conversation);

      // The first runner goes away. Killed, it says nothing; stopped by a deploy's SIGTERM, it
      // leaves the session running for another runner and exits 0 (no end said, no seal, no
      // release). Either way the session's host runs on, and the page's socket to it answers.
      first.child.kill(goesAway);
      const exited = yield* Effect.promise(() => first.exited);
      if (goesAway === 'SIGKILL') {
        expect(exited).toEqual({ code: null, signal: 'SIGKILL' });
      } else {
        expect(exited).toEqual({ code: 0, signal: null });
        expect(first.stderr()).toContain(
          `session ${id}: left for another runner to take over; its sandbox ${sandboxId} is left running`,
        );
      }
      expect(isAlive(hostPid), "the session's host to run on").toBe(true);
      yield* probedOn(generation);

      // A second runner starts, its sandboxes on the same root. Within the lease and a sweep the
      // app offers it the session, which it takes over: it attaches to the sandbox, follows the
      // host, and says the session runs at the same address.
      const { machine: on, runnerTap: tap } = current();
      const next = startRunner(on, tap, REPLAY_TWO_TURNS_HOST, 'shared', on.secondSandboxes);
      cloud = { ...current(), runner: next };
      yield* untilTakenOver(next, { id, sandboxId, hostPid }, generation);
      expect(yield* Effect.promise(() => readSession(id))).toMatchObject({
        status: 'running',
        hostUrl,
        error: null,
        errorCode: null,
      });

      // A second message is answered on the same socket, and its turn reaches the second
      // runner's copy of the record.
      yield* conversation.command(yield* fixtureMessage(threadId, 2, TWO_TURNS_FIXTURE));
      yield* stateWhere(conversation, "the second message's answer", (state) => {
        return answerIn(state, TWO_TURNS_ANSWERS[1]) !== undefined;
      });
      yield* turnsSettled(conversation, 2);
      yield* probedOn(generation);
      expect(next.stderr()).not.toContain(`session ${id}: it could not be taken over`);

      // The person stops it: the second runner asks the host to finish, seals the record and
      // stops the sandbox. The page says so, as a page does once it reads it stopped.
      const stopped = yield* Effect.promise(() =>
        askApp<CloudSession>('POST', `/api/cloud-sessions/${id}/stop`),
      );
      expect(stopped.status).toBe(202);
      expect(stopped.body).toMatchObject({ status: 'stopped' });
      yield* conversation.ended;
      const seenLive = (yield* SubscriptionRef.get(conversation.state)).stream;
      yield* SubscriptionRef.changes(supervisor.state).pipe(
        Stream.filter((state) => !state.desired),
        Stream.runHead,
      );
      const ended = yield* stateWhere(conversation, 'the sealed record', (state) => {
        const { record } = state;
        if (record.kind === 'not-read') return false;
        if (record.kind !== 'waiting' || record.error !== null) return true;
        return record.answer !== null && record.answer !== 'copying';
      });
      // Sealed by the runner that took the session over, whole: the first runner's copy up to
      // where the app held it, then the second's from there, both turns, and the thread's end
      // the host stored as it stopped.
      expect(ended).toMatchObject({
        phase: 'stored',
        thread: null,
        projectionFrom: 'record',
        record: { kind: 'sealed', sealedBy: 'runner', refusal: null, cutOff: null },
      });
      expect(answerIn(ended, TWO_TURNS_ANSWERS[0])).toBeDefined();
      expect(answerIn(ended, TWO_TURNS_ANSWERS[1])).toBeDefined();
      expect(ended.stream.sequence).toBeGreaterThanOrEqual(seenLive.sequence);
      expect(lessTheStop(ended.stream.projection)).toEqual(lessTheStop(seenLive.projection));
      expect(ended.stream.projection?.runs.map((run) => run.status)).toEqual([
        'completed',
        'completed',
      ]);
      expect(ended.stream.projection?.providerSessions.map((each) => each.status)).toEqual([
        'stopped',
      ]);

      // A page opened once the session ended reads that record alone and shows the same.
      const { endedAt } = yield* Effect.promise(() => readSession(id));
      expect(endedAt).toEqual(expect.any(Number));
      const passesBefore = client.passes.length;
      const later = yield* openStoredConversation(threadId, {
        source: recordFromApp(id),
        endedAt: DateTime.makeUnsafe(Number(endedAt) * 1000),
      });
      const opened = yield* stateWhere(later, 'the record to be read', (state) => {
        return state.record.kind !== 'not-read' && state.record.kind !== 'waiting';
      });
      expect(opened).toMatchObject({ phase: 'stored', thread: null, projectionFrom: 'record' });
      expect(opened.record).toEqual(ended.record);
      expect(opened.stream.sequence).toBe(ended.stream.sequence);
      expect(opened.stream.projection).toEqual(ended.stream.projection);
      expect(client.passes.length).toBe(passesBefore);
    }).pipe(
      Effect.provide(clientLayer(id, hostUrl, throughGateway(issued.body), client)),
      Effect.scoped,
    ),
  );

  // The second runner stopped the sandbox the first one made: its host and its follow are gone.
  await noneAlive([hostPid, ...sandbox], "the sandbox's processes to end");
  await waitFor(
    () => (followsOf(current().runner).length === 0 ? true : undefined),
    'the follow to end',
  );
  expect(await readSession(id)).toMatchObject({ status: 'stopped', error: null, errorCode: null });
  expect(isRunning(current().runner.child)).toBe(true);
  expectNothingSecretPrinted([issued.body.pass, ...client.passes], client);
};

describe('a cloud session whose runner goes away', () => {
  itOn(
    TAKEOVER_CLOUD,
    'is taken over by another runner when its runner dies, its chat going on, and its record sealed whole',
    () => takenOverAfter('SIGKILL'),
    TAKEOVER_TIMEOUT_MS,
  );

  itOn(
    TAKEOVER_CLOUD,
    "is left running by its runner's SIGTERM and taken over by another runner, its record sealed whole",
    () => takenOverAfter('SIGTERM'),
    TAKEOVER_TIMEOUT_MS,
  );

  itOn(
    TAKEOVER_CLOUD,
    'is ended runner_lost, with what its runner had copied sealed by Consola, when the runner that would take it over has no follow script',
    async () => {
      const { id } = await startSession();
      const running = await sessionOnceNot(id, 'starting');
      expect(running).toMatchObject({ status: 'running', error: null, errorCode: null });
      const hostUrl = String(running.hostUrl);
      const sandbox = sandboxProcesses();
      const { id: sandboxId, hostPid } = theSharedSandbox();
      const first = current().runner;
      const issued = await askApp<CloudSessionPass>('POST', `/api/cloud-sessions/${id}/pass`);
      expect(issued.status).toBe(200);

      const client = clientSeen();
      const threadId = ThreadId.make(id);
      await Effect.runPromise(
        Effect.gen(function* () {
          const conversation = yield* openLiveConversation(threadId, {
            source: recordFromApp(id),
            interval: '500 millis',
          });
          yield* firstTurn(conversation);
          // The first runner has most likely copied the turn out by now: it sends what the host
          // printed within a second, and the page has seen nothing new for a second already.
          yield* Effect.sleep(Duration.millis(COPY_CATCH_UP_MS));
          first.child.kill('SIGKILL');
          expect(yield* Effect.promise(() => first.exited)).toEqual({
            code: null,
            signal: 'SIGKILL',
          });

          // The second runner's sandboxes are from a template made before the follow script:
          // offered the session, it attaches to its sandbox, but its follow ends 127 before the
          // host said `ready`. It says no end, drops its copy, leaves the sandbox as it is and lets
          // the lease go at once; the app ends the session `runner_lost` and seals the record it
          // holds `unfinished`, by Consola.
          const { machine: on, runnerTap: tap } = current();
          const next = startRunner(
            on,
            tap,
            REPLAY_TWO_TURNS_HOST,
            'shared-before-follow',
            on.secondSandboxes,
          );
          cloud = { ...current(), runner: next };
          const lost = yield* Effect.promise(() => sessionOnceNot(id, 'running'));
          expect(lost).toMatchObject({ status: 'failed', error: null, errorCode: 'runner_lost' });
          const log = next.stderr();
          expect(log).toContain(`session ${id}: taking it over in sandbox ${sandboxId} `);
          expect(log).toContain(
            `session ${id}: it could not be taken over (its follow ended with exit 127 before its host said ready: the template has no follow script)`,
          );
          // Nothing stopped the sandbox: its host runs on (on E2B, until its lifetime runs out).
          expect(isAlive(hostPid), "the session's host to run on").toBe(true);

          // The page reads the session ended and says so, and reads the record Consola sealed:
          // what the first runner had copied, the first answer at least (its last batch may not
          // have been taken on a loaded machine), and nothing past what the page saw live.
          const seenLive = (yield* SubscriptionRef.get(conversation.state)).stream;
          yield* conversation.ended;
          const ended = yield* stateWhere(conversation, 'the sealed record', (state) => {
            const { record } = state;
            if (record.kind === 'not-read') return false;
            if (record.kind !== 'waiting' || record.error !== null) return true;
            return record.answer !== null && record.answer !== 'copying';
          });
          expect(ended).toMatchObject({
            phase: 'stored',
            thread: null,
            projectionFrom: 'record',
            record: { kind: 'sealed', sealedBy: 'consola', refusal: null, cutOff: 'unfinished' },
          });
          expect(answerIn(ended, TWO_TURNS_ANSWERS[0])).toBeDefined();
          expect(ended.stream.sequence).toBeLessThanOrEqual(seenLive.sequence);
          // Whole, as it usually is, it folds to what the page followed.
          if (ended.stream.sequence === seenLive.sequence) {
            expect(ended.stream.projection).toEqual(seenLive.projection);
          }

          // A page opened once the session ended reads that record alone and shows the same.
          const { endedAt } = yield* Effect.promise(() => readSession(id));
          expect(endedAt).toEqual(expect.any(Number));
          const later = yield* openStoredConversation(threadId, {
            source: recordFromApp(id),
            endedAt: DateTime.makeUnsafe(Number(endedAt) * 1000),
          });
          const opened = yield* stateWhere(later, 'the record to be read', (state) => {
            return state.record.kind !== 'not-read' && state.record.kind !== 'waiting';
          });
          expect(opened.record).toEqual(ended.record);
          expect(opened.stream.sequence).toBe(ended.stream.sequence);
          expect(opened.stream.projection).toEqual(ended.stream.projection);
        }).pipe(
          Effect.provide(clientLayer(id, hostUrl, throughGateway(issued.body), client)),
          Effect.scoped,
        ),
      );

      // The sandbox the runners left: on E2B its lifetime ends it; here the test does.
      expect(signalRecordedGroups(current().machine.sandboxRoot, 'SIGKILL').length).toBeGreaterThan(
        0,
      );
      await noneAlive([hostPid, ...sandbox], "the sandbox's processes to end");
      expect(isRunning(current().runner.child)).toBe(true);
      expectNothingSecretPrinted([issued.body.pass, ...client.passes], client);
    },
    TAKEOVER_TIMEOUT_MS,
  );
});

/** A session's record as the app answers it (`CloudSessionRecord` in its contract). */
type CloudSessionRecord = {
  readonly state: 'none' | 'copying' | 'sealed' | 'unreadable';
  /** A sealed record's JSON, of which the test reads its end. */
  readonly record?: { readonly endedAt: string };
};

const readRecord = async (sessionId: string): Promise<CloudSessionRecord> => {
  const answer = await askApp<CloudSessionRecord>('GET', `/api/cloud-sessions/${sessionId}/record`);
  expect(answer.status).toBe(200);
  return answer.body;
};

describe("a cloud session's record", () => {
  it(
    'is copied out by the runner while the session runs, sealed by it when the session stops, and read back from the app',
    async () => {
      // This case's sandboxes run the runner's stand-in host, which prints a fixed record as the
      // protocol says a host does; the real host's record is read back in the first case. The
      // runner `beforeEach` started holds no session yet, so its SIGTERM leaves none for the next
      // runner to take over.
      const before = current().runner;
      before.child.kill('SIGTERM');
      expect(await before.exited).toEqual({ code: 0, signal: null });
      const { machine: on, runnerTap: tap } = current();
      const runner = startRunner(on, tap, [...STAND_IN_HOST, '--record']);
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
          events: standInRecordEvents(id),
          appDocuments: [],
          endedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
          cutOff: null,
        },
      });

      // A page opened once the session ended reads it through the client, from the record alone
      // (no host, no pass): the runner's seal, read and folded as the live stream is.
      const { endedAt } = await readSession(id);
      expect(endedAt).toEqual(expect.any(Number));
      const stored = await Effect.runPromise(
        Effect.gen(function* () {
          const conversation = yield* openStoredConversation(ThreadId.make(id), {
            source: recordFromApp(id),
            endedAt: DateTime.makeUnsafe(Number(endedAt) * 1000),
          });
          return yield* stateWhere(conversation, 'the record to be read', (state) => {
            return state.record.kind !== 'not-read' && state.record.kind !== 'waiting';
          });
        }).pipe(Effect.scoped),
      );
      expect(stored).toMatchObject({
        phase: 'stored',
        thread: null,
        projectionFrom: 'record',
        record: {
          kind: 'sealed',
          sealedBy: 'runner',
          refusal: null,
          cutOff: null,
          startedAt: STAND_IN_RECORD_STARTED_AT,
          endedAt: sealed.record?.endedAt,
          appDocuments: [],
          droppedAppDocuments: [],
        },
      });
      // The stand-in's thread: created, a notice, then renamed, at its last event's sequence.
      expect(stored.stream.sequence).toBe(6);
      expect(stored.stream.projection?.thread).toMatchObject({
        id,
        title: STAND_IN_RECORD_TITLES[1],
      });
      expect(stored.stream.projection?.turnItems).toMatchObject([
        { type: 'system_notice', message: STAND_IN_RECORD_NOTICE },
      ]);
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
describe("a cloud session's MCP app", () => {
  it(
    'is drawn from its stored record once the session ends, its document served from the copy the runner carried out, on an origin of its own',
    async () => {
      // This case's sandboxes replay a session whose tool is an MCP app. The runner `beforeEach`
      // started holds no session yet, so its SIGTERM leaves none for the next to take over.
      const before = current().runner;
      before.child.kill('SIGTERM');
      expect(await before.exited).toEqual({ code: 0, signal: null });
      const { machine: on, runnerTap: tap } = current();
      const runner = startRunner(on, tap, REPLAY_APP_SESSION_HOST);
      cloud = { ...current(), runner };
      await untilRunnerConnected(runner);

      const { id } = await startSession();
      const running = await sessionOnceNot(id, 'starting');
      expect(running).toMatchObject({ status: 'running', error: null });
      const hostUrl = String(running.hostUrl);
      const sandbox = sandboxProcesses();
      const issued = await askApp<CloudSessionPass>('POST', `/api/cloud-sessions/${id}/pass`);
      expect(issued.status).toBe(200);

      const client = clientSeen();
      const threadId = ThreadId.make(id);
      const ended = await Effect.runPromise(
        Effect.gen(function* () {
          const conversation = yield* openLiveConversation(threadId, {
            source: recordFromApp(id),
            interval: '500 millis',
          });
          yield* stateWhere(conversation, 'the conversation to follow its host', (state) => {
            return state.thread === 'live';
          });
          const { variant, text } = yield* loadReplay(MCP_APP_REPLAY_FIXTURE);
          yield* conversation.command(
            startThreadTurn({
              threadId,
              message: {
                messageId: MessageId.make(`message:${threadId}:1`),
                role: 'user',
                text,
                attachments: [],
              },
              modelSelection: variant.modelSelection,
              titleSeed: text,
            }),
          );
          yield* stateWhere(conversation, 'the run to complete', (state) => {
            const runs = state.stream.projection?.runs ?? [];
            return runs.length > 0 && runs.every((run) => run.status === 'completed');
          });
          yield* settled(conversation);
          const stopped = yield* Effect.promise(() =>
            askApp<CloudSession>('POST', `/api/cloud-sessions/${id}/stop`),
          );
          expect(stopped.status).toBe(202);
          yield* conversation.ended;
          // The record, with the app's document beside it, once the runner has sealed it.
          return yield* stateWhere(conversation, 'the sealed record', (state) => {
            const { record } = state;
            if (record.kind === 'not-read') return false;
            if (record.kind !== 'waiting' || record.error !== null) return true;
            return record.answer !== null && record.answer !== 'copying';
          });
        }).pipe(
          Effect.provide(clientLayer(id, hostUrl, throughGateway(issued.body), client)),
          Effect.scoped,
        ),
      );
      expect(ended).toMatchObject({
        phase: 'stored',
        projectionFrom: 'record',
        record: { kind: 'sealed', sealedBy: 'runner', cutOff: null, droppedAppDocuments: [] },
      });
      if (ended.record.kind !== 'sealed') throw new Error('the record is not sealed');
      // The record names the app's document, with its hash and the policy the tool declared,
      // and the stored conversation's tool row names it: the page draws the app from the record.
      const [document] = ended.record.appDocuments;
      if (document === undefined) throw new Error('the record names no app document');
      expect(ended.record.appDocuments).toHaveLength(1);
      expect(document.csp).toEqual(SCRAPE_POLICY);
      expect(JSON.stringify(ended.stream.projection?.turnItems)).toContain(document.attachmentId);
      await noneAlive(sandbox, "the sandbox's processes to end");

      // The app gives the person's page the document's address: the session's app origin on the
      // gateway, the document, and a grant for them and it alone (42.45, CON-213).
      const gateway: AppGateway = { port: await freePort() };
      await restartApp(gateway);
      const address = await askApp<{ url: string; expiresAt: number }>(
        'POST',
        `/api/cloud-sessions/${id}/app-documents/${encodeURIComponent(document.attachmentId)}/address`,
      );
      expect(address.status).toBe(200);
      const documentUrl = new URL(address.body.url);
      expect(documentUrl.origin).toMatch(
        new RegExp(`^http://${id}-[0-9a-f]{20}\\.apps\\.localhost:${gateway.port}$`),
      );
      const grant = documentUrl.searchParams.get('grant') ?? '';
      const { sub: personId } = JSON.parse(
        Buffer.from(grant.split('.')[1] ?? '', 'base64url').toString('utf8'),
      ) as { sub: string };

      // The app serves the document it keeps beside the record, the copy the runner carried out,
      // to the session gateway alone (`GATEWAY_SECRET`), for a person who still sees the session.
      const documentOf = (headers: Record<string, string>) =>
        fetch(
          `${current().app.url}/api/gateway/sessions/${id}/app-documents/${document.attachmentId}?personId=${encodeURIComponent(personId)}`,
          { headers },
        );
      expect((await documentOf({})).status).toBe(401);
      const served = await documentOf({ authorization: `Bearer ${GATEWAY_SECRET}` });
      expect(served.status).toBe(200);
      const saved = (await served.json()) as {
        readonly attachmentId: string;
        readonly sha256: string;
        readonly bytes: number;
        readonly csp?: typeof SCRAPE_POLICY;
        readonly text: string;
      };
      expect(saved).toMatchObject({
        attachmentId: document.attachmentId,
        sha256: document.sha256,
        bytes: document.bytes,
        csp: SCRAPE_POLICY,
      });
      // It is the document its entry names, as the gateway checks before it serves it.
      expect(createHash('sha256').update(saved.text, 'utf8').digest('hex')).toBe(document.sha256);
      expect(Buffer.byteLength(saved.text, 'utf8')).toBe(document.bytes);
      expect(saved.text).toContain('Sprocket scrape');
      // And what a frame draws, from the gateway built as it ships, at that address: the document
      // answered with the bridge's bootstraps and the tool's policy, framed by the web app alone
      // (`mcpAppDocumentResponse`, as every server of saved documents answers one).
      if (LOCALHOST_RESOLVES) {
        await startGatewayProcess(gateway);
        const drawn = mcpAppDocumentResponse({
          html: saved.text,
          csp: saved.csp,
          frameAncestors: [WEB_ORIGIN],
        });
        const framed = await fetch(documentUrl);
        expect(framed.status).toBe(200);
        expect(await framed.text()).toBe(drawn.body);
        for (const [name, value] of Object.entries(drawn.headers)) {
          expect([name, framed.headers.get(name)]).toEqual([name, value]);
        }
        expect(drawn.headers['Content-Security-Policy']).toContain(
          'https://catalog-portal.sprocket.example',
        );
        expect(drawn.headers['Content-Security-Policy']).toContain(`frame-ancestors ${WEB_ORIGIN}`);
        // Without its grant, the same address serves nothing.
        const bare = new URL(documentUrl);
        bare.searchParams.delete('grant');
        expect((await fetch(bare)).status).toBe(401);
      }
      expectNothingSecretPrinted([issued.body.pass, ...client.passes, grant], client);
    },
    TEST_TIMEOUT_MS,
  );
});

const LOCALHOST_RESOLVES = await lookup('probe.sessions.localhost').then(
  ({ address }) => address === '127.0.0.1' || address === '::1',
  () => false,
);
if (!LOCALHOST_RESOLVES) {
  process.stderr.write(
    'Skipped the cloud session through the gateway: *.localhost does not resolve to loopback here.\n',
  );
}

/**
 * Stops the app and starts it again on its port, as a deploy does; the runner's calls fail
 * meanwhile, and it makes them again until the app answers.
 */
const restartApp = async (gateway: AppGateway): Promise<App> => {
  const running = current();
  await stopApp(running.app);
  const app = await startApp(
    running.machine,
    {
      passPrivateKey: running.passPrivateKey,
      gitHub: running.gitHub,
      relay: running.relay,
      leaseSeconds: running.settings.leaseSeconds,
    },
    { port: running.app.port, gateway },
  );
  cloud = { ...running, app };
  await waitFor(async () => {
    const answer = await askApp<unknown>('GET', '/api/cloud-sessions/options');
    return answer.status === 200 ? true : undefined;
  }, 'the app to offer sessions again');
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
    APP_DOCUMENTS_URL: appDocumentsTemplate(gateway),
    SANDBOX_LINKS_URL: linksTemplate(gateway),
    WEB_URL: WEB_ORIGIN,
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
    return started.stdout().includes('"msg":"Consola session gateway listening"')
      ? true
      : undefined;
  }, 'the gateway to listen');
  return started;
};

/**
 * A ticket's request to `origin`, as the conversation client sends it (`POST
 * /api/auth/websocket-ticket/rpc`, the pass as a bearer token): its status and body.
 */
const askTicket = async (origin: string, pass: string | null) => {
  const response = await fetch(`${origin}/api/auth/websocket-ticket/rpc`, {
    method: 'POST',
    headers: pass === null ? {} : { authorization: `Bearer ${pass}` },
  });
  return { status: response.status, body: await response.text() };
};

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
      // The app says the address is the gateway's, so the page's client checks it names the
      // session (below).
      expect(issued.body.via).toBe('gateway');
      expect(throughGateway(issued.body)).toBe(true);
      const { pass } = issued.body;
      const sandbox = sandboxProcesses();

      // The gateway, with its secret, is told where the host is: the local sandbox's own port.
      const routed = await fetch(`${current().app.url}/api/gateway/sessions/${id}/route`, {
        headers: { authorization: `Bearer ${GATEWAY_SECRET}` },
      });
      const route = (await routed.json()) as { hostUrl: string; headers: Record<string, string> };
      expect(route.hostUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(route.headers).toEqual({});

      // A refused pass reads at the gateway exactly as the host words it, for the client.
      for (const sent of [null, 'not-a-pass']) {
        const atGateway = await askTicket(address, sent);
        const atHost = await askTicket(route.hostUrl, sent);
        expect(atGateway.status).toBe(401);
        expect(JSON.parse(atGateway.body)).toEqual(JSON.parse(atHost.body));
      }

      // The page's client takes the address as the session gateway's for this session (its id,
      // then the tag), and would refuse the sandbox's own as one.
      expect(readHostAddress(address, { gatewaySessionId: id })).toEqual(Result.succeed(address));
      expect(readHostAddress(route.hostUrl, { gatewaySessionId: id })).toEqual(
        Result.fail('not-the-session-gateway-address'),
      );

      const client = clientSeen();
      const answers = await Effect.runPromise(
        Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const conversation = yield* openLiveConversation(ThreadId.make(id), {
            source: recordFromApp(id),
          });
          // Through the gateway: a ticket at the session's address for a pass the app signed,
          // then the socket there.
          const answer = yield* chat(conversation);
          const before = yield* SubscriptionRef.get(supervisor.state);
          // The API restarts, as a deploy does, while the chat's socket is open: it stays (the
          // same socket answers, never one opened again).
          yield* Effect.promise(() => restartApp(gateway));
          const probed = yield* request(HOST_WS_METHODS.serverProbe, {});
          const after = yield* SubscriptionRef.get(supervisor.state);
          return { answer, probed, before, after };
        }).pipe(
          Effect.provide(clientLayer(id, address, throughGateway(issued.body), client)),
          Effect.scoped,
        ),
      );
      expect(answers.answer).toContain(ASSISTANT_TEXT);
      expect(answers.probed).toBeDefined();
      expect(answers.before).toMatchObject({ phase: 'connected', lastFailure: null });
      expect(answers.after).toMatchObject({
        phase: 'connected',
        generation: answers.before.generation,
        lastFailure: null,
      });

      // The session ends: its sandbox stops, and the gateway reaches its host no more.
      const stopped = await askApp<CloudSession>('POST', `/api/cloud-sessions/${id}/stop`);
      expect(stopped.status).toBe(202);
      await noneAlive(sandbox, "the sandbox's processes to end");
      await waitFor(async () => {
        const descriptor = await fetch(`${address}/.well-known/consola/environment`);
        return descriptor.status === 200 ? undefined : descriptor.status;
      }, 'the gateway to stop reaching the ended session');
      expectNothingSecretPrinted([pass, ...client.passes], client);
    },
    TEST_TIMEOUT_MS,
  );
});

/** A sandbox link as the app lists it (42.49, CON-217). */
type SandboxLink = {
  readonly port: number;
  readonly url: string;
  readonly scope: 'person' | 'workspace';
  readonly endsBy: number;
  readonly state: 'open' | 'ended';
  readonly canShare: boolean;
};

/** The session gateway's own cookie on a link's origin, which no sandbox ever sees. */
const LINK_COOKIE = '__Host-consola-link';

describe('a sandbox link through the session gateway', () => {
  it.skipIf(!LOCALHOST_RESOLVES)(
    "opens the port the sandbox asked a link for, for the session's person, on an origin of its own, and not once the session ends",
    async () => {
      const gateway: AppGateway = { port: await freePort() };
      await restartApp(gateway);
      // This case's sandboxes run the runner's stand-in host with `--link`: it serves a page on a
      // port of its own and asks for its link, as the host does when the agent calls
      // `consola_sandbox_link`. The runner `beforeEach` started holds no session yet, so its
      // SIGTERM leaves none for the next to take over.
      const before = current().runner;
      before.child.kill('SIGTERM');
      expect(await before.exited).toEqual({ code: 0, signal: null });
      const runner = startRunner(current().machine, current().runnerTap, [
        ...STAND_IN_HOST,
        '--link',
      ]);
      cloud = { ...current(), runner };
      await untilRunnerConnected(runner);
      await startGatewayProcess(gateway);

      const { id } = await startSession();
      expect(await sessionOnceNot(id, 'starting')).toMatchObject({ status: 'running' });
      const sandbox = sandboxProcesses();

      // The runner exposed the port and told the app, which lists the link for the person alone,
      // at its own origin on the gateway, never the sandbox's.
      const link = await waitFor(async () => {
        const answer = await askApp<{ links: SandboxLink[] }>(
          'GET',
          `/api/cloud-sessions/${id}/links`,
        );
        return answer.status === 200 ? answer.body.links[0] : undefined;
      }, 'the link to be kept');
      const origin = `http://${id}-${link.port}.links.localhost:${gateway.port}`;
      expect(link).toEqual({
        port: link.port,
        url: origin,
        scope: 'person',
        endsBy: expect.any(Number),
        state: 'open',
        canShare: true,
      });
      expect(link.endsBy).toBeGreaterThan(Math.floor(Date.now() / 1000));

      // The person's first visit carries a minute's grant, which the gateway trades for its own
      // cookie and the same address without the grant.
      const address = await askApp<{ url: string; expiresAt: number }>(
        'POST',
        `/api/cloud-sessions/${id}/links/${link.port}/address`,
      );
      expect(address.status).toBe(200);
      const first = new URL(address.body.url);
      expect(first.origin).toBe(origin);
      const grant = first.searchParams.get('consola_link_grant') ?? '';
      expect(grant).not.toBe('');
      const visit = await fetch(address.body.url, { redirect: 'manual' });
      expect(visit.status).toBe(303);
      // A path on the link's own origin: behind a TLS edge the gateway sees `http:`, so it never
      // writes its own origin out.
      expect(visit.headers.get('location')).toBe('/');
      const [setCookie = ''] = visit.headers.getSetCookie();
      expect(setCookie).toMatch(new RegExp(`^${LINK_COOKIE}=[^;]+;`));
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/Secure/i);
      expect(setCookie).toMatch(/SameSite=Lax/i);
      const cookie = setCookie.split(';')[0] ?? '';

      // With it, the page the sandbox serves: the gateway's cookie never reaches the sandbox, the
      // page's own cookie does, and the page can set neither the gateway's cookie nor one for
      // every link.
      const page = await fetch(`${origin}/catalog?view=grid`, {
        headers: { cookie: `${cookie}; preview=sprocket` },
        redirect: 'manual',
      });
      expect(page.status).toBe(200);
      const body = await page.text();
      expect(body).toContain(STAND_IN_LINK_PAGE);
      expect(readStandInLinkPage(body)).toEqual({
        path: '/catalog?view=grid',
        cookie: 'preview=sprocket',
      });
      expect(body).not.toContain(LINK_COOKIE);
      const pageCookies = page.headers.getSetCookie();
      expect(pageCookies.some((set) => set.startsWith('preview=sprocket'))).toBe(true);
      expect(
        pageCookies.some((set) => set.toLowerCase().startsWith(LINK_COOKIE.toLowerCase())),
      ).toBe(false);
      expect(pageCookies.some((set) => /domain=/i.test(set))).toBe(false);
      // A redirect to the sandbox's own address comes back as the link's.
      const away = await fetch(`${origin}/away`, { headers: { cookie }, redirect: 'manual' });
      expect(away.status).toBe(302);
      expect(away.headers.get('location')).toBe('/landed');

      // Without the cookie, a visit goes to the web app, which asks the app for a grant; the
      // grant opens no other port's link.
      const bare = await fetch(`${origin}/`, { redirect: 'manual' });
      expect(bare.status).toBe(303);
      expect(bare.headers.get('location')).toBe(`${WEB_ORIGIN}/#/links/${id}/${link.port}`);
      const otherPort = link.port === 65_535 ? link.port - 1 : link.port + 1;
      const elsewhere = await fetch(
        `http://${id}-${otherPort}.links.localhost:${gateway.port}/?consola_link_grant=${grant}`,
        { redirect: 'manual' },
      );
      expect(elsewhere.status).toBe(401);

      // The app tells the gateway the link's way in only for a person who may open it.
      const routeFor = (personId: string) =>
        fetch(
          `${current().app.url}/api/gateway/sessions/${id}/links/${link.port}?personId=${personId}`,
          { headers: { authorization: `Bearer ${GATEWAY_SECRET}` } },
        );
      expect((await routeFor(PERSON.id)).status).toBe(200);
      expect((await routeFor('person-stranger')).status).toBe(404);

      // Sharing wider is the person's choice, through the app with their cookie.
      const shared = await askApp<SandboxLink>(
        'PUT',
        `/api/cloud-sessions/${id}/links/${link.port}/scope`,
        { scope: 'workspace' },
      );
      expect(shared).toEqual({ status: 200, body: { ...link, scope: 'workspace' } });
      const narrowed = await askApp<SandboxLink>(
        'PUT',
        `/api/cloud-sessions/${id}/links/${link.port}/scope`,
        { scope: 'person' },
      );
      expect(narrowed.body.scope).toBe('person');

      // The session ends: the link ends with it, at the app and at the gateway.
      const stopped = await askApp<CloudSession>('POST', `/api/cloud-sessions/${id}/stop`);
      expect(stopped.status).toBe(202);
      await noneAlive(sandbox, "the sandbox's processes to end");
      const ended = await askApp<{ links: SandboxLink[] }>(
        'GET',
        `/api/cloud-sessions/${id}/links`,
      );
      expect(ended.body.links).toEqual([{ ...link, state: 'ended', canShare: false }]);
      const after = await askApp<unknown>(
        'POST',
        `/api/cloud-sessions/${id}/links/${link.port}/address`,
      );
      expect(after.status).toBe(404);
      expect((await routeFor(PERSON.id)).status).toBe(404);
      await waitFor(async () => {
        const late = await fetch(`${origin}/`, { headers: { cookie }, redirect: 'manual' });
        return late.status === 404 ? true : undefined;
      }, 'the gateway to stop opening the ended link');
      expectNothingSecretPrinted([grant, cookie.slice(LINK_COOKIE.length + 1)]);
    },
    TEST_TIMEOUT_MS,
  );
});
