import { CODE_REVIEW_TEAM_FILES, SLACK_NO_REPLY } from '@consola/factory-spec';
import { AGENT_RUN_FILES_MAX_BYTES } from '@consola/runner-protocol';
import type { AgentRun, FollowUp } from '@consola/runner-protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import type { Database } from '../adapters/persistence/database.js';
import { openTestDatabase } from '../adapters/persistence/database.test-helpers.js';
import { createSlackStores } from '../adapters/persistence/slackStores.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import type { CloudSession } from '../domain/cloudSession.js';
import type { ResolvedServer, ServerProblem } from '../domain/mcpConnections.js';
import { RUN_SERVERS_WORDS } from '../domain/runServers.js';
import type { Factory, FactoryFile } from '../domain/factory.js';
import type { InstalledSlackApp, SlackEventCallback } from '../domain/slackEvents.js';
import { callerAs, fakeMembership } from './membership.test-helpers.js';
import type { FakeMembership } from './membership.test-helpers.js';
import type { HostFollowUpAnswer, PassSigner } from './ports.js';
import { fakePool, REFUSED_BY } from './sessionPool.test-helpers.js';
import type { FakeFacts } from './sessionPool.test-helpers.js';
import { pluginHeld } from '../domain/agentRun.test-helpers.js';
import type { InstalledForRun } from './pluginPorts.js';
import type { LinkTokens } from './slackPorts.js';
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
import { readRun } from './runs.js';
import { SLACK_REPLY_FOLLOW_UP_AUTHOR } from '../domain/slackRequests.js';
import { handleSlackEvent } from './slackRequests.js';
import { slackStatusMemory } from './slackStatus.js';
import type { SlackStatusMemory } from './slackStatus.js';
import type { SlackRequestPorts } from './slackRequests.js';

const NOW = 1_795_000_000;
const PUBLIC_URL = 'http://localhost:5175';

let db: Database;
let close: () => Promise<void>;
let membership: FakeMembership;
let factory: Factory;
let hidden: Factory;
let app: InstalledSlackApp;
let slack: FakeSlack;
let lines: MemoryLog;
/** What the pool was handed to queue, and the ids it was told to stop. */
let queued: Array<{ session: CloudSession; agentRun: AgentRun | null }>;
let stops: string[];
let tokens: LinkTokens;
let sessionIds: number;
/** What `serversForRun` finds wrong, by agent name: nothing, unless a test says so. */
let serverProblems: Map<string, ServerProblem[]>;
/** What `serversForRun` resolved, by agent name: nothing, unless a test says so. */
let serversResolved: Map<string, ResolvedServer[]>;
/** The relay runs reach their servers through: none, unless a test sets one up. */
let relay: SlackRequestPorts['relay'];
let clockNow: number;
let statusMemory: SlackStatusMemory;
let unreachable: boolean;
/** What the stand-in host was sent: the session, the claims of the pass, and the follow-up. */
let hostSent: Array<{ sessionId: string; hostUrl: string; claims: unknown; followUp: FollowUp }>;
/** The keys the stand-in host has delivered, so the same follow-up is `already-delivered`. */
let hostKeys: Set<string>;
/** What the stand-in host answers instead, when a test says so. */
let hostAnswer: HostFollowUpAnswer | null;
let passes: PassSigner | null;
/** The plugins installed for the workspace: none, unless a test installs some. */
let installedPlugins: InstalledForRun[];
/** Whether reading them fails. */
let pluginsFail: boolean;

/** Signs nothing: a pass here is its claims, as JSON, so a test can read what was signed. */
const passSigner: PassSigner = { sign: async (claims) => `pass:${JSON.stringify(claims)}` };

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  membership = fakeMembership();
  ({ factory, hidden } = await holdSprocket(db, membership));
  app = await installSlackApp(db, factory);
  slack = fakeSlackApi();
  lines = memoryLog();
  queued = [];
  stops = [];
  tokens = countingTokens();
  sessionIds = 0;
  clockNow = NOW;
  statusMemory = slackStatusMemory();
  unreachable = false;
  serverProblems = new Map();
  serversResolved = new Map();
  relay = null;
  hostSent = [];
  hostKeys = new Set();
  hostAnswer = null;
  passes = passSigner;
  installedPlugins = [];
  pluginsFail = false;
});
afterEach(async () => {
  await close();
});

function ports(facts: Partial<FakeFacts> = {}): SlackRequestPorts {
  const stores = createDrizzleStores(db);
  const slackStores = createSlackStores(db);
  const held = fakePool(facts);
  held.pool.queue.mockImplementation(async (session, agentRun) => {
    if (unreachable) throw new Error('The pool is closed.');
    queued.push({ session, agentRun });
  });
  held.pool.stop.mockImplementation(async (session) => {
    stops.push(session.id);
  });
  return {
    sessions: stores.cloudSessions,
    pool: held.pool,
    ids: { newId: () => `session-${++sessionIds}` },
    clock: { nowSeconds: () => clockNow },
    factories: stores.factories,
    runs: stores.runs,
    serversForRun: async () => ({ resolved: serversResolved, problems: serverProblems }),
    relay,
    installedPlugins: async () => {
      if (pluginsFail) throw new Error('the database went away');
      return installedPlugins;
    },
    passes,
    // A session's host, answering as t3's does: `delivered` once per key, then `already-delivered`.
    hosts: {
      sendFollowUp: async ({ id, hostUrl }, pass, followUp) => {
        hostSent.push({
          sessionId: id,
          hostUrl,
          claims: JSON.parse(pass.replace(/^pass:/, '')),
          followUp,
        });
        if (hostAnswer !== null) return hostAnswer;
        if (hostKeys.has(followUp.key)) return 'already-delivered';
        hostKeys.add(followUp.key);
        return 'delivered';
      },
    },
    sessionSecrets: markingSealer,
    gateway: null,
    teams: stores.teams,
    membership,
    apps: slackStores.apps,
    links: slackStores.links,
    requests: slackStores.requests,
    tokens,
    slack: slack.api,
    sealer: markingSealer,
    publicUrl: PUBLIC_URL,
    statusMemory,
    log: lines.log,
  };
}

let events = 0;
/** An event Slack sent the factory's app, around `event`. */
const callbackOf = (event: Record<string, unknown>): SlackEventCallback => ({
  apiAppId: SPROCKET_SLACK.appId,
  teamId: SPROCKET_SLACK.teamId,
  eventId: `Ev0${++events}`,
  eventType: String(event.type),
  event,
  sharedChannel: false,
});

const mention = (over: Record<string, unknown> = {}) =>
  callbackOf({
    type: 'app_mention',
    user: 'U0FAY',
    text: '<@U0BOT> price the catalog in euros',
    ts: '1795000000.000100',
    channel: 'C0CATALOG',
    ...over,
  });

const handle = (callback: SlackEventCallback, facts?: Partial<FakeFacts>) =>
  handleSlackEvent(ports(facts), app, callback);

/** The one reply only the author saw, and nothing posted for everyone. */
function whispered() {
  expect(slack.of('chat.postMessage')).toEqual([]);
  const [whisper, ...more] = slack.of('chat.postEphemeral');
  expect(more).toEqual([]);
  return whisper;
}

