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
  worktreePath: null,
  branch: null,
};
const facts = (overrides: Partial<ConversationFacts> = {}): ConversationFacts => ({
  ...FACTS,
  ...overrides,
});

let workspace: Workspace;
let calls: string[];
/** Each move of a session's folder the attention reported, apart from `calls`. */
let moves: string[];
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
  moves = [];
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
    folder: {
      moved: (sessionId, worktreePath) => moves.push(`${sessionId} ${worktreePath}`),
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
      folder: { moved: () => undefined },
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

  it('reports where the thread works as it moves, from its first reading on', () => {
    const tree = '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d';
    // The first reading says where it works, even in the session's own folder: a record left
    // naming a worktree the thread no longer works in is cleared.
    attention.facts('c', facts());
    attention.facts('c', facts({ status: 'working' }));
    attention.facts('c', facts({ worktreePath: tree, branch: 'consola/1a2b3c4d' }));
    // A renamed branch in the same folder moves nothing.
    attention.facts('c', facts({ worktreePath: tree, branch: 'consola/fix-search' }));
    // Back to the session's folder: null, which clears the record through the launch folder.
    attention.facts('c', facts({ worktreePath: null, branch: 'main' }));
    expect(moves).toEqual(['c null', `c ${tree}`, 'c null']);
    // A follower that stops says nothing of the folder: the record keeps it.
    attention.facts('c', null);
    expect(moves).toHaveLength(3);
  });

  it('reports a folder only for a conversation on the machine host', () => {
    workspace = makeWorkspace({
      sessions: [makeSession({ id: 't', instanceId: 'inst-t', kind: 'interactive' })],
    });
    attention.facts('t', facts({ worktreePath: '/wt/catalog-portal-1a2b3c4d' }));
    expect(moves).toEqual([]);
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
