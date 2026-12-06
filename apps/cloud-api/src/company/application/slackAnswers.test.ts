import { CODE_REVIEW_TEAM_FILES, SLACK_NO_REPLY } from '@consola/factory-spec';
import type { AgentRunReport } from '@consola/runner-protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../adapters/persistence/database.js';
import { openTestDatabase } from '../adapters/persistence/database.test-helpers.js';
import { createSlackStores } from '../adapters/persistence/slackStores.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import { socketPool } from '../adapters/runner/socketPool.js';
import { belongsToRunner } from '../domain/cloudSession.js';
import type { Factory } from '../domain/factory.js';
import type { InstalledSlackApp } from '../domain/slackEvents.js';
import {
  SLACK_MARKDOWN_MAX,
  SLACK_TEXT_MAX,
  SUMMARY_CUT,
  takenEntry,
} from '../domain/slackRequests.js';
import { keepingRunsInStep } from './agentRuns.js';
import { applyRunnerUpdate, stopSession } from './cloudSessions.js';
import { callerAs, fakeMembership } from './membership.test-helpers.js';
import type { FakeMembership } from './membership.test-helpers.js';
import type { CloudSessionStore, Offer, RunnerChannel } from './ports.js';
import { readRun } from './runs.js';
import {
  countingTokens,
  fakeSlackApi,
  holdSprocket,
  installSlackApp,
  linkSlackUser,
  markingSealer,
  SPROCKET_SLACK,
} from './slack.test-helpers.js';
import type { FakeSlack } from './slack.test-helpers.js';
import { answeringInSlack, answerInThread } from './slackAnswers.js';
import type { SlackAnswerPorts } from './slackAnswers.js';
import { handleSlackEvent } from './slackRequests.js';
import { slackStatusMemory } from './slackStatus.js';
import type { SlackStatusMemory } from './slackStatus.js';

const NOW = 1_795_000_000;
const PUBLIC_URL = 'http://localhost:5175';
const RUN_URL = `${PUBLIC_URL}/#/runs/session-1`;
const RUNNER = { workspaceId: 'sprocket', runnerId: 'runner-1' };

let db: Database;
let close: () => Promise<void>;
let membership: FakeMembership;
let factory: Factory;
let app: InstalledSlackApp;
let slack: FakeSlack;
let lines: string[];
let tasks: Array<() => Promise<void>>;
let sessions: CloudSessionStore;
let answerPorts: SlackAnswerPorts;
let clockNow: number;
let statusMemory: SlackStatusMemory;

