import {
  CODE_REVIEW_TEAM_FILES,
  matchPullRequestAutomations,
  parseAgentTeam,
  planAgentRun,
  pullRequestEventOf,
} from '@consola/factory-spec';

import {
  AGENT_RUN_FACTORY_DIR,
  AGENT_RUN_FILES_MAX_BYTES,
  SESSION_REPOSITORY_DIR,
} from '@consola/runner-protocol';
import type { AgentRun } from '@consola/runner-protocol';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../adapters/persistence/database.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import { socketPool } from '../adapters/runner/socketPool.js';
import {
  makeTestWorkspace,
  openTestDatabase,
} from '../adapters/persistence/database.test-helpers.js';
import { FAILURE_WORDS, PLUGINS_UNREAD_WORDS } from '../domain/agentRun.js';
import { belongsToRunner } from '../domain/cloudSession.js';
import type { Caller } from '../domain/caller.js';
import type { FactoryFile } from '../domain/factory.js';
import type { ResolvedServer, ServerProblem } from '../domain/mcpConnections.js';
import type { StartRefusal } from '../domain/runnerLease.js';
import { RUN_SERVERS_WORDS } from '../domain/runServers.js';
import { keepingRunsInStep, startAgentRunsFor } from './agentRuns.js';
import type { GitHubEvent } from './agentRuns.js';
import { applyRunnerUpdate, getSession, listSessions, stopSession } from './cloudSessions.js';
import type {
  AgentRunPorts,
  CloudSessionPorts,
  FactoryStore,
  Offer,
  RunnerChannel,
  SessionStartRequest,
  TeamStore,
} from './ports.js';
import { pluginHeld } from '../domain/agentRun.test-helpers.js';
import type { InstalledForRun } from './pluginPorts.js';
import { readRun } from './runs.js';
import { fakePool, REFUSED_BY } from './sessionPool.test-helpers.js';
import type { FakeFacts } from './sessionPool.test-helpers.js';
import { callerAs, fakeMembership } from './membership.test-helpers.js';
import type { FakeMembership } from './membership.test-helpers.js';

let db: Database;
let close: () => Promise<void>;
let teams: TeamStore;
let factories: FactoryStore;
let stores: ReturnType<typeof createDrizzleStores>;
let membership: FakeMembership;
/** What `serversForRun` finds wrong, by agent name: nothing, unless a test says so. */
let serverProblems: Map<string, ServerProblem[]>;
/** What `serversForRun` resolved, by agent name: nothing, unless a test says so. */
let serversResolved: Map<string, ResolvedServer[]>;
/** The relay the runs reach their servers through: none, unless a test sets one up. */
let relay: AgentRunPorts['relay'];
/** The plugins installed for the workspace: none, unless a test installs some. */
let installedPlugins: InstalledForRun[];
/** How many times the plugins were read. */
let pluginReads: number;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  stores = createDrizzleStores(db);
  ({ teams, factories } = stores);
  membership = fakeMembership();
  serverProblems = new Map();
  serversResolved = new Map();
  relay = null;
  installedPlugins = [];
  pluginReads = 0;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await close();
});

const HEAD = 'a'.repeat(40);

/** The body GitHub POSTs for a pull request, as `pullRequestEventOf` reads it. */
const pullRequestPayload = (over: { action?: string; draft?: boolean; login?: string } = {}) => ({
  action: over.action ?? 'opened',
  number: 7,
  pull_request: {
    number: 7,
    html_url: 'https://github.com/sprocket/catalog-portal/pull/7',
    title: 'Price the catalog in euros',
    body: 'Customers in Lyon asked.',
    draft: over.draft ?? false,
    user: { login: over.login ?? 'octocat', type: 'User' },
    head: { sha: HEAD, ref: 'euros' },
    base: { ref: 'main' },
    labels: [],
  },
  repository: { full_name: 'sprocket/catalog-portal' },
  installation: { id: 41 },
});

let deliveries = 0;
/** A pull request's event, as the webhook hands on one it recorded for the first time. */
const eventOf = (
  payload: Record<string, unknown> = pullRequestPayload(),
  over: Partial<GitHubEvent> = {},
): GitHubEvent => ({
  workspaceId: 'acme',
  deliveryId: `delivery-${++deliveries}`,
  event: 'pull_request',
  installationId: 41,
  payload,
  ...over,
});

const offer: Offer = {
  runnerId: 'runner-1',
  repositories: ['sprocket/catalog-portal'],
  harnesses: ['claude'],
};

/** A runner channel that records what it was handed. */
function channelFor(connected: Offer | null) {
  const starts: Array<[string, SessionStartRequest]> = [];
  const channel: RunnerChannel = {
    connected: vi.fn(() => connected),
    startSession: vi.fn(async (runnerId: string, request: SessionStartRequest) => {
      starts.push([runnerId, request]);
    }),
    stopSession: vi.fn(async () => {}),
  };
  return { channel, starts };
}

function portsFor(connected: Offer | null = offer) {
  const { channel, starts } = channelFor(connected);
  const lines: string[] = [];
  let next = 0;
  const clock = { nowSeconds: () => 1000 };
  const report = (line: string) => {
    lines.push(line);
  };
  const ports: AgentRunPorts & CloudSessionPorts = {
    // As `compose.ts` wires it: every change to a session moves its run.
    sessions: keepingRunsInStep(stores.cloudSessions, { runs: stores.runs, clock, report }),
    pool: socketPool(channel),
    ids: { newId: () => `run-${++next}` },
    clock,
    passes: null,
    hosts: { sendFollowUp: async () => 'failed' },
    sessionSecrets: null,
    gateway: null,
    factories,
    runs: stores.runs,
    serversForRun: async () => ({ resolved: serversResolved, problems: serverProblems }),
    relay,
    installedPlugins: async () => {
      pluginReads += 1;
      return installedPlugins;
    },
    report,
  };
  return { ports, channel, starts, lines };
}

