import { CODE_REVIEW_TEAM_FILES } from '@consola/factory-spec';
import { AGENT_RUN_FACTORY_DIR, AGENT_RUN_FILES_MAX_BYTES } from '@consola/runner-protocol';
import type { AgentRun } from '@consola/runner-protocol';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import type { Database } from '../adapters/persistence/database.js';
import { openTestDatabase } from '../adapters/persistence/database.test-helpers.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import { cloudSessions } from '../adapters/persistence/tables.js';
import { LIVE_STATUSES } from '../domain/cloudSession.js';
import type { CloudSession } from '../domain/cloudSession.js';
import type { Factory } from '../domain/factory.js';
import type { ResolvedServer, ServerProblem } from '../domain/mcpConnections.js';
import type { StartRefusal, Waiting } from '../domain/runnerLease.js';
import { RUN_SERVERS_WORDS } from '../domain/runServers.js';
import { WEB_REQUEST_TEXT_MAX } from '../domain/webRequests.js';
import { keepingRunsInStep } from './agentRuns.js';
import { endSessionsOfFormerMember } from './cloudSessions.js';
import { callerAs, fakeMembership } from './membership.test-helpers.js';
import type { FakeMembership } from './membership.test-helpers.js';
import { pluginHeld } from '../domain/agentRun.test-helpers.js';
import type { InstalledForRun } from './pluginPorts.js';
import { listRuns, readRun } from './runs.js';
import { fakePool, REFUSED_BY } from './sessionPool.test-helpers.js';
import type { FakeFacts } from './sessionPool.test-helpers.js';
import { holdSprocket } from './slack.test-helpers.js';
import { startWebSession } from './webSessions.js';
import type { WebSessionPorts } from './webSessions.js';

const NOW = 1_795_000_000;
const TEAM_IN_A_REPOSITORY = [
  ...CODE_REVIEW_TEAM_FILES,
  { path: 'factory.yml', content: 'version: 1\nrepos: [Sprocket/Catalog-Portal]\n' },
];

let db: Database;
let close: () => Promise<void>;
let membership: FakeMembership;
let factory: Factory;
let hidden: Factory;
/** What the pool was handed to queue, and the ids it was told to stop. */
let queued: Array<{ session: CloudSession; agentRun: AgentRun | null }>;
let stops: string[];
let lines: MemoryLog;
let unreachable: boolean;
let serverProblems: Map<string, ServerProblem[]>;
/** What `serversForRun` resolved, by agent name: nothing, unless a test says so. */
let serversResolved: Map<string, ResolvedServer[]>;
/** The relay runs reach their servers through: none, unless a test sets one up. */
let relay: WebSessionPorts['relay'];
/** What is installed for each workspace, or why it cannot be read. */
let installedPlugins: Map<string, InstalledForRun[]> | Error;
let sessionIds: number;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  membership = fakeMembership();
  ({ factory, hidden } = await holdSprocket(db, membership, TEAM_IN_A_REPOSITORY));
  queued = [];
  stops = [];
  lines = memoryLog();
  unreachable = false;
  serverProblems = new Map();
  serversResolved = new Map();
  relay = null;
  installedPlugins = new Map();
  sessionIds = 0;
});
afterEach(async () => {
  await close();
});

/** The ports over a fake pool that answers `facts`, recording what it is handed. */
function ports(facts: Partial<FakeFacts> = {}): WebSessionPorts {
  const held = fakePool(facts);
  held.pool.queue.mockImplementation(async (session, agentRun) => {
    if (unreachable) throw new Error('The pool is closed.');
    queued.push({ session, agentRun });
  });
  held.pool.stop.mockImplementation(async (session) => {
    stops.push(session.id);
  });
  const stores = createDrizzleStores(db);
  const clock = { nowSeconds: () => NOW };
  const log = lines.log;
  return {
    // Every writer of a session moves its run with it, as the composition wires the store.
    sessions: keepingRunsInStep(stores.cloudSessions, { runs: stores.runs, clock, log }),
    pool: held.pool,
    ids: { newId: () => `session-${++sessionIds}` },
    clock,
    factories: stores.factories,
    runs: stores.runs,
    serversForRun: async () => ({ resolved: serversResolved, problems: serverProblems }),
    relay,
    installedPlugins: async (workspaceId) => {
      if (installedPlugins instanceof Error) throw installedPlugins;
      return installedPlugins.get(workspaceId) ?? [];
    },
    teams: stores.teams,
    gateway: null,
    log,
  };
}

