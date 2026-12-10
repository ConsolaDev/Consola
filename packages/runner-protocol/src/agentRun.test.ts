import { describe, expect, it } from 'vitest';
import {
  AGENT_RUN_FILE_PATH_MAX,
  AGENT_RUN_FILES_MAX,
  AGENT_RUN_FILES_MAX_BYTES,
  AGENT_RUN_MAX_BYTES,
  AGENT_RUN_PROMPT_MAX,
  AGENT_RUN_RELAY_AGENTS_MAX,
  AGENT_RUN_RELAY_SERVERS_MAX,
  AGENT_RUN_SUMMARY_MAX,
  readAgentRun,
  readAgentRunReport,
} from './agentRun.js';
import type { AgentRun } from './agentRun.js';
import { readCellMessage, SESSION_CLAIM_MAX_BYTES } from './messages.js';

/** What the other side really sends: the value after `JSON.stringify` and `JSON.parse`. */
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const review = {
  name: 'review',
  description: 'Reviews a pull request.',
  instructions: 'You review pull requests for Sprocket.',
  model: 'claude-sonnet-5',
};
const run = {
  agent: 'orchestrator',
  prompt: 'Review pull request 7 of sprocket/catalog-portal.',
  model: 'claude-opus-5-5',
  checkout: { ref: 'refs/pull/7/head', sha: 'a'.repeat(40) },
  agents: [review, { name: 'tests', description: '', instructions: 'You run the tests.' }],
  files: [
    { path: 'factory.yml', content: 'version: 1\n' },
    { path: 'agents/review.md', content: '# Review\n' },
  ],
};
const report = {
  state: 'working',
  summary: 'Dispatched the review.',
  agents: [{ id: 'conversation-1', agent: 'review', status: 'done', summary: 'Looks good.' }],
};