/** Acme, made whole, with Dana (owner) and Fay (member) in its first team. */
async function holdAcme() {
  await makeTestWorkspace(db, membership, 'acme', [
    ['person-dana', 'owner'],
    ['person-fay', 'member'],
  ]);
}

/** A factory of Acme's first team holding `files` as its latest version. */
async function factoryWith(files: readonly FactoryFile[], name = 'Reviews') {
  const [first] = await teams.list('acme');
  if (!first) throw new Error('Acme has no first team');
  const made = await factories.create('acme', { name, teamId: first.id, personId: 'person-dana' });
  if (typeof made === 'string') throw new Error(made);
  const saved = await factories.save('acme', made.id, {
    baseVersion: 1,
    files,
    personId: 'person-dana',
  });
  if (saved.kind !== 'saved') throw new Error(saved.kind);
  return made;
}

const caller = (personId: string): Caller => callerAs(personId, 'member');

/** The agent runs the tests' ids name, as the app holds them. */
async function agentRunSessions() {
  const found = await Promise.all(
    ['run-1', 'run-2', 'run-3'].map((id) => stores.cloudSessions.find(id)),
  );
  return found.filter((session) => session !== null);
}

/** An agent run's run, as the Runs pages read it for Fay, a member of the factory's team. */
async function runOf(id: string) {
  const read = await readRun(teams, factories, stores.runs, caller('person-fay'), id);
  if (read.kind !== 'found') throw new Error(`no run ${id}: ${read.kind}`);
  return read;
}

describe('an agent run waits for its servers', () => {
  const unresolved = (server: string, message: string): ServerProblem => ({
    server,
    code: 'not_connected',
    message,
  });

  it("a pull request's run whose agent names a server is recorded failed with connections_unresolved and the problem", async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    serverProblems.set('review', [unresolved('linear', '`linear` is not connected.')]);
    const { ports, starts, channel } = portsFor();

    expect(await startAgentRunsFor(ports, eventOf())).toHaveLength(1);

    const [run] = await agentRunSessions();
    expect(run).toMatchObject({
      status: 'failed',
      errorCode: 'connections_unresolved',
      error: '`linear` is not connected.',
      runnerId: null,
      endedAt: 1000,
    });
    expect(starts).toEqual([]);
    expect(channel.startSession).not.toHaveBeenCalled();
    expect((await runOf('run-1')).run).toMatchObject({ phase: 'failed' });
  });

  it("says every agent's problems, in agent order", async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { team } = parseAgentTeam(CODE_REVIEW_TEAM_FILES);
    const names = team.agents.map((agent) => agent.name);
    expect(names.length).toBeGreaterThan(1);
    // Set in reverse: the sentences still follow the team's order.
    for (const name of [...names].reverse()) {
      serverProblems.set(name, [unresolved('linear', `${name} cannot reach it.`)]);
    }
    const { ports } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    const [run] = await agentRunSessions();
    expect(run?.error).toBe(names.map((name) => `${name} cannot reach it.`).join(' '));
  });

  it('says a sentence several agents share once, in first-seen order', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { team } = parseAgentTeam(CODE_REVIEW_TEAM_FILES);
    const names = team.agents.map((agent) => agent.name);
    for (const name of names) {
      serverProblems.set(name, [
        unresolved('linear', 'Not yet.'),
        unresolved('linear', `${name} is missing.`),
      ]);
    }
    const { ports } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    const [run] = await agentRunSessions();
    expect(run?.error).toBe(`Not yet. ${names.map((name) => `${name} is missing.`).join(' ')}`);
  });

  it("falls back to the failure's words when the problems name no agent of the team", async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    serverProblems.set('stranger', [unresolved('linear', 'Not yet.')]);
    const { ports } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    const [run] = await agentRunSessions();
    expect(run).toMatchObject({
      errorCode: 'connections_unresolved',
      error: FAILURE_WORDS.connections_unresolved,
    });
  });

  it('a team that names no server starts as before', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, starts } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    const [run] = await agentRunSessions();
    expect(run).toMatchObject({ status: 'starting', errorCode: null, error: null });
    expect(starts).toHaveLength(1);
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
type Mint = NonNullable<AgentRunPorts['relay']>['mint'];