const dana = () => callerAs('person-dana', 'owner', 'sprocket');
const fay = () => callerAs('person-fay', 'member', 'sprocket');
const TEXT = 'Why does the checkout test flake?\nIt failed twice today.';

/**
 * How many live sessions the workspace holds, whoever's: a refused start leaves none. Read from the
 * table, since no store lists a workspace's live sessions.
 */
async function heldSessions(): Promise<number> {
  const live = await db
    .select()
    .from(cloudSessions)
    .where(
      and(
        eq(cloudSessions.workspaceId, 'sprocket'),
        inArray(cloudSessions.status, [...LIVE_STATUSES]),
      ),
    );
  return live.length;
}

describe('a session with a factory carries the skills of installed plugins', () => {
  const pluginInstalled = (...of: Parameters<typeof pluginHeld>): InstalledForRun => {
    const { plugin, read } = pluginHeld(...of);
    return { ...plugin, read: async () => read };
  };
  const checklist =
    '---\ndescription: Checks a pull request.\n---\nRead ${CLAUDE_SKILL_DIR}/rules.md.\n';
  const reviewKit = () =>
    pluginInstalled('review-kit', {
      'skills/checklist/SKILL.md': checklist,
      'skills/checklist/rules.md': 'Rules.',
    });

  it('as installed for its workspace alone, listed in its first message', async () => {
    installedPlugins = new Map([
      ['sprocket', [reviewKit()]],
      ['umbrella', [pluginInstalled('other-kit', { 'skills/other/SKILL.md': checklist })]],
    ]);
    expect((await startWebSession(ports(), fay(), factory.id, TEXT)).kind).toBe('ok');
    const agentRun = queued[0]?.agentRun;
    const files = new Map(agentRun?.files.map((file) => [file.path, file.content]));
    expect(files.get('plugins/review-kit/skills/checklist/SKILL.md')).toContain(
      `Read ${AGENT_RUN_FACTORY_DIR}/plugins/review-kit/skills/checklist/rules.md.`,
    );
    expect(files.get('plugins/review-kit/skills/checklist/rules.md')).toBe('Rules.');
    expect([...files.keys()].some((path) => path.includes('other-kit'))).toBe(false);
    expect(agentRun?.prompt).toContain(
      `- review-kit:checklist — Checks a pull request. — ${AGENT_RUN_FACTORY_DIR}/plugins/review-kit/skills/checklist/SKILL.md`,
    );
    // Which plugins it carries is the app's to know, and the request is last all the same.
    expect(Object.keys(agentRun ?? {})).not.toContain('plugins');
    expect(agentRun?.prompt.indexOf('# Request from Consola')).toBeGreaterThan(
      agentRun?.prompt.indexOf('review-kit:checklist') ?? Number.POSITIVE_INFINITY,
    );
    expect(lines.messages().join('\n')).not.toContain('carries no skills');
  });

  it('but no file of servers that its approved entry names', async () => {
    const servers = '{"tracker":{"url":"https://tracker.sprocket.dev/mcp"}}';
    const fields = { mcpServers: './config/servers.json' };
    const contents = { 'skills/checklist/SKILL.md': checklist, 'config/servers.json': servers };
    installedPlugins = new Map([
      ['sprocket', [pluginInstalled('review-kit', contents, { fields })]],
    ]);
    await startWebSession(ports(), fay(), factory.id, TEXT);
    const paths = queued[0]?.agentRun?.files.map((file) => file.path);
    expect(paths).toContain('plugins/review-kit/skills/checklist/SKILL.md');
    expect(paths).not.toContain('plugins/review-kit/config/servers.json');
  });

  it('that fit, and starts all the same, naming the rest in one log line', async () => {
    const big = pluginInstalled('big-kit', {
      'skills/big/SKILL.md': checklist,
      'skills/big/notes.md': 'x'.repeat(AGENT_RUN_FILES_MAX_BYTES - 1000),
    });
    installedPlugins = new Map([['sprocket', [big, reviewKit()]]]);
    expect((await startWebSession(ports(), fay(), factory.id, TEXT)).kind).toBe('ok');
    const paths = queued[0]?.agentRun?.files.map((file) => file.path) ?? [];
    expect(paths.some((path) => path.startsWith('plugins/review-kit/'))).toBe(true);
    expect(paths.some((path) => path.startsWith('plugins/big-kit/'))).toBe(false);
    const said = lines.messages().filter((line) => line.includes('carries no skills'));
    expect(said).toEqual([
      'The agent run session-1 carries no skills of 1 installed plugin(s): install-big-kit (big-kit): too large for one run.',
    ]);
  });

  it('or does not start: plugins that cannot be read leave no session, run or start', async () => {
    installedPlugins = new Error('the database went away\nwith a second line');
    expect(await startWebSession(ports(), fay(), factory.id, TEXT)).toEqual({
      kind: 'plugins_unread',
    });
    expect(queued).toEqual([]);
    expect(await heldSessions()).toBe(0);
    const said = lines.messages().join('\n');
    expect(said).toContain('the plugins installed for workspace sprocket could not be read');
    expect(said).not.toContain('a second line');
    expect(said).not.toContain(TEXT);
  });
});