describe('readAgentRun', () => {
  it('reads an agent run as it was sent', () => {
    expect(readAgentRun(wire(run))).toEqual({ ok: true, value: run });
  });

  it('reads one with only what it needs', () => {
    const bare = { agent: 'orchestrator', prompt: 'Go.', agents: [], files: [] };
    expect(readAgentRun(wire(bare))).toEqual({ ok: true, value: bare });
  });

  it('reads a branch ref and the caps themselves', () => {
    const value = {
      ...run,
      prompt: 'p'.repeat(AGENT_RUN_PROMPT_MAX),
      checkout: {
        ref: 'refs/heads/feature/cart.v2_x',
        sha: '0123456789abcdef0123456789abcdef01234567',
      },
      files: [{ path: 'big.md', content: 'x'.repeat(AGENT_RUN_FILES_MAX_BYTES) }],
    };
    expect(readAgentRun(wire(value)).ok).toBe(true);
  });

  const agents = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ ...review, name: `agent-${index}` }));
  const files = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ path: `f/${index}.md`, content: '' }));

  it.each([
    ['not an object', 'orchestrator'],
    ['an array', [run]],
    ['no agent', { ...run, agent: undefined }],
    ['no prompt', { ...run, prompt: undefined }],
    ['no agents', { ...run, agents: undefined }],
    ['no files', { ...run, files: undefined }],
    ['an unknown field', { ...run, token: 'x' }],
    ['an agent name with capitals', { ...run, agent: 'Orchestrator' }],
    ['an agent name starting with a dash', { ...run, agent: '-orchestrator' }],
    ['an agent name too long', { ...run, agent: `a${'b'.repeat(63)}` }],
    ['an empty prompt', { ...run, prompt: '' }],
    ['a prompt too long', { ...run, prompt: 'p'.repeat(AGENT_RUN_PROMPT_MAX + 1) }],
    ['a model with a space', { ...run, model: 'claude opus' }],
    ['a model starting with a dot', { ...run, model: '.claude' }],
    ['a model too long', { ...run, model: `m${'x'.repeat(128)}` }],
    ['a checkout without a sha', { ...run, checkout: { ref: 'refs/pull/7/head' } }],
    ['a checkout with an unknown field', { ...run, checkout: { ...run.checkout, x: 1 } }],
    [
      'a checkout ref that is a tag',
      { ...run, checkout: { ...run.checkout, ref: 'refs/tags/v1' } },
    ],
    ['a pull ref numbered 0', { ...run, checkout: { ...run.checkout, ref: 'refs/pull/0/head' } }],
    ['a pull ref of a merge', { ...run, checkout: { ...run.checkout, ref: 'refs/pull/7/merge' } }],
    ['a branch ref with ..', { ...run, checkout: { ...run.checkout, ref: 'refs/heads/a/../b' } }],
    ['a branch ref with a space', { ...run, checkout: { ...run.checkout, ref: 'refs/heads/a b' } }],
    ['a short sha', { ...run, checkout: { ...run.checkout, sha: 'a'.repeat(39) } }],
    ['an uppercase sha', { ...run, checkout: { ...run.checkout, sha: 'A'.repeat(40) } }],
    ['agents not a list', { ...run, agents: review }],
    ['more than 32 agents', { ...run, agents: agents(33) }],
    ['an agent named twice', { ...run, agents: [review, review] }],
    ['an agent with a bad name', { ...run, agents: [{ ...review, name: 'Review' }] }],
    ['an agent with two colons', { ...run, agents: [{ ...review, name: 'a:b:c' }] }],
    ['an agent with a leading colon', { ...run, agents: [{ ...review, name: ':review' }] }],
    ['an agent with a trailing colon', { ...run, agents: [{ ...review, name: 'review:' }] }],
    ['an agent with a dash after colon', { ...run, agents: [{ ...review, name: 'kit:-review' }] }],
    ['an agent with an unknown field', { ...run, agents: [{ ...review, tools: [] }] }],
    ['an agent without a description', { ...run, agents: [{ ...review, description: undefined }] }],
    [
      'an agent description too long',
      { ...run, agents: [{ ...review, description: 'd'.repeat(1001) }] },
    ],
    ['an agent with empty instructions', { ...run, agents: [{ ...review, instructions: '' }] }],
    [
      'agent instructions too long',
      { ...run, agents: [{ ...review, instructions: 'i'.repeat(AGENT_RUN_PROMPT_MAX + 1) }] },
    ],
    ['an agent with a bad model', { ...run, agents: [{ ...review, model: 'a b' }] }],
    ['files not a list', { ...run, files: 'factory.yml' }],
    ['more than 512 files', { ...run, files: files(513) }],
    ['a file named twice', { ...run, files: [run.files[0], run.files[0]] }],
    ['a file with an unknown field', { ...run, files: [{ path: 'a', content: '', mode: 7 }] }],
    ['a file without content', { ...run, files: [{ path: 'a' }] }],
    ['an absolute path', { ...run, files: [{ path: '/etc/passwd', content: '' }] }],
    ['a path climbing out', { ...run, files: [{ path: 'agents/../../x', content: '' }] }],
    ['a path with a . segment', { ...run, files: [{ path: './factory.yml', content: '' }] }],
    ['a path with an empty segment', { ...run, files: [{ path: 'agents//x', content: '' }] }],
    ['a path ending in /', { ...run, files: [{ path: 'agents/', content: '' }] }],
    ['an empty path', { ...run, files: [{ path: '', content: '' }] }],
    ['a path with a backslash', { ...run, files: [{ path: String.raw`agents\x`, content: '' }] }],
    ['a path with a control character', { ...run, files: [{ path: 'a\nb', content: '' }] }],
    ['a path too long', { ...run, files: [{ path: 'p'.repeat(301), content: '' }] }],
    [
      'files too large together',
      {
        ...run,
        files: [
          { path: 'a', content: 'x'.repeat(AGENT_RUN_FILES_MAX_BYTES) },
          { path: 'b', content: 'x' },
        ],
      },
    ],
  ])('refuses %s', (_name, value) => {
    expect(readAgentRun(wire(value)).ok).toBe(false);
  });

  it('reads 32 agents including namespaced <plugin>:<agent> identifiers', () => {
    const namespaced = { ...review, name: 'review-kit:reviewer' };
    const many = [namespaced, ...agents(31)];
    const result = readAgentRun(
      wire({
        ...run,
        agents: many,
        relay: {
          url: 'https://relay.sprocket.dev',
          agents: [{ agent: 'review-kit:reviewer', token: 't'.repeat(64), servers: ['tracker'] }],
        },
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.agents).toHaveLength(32);
      expect(result.value.agents[0]?.name).toBe('review-kit:reviewer');
    }
  });

  it('reads 512 files, each with a path of 300 characters', () => {
    const many = Array.from({ length: AGENT_RUN_FILES_MAX }, (_, index) => ({
      path: `plugins/review-kit/${String(index).padStart(3, '0')}${'p'.repeat(AGENT_RUN_FILE_PATH_MAX - 22)}`,
      content: '',
    }));
    expect(many[0]?.path).toHaveLength(AGENT_RUN_FILE_PATH_MAX);
    expect(readAgentRun(wire({ ...run, files: many })).ok).toBe(true);
  });

  it('names the field in a reason and never what it held', () => {
    const read = readAgentRun(
      wire({ ...run, files: [{ path: '/hunter2-secret', content: 'hunter2-content' }] }),
    );
    expect(read).toEqual({ ok: false, reason: expect.stringContaining('path') });
    expect(JSON.stringify(read)).not.toContain('hunter2');
    const prompt = readAgentRun(wire({ ...run, agent: 'Hunter2' }));
    expect(prompt).toEqual({ ok: false, reason: expect.stringContaining('agent') });
    expect(JSON.stringify(prompt)).not.toContain('Hunter2');
  });
});