describe('an agent run reaches its servers through the relay', () => {
  it("hands the runner the relay, and each agent's own token and servers", async () => {
    await holdAcme();
    const factory = await factoryWith(CODE_REVIEW_TEAM_FILES);
    serversResolved.set('orchestrator', [tracker({ bare: true, tools: ['list_issues'] })]);
    serversResolved.set('review', [
      tracker({ tools: ['list_issues', 'save_comment'] }),
      tracker({ name: 'docs', connectionId: 'connection-docs', tools: ['search'] }),
    ]);
    const minted = relayMinting();
    const { ports, starts, lines } = portsFor();

    await startAgentRunsFor(ports, eventOf());

    const [run] = await agentRunSessions();
    expect(run).toMatchObject({ status: 'starting', errorCode: null, error: null });
    expect(minted).toEqual([
      {
        workspaceId: 'acme',
        sessionId: 'run-1',
        factoryId: factory.id,
        // Each agent's own servers: the bare name and the listed tools stay apart.
        agents: [
          {
            agent: 'orchestrator',
            servers: [tracker({ bare: true, tools: ['list_issues'] })],
          },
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
    const [[, request] = []] = starts;
    expect(request?.agentRun?.relay).toEqual({
      url: 'https://relay.sprocket.dev',
      agents: [
        { agent: 'orchestrator', token: runToken(1), servers: ['tracker'] },
        { agent: 'review', token: runToken(2), servers: ['tracker', 'docs'] },
      ],
    });
    expect(lines.join('\n')).not.toContain('Sprocket');
  });

  it('makes a token only for agents in the run that name a server', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    serversResolved.set('review', [tracker()]);
    serversResolved.set('stranger', [tracker({ name: 'docs', connectionId: 'connection-docs' })]);
    const minted = relayMinting();
    const { ports, starts } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    expect(minted.map((run) => run.agents)).toEqual([[{ agent: 'review', servers: [tracker()] }]]);
    expect(starts[0]?.[1].agentRun?.relay?.agents).toEqual([
      { agent: 'review', token: runToken(1), servers: ['tracker'] },
    ]);
  });

  it('makes no token for a run whose agents name no server, relay or not', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const minted = relayMinting();
    const { ports, starts } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    expect(minted).toEqual([]);
    expect(starts).toHaveLength(1);
    expect(starts[0]?.[1].agentRun).not.toHaveProperty('relay');
  });

  it('records a run whose agents name a server failed, in words, when no relay is set up, and sends nothing', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    serversResolved.set('review', [tracker()]);
    const { ports, starts } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    const [run] = await agentRunSessions();
    expect(run).toMatchObject({
      status: 'failed',
      errorCode: 'connections_unresolved',
      error: RUN_SERVERS_WORDS.noRelay,
      runnerId: null,
    });
    expect(starts).toEqual([]);
  });

  it('records the run failed, and sends nothing, when its token cannot be made', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    serversResolved.set('review', [tracker()]);
    relayMinting(async () => {
      throw new Error(`duplicate key: ${runToken()}`);
    });
    const { ports, starts, lines } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    const [run] = await agentRunSessions();
    expect(run).toMatchObject({
      status: 'failed',
      errorCode: 'connections_unresolved',
      error: RUN_SERVERS_WORDS.notMade,
    });
    expect(starts).toEqual([]);
    expect(lines.join('\n')).not.toContain('Sprocket');
    expect(lines).toContain(
      'The agent run run-1 did not start: its relay tokens were not made: Error',
    );
  });

  it('records the run failed when the protocol would refuse its relay, and sends nothing', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    serversResolved.set('review', [tracker()]);
    relayMinting(async () => [{ agent: 'review', token: 'short' }]);
    const { ports, starts, lines } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    const [run] = await agentRunSessions();
    expect(run).toMatchObject({ status: 'failed', errorCode: 'agent_run_invalid' });
    expect(starts).toEqual([]);
    expect(lines).toContain('The agent run run-1 did not start: the protocol refuses its relay.');
  });

  it.each([
    ['an agent was left without a token', [{ agent: 'review', token: runToken() }]],
    [
      'two agents were given one token',
      [
        { agent: 'orchestrator', token: runToken() },
        { agent: 'review', token: runToken() },
      ],
    ],
  ])('records the run failed, and sends nothing, when %s', async (_what, minted) => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    serversResolved.set('orchestrator', [tracker()]);
    serversResolved.set('review', [tracker()]);
    relayMinting(async () => minted);
    const { ports, starts } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    const [run] = await agentRunSessions();
    expect(run).toMatchObject({ status: 'failed', errorCode: 'agent_run_invalid' });
    expect(starts).toEqual([]);
  });
});

describe('the agents of an agent run', () => {
  it('are those of the version it executed, whatever the factory holds now', async () => {
    await holdAcme();
    const factory = await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    const saved = await factories.save('acme', factory.id, {
      baseVersion: 2,
      files: [{ path: 'factory.yml', content: 'version: 1\n' }],
      personId: 'person-dana',
    });
    expect(saved.kind).toBe('saved');

    expect((await runOf('run-1')).agents).toEqual([
      { name: 'orchestrator', file: 'agents/orchestrator/agent.md', model: 'claude-sonnet-5-5' },
      { name: 'review', file: 'agents/review/agent.md', model: 'claude-opus-5-5' },
    ]);
  });
});