describe('startWebSession', () => {
  it("starts the factory's orchestrator for the person, as their own session, and its run", async () => {
    const answer = await startWebSession(ports(), fay(), factory.id, `  ${TEXT}  `);
    if (answer.kind !== 'ok') throw new Error(answer.kind);
    const { session } = answer;
    expect(session).toMatchObject({
      id: 'session-1',
      workspaceId: 'sprocket',
      personId: 'person-fay',
      repository: 'sprocket/catalog-portal',
      harness: 'claude',
      status: 'starting',
      title: 'Why does the checkout test flake?',
      runnerId: null,
      origin: {
        kind: 'web',
        factoryId: factory.id,
        factoryName: 'Code review',
        agent: 'orchestrator',
        title: 'Why does the checkout test flake?',
      },
    });
    // The start names the repository as the pool lists it, and the orchestrator's plan.
    expect(queued).toHaveLength(1);
    const [start] = queued;
    expect(start?.session.repository).toBe('sprocket/catalog-portal');
    expect(start?.agentRun?.agent).toBe('orchestrator');
    expect(start?.agentRun?.prompt).toContain('# Request from Consola');
    expect(start?.agentRun?.prompt).toContain(TEXT);
    // Its run is a private request the person started.
    const stores = createDrizzleStores(db);
    const run = await stores.runs.get('sprocket', 'session-1', 'person-fay');
    expect(run?.run).toMatchObject({
      title: 'Why does the checkout test flake?',
      trigger: 'manual',
      triggerDetail: 'web',
      startedBy: 'person-fay',
      item: null,
      status: 'queued',
    });
    expect(run?.conversation).toBe('session-1');
    expect(run?.request?.text).toContain('# Request from Consola');
    // The log hears ids, never the text or the title.
    expect(lines.text()).not.toContain('checkout');
    expect(lines.text()).toContain('session-1');
  });

  it('refuses a message that is empty, too long or holds a NUL, recording nothing', async () => {
    for (const [text, problem] of [
      [' \n ', 'empty'],
      ['a'.repeat(WEB_REQUEST_TEXT_MAX + 1), 'too_long'],
      ['a\u0000b', 'invalid'],
    ] as const) {
      expect(await startWebSession(ports(), fay(), factory.id, text)).toEqual({
        kind: 'invalid_text',
        problem,
      });
    }
    expect(await heldSessions()).toBe(0);
    expect(queued).toEqual([]);
  });

  it('refuses a factory the person does not see as one that does not exist', async () => {
    expect(await startWebSession(ports(), fay(), hidden.id, TEXT)).toEqual({
      kind: 'factory_not_found',
    });
    expect(await startWebSession(ports(), fay(), 'nothing', TEXT)).toEqual({
      kind: 'factory_not_found',
    });
    expect(await heldSessions()).toBe(0);
  });

  it('refuses a factory with no orchestrator, recording nothing', async () => {
    const bare = await createDrizzleStores(db).factories.create('sprocket', {
      name: 'Bare',
      teamId: factory.teamId,
      personId: 'person-dana',
    });
    if (typeof bare === 'string') throw new Error(bare);
    expect(await startWebSession(ports(), fay(), bare.id, TEXT)).toEqual({
      kind: 'no_orchestrator',
    });
    expect(await heldSessions()).toBe(0);
  });

  it("refuses when an agent's server does not resolve, with the first problem", async () => {
    serverProblems.set('orchestrator', [
      { server: 'linear', code: 'not_connected', message: 'Linear is not connected.' },
    ]);
    expect(await startWebSession(ports(), fay(), factory.id, TEXT)).toEqual({
      kind: 'connections_unresolved',
      message: 'Linear is not connected.',
    });
    expect(await heldSessions()).toBe(0);
  });

  it('refuses with no runner, or one that does not list the repository or run the harness', async () => {
    expect(
      await startWebSession(ports(REFUSED_BY.runners_offline), fay(), factory.id, TEXT),
    ).toEqual({ kind: 'no_runner' });
    expect(
      await startWebSession(ports(REFUSED_BY.repository_not_covered), fay(), factory.id, TEXT),
    ).toEqual({ kind: 'repository_not_offered' });
    expect(
      await startWebSession(ports(REFUSED_BY.harness_not_run), fay(), factory.id, TEXT),
    ).toEqual({ kind: 'harness_not_offered' });
    expect(queued).toEqual([]);
    expect(await createDrizzleStores(db).cloudSessions.find('session-1')).toBeNull();
  });

  it('ends the session failed when its runner cannot be told, and still answers it', async () => {
    unreachable = true;
    const answer = await startWebSession(ports(), fay(), factory.id, TEXT);
    if (answer.kind !== 'ok') throw new Error(answer.kind);
    expect(answer.session).toMatchObject({ status: 'failed', errorCode: 'runner_unreachable' });
    const run = await createDrizzleStores(db).runs.get('sprocket', 'session-1', 'person-fay');
    expect(run?.run.status).toBe('failed');
  });
});

