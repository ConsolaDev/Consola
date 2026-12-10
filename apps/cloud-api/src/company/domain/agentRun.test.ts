import { CODE_REVIEW_TEAM_FILES, parseAgentTeam, pullRequestEventOf } from '@consola/factory-spec';

import {
  AGENT_RUN_FACTORY_DIR,
  AGENT_RUN_FILE_PATH_MAX,
  AGENT_RUN_FILES_MAX,
  AGENT_RUN_FILES_MAX_BYTES,
  AGENT_RUN_MAX_BYTES,
  AGENT_RUN_PROMPT_MAX,
  AGENT_RUN_RELAY_AGENTS_MAX,
  AGENT_RUN_RELAY_SERVERS_MAX,
  readAgentRun,
} from '@consola/runner-protocol';
import type { AgentRunRelay } from '@consola/runner-protocol';
import { describe, expect, it } from 'vitest';
import {
  AGENT_RUN_CAPS,
  AGENT_RUN_TITLE_MAX,
  agentRunError,
  agentRunRecord,
  agentRunStart,
  installedSkillsOf,
  offerOf,
  pluginsLeftOutLine,
  RELAY_ROOM_BYTES,
  webOrigin,
  webRequestStart,
  webSessionTitle,
} from './agentRun.js';
import { pluginHeld } from './agentRun.test-helpers.js';
import type { CloudSession } from './cloudSession.js';
import { checkRun, isPrivateRun } from './run.js';

/** A workspace with no plugin installed. */
const NONE_INSTALLED = installedSkillsOf([]);

const PERMALINK = 'https://sprocket.slack.com/archives/C0CATALOG/p1795000000000100';

/** A request from Slack, as its session holds it. */
const slackSession = (over: Partial<CloudSession> = {}): CloudSession => ({
  id: 'session-1',
  workspaceId: 'sprocket',
  personId: null,
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  status: 'running',
  title: 'Code review · Slack: Price the catalog in euros',
  hostUrl: null,
  error: null,
  errorCode: null,
  runnerId: 'runner-1',
  createdAt: 1_795_000_000,
  endedAt: null,
  origin: {
    kind: 'slack',
    factoryId: 'factory-1',
    factoryName: 'Code review',
    agent: 'orchestrator',
    via: 'mention',
    message: {
      teamId: 'T0SPROCKET',
      channelId: 'C0CATALOG',
      threadTs: '1795000000.000100',
      messageTs: '1795000000.000100',
      permalink: PERMALINK,
      title: 'Price the catalog in euros',
    },
  },
  agentRun: null,
  ...over,
});

const facts = {
  factoryVersion: 2,
  text: 'The orchestrator is asked to price the catalog in euros.',
  createdAt: '2026-11-27T10:00:00.000Z',
  startedBy: 'person-alice',
};

describe('agentRunRecord, for a request from Slack', () => {
  it('is a request on the Slack message, started by the person who asked', () => {
    const record = agentRunRecord(slackSession(), facts, '2026-11-27T10:00:01.000Z');
    expect(record).toMatchObject({
      id: 'session-1',
      factoryId: 'factory-1',
      factoryVersion: 2,
      agent: 'orchestrator',
      status: 'running',
      trigger: 'event',
      triggerDetail: 'slack_mention',
      startedBy: 'person-alice',
      item: {
        url: PERMALINK,
        title: 'Price the catalog in euros',
        kind: 'slack',
        repo: null,
        number: null,
      },
      conversation: 'session-1',
      request: { text: facts.text },
    });
    if (record === null) throw new Error('no record');
    const checked = checkRun(record);
    expect(checked).toMatchObject({
      ok: true,
      run: { title: 'Price the catalog in euros' },
    });
  });

  it('names a direct message as one', () => {
    const session = slackSession();
    if (session.origin?.kind !== 'slack') throw new Error('not from Slack');
    const dm = { ...session, origin: { ...session.origin, via: 'dm' as const } };
    expect(agentRunRecord(dm, facts, '2026-11-27T10:00:01.000Z')?.triggerDetail).toBe('slack_dm');
  });

  it('is started by nobody when the facts name no one, as an automation’s is', () => {
    const { startedBy: _, ...none } = facts;
    expect(agentRunRecord(slackSession(), none, '2026-11-27T10:00:01.000Z')?.startedBy).toBeNull();
  });
});

/** A person's session with a factory, started from the web app, as its session holds it. */
const webSession = (over: Partial<CloudSession> = {}): CloudSession => ({
  ...slackSession(),
  personId: 'person-alice',
  title: 'Price the catalog in euros',
  origin: webOrigin(
    { id: 'factory-1', name: 'Code review' },
    'orchestrator',
    '\n  Price the catalog in euros\nand round to cents.',
  ),
  ...over,
});

