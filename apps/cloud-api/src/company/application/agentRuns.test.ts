import {
  CODE_REVIEW_TEAM_FILES,
  matchPullRequestAutomations,
  parseAgentTeam,
  planAgentRun,
  pullRequestEventOf,
} from '@consola/factory-spec';
import { AGENT_RUN_FACTORY_DIR, SESSION_REPOSITORY_DIR } from '@consola/runner-protocol';
import type { AgentRun } from '@consola/runner-protocol';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { Database } from '../adapters/persistence/database.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import {
  makeTestWorkspace,
  openTestDatabase,
} from '../adapters/persistence/database.test-helpers.js';
import { FAILURE_WORDS } from '../domain/agentRun.js';
import type { CloudSession } from '../domain/cloudSession.js';
import type { Caller } from '../domain/caller.js';
import { newFactoryFiles } from '../domain/factory.js';
import type { FactoryFile } from '../domain/factory.js';
import type { ServerProblem } from '../domain/mcpConnections.js';
import type { StartRefusal } from '../domain/runnerLease.js';
import { keepingRunsInStep, startAgentRunsFor } from './agentRuns.js';
import type { GitHubEvent } from './agentRuns.js';
import { applyRunnerUpdate, getSession, listSessions, stopSession } from './cloudSessions.js';
import type { AgentRunPorts, CloudSessionPorts, FactoryStore, TeamStore } from './ports.js';
import { readRun } from './runs.js';
import { fakePool, REFUSED_BY } from './sessionPool.test-helpers.js';
import type { FakeFacts } from './sessionPool.test-helpers.js';
import { callerAs, fakeMembership } from './membership.test-helpers.js';
import type { FakeMembership } from './membership.test-helpers.js';
import { factoryMaking } from '../domain/factory.test-helpers.js';

let db: Database;
let close: () => Promise<void>;
let teams: TeamStore;
let factories: FactoryStore;
let stores: ReturnType<typeof createDrizzleStores>;
let membership: FakeMembership;
/** What `serversForRun` finds wrong, by agent name: nothing, unless a test says so. */
let serverProblems: Map<string, ServerProblem[]>;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  stores = createDrizzleStores(db);
  ({ teams, factories } = stores);
  membership = fakeMembership();
  serverProblems = new Map();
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

/** What the lease of a session holds: that session. */
const holds = (sessionId: string) => (session: CloudSession) => session.id === sessionId;

/** The agent run ports over a fake pool that answers `facts`. */
function portsFor(facts: Partial<FakeFacts> = {}) {
  const held = fakePool(facts);
  const lines = memoryLog();
  let next = 0;
  const clock = { nowSeconds: () => 1000 };
  const log = lines.log;
  const ports: AgentRunPorts & CloudSessionPorts = {
    // As `compose.ts` wires it: every change to a session moves its run.
    sessions: keepingRunsInStep(stores.cloudSessions, { runs: stores.runs, clock, log }),
    pool: held.pool,
    ids: { newId: () => `run-${++next}` },
    clock,
    passes: null,
    hosts: { sendFollowUp: async () => 'failed' },
    sessionSecrets: null,
    gateway: null,
    factories,
    runs: stores.runs,
    serversForRun: async () => ({ problems: serverProblems }),
    log,
  };
  return { ...held, ports, lines };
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
  const made = await factories.create('acme', factoryMaking(name, first.id, 'person-dana'));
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
    code: 'not_in_cloud_runs_yet',
    message,
  });

  it("a pull request's run whose agent names a server is recorded failed with connections_unresolved and the problem", async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    serverProblems.set('review', [unresolved('linear', 'Cloud runs cannot reach `linear` yet.')]);
    const { ports, queued, pool } = portsFor();

    expect(await startAgentRunsFor(ports, eventOf())).toHaveLength(1);

    const [run] = await agentRunSessions();
    expect(run).toMatchObject({
      status: 'failed',
      errorCode: 'connections_unresolved',
      error: 'Cloud runs cannot reach `linear` yet.',
      runnerId: null,
      endedAt: 1000,
    });
    expect(queued).toEqual([]);
    expect(pool.queue).not.toHaveBeenCalled();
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
    const { ports, queued } = portsFor();
    await startAgentRunsFor(ports, eventOf());
    const [run] = await agentRunSessions();
    expect(run).toMatchObject({ status: 'starting', errorCode: null, error: null });
    expect(queued).toHaveLength(1);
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
      files: newFactoryFiles({ name: 'Code review', alias: 'code-review' }),
      personId: 'person-dana',
    });
    expect(saved.kind).toBe('saved');

    expect((await runOf('run-1')).agents).toEqual([
      {
        name: 'orchestrator',
        file: 'agents/orchestrator/agent.md',
        model: 'claude-sonnet-5-5',
        modelFrom: 'defaults',
      },
      {
        name: 'review',
        file: 'agents/review/agent.md',
        model: 'claude-opus-5-5',
        modelFrom: 'agent',
      },
    ]);
  });
});

