import { createHash } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { createLog } from '@consola/logging';
import type { Log } from '@consola/logging';
import type { BetterAuthPlugin } from 'better-auth';
import type { OpenAPIHono } from '@hono/zod-openapi';
import {
  createAuth,
  currentSessionOf,
  whoIsAskingOf,
} from './accounts/adapters/auth/betterAuth.js';
import type { CloudAuth } from './accounts/adapters/auth/betterAuth.js';
import { createResendMailer } from './accounts/adapters/email/resendMailer.js';
import { ACCOUNT_ROUTES, registerAccountRoutes } from './accounts/adapters/http/app.js';
import { createMembershipReader } from './accounts/adapters/persistence/membershipReader.js';
import { createDrizzleStores as createAccountStores } from './accounts/adapters/persistence/stores.js';
import { inviteTokens } from './accounts/adapters/tokens/inviteTokens.js';
import { checkHealth as checkAccountsHealth } from './accounts/application/health.js';
import type { Clock, Departures, InvitationMailer } from './accounts/application/ports.js';
import { offeredSignInMethods } from './accounts/domain/signInMethods.js';
import { systemClock } from './company/adapters/clock/systemClock.js';
import { createGitHubApp, loadGitHubAppKey } from './company/adapters/github/gitHubApp.js';
import { createInstallChoiceSigner } from './company/adapters/github/installChoiceSigner.js';
import { createInstallStateSigner } from './company/adapters/github/installStateSigner.js';
import { createHostChannel } from './company/adapters/host/hostChannel.js';
import { createWebhookSignatures } from './company/adapters/github/webhookSignatures.js';
import { COMPANY_ROUTES, registerCompanyRoutes } from './company/adapters/http/app.js';
import {
  GATEWAY_ROUTES,
  gatewayAddresses,
  registerGatewayRoutes,
} from './company/adapters/http/gateway.js';
import { GATEWAY_SOCKET_CHECK_PATH } from './company/adapters/http/gatewayContract.js';
import { GITHUB_ROUTES, registerGitHubRoutes } from './company/adapters/http/gitHub.js';
import { GITHUB_WEBHOOK_PATH } from './company/adapters/http/gitHubContract.js';
import {
  MCP_CONNECTION_ROUTES,
  registerMcpConnectionRoutes,
} from './company/adapters/http/mcpConnections.js';
import { MODEL_KEY_ROUTES, registerModelKeyRoutes } from './company/adapters/http/modelKeys.js';
import { RELAY_ROUTES, registerRelayRoutes } from './company/adapters/http/relay.js';
import {
  RELAY_CALLS_PATH,
  RELAY_RESOLVE_PATH,
  RELAY_SESSION_RESOLVE_PATH,
} from './company/adapters/http/relayContract.js';
import {
  createPollWaits,
  RUNNER_PATH_PREFIX,
  RUNNER_ROUTES,
  registerRunnerRoutes,
} from './company/adapters/http/runner.js';
import type { PollWaits } from './company/adapters/http/runner.js';
import { registerSlackRoutes, SLACK_ROUTES } from './company/adapters/http/slack.js';
import {
  registerSlackEventRoutes,
  SLACK_EVENT_ROUTES,
} from './company/adapters/http/slackEvents.js';
import { randomIds } from './company/adapters/persistence/cloudSessions.js';
import { createGitHubStores } from './company/adapters/persistence/gitHubStores.js';
import { createDrizzleStores as createCompanyStores } from './company/adapters/persistence/stores.js';
import { createLeasedPool } from './company/adapters/runner/leasedPool.js';
import { createSlackStores } from './company/adapters/persistence/slackStores.js';
import { createBoundSealer, createSecretSealer } from './company/adapters/sealing/secretSealer.js';
import { createConnectionStore } from './company/adapters/persistence/connections.js';
import { createRelayTokenStore } from './company/adapters/persistence/relayTokenStore.js';
import { createGoogleIdTokens } from './company/adapters/relay/googleIdTokens.js';
import { createRelayProbe } from './company/adapters/relay/relayProbe.js';
import { createRelayTokens } from './company/adapters/relay/relayTokens.js';
import { createSlackInstallStateSigner } from './company/adapters/slack/installStateSigner.js';
import { linkTokens } from './company/adapters/slack/linkTokens.js';
import { createSlackApi } from './company/adapters/slack/slackApi.js';
import { slackSignatures } from './company/adapters/slack/eventSignatures.js';
import { createPassSigner } from './company/adapters/token/passSigner.js';
import { createMcpConnections } from './company/application/mcpConnections.js';
import { createModelKeys } from './company/application/modelKeys.js';
import type { ClaimPorts } from './company/application/runnerClaims.js';
import { createPoolSweeper, endFailed } from './company/application/runnerPool.js';
import { sessionGitTokens } from './company/application/sessionGitTokens.js';
import { createRelayRuns } from './company/application/relayRuns.js';
import { keepingRunsInStep } from './company/application/agentRuns.js';
import { endSessionsOfFormerMember } from './company/application/cloudSessions.js';
import { checkHealth as checkCompanyHealth } from './company/application/health.js';
import { answeringInSlack } from './company/application/slackAnswers.js';
import { slackStatusMemory } from './company/application/slackStatus.js';
import { handleSlackEvent } from './company/application/slackRequests.js';
import { CELL_FAILURE_CODES } from './company/domain/cloudSession.js';
import { SLACK_EVENTS_PATH_PREFIX } from './company/domain/slack.js';
import type { CloudSessionPorts, PoolPorts, SessionPool } from './company/application/ports.js';
import { secretsOf } from './config.js';
import type { CloudConfig } from './config.js';
import { createFrontDoor } from './http/frontDoor.js';
import { RING_ROUTES, registerHealthRoute } from './http/health.js';
import { membershipChanges, workspaceOpening } from './persistence/database.js';
import type { AppDatabase } from './persistence/database.js';