/** A run token's shape, as the app makes one: 64 base64url letters; `n` is its agent's place. */
const runToken = (n = 1) => `Sprocket${String(n)}${'t'.repeat(55)}`;
const tracker = (over: Partial<ResolvedServer> = {}): ResolvedServer => ({
  name: 'tracker',
  connectionId: 'connection-tracker',
  tools: ['list_issues'],
  bare: false,
  ...over,
});

type Mint = NonNullable<WebSessionPorts['relay']>['mint'];

/** A relay that makes each agent's token (`runToken`), and what it was asked to make them for. */
function relayMinting(mint?: Mint) {
  const minted: Array<Parameters<Mint>[0]> = [];
  relay = {
    url: 'https://relay.sprocket.dev',
    mint: async (run) => {
      minted.push(run);
      if (mint !== undefined) return mint(run);
      return run.agents.map(({ agent }, index) => ({ agent, token: runToken(index + 1) }));
    },
  };
  return minted;
}

describe("a session started from the web reaches its factory's servers through the relay", () => {
  it("hands the runner the relay, and each agent's own token and servers", async () => {
    serversResolved.set('orchestrator', [tracker({ bare: true })]);
    serversResolved.set('review', [
      tracker({ tools: ['list_issues', 'save_comment'] }),
      tracker({ name: 'docs', connectionId: 'connection-docs', tools: ['search'] }),
    ]);
    const minted = relayMinting();
    const answer = await startWebSession(ports(), fay(), factory.id, TEXT);
    expect(answer).toMatchObject({ kind: 'ok', session: { status: 'starting', error: null } });
    expect(minted).toEqual([
      {
        workspaceId: 'sprocket',
        sessionId: 'session-1',
        factoryId: factory.id,
        // Each agent's own servers: the bare name and the listed tools stay apart.
        agents: [
          { agent: 'orchestrator', servers: [tracker({ bare: true })] },
          {
            agent: 'review',
            servers: [
              tracker({ tools: ['list_issues', 'save_comment'] }),
              tracker({ name: 'docs', connectionId: 'connection-docs', tools: ['search'] }),
            ],
          },
        ],
      },
    ]);
    expect(queued[0]?.agentRun?.relay).toEqual({
      url: 'https://relay.sprocket.dev',
      agents: [
        { agent: 'orchestrator', token: runToken(1), servers: ['tracker'] },
        { agent: 'review', token: runToken(2), servers: ['tracker', 'docs'] },
      ],
    });
    // The tokens are in the start alone: no row, run or log line holds one.
    const stores = createDrizzleStores(db);
    const held = [
      answer,
      await stores.cloudSessions.find('session-1'),
      await stores.runs.get('sprocket', 'session-1', 'person-fay'),
      lines.text(),
    ];
    expect(JSON.stringify(held)).not.toContain('Sprocket');
  });

  it('makes the token only once the session it belongs to is held, and before the runner hears of it', async () => {
    serversResolved.set('review', [tracker()]);
    const order: string[] = [];
    const stores = createDrizzleStores(db);
    relayMinting(async () => {
      order.push(`mint: ${(await stores.cloudSessions.find('session-1'))?.status}`);
      expect(queued).toEqual([]);
      return [{ agent: 'review', token: runToken() }];
    });
    await startWebSession(ports(), fay(), factory.id, TEXT);
    expect(order).toEqual(['mint: starting']);
    expect(queued).toHaveLength(1);
  });

  it('makes no token for a factory whose agents name no server, relay or not', async () => {
    const minted = relayMinting();
    await startWebSession(ports(), fay(), factory.id, TEXT);
    expect(minted).toEqual([]);
    expect(queued).toHaveLength(1);
    expect(queued[0]?.agentRun).not.toHaveProperty('relay');
  });

  it('refuses in words, recording and sending nothing, when no relay is set up', async () => {
    serversResolved.set('review', [tracker()]);
    expect(await startWebSession(ports(), fay(), factory.id, TEXT)).toEqual({
      kind: 'connections_unresolved',
      message: RUN_SERVERS_WORDS.noRelay,
    });
    expect(await heldSessions()).toBe(0);
    expect(await createDrizzleStores(db).runs.get('sprocket', 'session-1', null)).toBeNull();
    expect(queued).toEqual([]);
    expect(lines.messages()).toEqual([
      `Did not start the session of person person-fay with factory ${factory.id}: connections.`,
    ]);
  });

  it("refuses a server with the name of one of Consola's own, recording and sending nothing", async () => {
    serversResolved.set('review', [tracker({ name: 'consola-docs' })]);
    const minted = relayMinting();
    expect(await startWebSession(ports(), fay(), factory.id, TEXT)).toEqual({
      kind: 'connections_unresolved',
      message: RUN_SERVERS_WORDS.ownName('consola-docs'),
    });
    expect(minted).toEqual([]);
    expect(await heldSessions()).toBe(0);
    expect(queued).toEqual([]);
  });

  it('ends the session failed, in words, and sends nothing, when its token cannot be made', async () => {
    serversResolved.set('review', [tracker()]);
    relayMinting(async () => {
      throw new Error(`duplicate key: ${runToken()}`);
    });
    const answer = await startWebSession(ports(), fay(), factory.id, TEXT);
    expect(answer).toMatchObject({
      kind: 'ok',
      session: {
        status: 'failed',
        errorCode: 'connections_unresolved',
        error: RUN_SERVERS_WORDS.notMade,
      },
    });
    expect(queued).toEqual([]);
    const run = await createDrizzleStores(db).runs.get('sprocket', 'session-1', 'person-fay');
    expect(run?.run).toMatchObject({ status: 'failed', error: RUN_SERVERS_WORDS.notMade });
    expect(lines.messages().join('\n')).not.toContain(runToken());
    expect(lines.messages()).toContain(
      `Started the session of person person-fay with factory ${factory.id} as run session-1, which ended at once: connections_unresolved.`,
    );
  });

  it('stays private to its person, servers or not', async () => {
    serversResolved.set('review', [tracker()]);
    relayMinting();
    await startWebSession(ports(), fay(), factory.id, TEXT);
    const stores = createDrizzleStores(db);
    expect(await stores.cloudSessions.findSeen('sprocket', 'person-dana', 'session-1')).toBeNull();
    expect(await stores.runs.get('sprocket', 'session-1', 'person-dana')).toBeNull();
  });
});