/** The code review team with `change` made to the text of the file at `path`. */
const templateWith = (path: string, change: (content: string) => string): FactoryFile[] =>
  CODE_REVIEW_TEAM_FILES.map((file) =>
    file.path === path ? { ...file, content: change(file.content) } : file,
  );

/** A pool whose runner runs both harnesses, with a key for each. */
const BOTH_HARNESSES = {
  harnessesRun: ['claude', 'codex'],
  harnessesWithKeys: ['claude', 'codex'],
} satisfies Partial<FakeFacts>;

describe('the harness of an agent run', () => {
  it("is factory.yml's default when its first agent names none, with the default's model", async () => {
    await holdAcme();
    await factoryWith(
      templateWith('factory.yml', (content) =>
        content
          .replace('harness: claude', 'harness: codex')
          .replace('model: claude-sonnet-5-5', 'model: gpt-5.1-codex'),
      ),
    );
    const { ports, queued } = portsFor(BOTH_HARNESSES);
    await startAgentRunsFor(ports, eventOf());

    const [run] = await agentRunSessions();
    expect(run).toMatchObject({ status: 'starting', harness: 'codex' });
    const handed = queued[0]?.agentRun;
    expect(handed?.model).toBe('gpt-5.1-codex');
    expect(handed?.agents.map(({ name, model }) => [name, model])).toEqual([
      ['review', 'claude-opus-5-5'],
    ]);
    expect(
      (await runOf('run-1')).agents.map(({ name, model, modelFrom }) => [name, model, modelFrom]),
    ).toEqual([
      ['orchestrator', 'gpt-5.1-codex', 'defaults'],
      ['review', 'claude-opus-5-5', 'agent'],
    ]);
  });

  it("is refused for want of a key for factory.yml's default harness, by its name", async () => {
    await holdAcme();
    await factoryWith(
      templateWith('factory.yml', (content) =>
        content.replace('harness: claude', 'harness: codex').replace(/\n {2}model: .*\n/, '\n'),
      ),
    );
    const { ports, queued } = portsFor({ ...BOTH_HARNESSES, harnessesWithKeys: ['claude'] });
    await startAgentRunsFor(ports, eventOf());
    const [run] = await agentRunSessions();
    expect(run).toMatchObject({ status: 'failed', harness: 'codex', errorCode: 'no_model_key' });
    expect(queued).toEqual([]);
  });

  it("gives no agent factory.yml's model on a run whose first agent runs on another harness", async () => {
    await holdAcme();
    await factoryWith(
      templateWith('agents/orchestrator/agent.md', (content) =>
        content.replace('agentType: ORCHESTRATOR\n', 'agentType: ORCHESTRATOR\nharness: codex\n'),
      ),
    );
    const { ports, queued } = portsFor(BOTH_HARNESSES);
    await startAgentRunsFor(ports, eventOf());

    const [run] = await agentRunSessions();
    expect(run).toMatchObject({ status: 'starting', harness: 'codex' });
    expect(queued[0]?.agentRun).not.toHaveProperty('model');
    // The run's page says what its files ask for on the harness its session runs on.
    expect((await runOf('run-1')).agents).toEqual([
      { name: 'orchestrator', file: 'agents/orchestrator/agent.md', model: null, modelFrom: null },
      {
        name: 'review',
        file: 'agents/review/agent.md',
        model: 'claude-opus-5-5',
        modelFrom: 'agent',
      },
    ]);
  });
});