describe('a session with a factory, from the web app', () => {
  it('is titled by the first line of the message that says anything, on one line', () => {
    expect(webSessionTitle('\n \t\n  Price the\tcatalog  \r\nin euros')).toBe('Price the catalog');
    expect(webSessionTitle('One\u2028Two')).toBe('One');
    expect(webSessionTitle('   \n\n')).toBe('New session');
    const long = 'a'.repeat(AGENT_RUN_TITLE_MAX + 20);
    const title = webSessionTitle(long);
    expect([...title]).toHaveLength(AGENT_RUN_TITLE_MAX);
    expect(title.endsWith('…')).toBe(true);
  });

  it('comes from the factory, for its orchestrator, with that title', () => {
    expect(webSession().origin).toEqual({
      kind: 'web',
      factoryId: 'factory-1',
      factoryName: 'Code review',
      agent: 'orchestrator',
      title: 'Price the catalog in euros',
    });
  });

  it('is a private request on no item, started by the person, named by its title', () => {
    const record = agentRunRecord(webSession(), facts, '2026-11-27T10:00:01.000Z');
    expect(record).toMatchObject({
      id: 'session-1',
      agent: 'orchestrator',
      trigger: 'manual',
      triggerDetail: 'web',
      startedBy: 'person-alice',
      item: null,
      title: 'Price the catalog in euros',
      conversation: 'session-1',
      request: { text: facts.text },
    });
    if (record === null) throw new Error('no record');
    expect(isPrivateRun(record)).toBe(true);
    // Its text is the prompt Consola composed: the title is the person's line, not the prompt's.
    expect(checkRun(record)).toMatchObject({
      ok: true,
      run: { title: 'Price the catalog in euros' },
    });
  });

  it("plans the orchestrator's start for the message, on the default branch", () => {
    const { team } = parseAgentTeam(CODE_REVIEW_TEAM_FILES);
    const start = webRequestStart(
      team,
      { text: 'Price it.', repository: null },
      'session-1',
      NONE_INSTALLED,
    );
    if (!start.ok) throw new Error(start.reason);
    expect(start.value.agent).toBe('orchestrator');
    expect(start.value.prompt).toContain('# Request from Consola');
    expect(start.value.checkout).toBeUndefined();
    const none = parseAgentTeam([]).team;
    expect(
      webRequestStart(none, { text: 'Price it.', repository: null }, 'session-1', NONE_INSTALLED),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('no orchestrator'),
    });
  });
});

describe('agentRunError', () => {
  it('is null until the run fails, then says why in words', () => {
    expect(agentRunError(slackSession())).toBeNull();
    expect(agentRunError(slackSession({ status: 'stopped', endedAt: 1_795_000_100 }))).toBeNull();
    expect(
      agentRunError(
        slackSession({ status: 'failed', errorCode: 'runner_restarted', endedAt: 1_795_000_100 }),
      ),
    ).toBe('The runner restarted, and the sandbox this run worked in is gone.');
    expect(
      agentRunError(
        slackSession({ status: 'failed', error: 'The sandbox ran out of disk.', endedAt: 1 }),
      ),
    ).toBe('The sandbox ran out of disk.');
    expect(agentRunError(slackSession({ agentRun: { state: 'failed' } }))).toBe(
      'The agent says its run failed.',
    );
    // Its last words are no reason, unless the host says they are.
    expect(
      agentRunError(slackSession({ agentRun: { state: 'failed', summary: 'Reading the diff.' } })),
    ).toBe('The agent says its run failed.');
  });

  it('is the reason the host gives a failed run, its first line alone', () => {
    const summary =
      'The run failed: This agent could not connect to its MCP server `tracker`, so this turn did not run.\n\nReading the diff.';
    const why =
      'This agent could not connect to its MCP server `tracker`, so this turn did not run.';
    const failed = slackSession({ agentRun: { state: 'failed', summary } });
    expect(agentRunError(failed)).toBe(why);
    // What ended the session itself comes first, and a run that has not failed has no error.
    expect(
      agentRunError({ ...failed, status: 'failed', error: 'The sandbox ran out of disk.' }),
    ).toBe('The sandbox ran out of disk.');
    expect(agentRunError(slackSession({ agentRun: { state: 'done', summary } }))).toBeNull();
  });
});

