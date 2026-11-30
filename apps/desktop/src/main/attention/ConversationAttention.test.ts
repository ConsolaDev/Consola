import { beforeEach, describe, expect, it } from 'vitest';
import type { TerminalStatus } from '../../shared/terminalStatus';
import type { Workspace } from '../../shared/workspace';
import { makeSession, makeWorkspace } from '../conductor/ConductorTools.test-helpers';
import type { ConversationFacts } from '../machineHost/followerContract';
import { ConversationAttention } from './ConversationAttention';

const FACTS: ConversationFacts = {
  status: 'ready',
  askedAt: null,
  limitStop: null,
  failure: null,
  firstMessage: null,
  generatedTitle: null,
  lastPersonActAt: null,
  hasRuns: false,
};
const facts = (overrides: Partial<ConversationFacts> = {}): ConversationFacts => ({
  ...FACTS,
  ...overrides,
});

let workspace: Workspace;
let calls: string[];
let attention: ConversationAttention;

beforeEach(() => {
  workspace = makeWorkspace({
    sessions: [
      makeSession({
        id: 'c',
        name: 'New Session',
        instanceId: 'inst-c',
        kind: 'interactive',
        onMachineHost: true,
      }),
    ],
  });
  calls = [];
  attention = new ConversationAttention({
    getWorkspaces: () => [workspace],
    emit: (instanceId, status: TerminalStatus) => calls.push(`emit ${instanceId} ${status}`),
    usageLimits: {
      threadStopped: (instanceId, stop) =>
        calls.push(`limit ${instanceId} ${stop.runId} ${stop.at}`),
      threadCleared: (instanceId) => calls.push(`limit-cleared ${instanceId}`),
    },
    snoozer: {
      turnFailed: (sessionId, info) => calls.push(`failed ${sessionId} ${info.at}`),
      personActed: (instanceId) => calls.push(`person ${instanceId}`),
    },
    namer: {
      conversationChanged: (sessionId, named) =>
        calls.push(`name ${sessionId} ${named.firstMessage} / ${named.generatedTitle}`),
    },
  });
});

describe('ConversationAttention', () => {
  it('reads nothing for a session it does not follow', () => {
    expect(attention.status('inst-c')).toBeUndefined();
  });

  it('says when the question it waits on was asked, as its edge is told', () => {
    const asked: Array<number | undefined> = [];
    attention = new ConversationAttention({
      getWorkspaces: () => [workspace],
      // The snoozer reads it as the edge arrives (SessionSource's hands, in ipc-handlers).
      emit: (instanceId) => asked.push(attention.askedAt(instanceId)),
      usageLimits: { threadStopped: () => undefined, threadCleared: () => undefined },
      snoozer: { turnFailed: () => undefined, personActed: () => undefined },
      namer: { conversationChanged: () => undefined },
    });
    attention.facts('c', facts({ status: 'needs-attention', askedAt: 500 }));
    attention.facts('c', facts({ status: 'working' }));
    expect(asked).toEqual([500, undefined]);
    expect(attention.askedAt('inst-other')).toBeUndefined();
  });

  it('emits each change of the thread’s status, and exited once nothing follows it', () => {
    attention.facts('c', facts());
    attention.facts('c', facts({ status: 'working', hasRuns: true }));
    attention.facts('c', facts({ status: 'working', hasRuns: true }));
    attention.facts('c', facts({ status: 'needs-attention', hasRuns: true }));
    attention.facts('c', facts({ status: 'ready', hasRuns: true }));
    expect(attention.status('inst-c')).toBe('ready');
    attention.facts('c', null);
    expect(calls).toEqual([
      'emit inst-c ready',
      'emit inst-c working',
      'emit inst-c needs-attention',
      'emit inst-c ready',
      'emit inst-c exited',
    ]);
    expect(attention.status('inst-c')).toBeUndefined();
  });

  it('says exited for a follower that stops after its session’s record went', () => {
    attention.facts('c', facts({ status: 'working' }));
    workspace = makeWorkspace({ sessions: [] });
    attention.facts('c', null);
    expect(calls).toEqual(['emit inst-c working', 'emit inst-c exited']);
  });

  it('records a usage-limit stop once per run, and clears it when a later turn runs', () => {
    const stop = { runId: 'run-1', at: 2000 };
    attention.facts('c', facts({ status: 'working' }), 1000);
    attention.facts('c', facts({ limitStop: stop }), 1000);
    attention.facts('c', facts({ limitStop: stop, lastPersonActAt: null }), 1000);
    attention.facts('c', facts({ limitStop: stop, firstMessage: 'hi' }), 1000);
    attention.facts('c', facts({ status: 'working' }), 1000);
    expect(calls.filter((call) => call.startsWith('limit'))).toEqual([
      'limit inst-c run-1 2000',
      'limit-cleared inst-c',
    ]);
  });

  it('never hears again a stop or a failure the thread recorded before main followed it', () => {
    attention.facts(
      'c',
      facts({ limitStop: { runId: 'run-1', at: 500 }, failure: { runId: 'run-0', at: 400 } }),
      1000,
    );
    expect(calls).toEqual(['emit inst-c ready']);
    // One recorded after main began following it, as it connected, counts.
    attention.facts('c', null);
    calls = [];
    attention.facts('c', facts({ limitStop: { runId: 'run-2', at: 1500 } }), 1000);
    expect(calls).toContain('limit inst-c run-2 1500');
  });

  it('ends a snooze on a failed turn, once per run', () => {
    attention.facts('c', facts({ status: 'working' }), 0);
    attention.facts('c', facts({ failure: { runId: 'run-1', at: 3000 } }), 0);
    attention.facts(
      'c',
      facts({ failure: { runId: 'run-1', at: 3000 }, lastPersonActAt: null }),
      0,
    );
    expect(calls.filter((call) => call.startsWith('failed'))).toEqual(['failed c 3000']);
  });

  it('hears the person’s act only as a later act, never the one it starts from', () => {
    attention.facts('c', facts({ lastPersonActAt: 3000 }));
    attention.facts('c', facts({ lastPersonActAt: 3000, status: 'working' }));
    attention.facts('c', facts({ lastPersonActAt: 4000, status: 'working' }));
    expect(calls.filter((call) => call.startsWith('person'))).toEqual(['person inst-c']);
    // The person's act comes before the edge it causes.
    attention.facts('c', facts({ lastPersonActAt: 5000, status: 'ready' }));
    expect(calls.slice(-2)).toEqual(['person inst-c', 'emit inst-c ready']);
  });

  it('hears the first act of a conversation that had none', () => {
    attention.facts('c', facts());
    attention.facts('c', facts({ lastPersonActAt: 1000, status: 'working' }));
    expect(calls.filter((call) => call.startsWith('person'))).toEqual(['person inst-c']);
  });

  it('tells the namer the first message and the generated title as they change', () => {
    attention.facts('c', facts());
    attention.facts('c', facts({ firstMessage: 'Fix the catalog page' }));
    attention.facts('c', facts({ firstMessage: 'Fix the catalog page', status: 'working' }));
    attention.facts(
      'c',
      facts({ firstMessage: 'Fix the catalog page', generatedTitle: 'Catalog page fix' }),
    );
    expect(calls.filter((call) => call.startsWith('name'))).toEqual([
      'name c Fix the catalog page / null',
      'name c Fix the catalog page / Catalog page fix',
    ]);
  });
});