const offer: Offer = {
  runnerId: 'runner-1',
  repositories: ['sprocket/catalog-portal'],
  harnesses: ['claude'],
};

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  membership = fakeMembership();
  ({ factory } = await holdSprocket(db, membership, [
    ...CODE_REVIEW_TEAM_FILES,
    { path: 'factory.yml', content: 'version: 1\nrepos: [sprocket/catalog-portal]\n' },
  ]));
  app = await installSlackApp(db, factory);
  await linkSlackUser(db, 'U0FAY', 'person-fay');
  slack = fakeSlackApi();
  lines = [];
  tasks = [];
  clockNow = NOW;
  statusMemory = slackStatusMemory();
  const stores = createDrizzleStores(db);
  const slackStores = createSlackStores(db);
  const report = (line: string) => {
    lines.push(line);
  };
  const clock = { nowSeconds: () => NOW };
  answerPorts = {
    slack: slack.api,
    apps: slackStores.apps,
    requests: slackStores.requests,
    sealer: markingSealer,
    publicUrl: PUBLIC_URL,
    clock: { nowSeconds: () => clockNow },
    statusMemory,
    later: (task) => {
      tasks.push(task);
    },
    report,
  };
  // As `compose.ts` wires it: every change to a session moves its run, and is said in Slack.
  sessions = answeringInSlack(
    keepingRunsInStep(stores.cloudSessions, { runs: stores.runs, clock, report }),
    answerPorts,
  );
  const runners: RunnerChannel = {
    connected: () => offer,
    startSession: async () => {},
    stopSession: async () => {},
  };
  const started = await handleSlackEvent(
    {
      sessions,
      pool: socketPool(runners),
      ids: { newId: () => 'session-1' },
      clock,
      factories: stores.factories,
      runs: stores.runs,
      serversForRun: async () => ({ resolved: new Map(), problems: new Map() }),
      relay: null,
      installedPlugins: async () => [],
      passes: null,
      hosts: { sendFollowUp: async () => 'failed' },
      sessionSecrets: null,
      gateway: null,
      teams: stores.teams,
      membership,
      apps: slackStores.apps,
      links: slackStores.links,
      requests: slackStores.requests,
      tokens: countingTokens(),
      slack: slack.api,
      sealer: markingSealer,
      publicUrl: PUBLIC_URL,
      statusMemory,
      report,
    },
    app,
    {
      apiAppId: SPROCKET_SLACK.appId,
      teamId: SPROCKET_SLACK.teamId,
      eventId: 'Ev0MENTION',
      eventType: 'app_mention',
      sharedChannel: false,
      event: {
        type: 'app_mention',
        user: 'U0FAY',
        text: '<@U0BOT> price the catalog in euros',
        ts: '1795000000.000100',
        channel: 'C0CATALOG',
      },
    },
  );
  expect(started).toMatchObject({ kind: 'started' });
  // What the start said ("On it") is not what these tests look at.
  slack.calls.splice(0);
});
afterEach(async () => {
  await close();
});

/** Runs what the changes put off until they were done. */
async function afterTheChanges() {
  while (tasks.length > 0) {
    for (const task of tasks.splice(0)) await task();
  }
}

/** The runner says something of the request's session, as its socket would. */
async function runnerSays(update: {
  status?: 'running' | 'stopped' | 'failed';
  error?: string;
  title?: string;
  agentRun?: AgentRunReport;
}) {
  await applyRunnerUpdate(
    { sessions, clock: { nowSeconds: () => NOW + 60 }, sessionSecrets: null },
    (session) => belongsToRunner(session, RUNNER),
    { type: 'session.update', sessionId: 'session-1', ...update },
  );
  await afterTheChanges();
}

/** What the bot posted in the request's thread, in order. */
const posted = () =>
  slack.of('chat.postMessage').map(({ args }) => {
    expect([args.channel, args.threadTs]).toEqual(['C0CATALOG', '1795000000.000100']);
    return args.blocks === undefined
      ? { text: args.text }
      : { text: args.text, blocks: args.blocks };
  });

