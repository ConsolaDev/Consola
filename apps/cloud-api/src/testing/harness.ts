// The HTTP suites' helpers: the app built as `main.ts` builds it, on a migrated in-memory
// database, with people signed in without Google through Better Auth's `testUtils`. For tests
// only: nothing but a test imports this (`src/boundary.test.ts`), and the build leaves it out.

import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import { PGlite } from '@electric-sql/pglite';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { testUtils } from 'better-auth/plugins';
import type { TestHelpers } from 'better-auth/plugins';
import { and, eq } from 'drizzle-orm';
import type { CloudAuth } from '../accounts/adapters/auth/betterAuth.js';
import { schema } from '../accounts/adapters/persistence/schema.js';
import type { InvitationMailer } from '../accounts/application/ports.js';
import { WORKSPACE_HEADER } from '../company/adapters/http/caller.js';
import { composeApi } from '../compose.js';
import type { Log } from '@consola/logging';
import type { Api, MakeLog } from '../compose.js';
import { loadConfig, secretsOf } from '../config.js';
import type { CloudConfig } from '../config.js';
import { migrateDatabase, openDatabase, openPgliteDatabase } from '../persistence/database.js';
import type { OpenDatabase } from '../persistence/database.js';
import type { WorkspaceRole } from '../shared/workspaceRole.js';
import { TEST_DATABASE_URL, testDatabase } from './postgres.js';

/** Stand-ins, never real credentials: the least a configuration needs. */
const TEST_ENVIRONMENT = {
  DATABASE_URL: 'pglite:memory',
  BETTER_AUTH_SECRET: 'sprocket-test-secret-that-is-long-enough-to-sign-with',
  PUBLIC_URL: 'http://localhost:5175',
  GOOGLE_CLIENT_ID: 'sprocket-test-client-id',
  GOOGLE_CLIENT_SECRET: 'sprocket-test-client-secret',
};

/** The shared pool's runner tokens in the pool's configuration: stand-ins, never real ones. */
export const POOL_RUNNER_SECRET = 'sprocket-pool-runner-secret-0123456789abcdef';
export const POOL_RUNNER_SECRET_PREVIOUS = 'sprocket-pool-runner-secret-previous-0123456789';
/** The shared pool's relay settings: stand-ins, distinct from runner and gateway secrets. */
export const POOL_RELAY_SECRET = 'sprocket-pool-relay-secret-0123456789abcdef';
export const POOL_RELAY_URL = 'http://127.0.0.1:3300';
export const POOL_RELAY_INTERNAL_URL = 'http://127.0.0.1:3301';

/**
 * The shared pool's configuration, as a deployment with runners has it: the runner's three
 * settings (a pass key made for this run alone), the previous token while it is rotated out, the
 * relay's three settings (every claim mints a session relay token), the pool's three settings at
 * their defaults, and `CONNECTION_SECRETS_KEY`, which the pool needs to open a workspace's model
 * key.
 */
function poolEnvironment() {
  const passKey = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  return {
    RUNNER_SECRET: POOL_RUNNER_SECRET,
    RUNNER_SECRET_PREVIOUS: POOL_RUNNER_SECRET_PREVIOUS,
    PASS_PRIVATE_KEY: JSON.stringify(passKey),
    SESSION_SECRETS_KEY: randomBytes(32).toString('base64'),
    CONNECTION_SECRETS_KEY: randomBytes(32).toString('base64'),
    RELAY_SECRET: POOL_RELAY_SECRET,
    RELAY_URL: POOL_RELAY_URL,
    RELAY_INTERNAL_URL: POOL_RELAY_INTERNAL_URL,
    RELAY_ALLOW_LOOPBACK: 'true',
    SHARED_POOL_MAX_SESSIONS: '5',
    SHARED_POOL_START_WAIT_MINUTES: '15',
    RUNNER_LEASE_SECONDS: '90',
  };
}