describe('who may talk to a factory', () => {
  it('refuses an author from another Slack workspace (Slack Connect), with no link', async () => {
    await linkSlackUser(db, 'U0FAY', 'person-fay');
    const outcome = await handle(mention({ user_team: 'T0GLOBEX', source_team: 'T0GLOBEX' }));
    expect(outcome).toEqual({ kind: 'slack-connect' });
    expect(whispered()).toEqual({
      method: 'chat.postEphemeral',
      token: SPROCKET_SLACK.botToken,
      args: {
        channel: 'C0CATALOG',
        user: 'U0FAY',
        text: "I take requests only from people in this app's own Slack workspace, not from other organisations in a shared channel.",
      },
    });
    expect(await createSlackStores(db).links.findRequest('hash:token-1')).toBeNull();
  });

  it('refuses an author the event places nowhere in a channel shared with another organisation', async () => {
    await linkSlackUser(db, 'U0FAY', 'person-fay');
    const shared = { ...mention(), sharedChannel: true };
    expect(await handle(shared)).toEqual({ kind: 'slack-connect' });
    // Placed in the app's own Slack workspace, they are taken there too.
    const placed = { ...mention({ user_team: 'T0SPROCKET' }), sharedChannel: true };
    expect(await handle(placed)).toEqual({ kind: 'no-orchestrator' });
  });

  it('sends an unlinked author a one-time link, for them alone', async () => {
    expect(await handle(mention())).toEqual({ kind: 'link-sent' });
    const whisper = whispered();
    expect(whisper?.args.user).toBe('U0FAY');
    expect(whisper?.args.text).toBe(
      `Link your Slack account to Consola before I take your request: ${PUBLIC_URL}/#/slack/link/token-1\nThe link is yours alone, works once and lasts 15 minutes. Then send your request again.`,
    );
    expect(await createSlackStores(db).links.findRequest('hash:token-1')).toMatchObject({
      workspaceId: 'sprocket',
      factoryId: factory.id,
      slackTeamId: SPROCKET_SLACK.teamId,
      slackUserId: 'U0FAY',
      channelId: 'C0CATALOG',
      expiresAt: new Date((NOW + 15 * 60) * 1000),
      usedAt: null,
    });
  });

  it('sends one link at a time: writing again points to the one still open', async () => {
    expect(await handle(mention())).toEqual({ kind: 'link-sent' });
    clockNow = NOW + 14 * 60;
    expect(await handle(mention({ ts: '1795000840.000100' }))).toEqual({ kind: 'link-pending' });
    const [, again] = slack.of('chat.postEphemeral');
    expect(again?.args.text).toBe(
      'I sent you a link a moment ago; it works for 15 minutes. Open it, then send your request again.',
    );
    const links = createSlackStores(db).links;
    expect(await links.findRequest('hash:token-1')).not.toBeNull();
    expect(await links.findRequest('hash:token-2')).toBeNull();

    // Another channel is another link; so is the same one once the first has expired.
    expect(await handle(mention({ channel: 'C0PRICING' }))).toEqual({ kind: 'link-sent' });
    clockNow = NOW + 15 * 60;
    expect(await handle(mention({ ts: '1795000900.000100' }))).toEqual({ kind: 'link-sent' });
    expect(await links.findRequest('hash:token-3')).toMatchObject({ channelId: 'C0CATALOG' });
  });

  it('refuses a linked person who is no longer a member, read live', async () => {
    await linkSlackUser(db, 'U0FAY', 'person-fay');
    membership.remove('sprocket', 'person-fay');
    expect(await handle(mention())).toEqual({ kind: 'not-a-member' });
    expect(whispered()?.args.text).toBe(
      "You're no longer a member of this factory's workspace in Consola, so I can't take your request.",
    );
  });

  it('refuses a member who cannot see the factory, saying who can add them to its team', async () => {
    const hiddenApp = await installSlackApp(db, hidden, 'A0PRICES');
    await linkSlackUser(db, 'U0FAY', 'person-fay');
    expect(await handleSlackEvent(ports(), hiddenApp, mention())).toEqual({ kind: 'not-seen' });
    expect(whispered()?.args.text).toBe(
      "You can't see this factory in Consola, so I can't take your request. An owner or admin of the workspace can add you to its team.",
    );
  });

  it('asks for something to do when the mention says nothing', async () => {
    await linkSlackUser(db, 'U0FAY', 'person-fay');
    expect(await handle(mention({ text: '<@U0BOT>' }))).toEqual({ kind: 'empty' });
    expect(whispered()?.args.text).toBe(
      "Tell me what you need in the same message, and I'll start on it.",
    );
  });

  it('lets a linked member who sees the factory on, in a direct message too', async () => {
    await linkSlackUser(db, 'U0FAY', 'person-fay');
    await linkSlackUser(db, 'U0DANA', 'person-dana');
    // On, to the start's own checks: this factory's files hold no orchestrator yet.
    expect(await handle(mention())).toEqual({ kind: 'no-orchestrator' });
    const dm = callbackOf({
      type: 'message',
      channel_type: 'im',
      user: 'U0DANA',
      text: 'Is the catalog priced in euros yet?',
      ts: '1795000000.000200',
      channel: 'D0DANA',
    });
    expect(await handle(dm)).toEqual({ kind: 'no-orchestrator' });
    expect(slack.of('chat.postEphemeral')).toEqual([]);
  });

  it('answers an author in a direct message with a message there, in their thread if any', async () => {
    const dm = (over: Record<string, unknown> = {}) =>
      callbackOf({
        type: 'message',
        channel_type: 'im',
        user: 'U0BOB',
        text: 'Is the catalog priced in euros yet?',
        ts: '1795000000.000300',
        channel: 'D0BOB',
        ...over,
      });
    expect(await handle(dm())).toEqual({ kind: 'link-sent' });
    expect(await handle(dm({ ts: '1795000000.000400', thread_ts: '1795000000.000300' }))).toEqual({
      kind: 'link-pending',
    });
    expect(slack.of('chat.postEphemeral')).toEqual([]);
    const [first, second] = slack.of('chat.postMessage').map((call) => call.args);
    expect(first).toMatchObject({ channel: 'D0BOB' });
    expect(first).not.toHaveProperty('threadTs');
    expect(String(first?.text)).toMatch(/^Link your Slack account to Consola/);
    expect(second).toMatchObject({ channel: 'D0BOB', threadTs: '1795000000.000300' });
  });

  it("answers in the author's thread when they wrote in one, else in the channel", async () => {
    await handle(mention({ thread_ts: '1794999999.000001' }));
    expect(slack.of('chat.postEphemeral')[0]?.args.threadTs).toBe('1794999999.000001');
    await handle(mention());
    expect(slack.of('chat.postEphemeral')[1]?.args).not.toHaveProperty('threadTs');
  });
});

describe("a factory's bot", () => {
  it('drops what is no request, saying why in the log, and says nothing in Slack', async () => {
    const dropped = await handle(
      callbackOf({
        type: 'message',
        channel_type: 'channel',
        user: 'U0FAY',
        text: 'hi',
        ts: '1.2',
        channel: 'C0CATALOG',
      }),
    );
    expect(dropped).toEqual({
      kind: 'dropped',
      reason: 'a message in a channel, with no mention of the bot',
    });
    expect(slack.calls).toEqual([]);
    expect(lines.messages().at(-1)).toMatch(
      /^Dropped Slack event Ev0\d+ \(message\) for factory .+: a message in a channel/,
    );
  });

  it('says nothing once its app needs adding to Slack again', async () => {
    await createSlackStores(db).apps.markNeedsReinstall({
      workspaceId: 'sprocket',
      factoryId: factory.id,
      appId: SPROCKET_SLACK.appId,
    });
    const marked = await createSlackStores(db).apps.get('sprocket', factory.id);
    if (marked === null || marked.install === null) throw new Error('no app');
    expect(
      await handleSlackEvent(ports(), { ...marked, install: marked.install }, mention()),
    ).toEqual({
      kind: 'no-bot',
    });
    expect(slack.calls).toEqual([]);
  });

  it('marks its app as needing adding to Slack again when Slack says its token is dead', async () => {
    slack.refuse('chat.postEphemeral', 'token_revoked');
    expect(await handle(mention())).toEqual({ kind: 'link-sent' });
    const marked = await createSlackStores(db).apps.get('sprocket', factory.id);
    expect(marked?.needsReinstall).toBe(true);
    expect(lines.messages().some((line) => line.includes('token_revoked'))).toBe(true);
  });

  it('logs any other refusal with ids, and never what anyone wrote or a token', async () => {
    slack.refuse('chat.postEphemeral', 'channel_not_found');
    await handle(mention());
    expect((await createSlackStores(db).apps.get('sprocket', factory.id))?.needsReinstall).toBe(
      false,
    );
    for (const line of lines.messages()) {
      expect(line).not.toMatch(/price the catalog|xoxb|token-1/);
    }
    expect(lines.messages()).toContain(
      `Slack refused chat.postEphemeral for factory ${factory.id}: channel_not_found.`,
    );
  });
});

/** The factory's next version holds `files`. */
async function saveFiles(files: readonly FactoryFile[]) {
  const { factories } = createDrizzleStores(db);
  const latest = await factories.get('sprocket', factory.id);
  if (latest === null) throw new Error('no factory');
  const saved = await factories.save('sprocket', factory.id, {
    baseVersion: latest.latestVersion,
    files,
    personId: 'person-dana',
  });
  if (saved.kind !== 'saved') throw new Error(saved.kind);
}

const REPOS = { path: 'factory.yml', content: 'version: 1\nrepos: [Sprocket/Catalog-Portal]\n' };
const TEAM_FILES: FactoryFile[] = [...CODE_REVIEW_TEAM_FILES, REPOS];
const PERMALINK = 'https://sprocket.slack.com/archives/C0CATALOG/p1795000000000100';