/**
 * Every route the app serves through its contract, in the order `composeApi` registers them:
 * accounts', company's, GitHub's, Slack's, MCP connections', model keys', the session gateway's,
 * the relay's, the shared pool's runners' and the ring's health check.
 * `openapi.test.ts` checks that the composed app serves these and nothing else but
 * `OUTSIDE_THE_CONTRACT`.
 */
export const ROUTES = [
  ...ACCOUNT_ROUTES,
  ...COMPANY_ROUTES,
  ...GITHUB_ROUTES,
  ...SLACK_ROUTES,
  ...SLACK_EVENT_ROUTES,
  ...MCP_CONNECTION_ROUTES,
  ...MODEL_KEY_ROUTES,
  ...GATEWAY_ROUTES,
  ...RELAY_ROUTES,
  ...RUNNER_ROUTES,
  ...RING_ROUTES,
];

/**
 * The paths Consola's origin check does not guard (`createFrontDoor`): every path under
 * Better Auth's `/api/auth/`, whose routes check their own trusted origins (`PUBLIC_URL`), as
 * they did before the apps merged; GitHub's webhook deliveries, exactly that path; every
 * factory's Slack events, under `SLACK_EVENTS_PATH_PREFIX`; the session gateway's check of its
 * sockets, exactly that path; the relay's resolve and calls, exactly those paths; and the shared
 * pool's runners' calls, under `RUNNER_PATH_PREFIX`. All but the first carry no cookie and no
 * Origin: GitHub's and Slack's are signed, and the gateway, the relay and a runner present their
 * secrets.
 */
export const ORIGIN_EXEMPT = [
  '/api/auth/',
  GITHUB_WEBHOOK_PATH,
  SLACK_EVENTS_PATH_PREFIX,
  GATEWAY_SOCKET_CHECK_PATH,
  RELAY_RESOLVE_PATH,
  RELAY_SESSION_RESOLVE_PATH,
  RELAY_CALLS_PATH,
  RUNNER_PATH_PREFIX,
] as const;

/**
 * Runs work once the answer that started it is sent: on the next turn of the event loop, so the
 * answer goes first. A task that throws is logged as an error, its cause as `err`.
 */
const afterTheAnswer =
  (log: Log) =>
  (task: () => Promise<void>): void => {
    setImmediate(() => {
      task().catch((error: unknown) => {
        log.error('Work after an answer failed, and said nothing of why.', { err: error });
      });
    });
  };