/** What an invitation's mailer is handed to send. */
export type MailMessage = Parameters<InvitationMailer['send']>[0];

/** A mailer that sends nothing: it keeps each message it is handed and answers `answer`. */
export type RecordingMailer = InvitationMailer & {
  sent: MailMessage[];
  /** What every send answers from now on. */
  answer: 'sent' | 'failed';
  /**
   * When set, every send waits on it before answering, as a slow mailer would: so requests made
   * at once are all in flight together.
   */
  gate: Promise<void> | null;
};

/** A recording mailer, answering `answer` (`sent` unless told) until a test changes it. */
export function recordingMailer(answer: 'sent' | 'failed' = 'sent'): RecordingMailer {
  const mailer: RecordingMailer = {
    sent: [],
    answer,
    gate: null,
    async send(message) {
      mailer.sent.push(message);
      if (mailer.gate) await mailer.gate;
      return mailer.answer;
    },
  };
  return mailer;
}

/** A person signed in: their id, and the session cookie a browser would send. */
export type SignedInAs = { personId: string; cookie: string };

/** A member of a workspace, signed in with it active, and the headers its page sends. */
export type Member = {
  personId: string;
  workspaceId: string;
  /** The session cookie, the web app's origin, JSON and `x-consola-workspace`. */
  headers: Headers;
};

/** The app composed again on the harness's database, with a configuration of its own. */
export type Restarted = {
  app: OpenAPIHono;
  /** The rest of what `composeApi` built: the shared pool's control. */
  api: Api;
  config: CloudConfig;
};

/**
 * What every app the harness composed has logged, through the logger's real redaction and scrub
 * with the app's own secrets: each line parsed, its `msg`, and the text as written. `said` is
 * every `msg` but the front door's access lines, which every request writes.
 */
export type Logged = {
  lines(): Array<Record<string, unknown>>;
  messages(): string[];
  said(): string[];
  text(): string;
  /** What is logged from now on, read the same ways. */
  since(): Logged;
};

/** The message of the front door's line for each answer (`createFrontDoor`). */
const ACCESS_LINE = 'Answered a request.';

/** What `logs` hold past each one's length in `from`, read as `Logged`. */
function loggedIn(logs: readonly MemoryLog[], from: ReadonlyMap<MemoryLog, number>): Logged {
  const texts = () => logs.map((memory) => memory.text().slice(from.get(memory) ?? 0));
  const lines = () =>
    texts()
      .flatMap((text) => text.split('\n'))
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  const messages = () => lines().map((line) => String(line.msg));
  return {
    lines,
    messages,
    said: () => messages().filter((message) => message !== ACCESS_LINE),
    text: () => texts().join(''),
    since: () => loggedIn(logs, new Map(logs.map((memory) => [memory, memory.text().length]))),
  };
}

export type Harness = {
  app: OpenAPIHono;
  auth: CloudAuth;
  /** Everything logged so far, by the app and every restart of it. */
  logged: Logged;
  /**
   * A logger that writes where the app's do, with its secrets, for a test that builds a piece of
   * the app itself.
   */
  log: Log;
  /** The one database the app runs on, migrated, for a test that reads or writes it directly. */
  db: OpenDatabase;
  config: CloudConfig;
  /** The rest of what `composeApi` built: the shared pool's control. */
  api: Api;
  /** Makes a person with a verified email and signs them in. */
  signIn(email: string, name: string): Promise<SignedInAs>;
  /**
   * A new person who is `role` in a workspace, with it active in their session. With no
   * `workspace`, they make one through `POST /api/workspaces` (so it is born whole, with them in
   * its first team) and, for any role but `owner`, their role there is then set to `role`. With
   * one, they are put in it with `role` through `member` (no route adds a member yet, so they are
   * in none of its teams), and make it active through `PUT /api/me/workspace`.
   */
  member(role: WorkspaceRole, options?: { workspace?: string }): Promise<Member>;
  /** Takes the person out of the workspace, in `member` itself. */
  removeMember(personId: string, workspaceId: string): Promise<void>;
  /** Gives the person `role` in the workspace, in `member` itself. */
  setRole(personId: string, workspaceId: string, role: WorkspaceRole): Promise<void>;
  /**
   * The app composed again on the same database, as a restart with `environment` added to the
   * configuration would compose it: for a setting a test changes once it has made what it needs
   * (a stand-in GitHub's address, say). Everyone signed in and every workspace made so far are still
   * there, their cookies still sign them in, and `app` keeps answering too.
   */
  restart(environment: Record<string, string | undefined>): Promise<Restarted>;
  /**
   * Ends the held polls and the sweep of every app composed, then closes the database. Closing
   * again does nothing, so a test that closed the database itself (to see what a route answers without one)
   * leaves nothing for the next to trip on.
   */
  close(): Promise<void>;
};