describe('an event starts agent runs', () => {
  it("starts one orchestrator run for an opened pull request, with the plan's prompt and the head to check out", async () => {
    await holdAcme();
    const factory = await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, queued } = portsFor();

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
      runnerId: null,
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
    expect(queued).toHaveLength(1);
    const [{ session, agentRun: handed }] = queued;
    expect(session).toMatchObject({
      id: 'run-1',
      workspaceId: 'acme',
      repository: 'sprocket/catalog-portal',
      harness: 'claude',
    });
    const agentRun = handed as AgentRun;
    expect(agentRun.agent).toBe('orchestrator');
    expect(agentRun.prompt).toBe(plan.prompt);
    expect(agentRun.checkout).toEqual({ ref: 'refs/pull/7/head', sha: HEAD });
    expect(agentRun.agents.map((agent) => agent.name)).toEqual(['review']);
    expect(agentRun.files.map((file) => file.path)).toEqual(plan.files.map((file) => file.path));
  });

  it('still starts on a draft: the prompt handles drafts', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, queued } = portsFor();
    await startAgentRunsFor(ports, eventOf(pullRequestPayload({ draft: true })));
    expect(queued).toHaveLength(1);
    expect(queued[0]?.agentRun?.prompt).toContain('draft: true');
  });

  it('starts nothing from a factory whose team has issues, and says so', async () => {
    await holdAcme();
    const broken = [
      ...CODE_REVIEW_TEAM_FILES,
      { path: 'agents/stray/agent.md', content: '---\nagentType: NOBODY\n---\nHello.\n' },
    ];
    // Stored around the check, as a version saved before the rules changed would be.
    await factoryWith(broken);
    const { ports, queued, lines } = portsFor();
    expect(await startAgentRunsFor(ports, eventOf())).toEqual([]);
    expect(queued).toEqual([]);
    expect(await agentRunSessions()).toEqual([]);
    expect(lines.text()).toContain('problem(s) in its files, so it starts nothing');
  });

  it('starts nothing for an action no trigger names, another event, or a bot author', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, queued } = portsFor();
    await startAgentRunsFor(ports, eventOf(pullRequestPayload({ action: 'edited' })));
    await startAgentRunsFor(ports, eventOf(pullRequestPayload(), { event: 'issues' }));
    await startAgentRunsFor(ports, eventOf(pullRequestPayload({ login: 'renovate[bot]' })));
    expect(queued).toEqual([]);
  });

  it('throws only when the factories cannot be read, for the webhook to log, and logs no payload', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, lines } = portsFor();
    vi.spyOn(factories, 'list').mockRejectedValue(new Error('the database went away'));
    await expect(startAgentRunsFor(ports, eventOf())).rejects.toThrow('the database went away');
    expect(lines.text()).not.toContain('Lyon');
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