describe('an event starts agent runs', () => {
  it("starts one orchestrator run for an opened pull request, with the plan's prompt and the head to check out", async () => {
    await holdAcme();
    const factory = await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, starts } = portsFor();

    expect(await startAgentRunsFor(ports, eventOf())).toHaveLength(1);

    const [run, ...others] = await agentRunSessions();
    expect(others).toEqual([]);
    expect(run).toEqual({
      id: 'run-1',
      workspaceId: 'acme',
      personId: null,
      repository: 'sprocket/catalog-portal',
      harness: 'claude',
      status: 'starting',
      title: 'review-pull-requests · sprocket/catalog-portal#7 Price the catalog in euros',
      hostUrl: null,
      error: null,
      errorCode: null,
      runnerId: 'runner-1',
      createdAt: 1000,
      endedAt: null,
      origin: {
        kind: 'automation',
        factoryId: factory.id,
        factoryName: 'Reviews',
        automation: 'review-pull-requests',
        agent: 'orchestrator',
        item: {
          kind: 'pull_request',
          repository: 'sprocket/catalog-portal',
          number: 7,
          url: 'https://github.com/sprocket/catalog-portal/pull/7',
          title: 'Price the catalog in euros',
          headSha: HEAD,
        },
      },
      agentRun: null,
    });

    // What the runner is handed is factory-spec's plan, with the pull request's head.
    const { team } = parseAgentTeam(CODE_REVIEW_TEAM_FILES);
    const event = pullRequestEventOf(pullRequestPayload());
    if (!event) throw new Error('the payload does not read');
    const [automation] = matchPullRequestAutomations(team, event);
    if (!automation) throw new Error('nothing matched');
    const plan = planAgentRun(team, automation, event, {
      factoryDir: AGENT_RUN_FACTORY_DIR,
      repositoryDir: SESSION_REPOSITORY_DIR,
      runId: 'run-1',
    });
    expect(starts).toHaveLength(1);
    const [runnerId, request] = starts[0] ?? [];
    expect(runnerId).toBe('runner-1');
    expect(request).toMatchObject({
      sessionId: 'run-1',
      workspaceId: 'acme',
      repository: 'sprocket/catalog-portal',
      harness: 'claude',
    });
    const agentRun = request?.agentRun as AgentRun;
    expect(agentRun.agent).toBe('orchestrator');
    expect(agentRun.prompt).toBe(plan.prompt);
    expect(agentRun.checkout).toEqual({ ref: 'refs/pull/7/head', sha: HEAD });
    expect(agentRun.agents.map((agent) => agent.name)).toEqual(['review']);
    expect(agentRun.files.map((file) => file.path)).toEqual(plan.files.map((file) => file.path));
  });

  it('still starts on a draft: the prompt handles drafts', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, starts } = portsFor();
    await startAgentRunsFor(ports, eventOf(pullRequestPayload({ draft: true })));
    expect(starts).toHaveLength(1);
    expect(starts[0]?.[1].agentRun?.prompt).toContain('draft: true');
  });

  it.each([
    ['no runner is connected', null, 'runner_unavailable'],
    [
      'the runner does not offer the repository',
      { ...offer, repositories: ['sprocket/billing'] },
      'repository_not_offered',
    ],
    [
      'the runner does not offer the harness',
      { ...offer, harnesses: ['codex'] },
      'harness_not_offered',
    ],
  ] as const)('records a failed run when %s, and sends nothing', async (_why, connected, code) => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, channel } = portsFor(connected as Offer | null);
    expect(await startAgentRunsFor(ports, eventOf())).toHaveLength(1);
    expect(await agentRunSessions()).toMatchObject([
      {
        status: 'failed',
        errorCode: code,
        error: null,
        runnerId: null,
        endedAt: 1000,
        personId: null,
        origin: { automation: 'review-pull-requests' },
      },
    ]);
    expect(channel.startSession).not.toHaveBeenCalled();
  });

  it('starts nothing from a factory whose team has issues, and says so', async () => {
    await holdAcme();
    const broken = [
      ...CODE_REVIEW_TEAM_FILES,
      { path: 'agents/stray/agent.md', content: '---\nagentType: NOBODY\n---\nHello.\n' },
    ];
    // Stored around the check, as a version saved before the rules changed would be.
    await factoryWith(broken);
    const { ports, starts, lines } = portsFor();
    expect(await startAgentRunsFor(ports, eventOf())).toEqual([]);
    expect(starts).toEqual([]);
    expect(await agentRunSessions()).toEqual([]);
    expect(lines.join('\n')).toContain('problem(s) in its files, so it starts nothing');
  });

  it('starts nothing for an action no trigger names, another event, or a bot author', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, starts } = portsFor();
    await startAgentRunsFor(ports, eventOf(pullRequestPayload({ action: 'edited' })));
    await startAgentRunsFor(ports, eventOf(pullRequestPayload(), { event: 'issues' }));
    await startAgentRunsFor(ports, eventOf(pullRequestPayload({ login: 'renovate[bot]' })));
    expect(starts).toEqual([]);
  });

  it('throws only when the factories cannot be read, for the webhook to log, and logs no payload', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, lines } = portsFor();
    vi.spyOn(factories, 'list').mockRejectedValue(new Error('the database went away'));
    await expect(startAgentRunsFor(ports, eventOf())).rejects.toThrow('the database went away');
    expect(lines.join('\n')).not.toContain('Lyon');
  });

  it('answers the runs it started, one per matching automation of each factory', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES, 'Reviews');
    await factoryWith(CODE_REVIEW_TEAM_FILES, 'More reviews');
    const { ports } = portsFor();
    const started = await startAgentRunsFor(ports, eventOf());
    expect(
      started.map((run) => run.origin?.factoryName ?? '').sort((a, b) => a.localeCompare(b)),
    ).toEqual(['More reviews', 'Reviews']);
  });
});