/** The GitHub App's private key as a `.pem` file holds it, in either encoding it may be saved in. */
const pemsOf = (key: KeyObject | null): string[] =>
  key
    ? [
        String(key.export({ type: 'pkcs1', format: 'pem' })),
        String(key.export({ type: 'pkcs8', format: 'pem' })),
      ]
    : [];

/** How the app makes its one logger: `createLog`, or a test's logger that writes into memory. */
export type MakeLog = (options: { service: string; secrets: () => Iterable<string> }) => Log;

/** The machine's clock, as accounts reads it. */
const accountsClock: Clock = { now: () => new Date() };

/**
 * The session pool of an app with no runner configured: no runner is ever online, so every start
 * answers `no_runner` before anything is recorded, and nothing is queued, stopped or waits.
 */
const NO_RUNNERS: SessionPool = {
  startFacts: async () => ({
    runners: 'offline',
    harnessesRun: [],
    harnessesWithKeys: [],
    repositories: [],
  }),
  queue: () => Promise.reject(new Error('no runner is configured')),
  stop: async () => {},
  waiting: async () => new Map(),
};

/** The app, assembled. */
export type Api = {
  app: OpenAPIHono;
  /** Better Auth, for a test that signs people in through its `testUtils`. */
  auth: CloudAuth;
  /** The shared pool's sweep and held polls; null with no runner configured. */
  pool: PoolControl | null;
};

/** How often the shared pool's sweep runs, at most (seconds): `min(this, leaseSeconds / 3)`. */
export const SWEEP_SECONDS = 5;

/** What `main.ts` and the tests hold of the shared pool. */
export type PoolControl = {
  /** Starts the sweep's timer, which never holds the process open. Calling it again does nothing. */
  startSweeping(): void;
  /** One sweep now, through the sweeper and its grace; after `close()` it sweeps nothing. */
  sweepNow(): Promise<void>;
  /** Stops the timer, answers every held poll 204 and waits for a sweep in flight. Idempotent. */
  close(): Promise<void>;
};

/**
 * The shared pool's sweep on a timer, through one sweeper (which keeps the grace) and one sweep at
 * a time: a tick that finds the last sweep still running skips. A failed sweep is logged as an
 * error, its cause as `err`, and the next tick tries again.
 */
function createPoolControl(ports: PoolPorts, waits: PollWaits): PoolControl {
  const sweeper = createPoolSweeper(ports);
  const periodMs = Math.min(SWEEP_SECONDS, ports.settings.leaseSeconds / 3) * 1000;
  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<void> | null = null;
  let closed = false;

  const sweep = (): Promise<void> => {
    if (closed) return Promise.resolve();
    running ??= sweeper
      .sweep(ports.clock.nowSeconds())
      .then(
        () => undefined,
        (error: unknown) =>
          ports.log.error("The pool's sweep failed: the next one tries again.", { err: error }),
      )
      .finally(() => {
        running = null;
      });
    return running;
  };

  return {
    startSweeping() {
      if (timer !== null || closed) return;
      timer = setInterval(() => void sweep(), periodMs);
      timer.unref();
    },
    sweepNow: sweep,
    async close() {
      closed = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
      waits.closeAll();
      await running;
    },
  };
}

/**
 * The app, assembled: the one place adapters are built and handed the ports they need, on the
 * one database `main.ts` opened and migrated. The HTTP suites build through it too, so they test
 * the wiring that runs.
 *
 * The one HTTP app is the front door's (`createFrontDoor`); then accounts' routes, company's,
 * GitHub's, the other company areas' (the shared pool's runners' among them) and the health check
 * over both parts. Each part's stores are built on its own view of the database; company's routes
 * and GitHub's learn who is asking from accounts' sessions (`whoIsAskingOf`) and their role from
 * accounts' `member` (`createMembershipReader`). A workspace is made with its first team in the
 * same transaction (`workspaceOpening`), and a person who leaves one is taken out of its teams and
 * Slack links in the transaction that takes them out of it (`membershipChanges`), then their
 * cloud sessions there end (`departures`). The ring's hooks are taken as the app is built.
 *
 * Invite emails go through `mailer` when one is handed in (the HTTP suites' recording fake, or
 * null for none), else through Resend when email is configured (`RESEND_API_KEY`, `EMAIL_FROM`),
 * else nowhere: with no mailer, an invite is made and its link handed back, and nothing is sent.
 *
 * A GitHub App key that cannot be read or is not an RSA private key, and a pass key that is not
 * an Ed25519 private key, fail here, as a `ConfigError`. With a runner configured, the shared
 * pool's leases run every start, its runners call the runner's routes, and the pass key's public
 * half goes in each claim's `session.start`; with none, the routes refuse every runner and every
 * start answers `no_runner`.
 */