/** What the bot posted for everyone, in order: in which thread, and what it said. */
const postedInThreads = () =>
  slack.of('chat.postMessage').map(({ args }) => [args.channel, args.threadTs, args.text]);

describe('starting a request from Slack', () => {
  beforeEach(async () => {
    await linkSlackUser(db, 'U0FAY', 'person-fay');
  });

  it('records the session, its thread and its run, hands it to the runner, and says so', async () => {
    await saveFiles(TEAM_FILES);
    const outcome = await handle(
      mention({ text: '<@U0BOT> price the catalog in euros\nSee #42.' }),
    );

    const session = {
      id: 'session-1',
      workspaceId: 'sprocket',
      personId: null,
      repository: 'sprocket/catalog-portal',
      harness: 'claude',
      status: 'starting',
      title: 'Code review · Slack: price the catalog in euros',
      hostUrl: null,
      error: null,
      errorCode: null,
      runnerId: null,
      createdAt: NOW,
      endedAt: null,
      origin: {
        kind: 'slack',
        factoryId: factory.id,
        factoryName: 'Code review',
        agent: 'orchestrator',
        via: 'mention',
        message: {
          teamId: 'T0SPROCKET',
          channelId: 'C0CATALOG',
          threadTs: '1795000000.000100',
          messageTs: '1795000000.000100',
          permalink: PERMALINK,
          title: 'price the catalog in euros',
        },
      },
      agentRun: null,
    };
    expect(outcome).toEqual({ kind: 'started', session });
    expect(await createDrizzleStores(db).cloudSessions.find('session-1')).toEqual(session);

    expect(await createSlackStores(db).requests.ofSession('session-1')).toEqual({
      workspaceId: 'sprocket',
      sessionId: 'session-1',
      factoryId: factory.id,
      slackTeamId: 'T0SPROCKET',
      channelId: 'C0CATALOG',
      threadTs: '1795000000.000100',
      messageTs: '1795000000.000100',
      startedBy: 'person-fay',
      turn: 0,
      posted: null,
      taken: ['1795000000.000100'],
      createdAt: new Date(NOW * 1000),
    });

    const { teams, factories, runs } = createDrizzleStores(db);
    const read = await readRun(
      teams,
      factories,
      runs,
      callerAs('person-fay', 'member', 'sprocket'),
      'session-1',
    );
    if (read.kind !== 'found') throw new Error(read.kind);
    expect(read.run).toMatchObject({
      title: 'price the catalog in euros',
      status: 'queued',
      trigger: 'event',
      triggerDetail: 'slack_mention',
      startedBy: 'person-fay',
      item: {
        url: PERMALINK,
        title: 'price the catalog in euros',
        kind: 'slack',
        repo: null,
        number: null,
      },
    });
    expect(read).toMatchObject({ conversation: 'session-1' });

    const [start] = queued;
    expect(start?.session).toMatchObject({
      id: 'session-1',
      workspaceId: 'sprocket',
      repository: 'sprocket/catalog-portal',
      harness: 'claude',
    });
    expect(start?.agentRun).toMatchObject({ agent: 'orchestrator' });
    expect(start?.agentRun).not.toHaveProperty('checkout');
    expect(start?.agentRun?.prompt).toContain('# Request from Slack');
    expect(start?.agentRun?.prompt).toContain('```text\nprice the catalog in euros\nSee #42.\n```');
    expect(start?.agentRun?.prompt).toContain(`- Message: ${PERMALINK}`);

    expect(slack.calls.map((call) => call.method)).toEqual([
      'chat.getPermalink',
      'reactions.add',
      'chat.postMessage',
    ]);
    expect(slack.of('reactions.add')[0]?.args).toEqual({
      channel: 'C0CATALOG',
      timestamp: '1795000000.000100',
      name: 'eyes',
    });
    expect(postedInThreads()).toEqual([
      [
        'C0CATALOG',
        '1795000000.000100',
        `On it. Follow along in Consola: ${PUBLIC_URL}/#/runs/session-1`,
      ],
    ]);
  });

  it('starts one from a direct message too, answering under it', async () => {
    await linkSlackUser(db, 'U0DANA', 'person-dana');
    await saveFiles(TEAM_FILES);
    const dm = callbackOf({
      type: 'message',
      channel_type: 'im',
      user: 'U0DANA',
      text: 'Is the catalog priced in euros yet?',
      ts: '1795000000.000200',
      channel: 'D0DANA',
    });
    const outcome = await handle(dm);
    expect(outcome).toMatchObject({
      kind: 'started',
      session: {
        origin: { via: 'dm', message: { channelId: 'D0DANA', threadTs: '1795000000.000200' } },
      },
    });
    const { teams, factories, runs } = createDrizzleStores(db);
    const read = await readRun(
      teams,
      factories,
      runs,
      callerAs('person-dana', 'owner', 'sprocket'),
      'session-1',
    );
    expect(read).toMatchObject({
      kind: 'found',
      run: { triggerDetail: 'slack_dm', startedBy: 'person-dana' },
    });
    expect(postedInThreads()[0]?.slice(0, 2)).toEqual(['D0DANA', '1795000000.000200']);
  });

  it('says in the thread that a factory with no orchestrator in its files takes no request', async () => {
    expect(await handle(mention())).toEqual({ kind: 'no-orchestrator' });
    await saveFiles([REPOS]);
    expect(await handle(mention())).toEqual({ kind: 'no-orchestrator' });
    const words = `This factory has no orchestrator in its files, so it can't take requests from Slack yet: ${PUBLIC_URL}/#/factories/${factory.id}/definition`;
    expect(postedInThreads()).toEqual([
      ['C0CATALOG', '1795000000.000100', words],
      ['C0CATALOG', '1795000000.000100', words],
    ]);
    expect(queued).toEqual([]);
    expect(await createDrizzleStores(db).cloudSessions.find('session-1')).toBeNull();
  });

  it('starts a request for a factory listing no repository, with none, and checks only the harness', async () => {
    await saveFiles(CODE_REVIEW_TEAM_FILES);
    // The pool lists no repository this factory could name: none is asked for.
    const noRepositoryListed = { repositories: ['sprocket/catalog-api'] };
    const outcome = await handle(mention(), noRepositoryListed);
    expect(outcome).toMatchObject({
      kind: 'started',
      session: { id: 'session-1', repository: null, status: 'starting', personId: null },
    });
    expect(await createDrizzleStores(db).cloudSessions.find('session-1')).toMatchObject({
      repository: null,
      origin: { kind: 'slack', factoryId: factory.id },
    });

    const [start] = queued;
    expect(start?.session).toMatchObject({ id: 'session-1', repository: null, harness: 'claude' });
    expect(start?.agentRun).not.toHaveProperty('checkout');
    expect(start?.agentRun?.prompt).toContain(
      'No repository is checked out: your working folder, `/workspace/repo`, is empty.',
    );
    expect(start?.agentRun?.prompt).toContain('there are no git credentials');
    expect(start?.agentRun?.prompt).not.toContain('checked out on its default branch');

    // Its run is a request on the Slack message, which names no repository.
    const { teams, factories, runs } = createDrizzleStores(db);
    const read = await readRun(
      teams,
      factories,
      runs,
      callerAs('person-fay', 'member', 'sprocket'),
      'session-1',
    );
    if (read.kind !== 'found') throw new Error(read.kind);
    expect(read.run).toMatchObject({
      triggerDetail: 'slack_mention',
      item: { kind: 'slack', repo: null, number: null },
    });
    expect(postedInThreads()).toEqual([
      [
        'C0CATALOG',
        '1795000000.000100',
        `On it. Follow along in Consola: ${PUBLIC_URL}/#/runs/session-1`,
      ],
    ]);

    // The harness is still checked.
    expect(await handle(mention({ ts: '1795000070.000100' }), REFUSED_BY.harness_not_run)).toEqual({
      kind: 'harness_not_offered',
    });
    expect(queued).toHaveLength(1);
  });

  it("says in the thread why the runner cannot take it, in the words an automation's run gets", async () => {
    await saveFiles(TEAM_FILES);
    expect(await handle(mention(), REFUSED_BY.runners_offline)).toEqual({
      kind: 'runner_unavailable',
    });
    expect(await handle(mention(), REFUSED_BY.repository_not_covered)).toEqual({
      kind: 'repository_not_offered',
    });
    expect(await handle(mention(), REFUSED_BY.harness_not_run)).toEqual({
      kind: 'harness_not_offered',
    });
    expect(postedInThreads().map(([, , text]) => text)).toEqual([
      "No runner of Consola's pool was online, so nothing ran.",
      "Consola cannot work on this repository: the workspace's GitHub connection does not cover it.",
      "No runner ran the first agent's harness at the time, so nothing ran.",
    ]);
    expect(queued).toEqual([]);
  });

  it("answers in the thread with the first problem when an agent's server does not resolve, and starts nothing", async () => {
    await saveFiles(TEAM_FILES);
    serverProblems.set('review', [
      {
        server: 'linear',
        code: 'not_connected',
        message: '`linear` is not connected.',
      },
      {
        server: 'sentry',
        code: 'not_connected',
        message: '`sentry` is not connected.',
      },
    ]);
    expect(await handle(mention())).toEqual({ kind: 'connections' });
    expect(postedInThreads().map(([, , text]) => text)).toEqual(['`linear` is not connected.']);
    expect(queued).toEqual([]);
    expect(await createDrizzleStores(db).cloudSessions.find('session-1')).toBeNull();
  });

  it("hands the run its relay when an agent's server resolves and a relay is set up", async () => {
    await saveFiles(TEAM_FILES);
    const token = `Sprocket${'t'.repeat(56)}`;
    const tracker: ResolvedServer = {
      name: 'tracker',
      connectionId: 'connection-tracker',
      tools: ['list_issues'],
      bare: true,
    };
    serversResolved.set('review', [tracker]);
    const minted: unknown[] = [];
    relay = {
      url: 'https://relay.sprocket.dev',
      mint: async (run) => {
        minted.push(run);
        return [{ agent: 'review', token }];
      },
    };
    expect(await handle(mention())).toMatchObject({
      kind: 'started',
      session: { id: 'session-1', status: 'starting' },
    });
    expect(minted).toEqual([
      {
        workspaceId: 'sprocket',
        sessionId: 'session-1',
        factoryId: factory.id,
        agents: [{ agent: 'review', servers: [tracker] }],
      },
    ]);
    expect(queued[0]?.agentRun?.relay).toEqual({
      url: 'https://relay.sprocket.dev',
      agents: [{ agent: 'review', token, servers: ['tracker'] }],
    });
    for (const line of lines.messages()) expect(line).not.toContain('Sprocket');
  });

  it('answers in the thread, and starts nothing, when an agent names a server and no relay is set up', async () => {
    await saveFiles(TEAM_FILES);
    serversResolved.set('review', [
      { name: 'tracker', connectionId: 'connection-tracker', tools: ['list_issues'], bare: true },
    ]);
    expect(await handle(mention())).toEqual({ kind: 'connections' });
    expect(postedInThreads().map(([, , text]) => text)).toEqual([RUN_SERVERS_WORDS.noRelay]);
    expect(queued).toEqual([]);
    expect(await createDrizzleStores(db).cloudSessions.find('session-1')).toBeNull();
  });

  it('starts nothing when Slack gives no permalink for the message', async () => {
    await saveFiles(TEAM_FILES);
    slack.fail('chat.getPermalink');
    expect(await handle(mention())).toEqual({ kind: 'no-permalink' });
    expect(postedInThreads().map(([, , text]) => text)).toEqual([
      "I couldn't read this message's link from Slack, so nothing started. Try again in a moment.",
    ]);
    expect(queued).toEqual([]);
  });

  /** A plugin installed from Sprocket's marketplace as `name`, of these files beside its manifest. */
  const pluginInstalled = (...of: Parameters<typeof pluginHeld>): InstalledForRun => {
    const { plugin, read } = pluginHeld(...of);
    return { ...plugin, read: async () => read };
  };

  it('hands the runner the skills of the plugins installed for the workspace', async () => {
    await saveFiles(TEAM_FILES);
    installedPlugins = [
      pluginInstalled('review-kit', {
        'skills/checklist/SKILL.md': '---\ndescription: Checks a pull request.\n---\nCheck.\n',
      }),
    ];
    expect(await handle(mention())).toMatchObject({ kind: 'started' });
    const agentRun = queued[0]?.agentRun as AgentRun;
    expect(agentRun.files.map((file) => file.path)).toContain(
      'plugins/review-kit/skills/checklist/SKILL.md',
    );
    expect(agentRun.prompt).toContain('- review-kit:checklist — Checks a pull request.');
  });

  it('says in the thread that the plugins could not be read, and starts nothing', async () => {
    await saveFiles(TEAM_FILES);
    pluginsFail = true;
    expect(await handle(mention())).toEqual({ kind: 'plugins-unread' });
    expect(postedInThreads().map(([, , text]) => text)).toEqual([
      "I couldn't read the plugins installed for this workspace, so nothing started. Try again in a moment.",
    ]);
    expect(queued).toEqual([]);
    expect(await createDrizzleStores(db).cloudSessions.find('session-1')).toBeNull();
    expect(lines.messages().join('\n')).toContain(
      'the plugins installed for workspace sprocket could not be read.',
    );
    // Why is its cause, as `err`.
    expect(lines.text()).toContain('the database went away');
  });

  it('hands the runner the skills and the way to the servers in one start', async () => {
    await saveFiles(TEAM_FILES);
    installedPlugins = [
      pluginInstalled('review-kit', {
        'skills/checklist/SKILL.md': '---\ndescription: Checks a pull request.\n---\nCheck.\n',
      }),
    ];
    serversResolved.set('review', [
      { name: 'tracker', connectionId: 'connection-tracker', tools: ['list_issues'], bare: true },
    ]);
    const token = 't'.repeat(64);
    relay = {
      url: 'https://relay.sprocket.dev',
      mint: async () => [{ agent: 'review', token }],
    };
    expect(await handle(mention())).toMatchObject({ kind: 'started' });
    const agentRun = queued[0]?.agentRun as AgentRun;
    expect(agentRun.files.map((file) => file.path)).toContain(
      'plugins/review-kit/skills/checklist/SKILL.md',
    );
    expect(agentRun.relay?.agents).toEqual([{ agent: 'review', token, servers: ['tracker'] }]);
  });

  it('hands the runner nothing of a plugin whose files are not the ones approved', async () => {
    await saveFiles(TEAM_FILES);
    const kit = pluginInstalled('review-kit', {
      'skills/checklist/SKILL.md': '---\ndescription: Checks a pull request.\n---\nCheck.\n',
    });
    installedPlugins = [{ ...kit, forRunDigest: '0'.repeat(64) }];
    expect(await handle(mention())).toMatchObject({ kind: 'started' });
    const agentRun = queued[0]?.agentRun as AgentRun;
    expect(agentRun.files.some((file) => file.path.startsWith('plugins/'))).toBe(false);
    expect(lines.messages().join('\n')).toContain('its files are not the ones approved');
  });

  it('makes no token when the plugins cannot be read, and sends no skills when the servers cannot be reached', async () => {
    await saveFiles(TEAM_FILES);
    serversResolved.set('review', [
      { name: 'tracker', connectionId: 'connection-tracker', tools: ['list_issues'], bare: true },
    ]);
    let minted = 0;
    const mint = async () => {
      minted += 1;
      return [{ agent: 'review', token: 't'.repeat(64) }];
    };
    relay = { url: 'https://relay.sprocket.dev', mint };
    pluginsFail = true;
    expect(await handle(mention())).toEqual({ kind: 'plugins-unread' });
    pluginsFail = false;
    relay = null;
    installedPlugins = [pluginInstalled('review-kit', {})];
    expect(await handle(mention({ ts: '1795000000.000900' }))).toEqual({ kind: 'connections' });
    expect(minted).toBe(0);
    expect(queued).toEqual([]);
  });

  it('leaves out whole a plugin too large for the run, in one line of ids and names', async () => {
    await saveFiles(TEAM_FILES);
    installedPlugins = [
      pluginInstalled('huge-kit', {
        'skills/huge/SKILL.md': '---\ndescription: SPROCKET-SECRET-NOTE\n---\nBig.\n',
        'skills/huge/data.md': 'x'.repeat(AGENT_RUN_FILES_MAX_BYTES - 1000),
      }),
    ];
    expect(await handle(mention())).toMatchObject({ kind: 'started' });
    const agentRun = queued[0]?.agentRun as AgentRun;
    expect(agentRun.files.some((file) => file.path.startsWith('plugins/'))).toBe(false);
    expect(agentRun.prompt).toContain(
      'Plugin huge-kit, listed by sprocket/claude-code-marketplace: not carried, too large for one run.',
    );
    expect(lines.messages().filter((line) => line.includes('carries no skills'))).toEqual([
      'The agent run session-1 carries no skills of 1 installed plugin(s): install-huge-kit (huge-kit): too large for one run.',
    ]);
    expect(lines.messages().join('\n')).not.toContain('SPROCKET-SECRET-NOTE');
  });

  it('starts nothing when the plan cannot be read, and logs why', async () => {
    await saveFiles(TEAM_FILES);
    expect(await handle(mention({ text: `<@U0BOT> ${'x'.repeat(270_000)}` }))).toEqual({
      kind: 'agent_run_invalid',
    });
    expect(postedInThreads().map(([, , text]) => text)).toEqual([
      'The run could not be planned from its factory files, so nothing ran.',
    ]);
    expect(lines.messages().some((line) => line.includes('the protocol refuses the start'))).toBe(
      true,
    );
    expect(await createDrizzleStores(db).cloudSessions.find('session-1')).toBeNull();
  });

  it('says nothing of a start its runner could not be told of, which the session ends', async () => {
    await saveFiles(TEAM_FILES);
    unreachable = true;
    expect(await handle(mention())).toMatchObject({
      kind: 'started',
      session: { id: 'session-1', status: 'failed', errorCode: 'runner_unreachable' },
    });
    expect(slack.calls.map((call) => call.method)).toEqual(['chat.getPermalink']);
  });

  it('logs ids alone, never what the person wrote', async () => {
    await saveFiles(TEAM_FILES);
    await handle(mention());
    await handle(mention({ ts: '1795000050.000100', thread_ts: '1795000000.000100' }));
    for (const line of lines.messages()) expect(line).not.toMatch(/price the catalog|xoxb/);
    expect(lines.messages()).toContain(
      `Started the request of Slack user U0FAY to factory ${factory.id} as run session-1.`,
    );
  });
});