describe('an agent run carries the skills of installed plugins', () => {
  /** A plugin installed from Sprocket's marketplace, as it was approved. */
  const pluginInstalled = (...of: Parameters<typeof pluginHeld>): InstalledForRun => {
    const { plugin, read } = pluginHeld(...of);
    return { ...plugin, read: async () => read };
  };
  const checklist = `---\ndescription: Checks a pull request.\n---\nRead \${CLAUDE_SKILL_DIR}/rules.md.\n`;

  it('hands the runner their files as installed, under the name each is installed under', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES, 'Reviews');
    await factoryWith(CODE_REVIEW_TEAM_FILES, 'More reviews');
    installedPlugins = [
      pluginInstalled(
        'review-kit',
        { 'skills/checklist/SKILL.md': checklist, 'skills/checklist/rules.md': 'Rules.' },
        { manifestName: 'sprocket-review' },
      ),
    ];
    const { ports, starts, lines } = portsFor();

    expect(await startAgentRunsFor(ports, eventOf())).toHaveLength(2);

    expect(pluginReads).toBe(1);
    expect(starts).toHaveLength(2);
    const agentRun = starts[0]?.[1].agentRun as AgentRun;
    const files = new Map(agentRun.files.map((file) => [file.path, file.content]));
    expect(files.get('plugins/review-kit/skills/checklist/SKILL.md')).toBe(
      `---\ndescription: Checks a pull request.\n---\nRead ${AGENT_RUN_FACTORY_DIR}/plugins/review-kit/skills/checklist/rules.md.\n`,
    );
    expect(files.get('plugins/review-kit/skills/checklist/rules.md')).toBe('Rules.');
    expect(files.has('plugins/review-kit/.claude-plugin/plugin.json')).toBe(false);
    expect(agentRun.prompt).toContain(
      `- review-kit:checklist — Checks a pull request. — ${AGENT_RUN_FACTORY_DIR}/plugins/review-kit/skills/checklist/SKILL.md`,
    );
    expect(agentRun.prompt).toContain(
      'Plugin review-kit, listed by sprocket/claude-code-marketplace:',
    );
    expect(agentRun.agents[0]?.instructions).toContain('review-kit:checklist');
    expect(lines.join('\n')).not.toContain('carries no skills');
  });

  it("carries no file of servers that a plugin's approved entry names", async () => {
    const contents = {
      'skills/checklist/SKILL.md': checklist,
      'config/servers.json': '{"tracker":{"url":"https://tracker.sprocket.dev/mcp"}}',
    };
    const fields = { mcpServers: './config/servers.json' };
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    installedPlugins = [pluginInstalled('review-kit', contents, { fields })];
    const { ports, starts } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    const agentRun = starts[0]?.[1].agentRun as AgentRun;
    const paths = agentRun.files.map((file) => file.path);
    expect(paths).toContain('plugins/review-kit/skills/checklist/SKILL.md');
    expect(paths).not.toContain('plugins/review-kit/config/servers.json');
  });

  it('records a failed run, in words, when the plugins cannot be read, and sends nothing', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, channel, lines } = portsFor();
    ports.installedPlugins = async () => {
      throw new Error('the database went away\nwith a second line');
    };

    expect(await startAgentRunsFor(ports, eventOf())).toHaveLength(1);

    expect(await agentRunSessions()).toMatchObject([
      {
        status: 'failed',
        errorCode: 'agent_run_invalid',
        error: PLUGINS_UNREAD_WORDS,
        runnerId: null,
        endedAt: 1000,
      },
    ]);
    expect(channel.startSession).not.toHaveBeenCalled();
    expect((await runOf('run-1')).run).toMatchObject({ phase: 'failed' });
    const log = lines.join('\n');
    expect(log).toContain('the plugins installed for workspace acme could not be read');
    expect(log).toContain('The agent run run-1 of automation review-pull-requests');
    expect(log).not.toContain('second line');
  });

  it('beside the way to its servers, in one start', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    installedPlugins = [pluginInstalled('review-kit', { 'skills/checklist/SKILL.md': checklist })];
    serversResolved.set('review', [tracker()]);
    relayMinting();
    const { ports, starts } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    const agentRun = starts[0]?.[1].agentRun;
    expect(agentRun?.files.map((file) => file.path)).toContain(
      'plugins/review-kit/skills/checklist/SKILL.md',
    );
    expect(agentRun?.relay?.agents).toEqual([
      { agent: 'review', token: runToken(1), servers: ['tracker'] },
    ]);
  });

  it('but nothing of a plugin whose files are not the ones approved', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const kit = pluginInstalled('review-kit', { 'skills/checklist/SKILL.md': checklist });
    installedPlugins = [{ ...kit, forRunDigest: '0'.repeat(64) }];
    serversResolved.set('review', [tracker()]);
    relayMinting();
    const { ports, starts, lines } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    const agentRun = starts[0]?.[1].agentRun;
    expect(agentRun?.files.some((file) => file.path.startsWith('plugins/'))).toBe(false);
    expect(agentRun?.relay?.agents).toHaveLength(1);
    expect(lines.join('\n')).toContain('its files are not the ones approved');
  });

  it('and makes no token when the plugins cannot be read', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    serversResolved.set('review', [tracker()]);
    const minted = relayMinting();
    const { ports, starts } = portsFor();
    ports.installedPlugins = async () => {
      throw new Error('the database went away');
    };
    await startAgentRunsFor(ports, eventOf());
    const [run] = await agentRunSessions();
    expect(run).toMatchObject({
      status: 'failed',
      errorCode: 'agent_run_invalid',
      error: PLUGINS_UNREAD_WORDS,
    });
    expect(minted).toEqual([]);
    expect(starts).toEqual([]);
  });

  it('and sends none of them when the run cannot reach its servers', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    installedPlugins = [pluginInstalled('review-kit', { 'skills/checklist/SKILL.md': checklist })];
    serversResolved.set('review', [tracker()]);
    const { ports, starts } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    const [run] = await agentRunSessions();
    expect(run).toMatchObject({
      status: 'failed',
      errorCode: 'connections_unresolved',
      error: RUN_SERVERS_WORDS.noRelay,
    });
    expect(starts).toEqual([]);
  });

  describe('reads them as a run can take them:', () => {
    /** Installed plugins whose reads are noted, each with a skill of `size` characters. */
    const noted = (sizes: Readonly<Record<string, number>>) => {
      const reads: string[] = [];
      let open = 0;
      let mostOpen = 0;
      const plugins = Object.entries(sizes).map(([name, size]): InstalledForRun => {
        const plugin = pluginInstalled(name, {
          'skills/one/SKILL.md': `---\ndescription: One.\n---\n${'x'.repeat(size)}`,
        });
        return {
          ...plugin,
          async read() {
            reads.push(name);
            open += 1;
            mostOpen = Math.max(mostOpen, open);
            await Promise.resolve();
            open -= 1;
            return plugin.read();
          },
        };
      });
      return { plugins, reads, mostOpen: () => mostOpen };
    };

    it.each([
      ['no runner is connected', null, 'runner_unavailable'],
      [
        'the runner does not offer the repository',
        { ...offer, repositories: ['sprocket/billing'] },
        'repository_not_offered',
      ],
    ])('none when %s', async (_what, connected, errorCode) => {
      await holdAcme();
      await factoryWith(CODE_REVIEW_TEAM_FILES);
      const { plugins, reads } = noted({ 'review-kit': 100 });
      installedPlugins = plugins;
      const { ports } = portsFor(connected);
      await startAgentRunsFor(ports, eventOf());
      expect(await agentRunSessions()).toMatchObject([{ status: 'failed', errorCode }]);
      expect([pluginReads, reads]).toEqual([0, []]);
    });

    it('one at a time, and no more than there is room for', async () => {
      await holdAcme();
      await factoryWith(CODE_REVIEW_TEAM_FILES);
      const half = AGENT_RUN_FILES_MAX_BYTES / 2;
      const { plugins, reads, mostOpen } = noted({
        ...{ 'a-kit': half, 'b-kit': half, 'c-kit': half, 'd-kit': half, 'e-kit': 100 },
      });
      installedPlugins = plugins;
      const { ports, starts } = portsFor();
      await startAgentRunsFor(ports, eventOf());
      // Two runs' worth is kept at most: what is past it is never read, and a smaller one still is.
      expect(reads).toEqual(['a-kit', 'b-kit', 'c-kit', 'e-kit']);
      expect(mostOpen()).toBe(1);
      const agentRun = starts[0]?.[1].agentRun as AgentRun;
      expect(agentRun.prompt).toContain('Plugin d-kit, listed by');
      expect(agentRun.files.map((file) => file.path)).toContain(
        'plugins/e-kit/skills/one/SKILL.md',
      );
    });

    it('not one that gives agents nothing', async () => {
      await holdAcme();
      await factoryWith(CODE_REVIEW_TEAM_FILES);
      const { plugins, reads } = noted({ 'review-kit': 100, 'empty-kit': 100 });
      installedPlugins = plugins.map((each) =>
        each.name === 'empty-kit' ? { ...each, carried: 0 } : each,
      );
      const { ports } = portsFor();
      await startAgentRunsFor(ports, eventOf());
      expect(reads).toEqual(['review-kit']);
    });

    it('and one whose files are missing is refused alone, in the prompt and the log', async () => {
      await holdAcme();
      await factoryWith(CODE_REVIEW_TEAM_FILES);
      const lost = { ...pluginInstalled('lost-kit', { 'skills/one/SKILL.md': checklist }) };
      installedPlugins = [
        { ...lost, read: async () => null },
        pluginInstalled('review-kit', { 'skills/checklist/SKILL.md': checklist }),
      ];
      const { ports, starts, lines } = portsFor();
      await startAgentRunsFor(ports, eventOf());
      const agentRun = starts[0]?.[1].agentRun as AgentRun;
      expect(agentRun.prompt).toContain(
        'Plugin lost-kit, listed by sprocket/claude-code-marketplace: not carried, its files are missing in Consola',
      );
      expect(agentRun.prompt).toContain('- review-kit:checklist');
      expect(lines.join('\n')).toContain('install-lost-kit (lost-kit): its files are not stored');
    });
  });

  it('leaves out whole a plugin too large for the run, and says so in one line of ids and names', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    installedPlugins = [
      pluginInstalled('huge-kit', {
        'skills/huge/SKILL.md': '---\ndescription: SPROCKET-SECRET-NOTE\n---\nBig.\n',
        'skills/huge/data.md': 'x'.repeat(AGENT_RUN_FILES_MAX_BYTES - 1000),
      }),
      pluginInstalled('review-kit', { 'skills/checklist/SKILL.md': checklist }),
    ];
    const { ports, starts, lines } = portsFor();

    await startAgentRunsFor(ports, eventOf());

    const agentRun = starts[0]?.[1].agentRun as AgentRun;
    expect(agentRun.files.some((file) => file.path.startsWith('plugins/huge-kit/'))).toBe(false);
    expect(agentRun.files.some((file) => file.path.startsWith('plugins/review-kit/'))).toBe(true);
    expect(agentRun.prompt).toContain(
      'Plugin huge-kit, listed by sprocket/claude-code-marketplace: not carried, too large for one run.',
    );
    expect(lines.filter((line) => line.includes('carries no skills'))).toEqual([
      'The agent run run-1 carries no skills of 1 installed plugin(s): install-huge-kit (huge-kit): too large for one run.',
    ]);
    expect(lines.join('\n')).not.toContain('SPROCKET-SECRET-NOTE');
  });
});

