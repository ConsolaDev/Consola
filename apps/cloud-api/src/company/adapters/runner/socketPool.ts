import { HARNESSES } from '@consola/runner-protocol';
import type { RunnerChannel, SessionPool, SessionStartRequest } from '../../application/ports.js';

/**
 * The `SessionPool` while the runner's socket remains: the workspace's one connected runner, as
 * the start sites read it before the pool. A start's facts are its offer (`online` while it is
 * connected, the harnesses and repositories it offers) and a key for every harness, since the
 * socket's runner holds its own, so a start here is never refused `no_model_key` or
 * `github_unavailable`. The runner is assigned at the start, and the session's row names it:
 * `queue` hands the start to that runner, and `stop` tells it only while it is the one connected.
 * Nothing waits in a line.
 */
export function socketPool(channel: RunnerChannel): SessionPool {
  return {
    async startFacts(workspaceId) {
      const offer = channel.connected(workspaceId);
      return {
        runners: offer ? 'online' : 'offline',
        harnessesRun: offer ? [...offer.harnesses] : [],
        harnessesWithKeys: [...HARNESSES],
        repositories: offer ? [...offer.repositories] : [],
        assignedRunner: offer?.runnerId ?? null,
      };
    },

    async queue(session, agentRun) {
      if (session.runnerId === null) throw new Error('the session names no runner');
      const request: SessionStartRequest = {
        sessionId: session.id,
        workspaceId: session.workspaceId,
        repository: session.repository,
        harness: session.harness,
      };
      if (agentRun !== null) request.agentRun = agentRun;
      await channel.startSession(session.runnerId, request);
    },

    async stop(session) {
      const { runnerId } = session;
      if (runnerId === null || channel.connected(session.workspaceId)?.runnerId !== runnerId) {
        return;
      }
      try {
        await channel.stopSession(runnerId, session.id);
      } catch {
        // The row is ended; the runner's `hello` has it stop what it still holds.
      }
    },

    // Nothing waits on the runner's socket: a start goes to its runner at once, or fails.
    async waiting() {
      return new Map();
    },
  };
}