export async function composeApi(
  deps: {
    db: AppDatabase;
    config: CloudConfig;
    mailer?: InvitationMailer | null;
    /** How the one logger is made: `createLog` unless a test hands its own. */
    makeLog?: MakeLog;
  },
  extraAuthPlugins: BetterAuthPlugin[] = [],
): Promise<Api> {
  const { db, config } = deps;
  const gitHubKey = config.github ? await loadGitHubAppKey(config.github.privateKeyPath) : null;
  // Every secret the app holds, read for every line: its configuration's, the GitHub App's key,
  // and what an adapter keeps for a while (the GitHub App's installation tokens), so each is
  // scrubbed for as long as it is held.
  const configured = [...secretsOf(config), ...pemsOf(gitHubKey)];
  const held: Array<() => Iterable<string>> = [];
  const log = (deps.makeLog ?? createLog)({
    service: 'cloud-api',
    secrets: () => [...configured, ...held.flatMap((source) => [...source()])],
  });

  // Company's side of a workspace's making, of a person's leaving it, and of an invite's making
  // and revoking, each run inside accounts' own transaction (`src/persistence/database.ts`).
  const accounts = createAccountStores(db.accounts, { ...workspaceOpening, ...membershipChanges });
  const mailer =
    deps.mailer !== undefined
      ? deps.mailer
      : config.email
        ? createResendMailer({ apiKey: config.email.resendApiKey, from: config.email.from })
        : null;
  const membership = createMembershipReader(db.accounts);
  const company = createCompanyStores(db.company);
  const gitHubStores = createGitHubStores(db.company);
  // Slack is off without the key that seals its secrets.
  const slackStores = createSlackStores(db.company);
  const sealer = config.connectionSecretsKey
    ? createSecretSealer(config.connectionSecretsKey)
    : null;
  /** Runs work once the answer or the change that called for it is done. */
  const later = afterTheAnswer(log);

  const auth = createAuth(
    {
      db: db.accounts,
      config,
      people: accounts.people,
      memberships: accounts.memberships,
      sessions: accounts.sessions,
      mailer,
      log,
    },
    extraAuthPlugins,
  );
  const whoIsAsking = whoIsAskingOf(auth, config.allowedEmailDomains);

  const github =
    config.github && gitHubKey
      ? createGitHubApp({
          config: config.github,
          privateKey: gitHubKey,
          apiUrl: config.githubApiUrl ?? undefined,
          log,
        })
      : null;
  if (github) held.push(() => github.heldTokens());

  // Every writer of a cloud session moves an agent run's run with it (`keepingRunsInStep`), and,
  // with Slack on, says in a request's Slack thread where its run stands (`answeringInSlack`).
  const keptInStep = keepingRunsInStep(company.cloudSessions, {
    runs: company.runs,
    clock: systemClock,
    log,
  });
  // What showing Slack's own working status remembers in this process: the apps Slack refused it
  // for, and when each session last showed it. Starting a request and answering in its thread share it.
  const slackStatus = slackStatusMemory();
  const sessions = sealer
    ? answeringInSlack(keptInStep, {
        slack: createSlackApi(),
        apps: slackStores.apps,
        requests: slackStores.requests,
        sealer,
        publicUrl: config.publicUrl,
        later,
        clock: systemClock,
        statusMemory: slackStatus,
        log,
      })
    : keptInStep;
  const passKey = config.runner ? await createPassSigner(config.runner.passPrivateKey) : null;
  // What a session's host needs to be reached (a locked sandbox's credential) is kept sealed under
  // a key of the runner's own, never the connections' (`SESSION_SECRETS_KEY`, `config.ts`).
  const sessionSecrets = config.runner
    ? createSecretSealer(config.runner.sessionSecretsKey, 'SESSION_SECRETS_KEY')
    : null;
  const { gateway } = config;
  // A workspace's model keys, sealed under the connections' key, so none can be set without it:
  // the one instance the Settings routes set and the shared pool's claims read.
  const boundSealer = config.connectionSecretsKey
    ? createBoundSealer(config.connectionSecretsKey)
    : null;
  const modelKeys = createModelKeys({
    store: company.modelKeys,
    sealer: boundSealer,
    clock: systemClock,
  });

  // A session's repository and its git token, on Consola's GitHub App: what the shared pool checks
  // a start against and what the relay resolves on demand.
  const sessionTokens = sessionGitTokens({
    installations: gitHubStores.installations,
    mints: gitHubStores.mints,
    github,
    clock: systemClock,
    log,
  });

  // Connections and the relay: built before the shared pool so claims mint session relay tokens
  // through the same `relayRuns` instance the relay's routes resolve against.
  const connectionStore = createConnectionStore(db.company);
  const { relay } = config;
  const relayTokens = createRelayTokens(relay?.secret ?? null);
  const poolWaits = config.runner && passKey && relay ? createPollWaits() : null;
  const relayRuns = createRelayRuns({
    store: connectionStore,
    tokens: createRelayTokenStore(db.company),
    tokenMaker: relayTokens,
    sessions,
    sealer: boundSealer,
    modelKeys,
    gitTokens: github ? sessionTokens : null,
    sessionSealer: sessionSecrets,
    failSessionRepository: async (workspaceId, sessionId) => {
      const current = await sessions.find(sessionId);
      if (current === null || current.workspaceId !== workspaceId) return;
      await endFailed(
        { sessions },
        sessionId,
        CELL_FAILURE_CODES.repositoryNotOffered,
        systemClock.nowSeconds(),
      );
      if (poolWaits) {
        await company.runnerLeases.askStop(sessionId);
        poolWaits.wake();
      }
    },
    clock: systemClock,
    ids: randomIds,
    log,
  });

  // The shared pool, with a runner and relay configured: its leases, this copy's held polls, which
  // every change this copy makes wakes, and what a claim hands a runner (the session start, its
  // relay coordinates and the pass key's public half — never raw model keys or git tokens).
  // Nothing is taken over or ended before the runners had a lease term to renew after this start
  // (`sweepFrom`).
  const sharedPool = ((): (ClaimPorts & { waits: PollWaits }) | null => {
    if (!config.runner || !passKey || !relay || !poolWaits) return null;
    const settings = config.runner.pool;
    const waits = poolWaits;
    const poolPorts: PoolPorts = {
      leases: company.runnerLeases,
      sessions,
      records: company.conversationRecords,
      links: company.sandboxLinks,
      clock: systemClock,
      settings: { ...settings, sweepFrom: systemClock.nowSeconds() + settings.leaseSeconds },
      sessionSecrets,
      log,
      sha256: (bytes) => createHash('sha256').update(bytes).digest('hex'),
      wake: () => waits.wake(),
    };
    return {
      ...poolPorts,
      modelKeys,
      gitTokens: sessionTokens,
      relay: {
        url: relay.url,
        mintSession: relayRuns.mintSession,
        findSession: relayRuns.findSession,
        saveGitCredential: relayRuns.saveGitCredential,
      },
      passPublicKeyPem: passKey.publicKeyPem,
      waits,
    };
  })();
  // Every start, stop and option read goes through the session pool: the shared pool's leases, and
  // with no runner configured none, where every start answers `no_runner`.
  const sessionPool: SessionPool = sharedPool
    ? createLeasedPool({ ...sharedPool, repositories: sessionTokens })
    : NO_RUNNERS;

  const cloudSessions: CloudSessionPorts = {
    sessions,
    pool: sessionPool,
    ids: randomIds,
    clock: systemClock,
    passes: passKey?.signer ?? null,
    // A running session's host, at the address its runner reported, if the deployment calls it:
    // a follow-up's way in.
    hosts: createHostChannel({ addresses: config.sandboxHosts, log }),
    sessionSecrets,
    // With a gateway, the browser reaches a session's host at its gateway address alone.
    gateway: gateway ? gatewayAddresses(gateway.addressTemplate, gateway.secret) : null,
    log,
  };

  // Once someone is out of a workspace (removed, or left), their cloud sessions there end. The
  // removal is written by then, so a failure here is logged and changes nothing of it.
  const departures: Departures = {
    left: (left) =>
      endSessionsOfFormerMember(cloudSessions, left).catch((error: unknown) => {
        log.error('Ending the cloud sessions of someone who left a workspace failed.', {
          err: error,
        });
      }),
  };

  // MCP connections: the routes manage them, and the runs of agent teams read what resolves. A
  // server's tools are read by the relay's internal door, the app's one call out for MCP, and
  // only with a relay configured; with none, a connection is saved `unchecked`.
  // On Cloud Run, the internal door admits only the API's service account: each call carries its
  // Google ID token, kept a while, so the logger scrubs it while it is held.
  const relayIdTokens =
    relay?.internalIdToken === 'google'
      ? createGoogleIdTokens({ audience: relay.internalUrl, clock: systemClock })
      : undefined;
  if (relayIdTokens) held.push(() => relayIdTokens.heldTokens());
  const mcpConnections = createMcpConnections({
    store: connectionStore,
    sealer: boundSealer,
    probe: relay
      ? createRelayProbe({
          internalUrl: relay.internalUrl,
          secret: relay.secret,
          idTokens: relayIdTokens,
          log,
        })
      : null,
    teams: company.teams,
    factories: company.factories,
    clock: systemClock,
    ids: randomIds,
    loopback: config.relayLoopback,
    log,
  });

  const app = createFrontDoor({ publicUrl: config.publicUrl, originExempt: ORIGIN_EXEMPT, log });

  registerAccountRoutes(app, {
    handleAuth: (request) => auth.handler(request),
    currentSession: currentSessionOf(auth, config.allowedEmailDomains),
    signInMethods: offeredSignInMethods({
      github: config.githubSignIn !== null,
      email: mailer !== null,
    }),
    workspaces: accounts.workspaces,
    memberships: accounts.memberships,
    membershipWrites: accounts.membershipWrites,
    sessions: accounts.sessions,
    people: accounts.people,
    preferences: accounts.preferences,
    departures,
    region: config.region,
    invitations: accounts.invitations,
    tokens: inviteTokens,
    mailer,
    clock: accountsClock,
    publicUrl: config.publicUrl,
  });

  // Saved app documents, which the gateway serves on an origin of their own (42.45, CON-213):
  // with its app origin configured and a pass key to sign their grants with, else none.
  const appDocumentsAt = gateway?.appDocumentsTemplate ?? null;
  const appDocumentOrigins =
    gateway && appDocumentsAt !== null ? gatewayAddresses(appDocumentsAt, gateway.secret) : null;
  // Sandbox links, which the gateway serves on origins of their own (42.49, CON-217): listed with
  // their origin under `SANDBOX_LINKS_URL`, and opened with a grant only with a pass key too.
  const sandboxLinksAt = gateway?.sandboxLinksTemplate ?? null;
  registerCompanyRoutes(app, {
    whoIsAsking,
    membership,
    teams: company.teams,
    factories: company.factories,
    factoryStars: company.factoryStars,
    runs: company.runs,
    cloudSessions,
    records: company.conversationRecords,
    appDocuments:
      appDocumentOrigins && passKey
        ? {
            origins: { originOf: (sessionId) => appDocumentOrigins.addressOf(sessionId) },
            grants: passKey.grants,
          }
        : null,
    links: company.sandboxLinks,
    sandboxLinks:
      sandboxLinksAt === null
        ? null
        : { template: sandboxLinksAt, grants: passKey?.linkGrants ?? null },
    // A person's sessions with factories, from the web app: requests for each factory's
    // orchestrator, on the cloud sessions' ports and the factories' servers.
    webSessions: {
      ...cloudSessions,
      factories: company.factories,
      runs: company.runs,
      serversForRun: (workspaceId, factoryId, team) =>
        mcpConnections.serversForRun(workspaceId, factoryId, team),
      teams: company.teams,
      log,
    },
  });

  registerGitHubRoutes(app, {
    whoIsAsking,
    membership,
    publicUrl: config.publicUrl,
    installations: gitHubStores.installations,
    github,
    installStates: createInstallStateSigner(config.authSecret),
    installChoices: createInstallChoiceSigner(config.authSecret),
    clock: systemClock,
    webhooks: {
      signatures: config.githubWebhookSecret
        ? createWebhookSignatures(config.githubWebhookSecret)
        : null,
      events: gitHubStores.events,
      log,
      // An event recorded for the first time starts the agent runs it fires, on the cloud
      // sessions' ports and the workspace's factories.
      agentRuns: {
        ...cloudSessions,
        factories: company.factories,
        runs: company.runs,
        serversForRun: (workspaceId, factoryId, team) =>
          mcpConnections.serversForRun(workspaceId, factoryId, team),
        log,
      },
    },
  });

  registerSlackRoutes(app, {
    whoIsAsking,
    membership,
    publicUrl: config.publicUrl,
    slackPublicUrl: config.slackPublicUrl,
    slack: sealer && {
      teams: company.teams,
      factories: company.factories,
      apps: slackStores.apps,
      links: slackStores.links,
      sealer,
      states: createSlackInstallStateSigner(config.authSecret),
      api: createSlackApi(),
      tokens: linkTokens,
      clock: systemClock,
      log,
    },
  });
  // Each factory's Slack events: checked and recorded at once, and handled after the answer,
  // since Slack wants one within three seconds.
  registerSlackEventRoutes(app, {
    slack: sealer
      ? {
          apps: slackStores.apps,
          factories: company.factories,
          events: slackStores.events,
          requests: slackStores.requests,
          sealer,
          signatures: slackSignatures,
          clock: systemClock,
          later,
          // A mention of the bot, a direct message to it, or a plain reply in a thread with a
          // request of the factory, from someone who may talk to the factory, goes to the latest
          // request's orchestrator in the thread as a follow-up while its session runs, straight
          // to its host (the cloud sessions' pass signer, hosts and session sealer), and
          // otherwise starts a request for its orchestrator.
          handle: async (installed, callback) => {
            await handleSlackEvent(
              {
                ...cloudSessions,
                factories: company.factories,
                runs: company.runs,
                serversForRun: (workspaceId, factoryId, team) =>
                  mcpConnections.serversForRun(workspaceId, factoryId, team),
                teams: company.teams,
                membership,
                apps: slackStores.apps,
                links: slackStores.links,
                requests: slackStores.requests,
                slack: createSlackApi(),
                sealer,
                tokens: linkTokens,
                publicUrl: config.publicUrl,
                statusMemory: slackStatus,
                log,
              },
              installed,
              callback,
            );
          },
        }
      : null,
    log,
  });

  // MCP connections. With no relay configured, a connection is saved `unchecked` and a check
  // answers 503 `relay_not_configured`.
  registerMcpConnectionRoutes(app, { whoIsAsking, membership, connections: mcpConnections });

  // A workspace's model keys, which the shared pool's claims read too.
  registerModelKeyRoutes(app, { whoIsAsking, membership, modelKeys });

  // The session gateway, which is no person and presents its secret: where a running session's
  // host is, and which of the sockets it holds may stay open.
  registerGatewayRoutes(app, {
    secret: gateway?.secret ?? null,
    ports: {
      sessions,
      membership,
      sessionSecrets,
      addresses: config.sandboxHosts,
      log,
      records: company.conversationRecords,
      links: company.sandboxLinks,
    },
  });

  // The relay, which is no person and presents its secret: what a session's token reaches on a
  // server, model provider, or git/GitHub upstream, and the calls agents made through it.
  registerRelayRoutes(app, {
    secret: relay?.secret ?? null,
    runs: relayRuns,
    hashOf: relayTokens.hashOf,
    log,
  });

  // The shared pool's runners, which are no person and present a pool token: a long poll for work,
  // and their calls about a session while they hold its lease. With no runner configured every
  // call is 401.
  registerRunnerRoutes(app, {
    secrets: sharedPool ? (config.runner?.secrets ?? null) : null,
    pool: sharedPool,
  });

  registerHealthRoute(app, [
    () => checkAccountsHealth(accounts.health),
    () => checkCompanyHealth(company.health),
  ]);

  return {
    app,
    auth,
    pool: sharedPool ? createPoolControl(sharedPool, sharedPool.waits) : null,
  };
}