describe("an agent run's life", () => {
  async function started() {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const fake = portsFor();
    await startAgentRunsFor(fake.ports, eventOf());
    return fake;
  }
  const RUNNER = { workspaceId: 'acme', runnerId: 'runner-1' };

  it("keeps the runner's latest report, and never takes its title", async () => {
    const { ports } = await started();
    const title = 'review-pull-requests · sprocket/catalog-portal#7 Price the catalog in euros';
    await applyRunnerUpdate(ports, (session) => belongsToRunner(session, RUNNER), {
      type: 'session.update',
      sessionId: 'run-1',
      status: 'running',
      title: 'Reviewing',
      agentRun: { state: 'working', agents: [{ id: 'c-1', agent: 'review', status: 'working' }] },
    });
    expect(await ports.sessions.find('run-1')).toMatchObject({
      status: 'running',
      title,
      agentRun: { state: 'working', agents: [{ id: 'c-1', agent: 'review', status: 'working' }] },
    });
    await applyRunnerUpdate(ports, (session) => belongsToRunner(session, RUNNER), {
      type: 'session.update',
      sessionId: 'run-1',
      title: 'Something else',
      agentRun: { state: 'done', summary: 'Posted the review.' },
    });
    expect(await ports.sessions.find('run-1')).toMatchObject({
      title,
      agentRun: { state: 'done', summary: 'Posted the review.' },
    });
  });

  it("keeps no report from a runner that is not the run's", async () => {
    const { ports } = await started();
    await applyRunnerUpdate(
      ports,
      (session) => belongsToRunner(session, { workspaceId: 'acme', runnerId: 'runner-2' }),
      { type: 'session.update', sessionId: 'run-1', agentRun: { state: 'failed' } },
    );
    expect((await ports.sessions.find('run-1'))?.agentRun).toBeNull();
  });

  it("is every member's to open and stop, listed with the runs, while a person's own session stays theirs", async () => {
    const { ports, channel } = await started();
    // Dana's own session, which Fay must not see.
    await ports.sessions.insert({
      id: 'dana-own',
      workspaceId: 'acme',
      personId: 'person-dana',
      repository: 'sprocket/catalog-portal',
      harness: 'claude',
      status: 'running',
      title: null,
      hostUrl: null,
      error: null,
      errorCode: null,
      runnerId: 'runner-1',
      createdAt: 900,
      endedAt: null,
      origin: null,
      agentRun: null,
    });

    // The Sessions list is a person's own: an agent run is a run, listed with the runs.
    expect(await listSessions(ports, caller('person-fay'))).toEqual([]);
    expect((await listSessions(ports, caller('person-dana'))).map((s) => s.id)).toEqual([
      'dana-own',
    ]);
    expect(await getSession(ports, caller('person-fay'), 'dana-own')).toEqual({
      kind: 'not_found',
    });
    expect(await getSession(ports, caller('person-fay'), 'run-1')).toMatchObject({ kind: 'ok' });
    // Another workspace sees neither.
    const inSprocket = callerAs('person-fay', 'member', 'sprocket');
    expect(await getSession(ports, inSprocket, 'run-1')).toEqual({ kind: 'not_found' });

    const stopped = await stopSession(ports, caller('person-fay'), 'run-1');
    expect(stopped).toMatchObject({ kind: 'ok', session: { status: 'stopped' } });
    expect(channel.stopSession).toHaveBeenCalledWith('runner-1', 'run-1');
    expect(await stopSession(ports, caller('person-fay'), 'dana-own')).toEqual({
      kind: 'not_found',
    });
  });
});

