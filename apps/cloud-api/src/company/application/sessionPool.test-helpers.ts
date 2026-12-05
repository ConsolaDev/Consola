import type { AgentRun } from '@consola/runner-protocol';
import { vi } from 'vitest';
import type { CloudSession } from '../domain/cloudSession.js';
import type { StartFacts, StartRefusal, Waiting } from '../domain/runnerLease.js';
import type { SessionPool } from './ports.js';

/** What a fake pool answers a start's facts with. */
export type FakeFacts = StartFacts & { assignedRunner: string | null };

/** A pool with a runner online that runs Claude, a key for it, and Sprocket's repository. */
export const ONLINE: FakeFacts = {
  runners: 'online',
  harnessesRun: ['claude'],
  harnessesWithKeys: ['claude'],
  repositories: ['sprocket/catalog-portal'],
  assignedRunner: null,
};

/** The facts that make `startRefusal` refuse a Claude start on Sprocket's repository so. */
export const REFUSED_BY: Readonly<Record<StartRefusal, Partial<FakeFacts>>> = {
  runners_offline: { runners: 'offline', harnessesRun: [] },
  github_unavailable: { repositories: 'unavailable' },
  repository_not_covered: { repositories: ['sprocket/billing'] },
  no_model_key: { harnessesWithKeys: [] },
  harness_not_run: { harnessesRun: ['codex'] },
};

/**
 * A `SessionPool` that answers `facts`, records what it is handed to queue and stop, and says
 * `waiting` of the ids it holds there. `queue` rejects while `unreachable` is set.
 */
export function fakePool(facts: Partial<FakeFacts> = {}, waiting = new Map<string, Waiting>()) {
  const queued: Array<{ session: CloudSession; agentRun: AgentRun | null }> = [];
  const stopped: CloudSession[] = [];
  const state = { unreachable: false };
  const pool = {
    startFacts: vi.fn(async (_workspaceId: string) => ({ ...ONLINE, ...facts })),
    queue: vi.fn(async (session: CloudSession, agentRun: AgentRun | null) => {
      if (state.unreachable) throw new Error('nothing took the start');
      queued.push({ session, agentRun });
    }),
    stop: vi.fn(async (session: CloudSession) => {
      stopped.push(session);
    }),
    waiting: vi.fn(async (sessionIds: readonly string[]) => {
      const asked = new Map<string, Waiting>();
      for (const id of sessionIds) if (waiting.has(id)) asked.set(id, waiting.get(id) ?? null);
      return asked;
    }),
  } satisfies SessionPool;
  return { pool, queued, stopped, waiting, state };
}