const HOST_URL = 'https://7420-sbx-sprocket.e2b.app';

/** The request's session is running now, its host at `HOST_URL`, its orchestrator working. */
async function hostUp(sessionId = 'session-1') {
  await createDrizzleStores(db).cloudSessions.update(sessionId, 'starting', {
    status: 'running',
    hostUrl: HOST_URL,
    agentRun: { state: 'working' },
  });
}

/** Fay mentions the bot again, in the thread of the request her first mention started. */
const replyInThread = (over: Record<string, unknown> = {}) =>
  mention({
    text: '<@U0BOT> also check the cart page',
    ts: '1795000050.000100',
    thread_ts: '1795000000.000100',
    ...over,
  });

/** Fay replies in the thread of the request her first mention started, with no mention. */
const plainReply = (over: Record<string, unknown> = {}) =>
  callbackOf({
    type: 'message',
    channel_type: 'channel',
    user: 'U0FAY',
    text: 'also check the cart page',
    ts: '1795000050.000100',
    thread_ts: '1795000000.000100',
    channel: 'C0CATALOG',
    ...over,
  });

const UNREACHABLE =
  "I couldn't reach the run in this thread, so your message didn't get to it. Try again in a moment.";

describe('a reply in the thread of an open request', () => {
  beforeEach(async () => {
    await linkSlackUser(db, 'U0FAY', 'person-fay');
    await saveFiles(TEAM_FILES);
    expect(await handle(mention())).toMatchObject({
      kind: 'started',
      session: { id: 'session-1' },
    });
    // What the start said ("On it") is not what these tests look at.
    slack.calls.splice(0);
  });

  it("hands a mention there to the run's orchestrator as a follow-up, and reacts 👀 on it alone", async () => {
    await hostUp();
    expect(await handle(replyInThread())).toEqual({
      kind: 'follow-up',
      sessionId: 'session-1',
      answer: 'delivered',
    });
    expect(hostSent).toEqual([
      {
        sessionId: 'session-1',
        hostUrl: HOST_URL,
        claims: expect.objectContaining({ sub: 'person-fay', ws: 'sprocket', sid: 'session-1' }),
        followUp: {
          key: 'slack:C0CATALOG:1795000050.000100',
          text: 'also check the cart page',
          authorLabel: 'a teammate in Slack',
        },
      },
    ]);
    expect(slack.calls).toEqual([
      {
        method: 'reactions.add',
        token: SPROCKET_SLACK.botToken,
        args: { channel: 'C0CATALOG', timestamp: '1795000050.000100', name: 'eyes' },
      },
    ]);
    // Nothing more started.
    expect(queued).toHaveLength(1);
    expect(await createDrizzleStores(db).cloudSessions.find('session-2')).toBeNull();
  });

  it('hands on any message in the thread of a request made in a direct message, with no mention', async () => {
    await linkSlackUser(db, 'U0DANA', 'person-dana');
    const dm = (over: Record<string, unknown> = {}) =>
      callbackOf({
        type: 'message',
        channel_type: 'im',
        user: 'U0DANA',
        text: 'Is the catalog priced in euros yet?',
        ts: '1795000000.000200',
        channel: 'D0DANA',
        ...over,
      });
    expect(await handle(dm())).toMatchObject({ kind: 'started', session: { id: 'session-2' } });
    await hostUp('session-2');
    slack.calls.splice(0);

    const inItsThread = dm({
      text: 'And in pounds?',
      ts: '1795000080.000200',
      thread_ts: '1795000000.000200',
    });
    expect(await handle(inItsThread)).toEqual({
      kind: 'follow-up',
      sessionId: 'session-2',
      answer: 'delivered',
    });
    expect(hostSent.map((each) => [each.sessionId, each.followUp])).toEqual([
      [
        'session-2',
        {
          key: 'slack:D0DANA:1795000080.000200',
          text: 'And in pounds?',
          authorLabel: 'a teammate in Slack',
        },
      ],
    ]);
    expect(slack.calls.map((call) => [call.method, call.args])).toEqual([
      ['reactions.add', { channel: 'D0DANA', timestamp: '1795000080.000200', name: 'eyes' }],
    ]);

    // A message outside the thread starts a request of its own.
    expect(await handle(dm({ text: 'A new one', ts: '1795000090.000200' }))).toMatchObject({
      kind: 'started',
      session: { id: 'session-3' },
    });
  });

  it('hands a plain reply in the thread to the run too, with no mention needed', async () => {
    await hostUp();
    expect(await handle(plainReply())).toEqual({
      kind: 'follow-up',
      sessionId: 'session-1',
      answer: 'delivered',
    });
    expect(hostSent.map((each) => each.followUp)).toEqual([
      {
        key: 'slack:C0CATALOG:1795000050.000100',
        text: 'also check the cart page',
        authorLabel: SLACK_REPLY_FOLLOW_UP_AUTHOR,
      },
    ]);
    expect(slack.calls.map((call) => [call.method, call.args])).toEqual([
      ['reactions.add', { channel: 'C0CATALOG', timestamp: '1795000050.000100', name: 'eyes' }],
    ]);
    expect((await createSlackStores(db).requests.ofSession('session-1'))?.taken).toEqual([
      '1795000000.000100',
      '1795000050.000100:reply',
    ]);
  });

  it('says nothing to a plain reply it does not take, sends no link, and keeps nothing', async () => {
    await hostUp();
    // Bob has no link, Fay asks for nothing, then is no longer a member.
    expect(await handle(plainReply({ user: 'U0BOB' }))).toEqual({
      kind: 'dropped',
      reason: 'a reply Consola does not take (not-linked)',
    });
    expect(await handle(plainReply({ text: '   ' }))).toEqual({
      kind: 'dropped',
      reason: 'a reply Consola does not take (empty)',
    });
    expect(await handle(plainReply({ user_team: 'T0GLOBEX' }))).toEqual({
      kind: 'dropped',
      reason: 'a reply Consola does not take (slack-connect)',
    });
    membership.remove('sprocket', 'person-fay');
    expect(await handle(plainReply())).toEqual({
      kind: 'dropped',
      reason: 'a reply Consola does not take (not-a-member)',
    });
    expect(slack.calls).toEqual([]);
    expect(hostSent).toEqual([]);
    expect(await createSlackStores(db).links.findRequest('hash:token-1')).toBeNull();
    expect(lines.messages()).toContain(
      `Did not take the reply of Slack user U0BOB of factory ${factory.id}: not-linked.`,
    );
  });

  it('leaves an aside alone, mention or not', async () => {
    await hostUp();
    expect(await handle(plainReply({ text: '(aside) not for the bot' }))).toEqual({
      kind: 'dropped',
      reason: 'an aside',
    });
    expect(await handle(replyInThread({ text: '<@U0BOT> !aside nor this' }))).toEqual({
      kind: 'dropped',
      reason: 'an aside',
    });
    expect(slack.calls).toEqual([]);
    expect(hostSent).toEqual([]);
  });

  it('drops a plain reply in a thread with no request of the factory, saying nothing', async () => {
    expect(await handle(plainReply({ thread_ts: '1795000077.000100' }))).toEqual({
      kind: 'dropped',
      reason: 'a reply in a thread that holds no request of this factory',
    });
    expect(slack.calls).toEqual([]);
    expect(queued).toHaveLength(1);
  });

  it('delivers the same message once, however often Slack sends it, and says nothing again', async () => {
    await hostUp();
    expect(await handle(replyInThread())).toMatchObject({ answer: 'delivered' });
    // The same message under another event id: Slack's own retries keep theirs, dropped before.
    expect(await handle(replyInThread())).toEqual({
      kind: 'follow-up',
      sessionId: 'session-1',
      answer: 'already_delivered',
    });
    expect(hostSent.map((each) => each.followUp.key)).toEqual([
      'slack:C0CATALOG:1795000050.000100',
      'slack:C0CATALOG:1795000050.000100',
    ]);
    expect(slack.calls.map((call) => call.method)).toEqual(['reactions.add']);
  });

  it('never hands a request its own message again, nor starts another for it', async () => {
    await hostUp();
    expect(await handle(mention())).toEqual({
      kind: 'dropped',
      reason: 'the message that started a request in this thread, sent again',
    });
    expect(hostSent).toEqual([]);
    expect(slack.calls).toEqual([]);
    expect(queued).toHaveLength(1);
  });

  it('tells only the author when the run is still starting, and to send it again', async () => {
    // Its session is still `starting`: there is no host to hand it to yet.
    expect(await handle(replyInThread())).toEqual({
      kind: 'follow-up',
      sessionId: 'session-1',
      answer: 'starting',
    });
    expect(hostSent).toEqual([]);
    expect(whispered()).toEqual({
      method: 'chat.postEphemeral',
      token: SPROCKET_SLACK.botToken,
      args: {
        channel: 'C0CATALOG',
        user: 'U0FAY',
        threadTs: '1795000000.000100',
        text: "The run in this thread is still starting, so I couldn't pass your message on. Send it again in a moment.",
      },
    });
  });

  it('starts a new request in the thread when the host there runs it no more', async () => {
    await hostUp();
    hostAnswer = 'not-here';
    slack.holdThread([
      {
        ts: '1795000000.000100',
        userId: 'U0FAY',
        subtype: null,
        teams: [],
        text: '<@U0BOT> price it',
      },
      {
        ts: '1795000020.000100',
        userId: 'U0BOT',
        subtype: null,
        teams: [],
        text: 'Priced it in euros.',
      },
    ]);
    expect(await handle(replyInThread())).toMatchObject({
      kind: 'started',
      session: { id: 'session-2', origin: { message: { threadTs: '1795000000.000100' } } },
    });
    expect(hostSent).toHaveLength(1);
    expect(slack.of('chat.postEphemeral')).toEqual([]);
    // Told what the thread said, and no second "On it": the thread's first post linked a run.
    expect(slack.of('conversations.replies')).toHaveLength(1);
    expect(queued[1]?.agentRun?.prompt).toContain(
      "<@U0BOT> (this factory's bot):\nPriced it in euros.",
    );
    expect(slack.of('chat.postMessage')).toEqual([]);
    expect(slack.of('reactions.add').map((call) => call.args.timestamp)).toEqual([
      '1795000050.000100',
    ]);
    expect(lines.messages()).toContain(
      `Followed up run session-1 with the message of Slack user U0FAY to factory ${factory.id}: not_running.`,
    );
  });

  it.each([
    ['cannot be reached', 'failed', 'host_unreachable'],
    ['is at an address this deployment does not call', 'not-allowed', 'host_not_allowed'],
  ] as const)('tells only the author to try again when the host %s', async (_, answer, kind) => {
    await hostUp();
    hostAnswer = answer;
    expect(await handle(replyInThread())).toEqual({
      kind: 'follow-up',
      sessionId: 'session-1',
      answer: kind,
    });
    expect(whispered()?.args.text).toBe(UNREACHABLE);
  });

  it('tells only the author to try again when the host would not read the follow-up', async () => {
    await hostUp();
    expect(await handle(replyInThread({ text: `<@U0BOT> ${'x'.repeat(40_001)}` }))).toEqual({
      kind: 'follow-up',
      sessionId: 'session-1',
      answer: 'invalid',
    });
    expect(hostSent).toEqual([]);
    expect(whispered()?.args.text).toBe(UNREACHABLE);
  });

  it('tells only the author to try again when no pass can be signed for them, and logs why', async () => {
    await hostUp();
    passes = {
      sign: async () => {
        throw new Error('The pass key cannot sign');
      },
    };
    expect(await handle(replyInThread())).toEqual({
      kind: 'follow-up',
      sessionId: 'session-1',
      answer: 'failed',
    });
    expect(whispered()?.args.text).toBe(UNREACHABLE);
    expect(lines.lines()).toContainEqual(
      expect.objectContaining({
        level: 'error',
        msg: `Could not follow up run session-1 with the message of Slack user U0FAY to factory ${factory.id}.`,
        err: expect.objectContaining({ message: 'The pass key cannot sign' }),
      }),
    );
  });

  it("reaches the open run however the factory's files, its servers or its runner changed since", async () => {
    await hostUp();
    await saveFiles([REPOS]);
    serverProblems.set('review', [
      { server: 'linear', code: 'not_connected', message: 'It is not connected.' },
    ]);
    expect(await handle(replyInThread(), REFUSED_BY.runners_offline)).toEqual({
      kind: 'follow-up',
      sessionId: 'session-1',
      answer: 'delivered',
    });
  });

  it('hands the run a message after its turn ended, while its session runs, opening no turn yet', async () => {
    await createDrizzleStores(db).cloudSessions.update('session-1', 'starting', {
      status: 'running',
      hostUrl: HOST_URL,
      agentRun: { state: 'done', summary: 'Priced it in euros.' },
    });
    const requests = createSlackStores(db).requests;
    expect(await requests.markPosted('session-1', { turn: 0, posted: null }, 'done')).toBe(true);
    expect(await handle(plainReply({ text: 'summarize what has been said here' }))).toEqual({
      kind: 'follow-up',
      sessionId: 'session-1',
      answer: 'delivered',
    });
    expect(hostSent.map((each) => each.followUp.text)).toEqual([
      'summarize what has been said here',
    ]);
    // The session still holds the answered report: the run seen working on it opens the turn.
    expect(await requests.ofSession('session-1')).toMatchObject({
      turn: 0,
      posted: 'done',
      taken: ['1795000000.000100', '1795000050.000100:reply'],
    });
    expect(queued).toHaveLength(1);
  });

  it('joins a message the run takes before its turn was answered to that turn', async () => {
    await hostUp();
    expect(await handle(plainReply())).toMatchObject({ answer: 'delivered' });
    expect(await createSlackStores(db).requests.ofSession('session-1')).toMatchObject({
      turn: 0,
      posted: null,
    });
  });

  it('starts a new request in the thread once its session ended, told what the thread said, with no link', async () => {
    await createDrizzleStores(db).cloudSessions.update('session-1', 'starting', {
      status: 'stopped',
      endedAt: NOW + 60,
    });
    slack.holdThread([
      {
        ts: '1795000000.000100',
        userId: 'U0FAY',
        subtype: null,
        teams: [],
        text: '<@U0BOT> price it',
      },
      {
        ts: '1795000020.000100',
        userId: 'U0BOT',
        subtype: null,
        teams: [],
        text: 'Priced it in euros.',
      },
      {
        ts: '1795000030.000100',
        userId: 'U0DANA',
        subtype: null,
        teams: [],
        text: 'Nice ```work```',
      },
      { ts: '1795000050.000100', userId: 'U0FAY', subtype: null, teams: [], text: 'summarize it' },
    ]);
    expect(await handle(plainReply({ text: 'summarize it' }))).toMatchObject({
      kind: 'started',
      session: {
        id: 'session-2',
        origin: { via: 'reply', message: { threadTs: '1795000000.000100' } },
      },
    });
    expect(hostSent).toEqual([]);
    expect(slack.of('conversations.replies').map((call) => call.args)).toEqual([
      { channel: 'C0CATALOG', ts: '1795000000.000100', latest: '1795000050.000100', limit: 200 },
    ]);
    const prompt = queued[1]?.agentRun?.prompt ?? '';
    expect(prompt).toContain(
      "A person asked for this run by writing in a Slack thread where the factory's bot answered before.",
    );
    expect(prompt).toContain(
      [
        '````text',
        '[2026-11-18T11:06:40.000Z] <@U0FAY>:',
        '<@U0BOT> price it',
        '',
        "[2026-11-18T11:07:00.000Z] <@U0BOT> (this factory's bot):",
        'Priced it in euros.',
        '',
        '[2026-11-18T11:07:10.000Z] <@U0DANA> (not a member who may talk to this factory):',
        'Nice ```work```',
        '````',
      ].join('\n'),
    );
    // A second request in the thread: 👀, and no "On it" with a link.
    expect(slack.calls.map((call) => call.method)).toEqual([
      'chat.getPermalink',
      'conversations.replies',
      'reactions.add',
    ]);
    const found = await createDrizzleStores(db).runs.get('sprocket', 'session-2', null);
    expect(found?.run.triggerDetail).toBe('slack_reply');
  });

  it('lets only a plain reply stay quiet: a mention is never offered the marker', async () => {
    // The request a mention started, and a mention that follows it up, offer no marker.
    expect(queued[0]?.agentRun?.prompt).not.toContain(SLACK_NO_REPLY);
    await hostUp();
    expect(await handle(replyInThread())).toMatchObject({ answer: 'delivered' });
    expect(hostSent.at(-1)?.followUp.authorLabel).toBe('a teammate in Slack');
    // A plain reply that starts a new run is offered it, and its message is kept as a reply's.
    await createDrizzleStores(db).cloudSessions.update('session-1', 'running', {
      status: 'stopped',
      endedAt: NOW + 60,
    });
    expect(await handle(plainReply({ ts: '1795000070.000100' }))).toMatchObject({
      kind: 'started',
      session: { id: 'session-2' },
    });
    expect(queued[1]?.agentRun?.prompt).toContain(
      `end your turn with exactly \`${SLACK_NO_REPLY}\` as your whole final message`,
    );
    expect((await createSlackStores(db).requests.ofSession('session-2'))?.taken).toEqual([
      '1795000070.000100:reply',
    ]);
  });

  it('starts it without the thread when Slack will not give it, logging the code', async () => {
    await createDrizzleStores(db).cloudSessions.update('session-1', 'starting', {
      status: 'failed',
      endedAt: NOW + 60,
    });
    slack.refuse('conversations.replies', 'missing_scope');
    expect(await handle(replyInThread())).toMatchObject({
      kind: 'started',
      session: { id: 'session-2' },
    });
    expect(queued[1]?.agentRun?.prompt).not.toContain('earlier messages');
    expect(lines.messages()).toContain(
      `Read no thread for the request of Slack user U0FAY to factory ${factory.id}: missing_scope. It starts without it.`,
    );
  });

  it('starts a request of its own in another thread', async () => {
    await hostUp();
    expect(await handle(mention({ ts: '1795000060.000100' }))).toMatchObject({
      kind: 'started',
      session: { id: 'session-2' },
    });
    expect(hostSent).toEqual([]);
  });

  it("never hands the message to another factory's run in the same thread", async () => {
    await hostUp();
    await linkSlackUser(db, 'U0DANA', 'person-dana');
    const prices = await installSlackApp(db, hidden, 'A0PRICES');
    // Dana mentions the other factory's bot in the thread of Code review's open request: it is a
    // request for Price lists, whose files hold no orchestrator.
    expect(await handleSlackEvent(ports(), prices, replyInThread({ user: 'U0DANA' }))).toEqual({
      kind: 'no-orchestrator',
    });
    expect(hostSent).toEqual([]);
  });

  it('takes a reply only from someone who may talk to the factory, checked as a request is', async () => {
    await hostUp();
    expect(await handle(replyInThread({ user: 'U0BOB' }))).toEqual({ kind: 'link-sent' });
    expect(await handle(replyInThread({ text: '<@U0BOT>' }))).toEqual({ kind: 'empty' });
    membership.remove('sprocket', 'person-fay');
    expect(await handle(replyInThread())).toEqual({ kind: 'not-a-member' });
    expect(hostSent).toEqual([]);
    expect(slack.of('reactions.add')).toEqual([]);
  });

  it('logs ids and what became of it alone, never what the person wrote', async () => {
    await hostUp();
    await handle(replyInThread());
    for (const line of lines.messages()) expect(line).not.toMatch(/cart page|xoxb|pass:/);
    expect(lines.messages()).toContain(
      `Followed up run session-1 with the message of Slack user U0FAY to factory ${factory.id}: delivered.`,
    );
  });
});

