import type {
  ModelKeyReader,
  PoolPorts,
  SessionPool,
  SessionRepositories,
} from '../../application/ports.js';
import { askToStop, poolStartFacts, queueStart } from '../../application/runnerPool.js';

/**
 * The `SessionPool` of the shared pool ("Cloud · Design: Shared runner pools",
 * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38): a start's
 * facts are the pool's (`poolStartFacts`: its runners online, the harnesses they run, the
 * workspace's model keys and the repositories its GitHub installations cover), with no runner
 * assigned, since the runner that claims the lease runs the session. `queue` puts the start in
 * line as its lease (`queueStart`), `stop` asks its holder to stop it or removes a start nobody
 * holds (`askToStop`), and `waiting` reads why each start still waits from its lease.
 */
export function createLeasedPool(
  ports: PoolPorts & { modelKeys: ModelKeyReader; repositories: SessionRepositories },
): SessionPool {
  return {
    async startFacts(workspaceId) {
      return { ...(await poolStartFacts(ports, workspaceId)), assignedRunner: null };
    },

    queue: (session, agentRun) => queueStart(ports, session, agentRun),

    async stop(session) {
      try {
        await askToStop(ports, session);
      } catch {
        // The row is ended: a renewal of a lease whose session ended answers `stop`, and a claim
        // or the sweep lets go of a start nobody holds. What failed is never said: a store's
        // error can quote what it was writing.
        ports.report(`The pool could not be asked to stop session ${session.id}.`);
      }
    },

    waiting: (sessionIds) =>
      ports.leases.waiting(sessionIds, ports.clock.nowSeconds(), ports.settings),
  };
}