describe('a session started from the web carries its skills and its way to its servers', () => {
  const kit = (): InstalledForRun => {
    const { plugin, read } = pluginHeld('review-kit', {
      'skills/checklist/SKILL.md': '---\ndescription: Checks a pull request.\n---\nCheck.\n',
    });
    return { ...plugin, read: async () => read };
  };

  it('both, in one start', async () => {
    installedPlugins = new Map([['sprocket', [kit()]]]);
    serversResolved.set('orchestrator', [tracker()]);
    relayMinting();
    expect((await startWebSession(ports(), fay(), factory.id, TEXT)).kind).toBe('ok');
    const agentRun = queued[0]?.agentRun;
    expect(agentRun?.files.map((file) => file.path)).toContain(
      'plugins/review-kit/skills/checklist/SKILL.md',
    );
    expect(agentRun?.relay?.agents).toEqual([
      { agent: 'orchestrator', token: runToken(1), servers: ['tracker'] },
    ]);
  });

  it('but nothing of a plugin whose files are not the ones approved', async () => {
    installedPlugins = new Map([['sprocket', [{ ...kit(), forRunDigest: '0'.repeat(64) }]]]);
    serversResolved.set('orchestrator', [tracker()]);
    relayMinting();
    expect((await startWebSession(ports(), fay(), factory.id, TEXT)).kind).toBe('ok');
    const agentRun = queued[0]?.agentRun;
    expect(agentRun?.files.some((file) => file.path.startsWith('plugins/'))).toBe(false);
    expect(agentRun?.relay?.agents).toHaveLength(1);
    expect(lines.messages().join('\n')).toContain('its files are not the ones approved');
  });

  it('or neither: plugins that cannot be read make no token and send nothing', async () => {
    installedPlugins = new Error('the database went away');
    serversResolved.set('orchestrator', [tracker()]);
    const minted = relayMinting();
    expect(await startWebSession(ports(), fay(), factory.id, TEXT)).toEqual({
      kind: 'plugins_unread',
    });
    expect(minted).toEqual([]);
    expect(queued).toEqual([]);
    expect(await heldSessions()).toBe(0);
  });

  it('or neither: servers it cannot reach send no skills', async () => {
    installedPlugins = new Map([['sprocket', [kit()]]]);
    serversResolved.set('orchestrator', [tracker()]);
    expect(await startWebSession(ports(), fay(), factory.id, TEXT)).toMatchObject({
      kind: 'connections_unresolved',
    });
    expect(queued).toEqual([]);
    expect(await heldSessions()).toBe(0);
  });
});