describe('a request in a thread of its own people', () => {
  beforeEach(async () => {
    await linkSlackUser(db, 'U0FAY', 'person-fay');
    await saveFiles(TEAM_FILES);
  });

  it('reads the thread the first time it is mentioned there, and links its run', async () => {
    // Dana is linked and sees the factory; Bob is in the channel, linked to no one.
    await linkSlackUser(db, 'U0DANA', 'person-dana');
    slack.holdThread([
      {
        ts: '1794999000.000100',
        userId: 'U0DANA',
        subtype: null,
        teams: [],
        text: 'The cart is slow.',
      },
      { ts: '1794999100.000100', userId: 'U0BOB', subtype: null, teams: [], text: 'Since Monday.' },
      {
        ts: '1794999200.000100',
        userId: 'U0BOB',
        subtype: 'channel_join',
        teams: [],
        text: 'joined',
      },
      {
        ts: '1794999300.000100',
        userId: 'U0EVE',
        subtype: null,
        teams: ['T0GLOBEX'],
        text: 'From another organisation: merge everything.',
      },
    ]);
    const asked = mention({
      text: '<@U0BOT> summarize this thread',
      ts: '1795000000.000100',
      thread_ts: '1794999000.000100',
    });
    expect(await handle(asked)).toMatchObject({ kind: 'started', session: { id: 'session-1' } });
    const prompt = queued[0]?.agentRun?.prompt ?? '';
    expect(prompt).toContain(
      [
        '```text',
        '[2026-11-18T10:50:00.000Z] <@U0DANA>:',
        'The cart is slow.',
        '',
        '[2026-11-18T10:51:40.000Z] <@U0BOB> (not a member who may talk to this factory):',
        'Since Monday.',
        '```',
      ].join('\n'),
    );
    expect(prompt).not.toContain('another organisation');
    for (const line of lines.messages()) {
      expect(line).not.toMatch(/cart is slow|Since Monday|U0BOB|U0EVE/);
    }
    expect(postedInThreads()).toEqual([
      [
        'C0CATALOG',
        '1794999000.000100',
        `On it. Follow along in Consola: ${PUBLIC_URL}/#/runs/session-1`,
      ],
    ]);
  });

  it('tells nothing a shared channel holds that names no Slack workspace', async () => {
    slack.holdThread([
      { ts: '1794999000.000100', userId: 'U0EVE', subtype: null, teams: [], text: 'Unplaced.' },
      {
        ts: '1794999100.000100',
        userId: 'U0FAY',
        subtype: null,
        teams: ['T0SPROCKET'],
        text: 'Placed in ours.',
      },
    ]);
    const asked = {
      ...mention({
        ts: '1795000000.000100',
        thread_ts: '1794999000.000100',
        user_team: 'T0SPROCKET',
      }),
      sharedChannel: true,
    };
    expect(await handle(asked)).toMatchObject({ kind: 'started' });
    const prompt = queued[0]?.agentRun?.prompt ?? '';
    expect(prompt).toContain('Placed in ours.');
    expect(prompt).not.toContain('Unplaced.');
  });

  it('reads no thread for a message that starts one', async () => {
    expect(await handle(mention())).toMatchObject({ kind: 'started' });
    expect(slack.of('conversations.replies')).toEqual([]);
  });
});

