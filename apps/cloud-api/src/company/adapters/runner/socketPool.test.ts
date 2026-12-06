import { HARNESSES } from '@consola/runner-protocol';
import type { AgentRun } from '@consola/runner-protocol';
import { describe, expect, it, vi } from 'vitest';
import type { Offer, RunnerChannel } from '../../application/ports.js';
import type { CloudSession } from '../../domain/cloudSession.js';
import { noRunner } from './noRunner.js';
import { socketPool } from './socketPool.js';

const offer: Offer = {
  runnerId: 'runner-1',
  repositories: ['sprocket/catalog-portal', 'sprocket/billing'],
  harnesses: ['claude'],
};

/** A runner channel with `connected` connected, which records what it is handed. */
function channelFor(connected: Offer | null = offer) {
  const channel = {
    connected: vi.fn((_workspaceId: string) => connected),
    startSession: vi.fn(async () => {}),
    stopSession: vi.fn(async () => {}),
  } satisfies RunnerChannel;
  return channel;
}

const session = (over: Partial<CloudSession> = {}): CloudSession => ({
  id: 'session-1',
  workspaceId: 'acme',
  personId: 'person-1',
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  status: 'starting',
  title: null,
  hostUrl: null,
  error: null,
  errorCode: null,
  runnerId: 'runner-1',
  createdAt: 1000,
  endedAt: null,
  origin: null,
  agentRun: null,
  ...over,
});

const AGENT_RUN: AgentRun = {
  agent: 'orchestrator',
  prompt: 'Review sprocket/catalog-portal#7.',
  agents: [{ name: 'reviewer', description: 'Reviews a change.', instructions: 'You review.' }],
  files: [{ path: 'factory.yml', content: 'repos:\n  - sprocket/catalog-portal\n' }],
};

describe('socketPool: a start’s facts', () => {
  it("are the connected runner's offer, for the workspace asked, with its runner assigned", async () => {
    const channel = channelFor();
    expect(await socketPool(channel).startFacts('acme')).toEqual({
      runners: 'online',
      harnessesRun: ['claude'],
      harnessesWithKeys: [...HARNESSES],
      repositories: ['sprocket/catalog-portal', 'sprocket/billing'],
      assignedRunner: 'runner-1',
    });
    expect(channel.connected).toHaveBeenCalledWith('acme');
  });

  it('are offline, with no runner assigned, while none is connected', async () => {
    expect(await socketPool(channelFor(null)).startFacts('acme')).toEqual({
      runners: 'offline',
      harnessesRun: [],
      harnessesWithKeys: [...HARNESSES],
      repositories: [],
      assignedRunner: null,
    });
    expect(await socketPool(noRunner).startFacts('acme')).toMatchObject({
      runners: 'offline',
      assignedRunner: null,
    });
  });

  it('have a key for every harness: the socket’s runner holds its own', async () => {
    const facts = await socketPool(channelFor()).startFacts('acme');
    expect(facts.harnessesWithKeys).toEqual(['claude', 'codex']);
  });
});

describe('socketPool: queue', () => {
  it("hands the start to the session's runner, with nothing but its fields", async () => {
    const channel = channelFor();
    await socketPool(channel).queue(session(), null);
    expect(channel.startSession).toHaveBeenCalledTimes(1);
    expect(channel.startSession.mock.calls[0]).toEqual([
      'runner-1',
      {
        sessionId: 'session-1',
        workspaceId: 'acme',
        repository: 'sprocket/catalog-portal',
        harness: 'claude',
      },
    ]);
  });

  it("hands an agent run's start with its plan", async () => {
    const channel = channelFor();
    await socketPool(channel).queue(session({ repository: null }), AGENT_RUN);
    expect(channel.startSession.mock.calls[0]).toEqual([
      'runner-1',
      {
        sessionId: 'session-1',
        workspaceId: 'acme',
        repository: null,
        harness: 'claude',
        agentRun: AGENT_RUN,
      },
    ]);
  });

  it('rejects when the runner cannot be told, or the session names none', async () => {
    const closed = {
      ...channelFor(),
      startSession: vi.fn(() => Promise.reject(new Error('The socket is closed.'))),
    };
    await expect(socketPool(closed).queue(session(), null)).rejects.toThrow();
    const channel = channelFor();
    await expect(socketPool(channel).queue(session({ runnerId: null }), null)).rejects.toThrow();
    expect(channel.startSession).not.toHaveBeenCalled();
    await expect(socketPool(noRunner).queue(session(), null)).rejects.toThrow();
  });
});

describe('socketPool: stop', () => {
  it("tells the session's own runner, while it is connected", async () => {
    const channel = channelFor();
    await socketPool(channel).stop(session({ status: 'stopped' }));
    expect(channel.connected).toHaveBeenCalledWith('acme');
    expect(channel.stopSession).toHaveBeenCalledWith('runner-1', 'session-1');
  });

  it('tells nobody when another runner is connected, none is, or the session names none', async () => {
    const other = channelFor({ ...offer, runnerId: 'runner-2' });
    await socketPool(other).stop(session());
    const none = channelFor(null);
    await socketPool(none).stop(session());
    const unnamed = channelFor();
    await socketPool(unnamed).stop(session({ runnerId: null }));
    for (const channel of [other, none, unnamed]) {
      expect(channel.stopSession).not.toHaveBeenCalled();
    }
  });

  it('never throws, though the runner cannot be told', async () => {
    const closed = {
      ...channelFor(),
      stopSession: vi.fn(() => Promise.reject(new Error('The socket is closed.'))),
    };
    await expect(socketPool(closed).stop(session())).resolves.toBeUndefined();
    expect(closed.stopSession).toHaveBeenCalledTimes(1);
  });
});

describe('socketPool: waiting', () => {
  it('says nothing waits: the socket keeps no line', async () => {
    const channel = channelFor();
    const waiting = await socketPool(channel).waiting(['session-1', 'session-2']);
    expect(waiting.size).toBe(0);
  });
});