/** A migrated in-memory database's data, made once in each test process (`migratedData`). */
let migrated: Promise<File | Blob> | undefined;

/**
 * The data of an in-memory database migrated with the one chain, made once in each test process.
 * Every app a suite starts on `pglite:memory` loads it into a fresh database of its own, rather
 * than starting Postgres from nothing (its `initdb`, about half a second, most of what a test
 * costs) and migrating again; `migrateDatabase` then finds nothing to apply.
 */
function migratedData(): Promise<File | Blob> {
  migrated ??= (async () => {
    const client = new PGlite();
    try {
      await migrateDatabase(openPgliteDatabase(client));
      return await client.dumpDataDir('none');
    } finally {
      await client.close();
    }
  })();
  return migrated;
}

/**
 * The app, built through `composeApi` with Better Auth's `testUtils`, on a fresh in-memory
 * database migrated with the one chain, or, when TEST_DATABASE_URL names a Postgres, on a database
 * of its own there, copied from one the chain migrated (`testing/postgres.ts`) and dropped when the
 * harness closes. `environment` overrides the stand-in configuration, and
 * `mailer` is the invitations' mailer (`recordingMailer`), here and after every `restart`: with
 * none, the app has none, as with no email configured, so no test ever reaches Resend. With
 * `pool`, the app runs the shared pool (`poolEnvironment`, under `environment`), here and after
 * every `restart`; every other suite runs as a deployment with no runner, unless it names the
 * runner's settings itself.
 */