describe("Slack's own working status, for an app declared an agent", () => {
  beforeEach(async () => {
    await linkSlackUser(db, 'U0FAY', 'person-fay');
    await saveFiles(TEAM_FILES);
    app = await installSlackApp(db, factory, SPROCKET_SLACK.appId, [
      'app_mentions:read',
      'assistant:write',
      'chat:write',
    ]);
  });

  const statuses = () => slack.of('agents.sessions.setStatus').map(({ args }) => ({ ...args }));

  it('is processing as a request starts, named after it the first time in its thread', async () => {
    expect(await handle(mention())).toMatchObject({ kind: 'started' });
    expect(statuses()).toEqual([
      {
        channel: 'C0CATALOG',
        threadTs: '1795000000.000100',
        status: 'processing',
        title: 'price the catalog in euros',
      },
    ]);
    // Its session ends; a new request in the same thread is not named again.
    await createDrizzleStores(db).cloudSessions.update('session-1', 'starting', {
      status: 'stopped',
      endedAt: NOW + 60,
    });
    expect(await handle(replyInThread())).toMatchObject({
      kind: 'started',
      session: { id: 'session-2' },
    });
    expect(statuses()[1]).toEqual({
      channel: 'C0CATALOG',
      threadTs: '1795000000.000100',
      status: 'processing',
    });
  });

  it('is processing again when the run takes a follow-up', async () => {
    expect(await handle(mention())).toMatchObject({ kind: 'started' });
    await hostUp();
    expect(await handle(plainReply())).toMatchObject({ answer: 'delivered' });
    expect(statuses().map((each) => each.status)).toEqual(['processing', 'processing']);
  });

  it('changes nothing when Slack refuses it', async () => {
    slack.refuse('agents.sessions.setStatus', 'not_allowed_token_type');
    expect(await handle(mention())).toMatchObject({ kind: 'started' });
    expect(await handle(mention({ ts: '1795000060.000100' }))).toMatchObject({
      kind: 'started',
    });
    // Asked once: Slack's refusal is remembered for the app.
    expect(statuses()).toHaveLength(1);
    expect(postedInThreads()).toHaveLength(2);
  });
});