describe('a session and its run are saved together, or nothing starts', () => {
  /** Nothing was handed to the runner, no row of the start is held, and no log says what it said. */
  async function nothingStarted() {
    const stores = createDrizzleStores(db);
    expect(queued).toEqual([]);
    expect(await stores.cloudSessions.find('session-1')).toBeNull();
    expect(await stores.runs.get('sprocket', 'session-1', null)).toBeNull();
    expect(await heldSessions()).toBe(0);
    expect(lines.text()).toContain('session-1');
    expect(lines.text()).not.toContain('checkout');
  }

  it('hands the start to the runner only once both are held', async () => {
    const stores = createDrizzleStores(db);
    const held: unknown[] = [];
    const built = ports();
    const pool = {
      ...built.pool,
      queue: async (session: CloudSession, agentRun: AgentRun | null) => {
        held.push((await stores.cloudSessions.find(session.id))?.status);
        held.push((await stores.runs.get('sprocket', session.id, null))?.run.status);
        await built.pool.queue(session, agentRun);
      },
    };
    const answer = await startWebSession({ ...built, pool }, fay(), factory.id, TEXT);
    expect(answer.kind).toBe('ok');
    expect(held).toEqual(['starting', 'queued']);
    expect(queued).toHaveLength(1);
  });

  it.each(['run', 'cloud_session'])(
    'starts nothing when the %s row cannot be written',
    async (table) => {
      const refuse = sql.identifier(table);
      await db.execute(sql`alter table ${refuse} add constraint refused check (false) not valid`);
      expect(await startWebSession(ports(), fay(), factory.id, TEXT)).toEqual({
        kind: 'not_saved',
      });
      await nothingStarted();
      // Sent again once the database takes it, the same message starts.
      await db.execute(sql`alter table ${refuse} drop constraint refused`);
      expect((await startWebSession(ports(), fay(), factory.id, TEXT)).kind).toBe('ok');
      expect(queued).toHaveLength(1);
    },
  );

  it('starts nothing when the run is refused', async () => {
    const built = ports();
    const sessions = { ...built.sessions, insertWithRun: async () => 'factory-not-found' as const };
    expect(await startWebSession({ ...built, sessions }, fay(), factory.id, TEXT)).toEqual({
      kind: 'not_saved',
    });
    await nothingStarted();
    expect(lines.text()).toContain('factory-not-found');
  });

  it('starts nothing, and never throws, while the database does not answer', async () => {
    const built = ports();
    const down = async () => {
      // As Drizzle words a failed query: its parameters, the message among them, in its own text.
      throw new Error(`Failed query: insert into "run"\nparams: ${TEXT}`, {
        cause: new Error('Connection terminated'),
      });
    };
    const sessions = { ...built.sessions, insertWithRun: down, update: down };
    expect(await startWebSession({ ...built, sessions }, fay(), factory.id, TEXT)).toEqual({
      kind: 'not_saved',
    });
    await nothingStarted();
    // The cause is logged whole, but for the query's parameters, which hold the person's text.
    expect(lines.text()).toContain('Connection terminated');
    expect(lines.text()).toContain('Failed query: insert into');
    expect(lines.text()).not.toContain('checkout');
  });

  it('ends what the database kept when only its answer was lost', async () => {
    const built = ports();
    const sessions = {
      ...built.sessions,
      insertWithRun: async (...saved: Parameters<typeof built.sessions.insertWithRun>) => {
        await built.sessions.insertWithRun(...saved);
        throw new Error('Connection terminated');
      },
    };
    expect(await startWebSession({ ...built, sessions }, fay(), factory.id, TEXT)).toEqual({
      kind: 'not_saved',
    });
    expect(queued).toEqual([]);
    const stores = createDrizzleStores(db);
    expect(await stores.cloudSessions.find('session-1')).toMatchObject({
      status: 'failed',
      errorCode: 'runner_unreachable',
      endedAt: NOW,
    });
    expect((await stores.runs.get('sprocket', 'session-1', 'person-fay'))?.run.status).toBe(
      'failed',
    );
    expect(await heldSessions()).toBe(0);
  });
});