export async function startApi(
  options: {
    environment?: Record<string, string | undefined>;
    mailer?: InvitationMailer | null;
    pool?: boolean;
  } = {},
): Promise<Harness> {
  // Named before the configuration is read, and made only once it reads, so a suite that expects
  // a configuration to be refused leaves no database behind.
  const postgres = TEST_DATABASE_URL ? testDatabase(TEST_DATABASE_URL) : null;
  const base = options.pool
    ? { ...TEST_ENVIRONMENT, ...poolEnvironment() }
    : { ...TEST_ENVIRONMENT };
  if (postgres) base.DATABASE_URL = postgres.url;
  const config = loadConfig({ ...base, ...options.environment });
  const mailer = options.mailer ?? null;
  // Every logger the app makes writes into memory, with the secrets compose hands it, and so does
  // the database's, as `main.ts` opens it.
  const opening = memoryLog({ service: 'cloud-api', secrets: () => secretsOf(config) });
  const logs: MemoryLog[] = [opening];
  const makeLog: MakeLog = (logOptions) => {
    const memory = memoryLog(logOptions);
    logs.push(memory);
    return memory.log;
  };
  const logged = loggedIn(logs, new Map());
  await postgres?.create();
  const db =
    config.databaseUrl === TEST_ENVIRONMENT.DATABASE_URL
      ? openPgliteDatabase(new PGlite({ loadDataDir: await migratedData() }))
      : openDatabase(config.databaseUrl, opening.log);
  await migrateDatabase(db);
  const api = await composeApi({ db, config, mailer, makeLog }, [testUtils()]);
  const { app, auth } = api;
  /** Every app composed on `db`, whose pools `close` closes. */
  const composed: Api[] = [api];
  // The plugin is passed in at runtime, so the type of `$context` does not know about it.
  const test = ((await auth.$context) as unknown as { test: TestHelpers }).test;

  let people = 0;

  async function signIn(email: string, name: string): Promise<SignedInAs> {
    const user = await test.saveUser(test.createUser({ email, name, emailVerified: true }));
    const login = await test.login({ userId: user.id });
    return { personId: user.id, cookie: login.headers.get('cookie') ?? '' };
  }

  const fromPage = (cookie: string, workspaceId?: string): Headers => {
    const headers = new Headers({
      cookie,
      origin: config.publicUrl,
      'content-type': 'application/json',
    });
    if (workspaceId !== undefined) headers.set(WORKSPACE_HEADER, workspaceId);
    return headers;
  };

  async function setRole(personId: string, workspaceId: string, role: WorkspaceRole) {
    await db.accounts
      .update(schema.member)
      .set({ role })
      .where(
        and(eq(schema.member.userId, personId), eq(schema.member.organizationId, workspaceId)),
      );
  }

  async function removeMember(personId: string, workspaceId: string) {
    await db.accounts
      .delete(schema.member)
      .where(
        and(eq(schema.member.userId, personId), eq(schema.member.organizationId, workspaceId)),
      );
  }

  async function member(
    role: WorkspaceRole,
    memberOptions: { workspace?: string } = {},
  ): Promise<Member> {
    people += 1;
    const person = await signIn(`person-${people}@sprocket.test`, `Person ${people}`);

    if (memberOptions.workspace === undefined) {
      const made = await app.request('/api/workspaces', {
        method: 'POST',
        headers: fromPage(person.cookie),
        body: JSON.stringify({ name: `Sprocket ${people}`, slug: `sprocket-${people}` }),
      });
      if (made.status !== 201) {
        throw new Error(`POST /api/workspaces answered ${made.status}: ${await made.text()}`);
      }
      const { id: workspaceId } = (await made.json()) as { id: string };
      if (role !== 'owner') await setRole(person.personId, workspaceId, role);
      return {
        personId: person.personId,
        workspaceId,
        headers: fromPage(person.cookie, workspaceId),
      };
    }

    const workspaceId = memberOptions.workspace;
    await db.accounts.insert(schema.member).values({
      id: randomUUID(),
      organizationId: workspaceId,
      userId: person.personId,
      role,
      createdAt: new Date(),
    });
    const opened = await app.request('/api/me/workspace', {
      method: 'PUT',
      headers: fromPage(person.cookie),
      body: JSON.stringify({ workspaceId }),
    });
    if (opened.status !== 200) {
      throw new Error(`PUT /api/me/workspace answered ${opened.status}: ${await opened.text()}`);
    }
    return {
      personId: person.personId,
      workspaceId,
      headers: fromPage(person.cookie, workspaceId),
    };
  }

  async function restart(environment: Record<string, string | undefined>): Promise<Restarted> {
    const restartedConfig = loadConfig({
      ...base,
      ...options.environment,
      ...environment,
    });
    const restarted = await composeApi({ db, config: restartedConfig, mailer, makeLog }, [
      testUtils(),
    ]);
    composed.push(restarted);
    return { app: restarted.app, api: restarted, config: restartedConfig };
  }

  let closing: Promise<void> | null = null;
  function close(): Promise<void> {
    closing ??= (async () => {
      // Held polls and a sweep in flight end before the database does.
      for (const each of composed) await each.pool?.close();
      await db.close();
      await postgres?.drop();
    })();
    return closing;
  }

  return {
    app,
    auth,
    logged,
    log: opening.log,
    db,
    config,
    api,
    signIn,
    member,
    removeMember,
    setRole,
    restart,
    close,
  };
}