describe('answering in the thread', () => {
  it('says nothing while the run is queued or working', async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'working' } });
    expect(posted()).toEqual([]);
  });

  it('asks for an answer the first time the run waits on a person, and only then', async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'waiting' } });
    await runnerSays({ agentRun: { state: 'waiting', summary: 'Which currency first?' } });
    await runnerSays({ agentRun: { state: 'working' } });
    await runnerSays({ agentRun: { state: 'waiting' } });
    expect(posted()).toEqual([{ text: `I need an answer to carry on: ${RUN_URL}` }]);
  });

  it("posts the orchestrator's summary once when it is done, in a markdown block and as text", async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'waiting' } });
    const summary = 'Priced the catalog in euros.\n\n- **42** products\n- Opened #7';
    await runnerSays({ agentRun: { state: 'done', summary } });
    // The host stops once its run is done: the end, said once already.
    await runnerSays({ status: 'stopped' });
    expect(posted()).toEqual([
      { text: `I need an answer to carry on: ${RUN_URL}` },
      {
        text: summary,
        blocks: [{ type: 'markdown', text: summary }],
      },
    ]);
    expect((await createSlackStores(db).requests.ofSession('session-1'))?.posted).toBe('done');
  });

  it("cuts a long summary to Slack's limits, saying the rest is in the run", async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'done', summary: '🙂'.repeat(20_000) } });
    const [done] = posted();
    const text = String(done?.text);
    expect([...text].length).toBeLessThanOrEqual(SLACK_TEXT_MAX);
    expect(text.endsWith(`${SUMMARY_CUT}: ${RUN_URL}`)).toBe(true);
    const [block] = (done?.blocks ?? []) as Array<{ text: string }>;
    expect([...String(block?.text)].length).toBeLessThanOrEqual(SLACK_MARKDOWN_MAX);
    expect(String(block?.text).endsWith(`${SUMMARY_CUT}: ${RUN_URL}`)).toBe(true);
  });

  it('never lets a summary notify a whole channel', async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({
      agentRun: {
        state: 'done',
        summary: 'Done <!channel>, <!here|here> and <!subteam^S0SALES>. Thanks <@U0FAY>.',
      },
    });
    expect(posted()[0]?.text).toBe('Done @channel, @here and @group. Thanks <@U0FAY>.');
  });

  it('says when the run failed, and why, in words', async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ status: 'failed', error: 'The sandbox ran out of disk.' });
    expect(posted()).toEqual([
      { text: `The run stopped: the sandbox ran out of disk. ${RUN_URL}` },
    ]);
  });

  it("says when the run failed for a reason of the app's own", async () => {
    await runnerSays({ status: 'failed' });
    expect(posted()).toEqual([
      {
        text: `The run stopped: the runner says the run failed, and gave no reason. ${RUN_URL}`,
      },
    ]);
  });

  it('says when someone stopped the run before it finished', async () => {
    await runnerSays({ status: 'running' });
    const stopped = await stopSession(
      {
        sessions,
        pool: socketPool({
          connected: () => null,
          startSession: async () => {},
          stopSession: async () => {},
        }),
        ids: { newId: () => 'x' },
        clock: { nowSeconds: () => NOW + 90 },
        passes: null,
        hosts: { sendFollowUp: async () => 'failed' },
        sessionSecrets: null,
        gateway: null,
        report: () => {},
      },
      callerAs('person-fay', 'member', 'sprocket'),
      'session-1',
    );
    expect(stopped).toMatchObject({ kind: 'ok', session: { status: 'stopped' } });
    await afterTheChanges();
    expect(posted()).toEqual([
      { text: `The run stopped: it was stopped before it finished. ${RUN_URL}` },
    ]);
  });

  it('posts each state once, however many changes call for it at once', async () => {
    await runnerSays({ status: 'running' });
    // Moved past the follower, then followed three times at once.
    const plain = createDrizzleStores(db).cloudSessions;
    await plain.update('session-1', 'running', { agentRun: { state: 'done', summary: 'Done.' } });
    const said = await Promise.all([
      answerInThread(plain, answerPorts, 'session-1'),
      answerInThread(plain, answerPorts, 'session-1'),
      answerInThread(plain, answerPorts, 'session-1'),
    ]);
    expect(said.filter((state) => state !== null)).toEqual(['done']);
    expect(posted()).toEqual([
      {
        text: 'Done.',
        blocks: [{ type: 'markdown', text: 'Done.' }],
      },
    ]);
  });

  it('says nothing of a session that is no request from Slack', async () => {
    expect(
      await answerInThread(createDrizzleStores(db).cloudSessions, answerPorts, 'no-such'),
    ).toBeNull();
    expect(slack.calls).toEqual([]);
  });

  it("says nothing of a person's session with the factory from the web app, whatever it reports", async () => {
    // Started from the web: an agent run of the factory with no Slack thread of its own.
    const sessions = createDrizzleStores(db).cloudSessions;
    await sessions.insert({
      id: 'web-session',
      workspaceId: 'sprocket',
      personId: 'person-fay',
      repository: null,
      harness: 'claude',
      status: 'running',
      title: 'Price it',
      hostUrl: null,
      error: null,
      errorCode: null,
      runnerId: 'runner-1',
      createdAt: NOW,
      endedAt: null,
      origin: {
        kind: 'web',
        factoryId: factory.id,
        factoryName: factory.name,
        agent: 'orchestrator',
        title: 'Price it',
      },
      agentRun: { state: 'done', summary: 'Priced.' },
    });
    const calls = slack.calls.length;
    expect(await answerInThread(sessions, answerPorts, 'web-session')).toBeNull();
    expect(slack.calls).toHaveLength(calls);
  });

  it('marks the app on a dead token, and changes neither the session nor its run', async () => {
    await runnerSays({ status: 'running' });
    slack.refuse('chat.postMessage', 'invalid_auth');
    await runnerSays({ agentRun: { state: 'done', summary: 'Done.' } });
    expect((await createSlackStores(db).apps.get('sprocket', factory.id))?.needsReinstall).toBe(
      true,
    );
    expect(await createDrizzleStores(db).cloudSessions.find('session-1')).toMatchObject({
      status: 'running',
      agentRun: { state: 'done', summary: 'Done.' },
    });
    const { teams, factories, runs } = createDrizzleStores(db);
    const read = await readRun(
      teams,
      factories,
      runs,
      callerAs('person-fay', 'member', 'sprocket'),
      'session-1',
    );
    expect(read).toMatchObject({
      kind: 'found',
      run: { status: 'completed', startedBy: 'person-fay' },
    });
    // Said once, even though it failed: never tried again.
    await runnerSays({ status: 'stopped' });
    expect(slack.of('chat.postMessage')).toHaveLength(1);
  });

  it('logs ids alone, never a summary or a token', async () => {
    await runnerSays({ status: 'running' });
    slack.refuse('chat.postMessage', 'channel_not_found');
    await runnerSays({ agentRun: { state: 'done', summary: 'Priced the catalog in euros.' } });
    for (const line of lines) expect(line).not.toMatch(/Priced the catalog|xoxb/);
    expect(lines).toContain(
      `Slack refused chat.postMessage for factory ${factory.id}: channel_not_found.`,
    );
  });
});