describe('a session with a factory is its person’s alone', () => {
  it('is neither listed, counted nor read in Runs by anyone else, an owner included', async () => {
    const answer = await startWebSession(ports(), fay(), factory.id, TEXT);
    if (answer.kind !== 'ok') throw new Error(answer.kind);
    const stores = createDrizzleStores(db);
    const query = {
      phases: [],
      factoryId: null,
      teamId: null,
      mine: false,
      q: null,
      cursor: null,
      limit: 50,
    };
    const listed = async (caller: ReturnType<typeof dana>, factoryId: string | null = null) => {
      const listing = await listRuns(stores.teams, stores.factories, stores.runs, caller, {
        ...query,
        factoryId,
      });
      if (listing.kind !== 'listed') throw new Error(listing.kind);
      return listing;
    };
    const mine = await listed(fay());
    expect(mine.runs.map((run) => run.id)).toEqual(['session-1']);
    expect(mine.counts.active).toBe(1);
    const theirs = await listed(dana());
    expect(theirs.runs).toEqual([]);
    expect(Object.values(theirs.counts).every((count) => count === 0)).toBe(true);
    expect((await listed(dana(), factory.id)).runs).toEqual([]);
    expect(await readRun(stores.teams, stores.factories, stores.runs, dana(), 'session-1')).toEqual(
      { kind: 'not-found' },
    );
    expect(
      (await readRun(stores.teams, stores.factories, stores.runs, fay(), 'session-1')).kind,
    ).toBe('found');
    // Nor found as a session by anyone else.
    expect(await stores.cloudSessions.findSeen('sprocket', 'person-dana', 'session-1')).toBeNull();
  });

  it('is a run the person started by hand, which My runs holds', async () => {
    await startWebSession(ports(), fay(), factory.id, TEXT);
    const stores = createDrizzleStores(db);
    const listing = await listRuns(stores.teams, stores.factories, stores.runs, fay(), {
      phases: [],
      factoryId: null,
      teamId: null,
      mine: true,
      q: null,
      cursor: null,
      limit: 50,
    });
    if (listing.kind !== 'listed') throw new Error(listing.kind);
    expect(listing.runs.map((run) => [run.id, run.trigger])).toEqual([['session-1', 'manual']]);
  });

  it('ends when its person leaves the workspace, and no one else’s does', async () => {
    await startWebSession(ports(), fay(), factory.id, TEXT);
    await startWebSession(ports(), dana(), factory.id, 'Ship the prices.');
    // Neither is one of its person's sessions on a repository.
    const stores = createDrizzleStores(db);
    expect(await stores.cloudSessions.listOwn('sprocket', 'person-fay')).toEqual([]);

    await endSessionsOfFormerMember(ports(), { workspaceId: 'sprocket', personId: 'person-fay' });
    expect((await stores.cloudSessions.find('session-1'))?.status).toBe('stopped');
    expect((await stores.cloudSessions.find('session-2'))?.status).toBe('starting');
  });
});