describe("an agent run's relay", () => {
  const token = `Hunter2${'t'.repeat(57)}`;
  const other = `Hunter2${'r'.repeat(57)}`;
  const relay = {
    url: 'https://relay.sprocket.dev',
    agents: [
      { agent: 'orchestrator', token, servers: ['tracker'] },
      { agent: 'review', token: other, servers: ['tracker', 'docs-2'] },
    ],
  };
  const withRelay = (change: object) => ({ ...run, relay: { ...relay, ...change } });
  const withAgent = (change: object) => withRelay({ agents: [{ ...relay.agents[0], ...change }] });

  it('reads one as it was sent', () => {
    expect(readAgentRun(wire({ ...run, relay }))).toEqual({ ok: true, value: { ...run, relay } });
  });

  it.each(['http://127.0.0.1:3300', 'http://localhost:3300', 'http://[::1]:3300'])(
    'reads a relay on this machine (%s)',
    (url) => {
      expect(readAgentRun(wire(withRelay({ url }))).ok).toBe(true);
    },
  );

  it('reads as many servers as an agent can name, and no more', () => {
    const servers = (count: number) => Array.from({ length: count }, (_, index) => `s-${index}`);
    expect(
      readAgentRun(wire(withAgent({ servers: servers(AGENT_RUN_RELAY_SERVERS_MAX) }))).ok,
    ).toBe(true);
    expect(
      readAgentRun(wire(withAgent({ servers: servers(AGENT_RUN_RELAY_SERVERS_MAX + 1) }))).ok,
    ).toBe(false);
  });

  it('reads an entry for every agent a run can have', () => {
    const agents = Array.from({ length: AGENT_RUN_RELAY_AGENTS_MAX - 1 }, (_, index) => ({
      ...review,
      name: `agent-${index}`,
    }));
    const entry = (agent: string, index: number) => ({
      agent,
      token: `${'t'.repeat(60)}${1000 + index}`,
      servers: ['tracker'],
    });
    const names = ['orchestrator', ...agents.map((each) => each.name)];
    const value = { ...run, agents, relay: { ...relay, agents: names.map(entry) } };
    expect(readAgentRun(wire(value)).ok).toBe(true);
  });

  it.each([
    ['not an object', { ...run, relay: token }],
    ['null', { ...run, relay: null }],
    ['a list', { ...run, relay: [relay] }],
    ['no url', withRelay({ url: undefined })],
    ['no agents', withRelay({ agents: undefined })],
    ['an unknown field', withRelay({ secret: token })],
    ['a token of the whole run', withRelay({ token })],
    ['a field named by the token', withRelay({ [token]: 1 })],
    ['http past loopback', withRelay({ url: 'http://relay.sprocket.dev' })],
    ['a url with a path', withRelay({ url: 'https://relay.sprocket.dev/mcp' })],
    ['a url ending in /', withRelay({ url: 'https://relay.sprocket.dev/' })],
    ['a url with user info', withRelay({ url: `https://x:${token}@relay.sprocket.dev` })],
    ['a url with a query', withRelay({ url: `https://relay.sprocket.dev?t=${token}` })],
    ['a websocket url', withRelay({ url: 'wss://relay.sprocket.dev' })],
    ['a url that is a number', withRelay({ url: 1 })],
    ['agents not a list', withRelay({ agents: relay.agents[0] })],
    ['an empty list of agents', withRelay({ agents: [] })],
    ['an agent that is text', withRelay({ agents: [token] })],
    ['an agent with no name', withAgent({ agent: undefined })],
    ['an agent with no token', withAgent({ token: undefined })],
    ['an agent with no servers', withAgent({ servers: undefined })],
    ['an agent with an unknown field', withAgent({ url: 'https://tracker.sprocket.dev' })],
    ['an agent with a field named by its token', withAgent({ [token]: 1 })],
    ['an agent that is not in the run', withAgent({ agent: 'deploy' })],
    ['an agent that is a number', withAgent({ agent: 7 })],
    ['an agent named by the token', withAgent({ agent: token })],
    [
      'an agent named twice',
      withRelay({ agents: [relay.agents[0], { ...relay.agents[0], token: other }] }),
    ],
    [
      'a token given to two agents',
      withRelay({ agents: [relay.agents[0], { ...relay.agents[1], token }] }),
    ],
    ['a short token', withAgent({ token: token.slice(1) })],
    ['a long token', withAgent({ token: `${token}t` })],
    ['a token of other letters', withAgent({ token: `${token.slice(0, -1)}=` })],
    ['a token with a line break', withAgent({ token: `${token.slice(0, -1)}\n` })],
    ['a token ending in a line break', withAgent({ token: `${token}\n` })],
    ['a token that is a list', withAgent({ token: [token] })],
    ['servers not a list', withAgent({ servers: 'tracker' })],
    ['an empty list of servers', withAgent({ servers: [] })],
    ['a server named twice', withAgent({ servers: ['tracker', 'tracker'] })],
    ['a server that is an object', withAgent({ servers: [{ name: 'tracker' }] })],
    ['a server named by the token', withAgent({ servers: [token] })],
    ['a name with capitals', withAgent({ servers: ['Tracker'] })],
    ['a name starting with a digit', withAgent({ servers: ['1tracker'] })],
    ['a name with a slash', withAgent({ servers: ['tracker/x'] })],
    ['a name too long', withAgent({ servers: [`t${'r'.repeat(64)}`] })],
    ["Consola's own name", withAgent({ servers: ['consola'] })],
    ["the host's own server's name", withAgent({ servers: ['t3-code'] })],
    ["Codex's second name for the host's own server", withAgent({ servers: ['t3-code-direct'] })],
    ["a name under the host's own server's", withAgent({ servers: ['t3-code-tools'] })],
    ["a name under Consola's", withAgent({ servers: ['consola-tools'] })],
    ["the host's own server's name without its dash", withAgent({ servers: ['t3code'] })],
  ])('refuses %s, and no reason holds a token', (_name, value) => {
    const read = readAgentRun(wire(value));
    expect(read.ok).toBe(false);
    expect(JSON.stringify(read)).not.toContain('Hunter2');
  });
});