describe("an agent run's run", () => {
  const RUNNER = { workspaceId: 'acme', runnerId: 'runner-1' };

  async function started(connected: Offer | null = offer) {
    await holdAcme();
    const factory = await factoryWith(CODE_REVIEW_TEAM_FILES);
    const fake = portsFor(connected);
    await startAgentRunsFor(fake.ports, eventOf());
    return { ...fake, factory };
  }

  it('is a run of the Runs pages: the orchestrator its first agent, the pull request its item, the session its conversation', async () => {
    const { factory, starts } = await started();
    const read = await runOf('run-1');
    expect(read.run).toMatchObject({
      id: 'run-1',
      title: 'Price the catalog in euros',
      status: 'queued',
      phase: 'active',
      factory: { id: factory.id, name: 'Reviews', version: 2 },
      trigger: 'event',
      triggerDetail: 'pull_request',
      startedBy: null,
      item: {
        url: 'https://github.com/sprocket/catalog-portal/pull/7',
        title: 'Price the catalog in euros',
        kind: 'pr',
        repo: 'sprocket/catalog-portal',
        number: 7,
      },
      runner: 'cloud',
      startedAt: null,
      finishedAt: null,
    });
    expect(read.agent).toBe('orchestrator');
    // Its request is what the orchestrator is sent, and its conversation the session it works in.
    expect(read.request.text).toBe(starts[0]?.[1].agentRun?.prompt);
    expect(read.conversation).toBe('run-1');
  });

  it('follows its session: at work, waiting on a question, then done with the orchestrator’s first line', async () => {
    const { ports } = await started();
    const update = (over: Record<string, unknown>) =>
      applyRunnerUpdate(ports, (session) => belongsToRunner(session, RUNNER), {
        type: 'session.update',
        sessionId: 'run-1',
        ...over,
      });

    await update({ status: 'running', agentRun: { state: 'working' } });
    expect((await runOf('run-1')).run).toMatchObject({
      status: 'running',
      phase: 'active',
      startedAt: new Date(1_000_000).toISOString(),
    });

    await update({ agentRun: { state: 'waiting' } });
    expect((await runOf('run-1')).run).toMatchObject({ status: 'waiting', phase: 'needs-you' });

    await update({
      agentRun: { state: 'done', summary: '\nPosted a comment review on #7.\nTwo findings.' },
    });
    const done = await runOf('run-1');
    expect(done.run).toMatchObject({
      status: 'completed',
      phase: 'completed',
      summary: 'Posted a comment review on #7.',
      finishedAt: null,
    });

    // The host stops once nobody is connected: the run stays done, and says when it ended.
    await update({ status: 'stopped' });
    expect((await runOf('run-1')).run).toMatchObject({
      status: 'completed',
      finishedAt: new Date(1_000_000).toISOString(),
    });
  });

  it('is cancelled when a person stops it before it is done', async () => {
    const { ports } = await started();
    await applyRunnerUpdate(ports, (session) => belongsToRunner(session, RUNNER), {
      type: 'session.update',
      sessionId: 'run-1',
      status: 'running',
      agentRun: { state: 'working' },
    });
    await stopSession(ports, caller('person-fay'), 'run-1');
    expect((await runOf('run-1')).run).toMatchObject({ status: 'cancelled', phase: 'stopped' });
  });

  it("fails with the runner's message, or the app's sentence for its own code", async () => {
    const { ports } = await started();
    await applyRunnerUpdate(ports, (session) => belongsToRunner(session, RUNNER), {
      type: 'session.update',
      sessionId: 'run-1',
      status: 'failed',
      error: 'The sandbox was not made within 60 s.',
    });
    expect((await runOf('run-1')).run).toMatchObject({
      status: 'failed',
      error: 'The sandbox was not made within 60 s.',
    });
  });

  it('is recorded failed when nothing ran, saying why', async () => {
    await started(null);
    expect((await runOf('run-1')).run).toMatchObject({
      status: 'failed',
      error: 'No runner was connected for this workspace, so nothing ran.',
    });
  });

  it('leaves a session it holds no run of alone, and says so', async () => {
    const { ports, lines } = await started();
    await db.execute(sql`delete from run where run_id = 'run-1'`);
    await applyRunnerUpdate(ports, (session) => belongsToRunner(session, RUNNER), {
      type: 'session.update',
      sessionId: 'run-1',
      status: 'running',
    });
    expect((await ports.sessions.find('run-1'))?.status).toBe('running');
    expect(lines.join('\n')).toContain('the cell holds no run of it to follow');
  });
});