describe("a request's turns", () => {
  const MESSAGE = '1795000000.000100';
  const FOLLOW_UP = '1795000050.000100';
  const requests = () => createSlackStores(db).requests;

  it('answers each turn once: the run done, working again on a follow-up, then done again', async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'done', summary: 'Priced it in euros.' } });
    // A follow-up reaches the host, which works on it after the turn ended.
    await requests().take('session-1', FOLLOW_UP);
    await runnerSays({ agentRun: { state: 'working', summary: 'Priced it in euros.' } });
    expect(await requests().ofSession('session-1')).toMatchObject({
      turn: 1,
      posted: null,
      taken: [FOLLOW_UP],
    });
    await runnerSays({ agentRun: { state: 'done', summary: 'And in pounds.' } });
    // The host goes idle and stops: nothing more to say.
    await runnerSays({ status: 'stopped' });
    expect(posted()).toEqual([
      { text: 'Priced it in euros.', blocks: [{ type: 'markdown', text: 'Priced it in euros.' }] },
      { text: 'And in pounds.', blocks: [{ type: 'markdown', text: 'And in pounds.' }] },
    ]);
    expect(await requests().ofSession('session-1')).toMatchObject({
      turn: 1,
      posted: 'done',
      taken: [],
    });
  });

  it('never posts the answered report again for a follow-up the host has not reported on yet', async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'done', summary: 'Priced it in euros.' } });
    // The follow-up is delivered; before the host reports on it, other changes land.
    await requests().take('session-1', FOLLOW_UP);
    await runnerSays({ agentRun: { state: 'done', summary: 'Priced it in euros.' } });
    await runnerSays({ title: 'Renamed' });
    expect(posted().map((each) => each.text)).toEqual(['Priced it in euros.']);
    expect(slack.of('reactions.add').map((call) => call.args.timestamp)).toEqual([MESSAGE]);
    // Then the host works on it, and answers.
    await runnerSays({ agentRun: { state: 'working', summary: 'Priced it in euros.' } });
    await runnerSays({ agentRun: { state: 'done', summary: 'And in pounds.' } });
    expect(posted().map((each) => each.text)).toEqual(['Priced it in euros.', 'And in pounds.']);
    expect(slack.of('reactions.add').map((call) => call.args)).toEqual([
      { channel: 'C0CATALOG', timestamp: MESSAGE, name: 'white_check_mark' },
      { channel: 'C0CATALOG', timestamp: FOLLOW_UP, name: 'white_check_mark' },
    ]);
  });

  it('posts a quick turn that worked and ended before either change was answered in Slack', async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'done', summary: 'Priced it in euros.' } });
    await requests().take('session-1', FOLLOW_UP);
    // Both reports land before what they call for runs.
    for (const agentRun of [
      { state: 'working', summary: 'Priced it in euros.' },
      { state: 'done', summary: 'And in pounds.' },
    ] as const) {
      await applyRunnerUpdate(
        { sessions, clock: { nowSeconds: () => NOW + 60 }, sessionSecrets: null },
        (session) => belongsToRunner(session, RUNNER),
        { type: 'session.update', sessionId: 'session-1', agentRun },
      );
    }
    await afterTheChanges();
    expect(posted().map((each) => each.text)).toEqual(['Priced it in euros.', 'And in pounds.']);
    expect(await requests().ofSession('session-1')).toMatchObject({
      turn: 1,
      posted: 'done',
      taken: [],
    });
  });

  it('answers two follow-ups the run took during one turn with that turn, marking both', async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'working' } });
    await requests().take('session-1', FOLLOW_UP);
    await requests().take('session-1', '1795000060.000100');
    // The host keeps working while a message waits behind its turn, so one answer covers all.
    await runnerSays({ agentRun: { state: 'working', summary: 'Looking.' } });
    await runnerSays({ agentRun: { state: 'done', summary: 'Both done.' } });
    expect(posted().map((each) => each.text)).toEqual(['Both done.']);
    expect(slack.of('reactions.add').map((call) => call.args.timestamp)).toEqual([
      MESSAGE,
      FOLLOW_UP,
      '1795000060.000100',
    ]);
    expect((await requests().ofSession('session-1'))?.turn).toBe(0);
  });

  it('swallows no answer when a follow-up meets the end of a turn on its way', async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'working' } });
    // Taken while the app still reads the turn working; its end was already on its way.
    await requests().take('session-1', FOLLOW_UP);
    await runnerSays({ agentRun: { state: 'done', summary: 'Priced it in euros.' } });
    await runnerSays({ agentRun: { state: 'working', summary: 'Priced it in euros.' } });
    await runnerSays({ agentRun: { state: 'done', summary: 'And in pounds.' } });
    expect(posted().map((each) => each.text)).toEqual(['Priced it in euros.', 'And in pounds.']);
  });

  it('opens a turn and posts it once, however many changes call for it at once', async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'done', summary: 'First.' } });
    const plain = createDrizzleStores(db).cloudSessions;
    await plain.update('session-1', 'running', { agentRun: { state: 'working' } });
    await Promise.all([
      answerInThread(plain, answerPorts, 'session-1'),
      answerInThread(plain, answerPorts, 'session-1'),
    ]);
    expect((await requests().ofSession('session-1'))?.turn).toBe(1);
    await plain.update('session-1', 'running', { agentRun: { state: 'done', summary: 'Second.' } });
    const said = await Promise.all([
      answerInThread(plain, answerPorts, 'session-1'),
      answerInThread(plain, answerPorts, 'session-1'),
      answerInThread(plain, answerPorts, 'session-1'),
    ]);
    expect(said.filter((state) => state !== null)).toEqual(['done']);
    expect(posted().map((each) => each.text)).toEqual(['First.', 'Second.']);
  });

  it('keeps a turn that waited on a person one turn', async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'waiting' } });
    await runnerSays({ agentRun: { state: 'working' } });
    await runnerSays({ agentRun: { state: 'done', summary: 'Done.' } });
    expect(posted().map((each) => each.text)).toEqual([
      `I need an answer to carry on: ${RUN_URL}`,
      'Done.',
    ]);
    expect((await requests().ofSession('session-1'))?.turn).toBe(0);
  });

  it('replaces 👀 with ✅ on the messages a done turn took, and only then', async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'waiting' } });
    expect(slack.of('reactions.remove')).toEqual([]);
    await runnerSays({ agentRun: { state: 'done', summary: 'Done.' } });
    expect(
      slack.calls
        .filter((call) => call.method.startsWith('reactions.'))
        .map((call) => [call.method, call.args]),
    ).toEqual([
      ['reactions.remove', { channel: 'C0CATALOG', timestamp: MESSAGE, name: 'eyes' }],
      ['reactions.add', { channel: 'C0CATALOG', timestamp: MESSAGE, name: 'white_check_mark' }],
    ]);
  });

  it('replaces 👀 with ❌ when the run stopped, and changes nothing when Slack refuses', async () => {
    await runnerSays({ status: 'running' });
    await requests().take('session-1', FOLLOW_UP);
    slack.refuse('reactions.remove', 'no_permission');
    await runnerSays({ status: 'failed', error: 'The sandbox ran out of disk.' });
    expect(slack.of('reactions.add').map((call) => [call.args.timestamp, call.args.name])).toEqual([
      [MESSAGE, 'x'],
      [FOLLOW_UP, 'x'],
    ]);
    expect(lines).toContain(
      `Slack refused reactions.remove for factory ${factory.id}: no_permission.`,
    );
    expect(await createDrizzleStores(db).cloudSessions.find('session-1')).toMatchObject({
      status: 'failed',
    });
  });

  it('marks nothing when the answer could not be posted, and keeps the messages for the next', async () => {
    await runnerSays({ status: 'running' });
    slack.refuse('chat.postMessage', 'channel_not_found');
    await runnerSays({ agentRun: { state: 'done', summary: 'Done.' } });
    expect(slack.of('reactions.add')).toEqual([]);
    expect((await requests().ofSession('session-1'))?.taken).toEqual([MESSAGE]);
  });
});