describe('an agent run in one claim', () => {
  /** What a claim's answer carries of a value: its JSON, in bytes of UTF-8. */
  const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  /** The room a claim's answer keeps for all of it but the agent run. */
  const ROOM = 8 * 1024 * 1024;
  /** A `session.start` as long as a real one gets: GitHub's longest names, an RSA-4096 key's PEM. */
  const startWith = (agentRun: unknown) => ({
    type: 'session.start',
    sessionId: '0b7f2c4e-5d1a-4f3b-9c8e-2a6d1e4f7b90',
    workspaceId: 'w'.repeat(64),
    repository: `${'s'.repeat(39)}/${'c'.repeat(100)}`,
    harness: 'claude',
    passPublicKeyPem: `-----BEGIN PUBLIC KEY-----\n${'K'.repeat(1000)}\n-----END PUBLIC KEY-----\n`,
    agentRun,
  });
  /** 512 files, each path 300 characters long, their contents together at the cap, all of `fill`. */
  const filesOf = (fill: string): AgentRun['files'] => {
    const each = Math.floor(AGENT_RUN_FILES_MAX_BYTES / AGENT_RUN_FILES_MAX);
    return Array.from({ length: AGENT_RUN_FILES_MAX }, (_, index) => ({
      path: `${String(index).padStart(3, '0')}${fill.repeat(AGENT_RUN_FILE_PATH_MAX - 3)}`,
      content: fill.repeat(each),
    }));
  };
  /** Text JSON writes in six bytes a character: a control character, `\u0001`. */
  const wide = (length: number) => '\u0001'.repeat(length);
  /** A path may hold no control character, but a lone surrogate, `\ud800`, is six bytes too. */
  const widePath = (index: number) => `p${index}`.padEnd(AGENT_RUN_FILE_PATH_MAX, '\ud800');
  /** Content JSON writes in exactly `bytes` bytes, in as few characters as it can. */
  const contentOf = (bytes: number) => wide(Math.floor(bytes / 6)) + 'x'.repeat(bytes % 6);
  /**
   * A run at every cap but its files' content, six bytes a character: its prompt, 16 agents'
   * instructions and descriptions, and 512 files at their longest paths, the first one empty.
   */
  const heaviest = (content: string): AgentRun => ({
    agent: 'orchestrator',
    prompt: wide(AGENT_RUN_PROMPT_MAX),
    agents: Array.from({ length: 16 }, (_, index) => ({
      name: `agent-${index}`,
      description: wide(1000),
      instructions: wide(AGENT_RUN_PROMPT_MAX),
    })),
    files: Array.from({ length: AGENT_RUN_FILES_MAX }, (_, index) => ({
      path: widePath(index),
      content: index === 0 ? content : '',
    })),
  });

  it("leaves a claim's answer its room for the rest of it", () => {
    expect(AGENT_RUN_MAX_BYTES).toBe(SESSION_CLAIM_MAX_BYTES - ROOM);
    expect(bytesOf(startWith(null))).toBeLessThan(4 * 1024);
  });

  it('takes the most files at their caps in characters of three bytes', () => {
    const run: AgentRun = {
      agent: 'orchestrator',
      prompt: 'Go.',
      agents: [],
      files: filesOf('字'),
    };
    expect(readAgentRun(wire(run)).ok).toBe(true);
    const start = startWith(run);
    expect(readCellMessage(wire(start)).ok).toBe(true);
    expect(bytesOf(start)).toBeLessThanOrEqual(AGENT_RUN_MAX_BYTES);
  });

  it('takes a run of exactly its weight in bytes, refuses one byte more, and a claim keeps its room', () => {
    const room = AGENT_RUN_MAX_BYTES - bytesOf(heaviest(''));
    expect(room).toBeGreaterThan(0);
    expect(contentOf(room).length).toBeLessThanOrEqual(AGENT_RUN_FILES_MAX_BYTES);
    const exact = heaviest(contentOf(room));
    expect(bytesOf(exact)).toBe(AGENT_RUN_MAX_BYTES);
    expect(readAgentRun(wire(exact)).ok).toBe(true);
    expect(SESSION_CLAIM_MAX_BYTES - bytesOf(startWith(exact))).toBeGreaterThan(ROOM - 4 * 1024);
    expect(readAgentRun(wire(heaviest(contentOf(room + 1))))).toEqual({
      ok: false,
      reason: `the agent run weighs more than ${AGENT_RUN_MAX_BYTES} bytes as JSON`,
    });
  });

  it("weighs the run's way to its servers with the rest of it", () => {
    const relay = {
      url: 'https://relay.sprocket.dev',
      agents: [{ agent: 'orchestrator', token: 't'.repeat(64), servers: ['tracker'] }],
    };
    const padded = (bytes: number): AgentRun => ({ ...heaviest(contentOf(bytes)), relay });
    const room = AGENT_RUN_MAX_BYTES - bytesOf(padded(0));
    expect(readAgentRun(wire(padded(room)))).toMatchObject({ ok: true, value: { relay } });
    expect(readAgentRun(wire(padded(room + 1))).ok).toBe(false);
    // The same run with no servers to reach is under its weight.
    expect(readAgentRun(wire({ ...padded(room + 1), relay: undefined })).ok).toBe(true);
  });

  it('refuses every cap at once, which would leave a claim less than its room', () => {
    const all = heaviest(wide(AGENT_RUN_FILES_MAX_BYTES));
    expect(bytesOf(all)).toBeGreaterThan(AGENT_RUN_MAX_BYTES);
    expect(readAgentRun(wire(all)).ok).toBe(false);
  });
});