describe('a session with a factory, through the session pool', () => {
  /** The ports over a fake pool that answers `facts`, and says `waiting` of its ids. */
  function onPool(facts: Partial<FakeFacts> = {}, waiting = new Map<string, Waiting>()) {
    const held = fakePool(facts, waiting);
    return { ...held, ports: { ...ports(), pool: held.pool } };
  }

  const refused: Array<[StartRefusal, unknown]> = [
    ['runners_offline', { kind: 'no_runner' }],
    ['github_unavailable', { kind: 'github_unavailable' }],
    ['repository_not_covered', { kind: 'repository_not_offered' }],
    ['no_model_key', { kind: 'no_model_key', harness: 'claude' }],
    ['harness_not_run', { kind: 'harness_not_offered' }],
  ];
  it.each(refused)('answers %s as %o, recording and queueing nothing', async (refusal, answer) => {
    const { ports: onIt, queued, pool } = onPool(REFUSED_BY[refusal]);
    expect(await startWebSession(onIt, fay(), factory.id, TEXT)).toEqual(answer);
    expect(pool.startFacts).toHaveBeenCalledWith('sprocket');
    expect(queued).toEqual([]);
    expect(await createDrizzleStores(db).cloudSessions.find('session-1')).toBeNull();
    expect(await heldSessions()).toBe(0);
  });

  it('queues the orchestrator’s start on no runner, and answers why it waits', async () => {
    const { ports: onIt, queued } = onPool({}, new Map([['session-1', 'workspace_cap']]));
    const answer = await startWebSession(onIt, fay(), factory.id, TEXT);
    expect(answer).toMatchObject({
      kind: 'ok',
      session: {
        id: 'session-1',
        status: 'starting',
        runnerId: null,
        repository: 'sprocket/catalog-portal',
        waiting: 'workspace_cap',
      },
    });
    expect(queued).toHaveLength(1);
    expect(queued[0]?.agentRun).toMatchObject({ agent: 'orchestrator' });
  });

  it('starts a factory that lists no repository while GitHub does not answer', async () => {
    const stores = createDrizzleStores(db);
    const saved = await stores.factories.save('sprocket', factory.id, {
      baseVersion: factory.latestVersion,
      files: CODE_REVIEW_TEAM_FILES,
      personId: 'person-dana',
    });
    if (saved.kind !== 'saved') throw new Error(saved.kind);
    const plain = { ...factory, latestVersion: saved.version.version };
    const { ports: onIt, queued } = onPool(REFUSED_BY.github_unavailable);
    expect(await startWebSession(onIt, fay(), plain.id, TEXT)).toMatchObject({
      kind: 'ok',
      session: { status: 'starting', repository: null, waiting: null },
    });
    expect(queued).toHaveLength(1);
  });

  it('ends a start the pool cannot take failed, runner_unreachable, and still answers it', async () => {
    const { ports: onIt, state } = onPool();
    state.unreachable = true;
    expect(await startWebSession(onIt, fay(), factory.id, TEXT)).toMatchObject({
      kind: 'ok',
      session: { status: 'failed', errorCode: 'runner_unreachable', waiting: null },
    });
  });
});
