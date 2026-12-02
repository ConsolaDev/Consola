import { describe, expect, it } from 'vitest';
import type { ResolvedServer } from './mcpConnections.js';
import { RUN_SERVERS_WORDS, runServersProblem, serversOfRun } from './runServers.js';

const tracker = (over: Partial<ResolvedServer> = {}): ResolvedServer => ({
  name: 'tracker',
  connectionId: 'connection-tracker',
  tools: ['list_issues'],
  bare: false,
  ...over,
});

const run = { agent: 'orchestrator', agents: [{ name: 'review' }, { name: 'tests' }] };

describe('serversOfRun', () => {
  it("gives each agent of the run its own file's servers, the first agent first", () => {
    const docs = tracker({ name: 'docs', connectionId: 'connection-docs' });
    const resolved = new Map([
      ['review', [docs, tracker()]],
      ['orchestrator', [tracker()]],
    ]);
    expect(serversOfRun(run, resolved)).toEqual([
      { agent: 'orchestrator', servers: [tracker()] },
      { agent: 'review', servers: [docs, tracker()] },
    ]);
  });

  it('keeps what two agents say of one server apart', () => {
    const resolved = new Map([
      ['orchestrator', [tracker({ bare: true })]],
      ['review', [tracker({ tools: ['list_issues', 'save_comment'] })]],
    ]);
    expect(serversOfRun(run, resolved)).toEqual([
      { agent: 'orchestrator', servers: [tracker({ bare: true })] },
      { agent: 'review', servers: [tracker({ tools: ['list_issues', 'save_comment'] })] },
    ]);
  });

  it('leaves out agents that name no server, and agents the run does not have', () => {
    const resolved = new Map([
      ['review', []],
      ['deploy', [tracker()]],
    ]);
    expect(serversOfRun(run, resolved)).toEqual([]);
  });
});

describe('runServersProblem', () => {
  const given = serversOfRun(run, new Map([['review', [tracker()]]]));

  it('has none for a run whose agents name no server, whatever the deployment', () => {
    const none = serversOfRun(run, new Map());
    expect(runServersProblem(none, { relay: false, harness: 'codex' })).toBeNull();
  });

  it('has none for a run on Claude with a relay', () => {
    expect(runServersProblem(given, { relay: true, harness: 'claude' })).toBeNull();
  });

  it('says so when no relay is set up', () => {
    expect(runServersProblem(given, { relay: false, harness: 'claude' })).toBe(
      RUN_SERVERS_WORDS.noRelay,
    );
  });

  it("says so when the run's harness takes no server (Codex)", () => {
    expect(runServersProblem(given, { relay: true, harness: 'codex' })).toBe(
      RUN_SERVERS_WORDS.harness('codex'),
    );
  });

  it.each(['consola', 't3-code', 't3-code-direct', 'consola-tools'])(
    'refuses a server named %s, which is Consola’s own',
    (name) => {
      const own = serversOfRun(run, new Map([['review', [tracker({ name })]]]));
      expect(runServersProblem(own, { relay: true, harness: 'claude' })).toBe(
        RUN_SERVERS_WORDS.ownName(name),
      );
    },
  );
});