describe('readAgentRunReport', () => {
  it('reads a report as it was sent', () => {
    expect(readAgentRunReport(wire(report))).toEqual({ ok: true, value: report });
  });

  it('reads a bare state, and each state', () => {
    for (const state of ['working', 'waiting', 'done', 'failed']) {
      expect(readAgentRunReport(wire({ state }))).toEqual({ ok: true, value: { state } });
    }
  });

  it('reads an empty summary and a dispatched agent without one', () => {
    const value = {
      state: 'done',
      summary: '',
      agents: [{ id: 'c', agent: 'r', status: 'failed' }],
    };
    expect(readAgentRunReport(wire(value))).toEqual({ ok: true, value });
  });

  const dispatched = report.agents[0];
  const many = Array.from({ length: 33 }, (_, index) => ({ ...dispatched, id: `c-${index}` }));

  it.each([
    ['not an object', 'working'],
    ['no state', { summary: 'x' }],
    ['an unknown state', { state: 'paused' }],
    ['an unknown field', { ...report, cost: 3 }],
    ['a summary too long', { ...report, summary: 's'.repeat(AGENT_RUN_SUMMARY_MAX + 1) }],
    ['a numeric summary', { ...report, summary: 3 }],
    ['agents not a list', { ...report, agents: dispatched }],
    ['more than 32 agents', { ...report, agents: many }],
    ['an agent without an id', { ...report, agents: [{ ...dispatched, id: undefined }] }],
    ['an agent with an empty id', { ...report, agents: [{ ...dispatched, id: '' }] }],
    ['an agent with a bad name', { ...report, agents: [{ ...dispatched, agent: 'Review' }] }],
    [
      'an agent with an unknown status',
      { ...report, agents: [{ ...dispatched, status: 'waiting' }] },
    ],
    ['an agent with an unknown field', { ...report, agents: [{ ...dispatched, cost: 1 }] }],
    [
      'an agent summary too long',
      { ...report, agents: [{ ...dispatched, summary: 's'.repeat(AGENT_RUN_SUMMARY_MAX + 1) }] },
    ],
  ])('refuses %s', (_name, value) => {
    expect(readAgentRunReport(wire(value)).ok).toBe(false);
  });
});