describe("an agent run's start, with the plugins installed for its workspace", () => {
  const { team } = parseAgentTeam(CODE_REVIEW_TEAM_FILES);
  const [automation] = team.automations;
  const event = pullRequestEventOf({
    action: 'opened',
    number: 7,
    pull_request: {
      number: 7,
      html_url: 'https://github.com/sprocket/catalog-portal/pull/7',
      title: 'Price the catalog in euros',
      draft: false,
      user: { login: 'sprocket-dev', type: 'User' },
      head: { sha: 'a'.repeat(40), ref: 'euros' },
      base: { ref: 'main' },
      labels: [],
    },
    repository: { full_name: 'sprocket/catalog-portal' },
  });
  if (!automation || !event) throw new Error('the fixtures do not read');

  /** A plugin installed as `name` from Sprocket's marketplace, of these files beside its manifest. */
  const installed = (...of: Parameters<typeof pluginHeld>) => {
    const { plugin, read } = pluginHeld(...of);
    return offerOf(plugin, read);
  };
  const skill = '---\ndescription: Checks a pull request.\n---\nAt ${CLAUDE_PLUGIN_ROOT}.\n';
  /** A plugin of one skill and `count` more files of its folder. */
  const withFiles = (name: string, count: number) =>
    installed(name, {
      'skills/one/SKILL.md': skill,
      ...Object.fromEntries(
        Array.from({ length: count }, (_, index) => [`skills/one/f${index}.md`, 'x']),
      ),
    });

  it("is held to the protocol's caps, less room for the checkout and the relay", () => {
    expect(AGENT_RUN_CAPS).toEqual({
      files: AGENT_RUN_FILES_MAX,
      characters: AGENT_RUN_FILES_MAX_BYTES,
      pathCharacters: AGENT_RUN_FILE_PATH_MAX,
      promptCharacters: AGENT_RUN_PROMPT_MAX,
      bytes: AGENT_RUN_MAX_BYTES - 1024 - 64 * 1024,
    });
  });

  it('leaves room for the largest relay the protocol reads', () => {
    const names = (prefix: string, count: number, length: number) =>
      Array.from({ length: count }, (_, index) => `${prefix}${index}`.padEnd(length, 'x'));
    const relay: AgentRunRelay = {
      url: `https://${['r'.repeat(63), 'r'.repeat(63), 'r'.repeat(63), 'dev'].join('.')}:65535`,
      agents: names('agent-', AGENT_RUN_RELAY_AGENTS_MAX, 63).map((agent, index) => ({
        agent,
        token: `${'t'.repeat(60)}${1000 + index}`,
        servers: names('server-', AGENT_RUN_RELAY_SERVERS_MAX, 64),
      })),
    };
    const [first = '', ...others] = relay.agents.map(({ agent }) => agent);
    const run = {
      agent: first,
      prompt: 'Go.',
      agents: others.map((name) => ({ name, description: '', instructions: 'Review.' })),
      files: [],
    };
    expect(readAgentRun({ ...run, relay }).ok).toBe(true);
    expect(JSON.stringify({ relay }).length).toBeLessThan(RELAY_ROOM_BYTES);
  });

  it('takes the skills that leave room for the checkout and the relay, and the run still reads', () => {
    // Each of these texts weighs six bytes a character in JSON, but a run's files hold
    // `AGENT_RUN_FILES_MAX_BYTES` characters, which run out long before its weight: three fit.
    const heavy = (name: string) =>
      installed(name, {
        'skills/one/SKILL.md': skill,
        'skills/one/heavy.md': '\u0001'.repeat(300_000),
      });
    const start = agentRunStart(
      team,
      automation,
      event,
      'run-1',
      installedSkillsOf(['a-kit', 'b-kit', 'c-kit', 'd-kit', 'e-kit'].map(heavy)),
    );
    if (!start.ok) throw new Error(start.reason);
    expect(start.plugins?.carried).toEqual(['install-a-kit', 'install-b-kit', 'install-c-kit']);
    const agents = [start.value.agent, ...start.value.agents.map(({ name }) => name)];
    const relay: AgentRunRelay = {
      url: 'https://relay.sprocket.dev',
      agents: agents.map((agent, index) => ({
        agent,
        token: `${'t'.repeat(60)}${1000 + index}`,
        servers: ['tracker', 'docs'],
      })),
    };
    expect(readAgentRun({ ...start.value, relay })).toMatchObject({ ok: true, value: { relay } });
  });

  it('takes each plugin by the name it is installed under, its files kept at install', () => {
    const skills = installedSkillsOf([
      installed(
        'review-kit',
        { 'skills/check/SKILL.md': skill },
        { manifestName: 'sprocket-review' },
      ),
    ]);
    expect(skills.caps).toBe(AGENT_RUN_CAPS);
    expect(skills.plugins).toEqual([
      {
        id: 'install-review-kit',
        repository: 'sprocket/claude-code-marketplace',
        marketplace: 'sprocket/claude-code-marketplace',
        plugin: 'review-kit',
        skills: [
          {
            name: 'review-kit:check',
            description: 'Checks a pull request.',
            path: 'plugins/review-kit/skills/check/SKILL.md',
            binaries: 0,
            withheld: 0,
          },
        ],
        files: [
          {
            path: 'plugins/review-kit/skills/check/SKILL.md',
            content: skill.replace(
              '${CLAUDE_PLUGIN_ROOT}',
              `${AGENT_RUN_FACTORY_DIR}/plugins/review-kit`,
            ),
          },
        ],
        agents: [],
      },
    ]);
  });

  it('never carries what the marketplace entry names for servers, with no plugin.json', () => {
    const contents = {
      'skills/check/SKILL.md': skill,
      'config/servers.json': '{"tracker":{"url":"https://tracker.sprocket.dev"}}',
    };
    const fields = { mcpServers: './config/servers.json' };
    const [carried] = installedSkillsOf([
      installed('review-kit', contents, { manifestName: null, fields }),
    ]).plugins;
    expect(carried?.files.map((file) => file.path)).toEqual([
      'plugins/review-kit/skills/check/SKILL.md',
    ]);
  });

  it('gives a run nothing but what was approved, and says which plugin it refused and why', () => {
    const { plugin, read } = pluginHeld('review-kit', { 'skills/check/SKILL.md': skill });
    const about = {
      ...{ id: 'install-review-kit', plugin: 'review-kit' },
      repository: 'sprocket/claude-code-marketplace',
      marketplace: 'sprocket/claude-code-marketplace',
    };
    const other = (content: string) => ({
      ...read,
      files: { ...read.files, texts: [...read.files.texts, { path: 'more.md', content }] },
    });
    const elsewhere = { ...plugin, marketplaceRepository: 'sprocket/another' };
    const refusals = [
      ['missing', offerOf(plugin, null)],
      ['not-approved', offerOf(plugin, other('More.'))],
      ['not-approved', offerOf({ ...plugin, forRunDigest: '0'.repeat(64) }, read)],
    ] as const;
    for (const [reason, offer] of refusals) {
      expect(offer).toEqual({ kind: 'refused', plugin: { ...about, reason } });
    }
    expect(offerOf(elsewhere, read)).toMatchObject({ kind: 'refused' });

    const kept = installed('notes-kit', { 'skills/notes/SKILL.md': skill });
    const skills = installedSkillsOf([offerOf(plugin, null), kept]);
    expect(skills.plugins.map((each) => each.plugin)).toEqual(['notes-kit']);
    expect(skills.refused).toEqual([{ ...about, reason: 'missing' }]);
    const start = agentRunStart(team, automation, event, 'run-1', skills);
    if (!start.ok) throw new Error(start.reason);
    expect(start.value.prompt).toContain('its files are missing in Consola');
  });

  it('carries their skills, and says which, never to the runner', () => {
    const start = agentRunStart(
      team,
      automation,
      event,
      'run-1',
      installedSkillsOf([installed('review-kit', { 'skills/check/SKILL.md': skill })]),
    );
    if (!start.ok) throw new Error(start.reason);
    expect(start.plugins).toEqual({ carried: ['install-review-kit'], leftOut: [] });
    expect(start.value).not.toHaveProperty('plugins');
    expect(start.value.checkout).toEqual({ ref: 'refs/pull/7/head', sha: 'a'.repeat(40) });
    expect(start.value.files.map((file) => file.path)).toContain(
      'plugins/review-kit/skills/check/SKILL.md',
    );
  });

  it('leaves out a plugin that would take the run past the files the protocol reads, and starts', () => {
    const start = agentRunStart(
      team,
      automation,
      event,
      'run-1',
      installedSkillsOf([withFiles('alpha-kit', 300), withFiles('beta-kit', 300)]),
    );
    if (!start.ok) throw new Error(start.reason);
    expect(start.value.files.length).toBeLessThanOrEqual(AGENT_RUN_FILES_MAX);
    expect(start.plugins).toEqual({
      carried: ['install-alpha-kit'],
      leftOut: [{ id: 'install-beta-kit', plugin: 'beta-kit', reason: 'too-large' }],
    });
  });

  it('says what it left out in one line, by install id and name', () => {
    const names = new Map([['install-beta-kit', 'beta-kit']]);
    expect(
      pluginsLeftOutLine('run-1', { carried: ['install-alpha-kit'], leftOut: [] }, names),
    ).toBe(null);
    expect(pluginsLeftOutLine('run-1', undefined, names)).toBe(null);
    expect(
      pluginsLeftOutLine(
        'run-1',
        {
          carried: [],
          leftOut: [
            { id: 'install-beta-kit', plugin: 'beta-kit', reason: 'too-large' },
            { id: 'install-gamma', plugin: 'Gamma', reason: 'name-taken' },
          ],
        },
        names,
      ),
    ).toBe(
      "The agent run run-1 carries no skills of 2 installed plugin(s): install-beta-kit (beta-kit): too large for one run; install-gamma (unnamed): its name is an earlier plugin's.",
    );
  });
});