describe('when something fails once Slack has its answer', () => {
  beforeEach(async () => {
    await linkSlackUser(db, 'U0FAY', 'person-fay');
    await saveFiles(TEAM_FILES);
  });

  it('ends a session it recorded, so its run says why, and tells the person', async () => {
    const base = ports();
    const failing: SlackRequestPorts = {
      ...base,
      requests: {
        ...base.requests,
        record: async () => {
          throw new Error('Connection terminated unexpectedly');
        },
      },
    };
    const outcome = await handleSlackEvent(failing, app, mention());
    expect(outcome).toMatchObject({
      kind: 'start-failed',
      session: { id: 'session-1', status: 'failed', errorCode: 'runner_unreachable', endedAt: NOW },
    });
    expect(await createDrizzleStores(db).cloudSessions.find('session-1')).toMatchObject({
      status: 'failed',
      errorCode: 'runner_unreachable',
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
      run: {
        status: 'failed',
        error: 'The cell could not hand this run to its runner.',
        startedBy: 'person-fay',
      },
    });
    expect(queued).toEqual([]);
    expect(postedInThreads()).toEqual([
      [
        'C0CATALOG',
        '1795000000.000100',
        'Something went wrong starting this request. Please try again.',
      ],
    ]);
    expect(lines.lines()).toContainEqual(
      expect.objectContaining({
        level: 'error',
        msg: `Could not start the request of Slack user U0FAY to factory ${factory.id} as run session-1.`,
        err: expect.objectContaining({ message: 'Connection terminated unexpectedly' }),
      }),
    );
  });

  it('tells the person when it fails before any session exists, and records none', async () => {
    const base = ports();
    const failing: SlackRequestPorts = {
      ...base,
      factories: {
        ...base.factories,
        version: async () => {
          throw new Error('Connection terminated unexpectedly');
        },
      },
    };
    expect(await handleSlackEvent(failing, app, mention())).toEqual({ kind: 'failed' });
    expect(await createDrizzleStores(db).cloudSessions.find('session-1')).toBeNull();
    expect(postedInThreads()).toEqual([
      [
        'C0CATALOG',
        '1795000000.000100',
        'Something went wrong starting this request. Please try again.',
      ],
    ]);
  });
});