describe('a quiet turn', () => {
  const MESSAGE = '1795000000.000100';
  const REPLY = '1795000050.000100';
  const requests = () => createSlackStores(db).requests;

  it("says nothing for a plain reply's turn the run found was not for it, and takes 👀 off", async () => {
    // The request's turn is a plain reply's, as a new run a plain reply starts holds.
    await requests().release('session-1', [MESSAGE]);
    await requests().take('session-1', takenEntry(REPLY, 'reply'));
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'done', summary: `${SLACK_NO_REPLY}\n` } });
    expect(posted()).toEqual([]);
    expect(slack.of('reactions.remove').map((call) => call.args)).toEqual([
      { channel: 'C0CATALOG', timestamp: REPLY, name: 'eyes' },
    ]);
    expect(slack.of('reactions.add')).toEqual([]);
    // It counts as answered: nothing posts it later, the host's stop included.
    expect(await requests().ofSession('session-1')).toMatchObject({ posted: 'done', taken: [] });
    await runnerSays({ status: 'stopped' });
    expect(posted()).toEqual([]);
  });

  it('says nothing for a live run that found a plain reply after its answer was not for it', async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'done', summary: 'Priced it in euros.' } });
    await requests().take('session-1', takenEntry(REPLY, 'reply'));
    await runnerSays({ agentRun: { state: 'working', summary: 'Priced it in euros.' } });
    await runnerSays({ agentRun: { state: 'done', summary: SLACK_NO_REPLY } });
    expect(posted().map((each) => each.text)).toEqual(['Priced it in euros.']);
    expect(
      slack.calls
        .filter((call) => call.method.startsWith('reactions.'))
        .map((call) => [call.method, call.args.timestamp, call.args.name]),
    ).toEqual([
      ['reactions.remove', MESSAGE, 'eyes'],
      ['reactions.add', MESSAGE, 'white_check_mark'],
      ['reactions.remove', REPLY, 'eyes'],
    ]);
    expect(await requests().ofSession('session-1')).toMatchObject({ turn: 1, posted: 'done' });
  });

  it('answers a mention that comes back with the marker anyway, as any answer', async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'done', summary: SLACK_NO_REPLY } });
    expect(posted()).toEqual([
      { text: SLACK_NO_REPLY, blocks: [{ type: 'markdown', text: SLACK_NO_REPLY }] },
    ]);
    expect(slack.of('reactions.add').map((call) => call.args.name)).toEqual(['white_check_mark']);
  });
});