describe("an agent run's life", () => {
  async function started() {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const fake = portsFor();
    await startAgentRunsFor(fake.ports, eventOf());
    return fake;
  }

  it("keeps the runner's latest log, and never takes its title", async () => {
    const { ports } = await started();
    const title = 'review-pull-requests · sprocket/catalog-portal#7 Price the catalog in euros';
    await applyRunnerUpdate(ports, holds('run-1'), {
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
    await applyRunnerUpdate(ports, holds('run-1'), {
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

  it('keeps no report from a lease that does not hold the run', async () => {
    const { ports } = await started();
    await applyRunnerUpdate(ports, holds('run-2'), {
      type: 'session.update',
      sessionId: 'run-1',
      agentRun: { state: 'failed' },
    });
    expect((await ports.sessions.find('run-1'))?.agentRun).toBeNull();
  });

  it("is every member's to open and stop, listed with the runs, while a person's own session stays theirs", async () => {
    const { ports, stopped: told } = await started();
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
    expect(told.map((session) => session.id)).toEqual(['run-1']);
    expect(await stopSession(ports, caller('person-fay'), 'dana-own')).toEqual({
      kind: 'not_found',
    });
  });
});

describe("an agent run's run", () => {
  async function started(facts: Partial<FakeFacts> = {}) {
    await holdAcme();
    const factory = await factoryWith(CODE_REVIEW_TEAM_FILES);
    const fake = portsFor(facts);
    await startAgentRunsFor(fake.ports, eventOf());
    return { ...fake, factory };
  }

  it('is a run of the Runs pages: the orchestrator its first agent, the pull request its item, the session its conversation', async () => {
    const { factory, queued } = await started();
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
    expect(read.request.text).toBe(queued[0]?.agentRun?.prompt);
    expect(read.conversation).toBe('run-1');
  });

  it('follows its session: at work, waiting on a question, then done with the orchestrator’s first line', async () => {
    const { ports } = await started();
    const update = (over: Record<string, unknown>) =>
      applyRunnerUpdate(ports, holds('run-1'), {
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
    await applyRunnerUpdate(ports, holds('run-1'), {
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
    await applyRunnerUpdate(ports, holds('run-1'), {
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
    await started(REFUSED_BY.runners_offline);
    expect((await runOf('run-1')).run).toMatchObject({
      status: 'failed',
      error: "No runner of Consola's pool was online, so nothing ran.",
    });
  });

  it('leaves a session it holds no run of alone, and says so', async () => {
    const { ports, lines } = await started();
    await db.execute(sql`delete from run where run_id = 'run-1'`);
    await applyRunnerUpdate(ports, holds('run-1'), {
      type: 'session.update',
      sessionId: 'run-1',
      status: 'running',
    });
    expect((await ports.sessions.find('run-1'))?.status).toBe('running');
    expect(lines.text()).toContain('the cell holds no run of it to follow');
  });
});

describe("an agent run's start, through the session pool", () => {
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
    const { ports, queued, pool } = portsFor(REFUSED_BY[refusal]);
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
    const { ports, queued } = portsFor({ repositories: ['Sprocket/Catalog-Portal'] });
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
    const { ports, state, lines } = portsFor();
    state.unreachable = true;
    await startAgentRunsFor(ports, eventOf());
    expect(await agentRunSessions()).toMatchObject([
      { status: 'failed', errorCode: 'runner_unreachable' },
    ]);
    const said = lines.messages().filter((line) => line.includes('run-1'));
    expect(said).toHaveLength(1);
    // What the pool threw is never said.
    expect(said[0]).not.toContain('nothing took the start');
  });

  it('records a run whose servers do not resolve as such, and never asks the pool', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    serverProblems.set('review', [
      { server: 'linear', code: 'not_in_cloud_runs_yet', message: 'Not yet.' },
    ]);
    const { ports, queued, pool } = portsFor(REFUSED_BY.runners_offline);
    await startAgentRunsFor(ports, eventOf());
    expect(await agentRunSessions()).toMatchObject([
      {
        status: 'failed',
        errorCode: 'connections_unresolved',
        error: 'Not yet.',
        repository: 'sprocket/catalog-portal',
      },
    ]);
    expect(pool.startFacts).not.toHaveBeenCalled();
    expect(queued).toEqual([]);
  });

  it('records a run whose start facts cannot be read failed, runner_unavailable, and queues nothing', async () => {
    await holdAcme();
    await factoryWith(CODE_REVIEW_TEAM_FILES);
    const { ports, queued, pool, lines } = portsFor();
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
    expect(lines.lines()).toContainEqual(
      expect.objectContaining({
        level: 'error',
        sessionId: 'run-1',
        err: expect.objectContaining({ message: 'the database did not answer' }),
      }),
    );
  });
});