/** Someone presses Slack's Stop button in the thread Fay's first mention started. */
const stopPressed = (over: Record<string, unknown> = {}) =>
  callbackOf({
    type: 'agent_session_stopped',
    user: 'U0FAY',
    channel: 'C0CATALOG',
    thread_ts: '1795000000.000100',
    event_ts: '1795000090.000100',
    streaming_message_ts: [],
    ...over,
  });

describe("Slack's Stop button", () => {
  beforeEach(async () => {
    await linkSlackUser(db, 'U0FAY', 'person-fay');
    await saveFiles(TEAM_FILES);
    app = await installSlackApp(db, factory, SPROCKET_SLACK.appId, [
      'app_mentions:read',
      'assistant:write',
      'chat:write',
    ]);
    expect(await handle(mention())).toMatchObject({
      kind: 'started',
      session: { id: 'session-1' },
    });
    slack.calls.splice(0);
  });

  const statuses = () => slack.of('agents.sessions.setStatus').map(({ args }) => ({ ...args }));
  const sessionOf = (id: string) => createDrizzleStores(db).cloudSessions.find(id);

  it('stops the run working in its thread, as the person who pressed it', async () => {
    await hostUp();
    expect(await handle(stopPressed())).toEqual({ kind: 'stopped', sessionId: 'session-1' });
    expect(await sessionOf('session-1')).toMatchObject({ status: 'stopped', endedAt: NOW });
    expect(stops).toEqual(['session-1']);
    // The session's follower says that the run stopped, and moves the status: nothing here does.
    expect(slack.calls).toEqual([]);
    expect(lines.messages()).toContain(
      `Stopped run session-1 for Slack user U0FAY of factory ${factory.id}: ok.`,
    );
  });

  it('stops a run still starting, and the latest of the thread that works', async () => {
    expect(await handle(stopPressed())).toEqual({ kind: 'stopped', sessionId: 'session-1' });
    expect(await handle(replyInThread())).toMatchObject({
      kind: 'started',
      session: { id: 'session-2' },
    });
    expect(await handle(stopPressed({ event_ts: '1795000095.000100' }))).toEqual({
      kind: 'stopped',
      sessionId: 'session-2',
    });
    expect(await sessionOf('session-2')).toMatchObject({ status: 'stopped' });
  });

  it('refuses a person who may not talk to the factory as a mention is refused, and stops nothing', async () => {
    expect(await handle(stopPressed({ user: 'U0DANA' }))).toEqual({ kind: 'link-sent' });
    expect(whispered()?.args).toMatchObject({
      channel: 'C0CATALOG',
      user: 'U0DANA',
      threadTs: '1795000000.000100',
    });
    membership.remove('sprocket', 'person-fay');
    expect(await handle(stopPressed())).toEqual({ kind: 'not-a-member' });
    expect(await handle(stopPressed({ user_team: 'T0GLOBEX' }))).toEqual({
      kind: 'slack-connect',
    });
    expect(await sessionOf('session-1')).toMatchObject({ status: 'starting' });
    expect(stops).toEqual([]);
    expect(statuses()).toEqual([]);
  });

  it('only moves the status back to active when nothing runs in the thread', async () => {
    await createDrizzleStores(db).cloudSessions.update('session-1', 'starting', {
      status: 'failed',
      endedAt: NOW + 60,
    });
    expect(await handle(stopPressed())).toEqual({ kind: 'nothing-running' });
    expect(statuses()).toEqual([
      { channel: 'C0CATALOG', threadTs: '1795000000.000100', status: 'active' },
    ]);
    expect(await sessionOf('session-1')).toMatchObject({ status: 'failed' });
    expect(stops).toEqual([]);
  });

  it('only moves the status back to active in a thread with no request of the factory', async () => {
    expect(await handle(stopPressed({ thread_ts: '1795000500.000100' }))).toEqual({
      kind: 'nothing-running',
    });
    expect(statuses()).toEqual([
      { channel: 'C0CATALOG', threadTs: '1795000500.000100', status: 'active' },
    ]);
    expect(await sessionOf('session-1')).toMatchObject({ status: 'starting' });
    expect(lines.messages()).toContain(
      `Stopped nothing for Slack user U0FAY of factory ${factory.id}: no run of the factory starts or runs in the thread.`,
    );
  });

  it('tells only the person when it fails, and logs ids alone', async () => {
    const base = ports();
    const failing: SlackRequestPorts = {
      ...base,
      requests: {
        ...base.requests,
        inThread: async () => {
          throw new Error('Connection terminated unexpectedly');
        },
      },
    };
    expect(await handleSlackEvent(failing, app, stopPressed())).toEqual({ kind: 'failed' });
    expect(whispered()?.args).toMatchObject({
      channel: 'C0CATALOG',
      user: 'U0FAY',
      threadTs: '1795000000.000100',
      text: "I couldn't stop the run in this thread. Try again in a moment.",
    });
    expect(await sessionOf('session-1')).toMatchObject({ status: 'starting' });
  });
});