describe("Slack's own working status", () => {
  const statuses = () =>
    slack.of('agents.sessions.setStatus').map(({ args }) => {
      expect([args.channel, args.threadTs]).toEqual(['C0CATALOG', '1795000000.000100']);
      return args.status;
    });

  it('shows nothing for an app Slack did not grant `assistant:write`', async () => {
    await runnerSays({ status: 'running' });
    await runnerSays({ agentRun: { state: 'waiting' } });
    await runnerSays({ agentRun: { state: 'done', summary: 'Done.' } });
    expect(slack.of('agents.sessions.setStatus')).toEqual([]);
  });

  describe('for an app declared an agent', () => {
    beforeEach(async () => {
      await installSlackApp(db, factory, SPROCKET_SLACK.appId, [
        'app_mentions:read',
        'assistant:write',
        'chat:write',
      ]);
    });

    it('is processing while the run works, suspended while it waits, active once answered', async () => {
      await runnerSays({ status: 'running' });
      await runnerSays({ agentRun: { state: 'waiting' } });
      await runnerSays({ agentRun: { state: 'working' } });
      await runnerSays({ agentRun: { state: 'done', summary: 'Done.' } });
      expect(statuses()).toEqual(['processing', 'suspended', 'processing', 'active']);
      // The next turn is processing again.
      await runnerSays({ agentRun: { state: 'working' } });
      expect(statuses().at(-1)).toBe('processing');
    });

    it('shows processing again only every half hour while the run keeps working', async () => {
      await runnerSays({ status: 'running' });
      clockNow = NOW + 29 * 60;
      await runnerSays({ agentRun: { state: 'working', summary: 'Halfway.' } });
      expect(statuses()).toEqual(['processing']);
      clockNow = NOW + 31 * 60;
      await runnerSays({ agentRun: { state: 'working', summary: 'Nearly.' } });
      expect(statuses()).toEqual(['processing', 'processing']);
    });

    it('stops asking for an app Slack refuses it, logging why once, and changes nothing', async () => {
      slack.refuse('agents.sessions.setStatus', 'feature_disabled');
      await runnerSays({ status: 'running' });
      await runnerSays({ agentRun: { state: 'waiting' } });
      await runnerSays({ agentRun: { state: 'done', summary: 'Done.' } });
      expect(slack.of('agents.sessions.setStatus')).toHaveLength(1);
      expect(lines.filter((line) => line.startsWith("Slack's own status is off"))).toEqual([
        `Slack's own status is off for the app of factory ${factory.id} until Consola restarts: Slack refused it (feature_disabled).`,
      ]);
      expect(posted().map((each) => each.text)).toEqual([
        `I need an answer to carry on: ${RUN_URL}`,
        'Done.',
      ]);
    });

    it('asks again after a rate limit', async () => {
      slack.refuse('agents.sessions.setStatus', 'ratelimited');
      await runnerSays({ status: 'running' });
      await runnerSays({ agentRun: { state: 'waiting' } });
      expect(slack.of('agents.sessions.setStatus')).toHaveLength(2);
    });
  });
});