describe("an agent run's start, through the session pool", () => {
  /** The agent run ports over a fake pool that answers `facts`. */
  function onPool(facts: Partial<FakeFacts> = {}) {
    const fake = portsFor();
    const held = fakePool(facts);
    return { ...fake, ...held, ports: { ...fake.ports, pool: held.pool } };
  }

  const refused: Array<[StartRefusal, string]> = [
    ['runners_offline', 'runner_unavailable'],
    ['github_unavailable', 'github_unavailable'],
    ['repository_not_covered', 'repository_not_offered'],
    ['no_model_key', 'no_model_key'],
    ['harness_not_run', 'harness_not_offered'],
  ];
  it.each(refused)('records %s failed as %s, and queues nothing', async (refusal, code) => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, queued, pool } = onPool(REFUSED_BY[refusal]);
    expect(await startAgentRunsFor(ports, eventOf())).toHaveLength(1);
    expect(await agentRunSessions()).toMatchObject([
      { status: 'failed', errorCode: code, error: null, runnerId: null, endedAt: 1000 },
    ]);
    expect(pool.startFacts).toHaveBeenCalledWith('acme');
    expect(queued).toEqual([]);
    // Its run says why, in the app's words for the code.
    expect((await runOf('run-1')).run).toMatchObject({ status: 'failed' });
  });

  it('queues a start the pool takes with its plan, on no runner, spelled as the pool lists it', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, queued } = onPool({ repositories: ['Sprocket/Catalog-Portal'] });
    await startAgentRunsFor(ports, eventOf());
    expect(await agentRunSessions()).toMatchObject([
      { status: 'starting', runnerId: null, repository: 'Sprocket/Catalog-Portal' },
    ]);
    expect(queued).toHaveLength(1);
    expect(queued[0]?.session).toMatchObject({ id: 'run-1', status: 'starting' });
    expect(queued[0]?.agentRun).toMatchObject({
      agent: 'orchestrator',
      checkout: { ref: 'refs/pull/7/head', sha: HEAD },
    });
  });

  it('ends a start the pool cannot take failed, runner_unreachable, and says so by its id', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, state, lines } = onPool();
    state.unreachable = true;
    await startAgentRunsFor(ports, eventOf());
    expect(await agentRunSessions()).toMatchObject([
      { status: 'failed', errorCode: 'runner_unreachable' },
    ]);
    const said = lines.filter((line) => line.includes('run-1'));
    expect(said).toHaveLength(1);
    // What the pool threw is never said.
    expect(said[0]).not.toContain('nothing took the start');
  });

  it('records a run whose servers do not resolve as such, and never asks the pool', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    serverProblems.set('review', [
      { server: 'linear', code: 'not_connected', message: 'Not connected.' },
    ]);
    const { ports, queued, pool } = onPool(REFUSED_BY.runners_offline);
    await startAgentRunsFor(ports, eventOf());
    expect(await agentRunSessions()).toMatchObject([
      {
        status: 'failed',
        errorCode: 'connections_unresolved',
        error: 'Not connected.',
        repository: 'sprocket/catalog-portal',
      },
    ]);
    expect(pool.startFacts).not.toHaveBeenCalled();
    expect(queued).toEqual([]);
  });

  it('records a run whose start facts cannot be read failed, runner_unavailable, and queues nothing', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, queued, pool, lines } = onPool();
    pool.startFacts.mockRejectedValueOnce(new Error('the database did not answer'));
    expect(await startAgentRunsFor(ports, eventOf())).toHaveLength(1);
    expect(await agentRunSessions()).toMatchObject([
      {
        status: 'failed',
        errorCode: 'runner_unavailable',
        error: null,
        runnerId: null,
        repository: 'sprocket/catalog-portal',
        endedAt: 1000,
      },
    ]);
    expect(queued).toEqual([]);
    expect((await runOf('run-1')).run).toMatchObject({ status: 'failed' });
    expect(lines.join('\n')).not.toContain('the database did not answer');
  });
});
