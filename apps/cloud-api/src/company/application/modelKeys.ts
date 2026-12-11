import { HARNESSES } from '@consola/runner-protocol';
import type { Harness } from '@consola/runner-protocol';
import type { Caller } from '../domain/caller.js';
import { mayManageConnections } from '../domain/connections.js';
import { checkModelKey, modelKeyBinding } from '../domain/modelKeys.js';
import type { ModelKeyProblem, ModelKeyView } from '../domain/modelKeys.js';
import type { BoundSealer } from './connectionPorts.js';
import type { Clock, ModelKeyRead, ModelKeyRow, ModelKeyStore } from './ports.js';

/*
 * A workspace's model keys: the API key its runners hand a harness's CLI, one per harness, so its
 * sessions bill the workspace and not a person. Every member sees which are set, and when; only
 * owners and admins set or remove one (`mayManageConnections`). A change answers in the order it
 * checks: the caller's role (a member is refused before anything is read), whether this deployment
 * can seal a key at all, then the key.
 *
 * A key is sealed for its row (`modelKeyBinding`) and opened only by `keyFor` and
 * `harnessesWithKeys`, which hand it to a runner's claim in the shared pool (`claimSession`) and a
 * start's facts there (`poolStartFacts`). No answer but a claim's, view or error holds a key: a
 * view has no field for it.
 */

/** What model keys need. */
export type ModelKeyPorts = {
  store: ModelKeyStore;
  /** Null without `CONNECTION_SECRETS_KEY`: no key can be sealed or opened, so none is set. */
  sealer: BoundSealer | null;
  clock: Clock;
};

/** The Settings › Model keys page: one view per harness, in `HARNESSES` order. */
export type ModelKeysAnswer = {
  /** Whether this deployment can seal a key, so one can be set. */
  configured: boolean;
  canManage: boolean;
  keys: ModelKeyView[];
};

export type SetModelKeyAnswer =
  | { kind: 'ok'; key: ModelKeyView }
  | { kind: 'not_allowed' | 'not_configured' }
  | { kind: 'invalid_key'; problem: ModelKeyProblem };

export type RemoveModelKeyAnswer = { kind: 'ok' | 'not_allowed' | 'not_configured' };

export type ModelKeys = ReturnType<typeof createModelKeys>;

export function createModelKeys(ports: ModelKeyPorts) {
  const { store, sealer, clock } = ports;

  /** The row's key, or null: the row's text does not open (another key, binding or no sealer). */
  function open(row: ModelKeyRow): string | null {
    return sealer?.open(row.sealed, modelKeyBinding(row.workspaceId, row.harness)) ?? null;
  }

  function viewOf(harness: Harness, row: ModelKeyRow | undefined): ModelKeyView {
    if (row === undefined) return { harness, state: 'not_set', setAt: null };
    return { harness, state: open(row) === null ? 'needs_entering' : 'set', setAt: row.setAt };
  }

  return {
    async list(caller: Caller): Promise<ModelKeysAnswer> {
      const rows = await store.list(caller.workspaceId);
      return {
        configured: sealer !== null,
        canManage: mayManageConnections(caller.role),
        keys: HARNESSES.map((harness) =>
          viewOf(
            harness,
            rows.find((row) => row.harness === harness),
          ),
        ),
      };
    },

    async set(caller: Caller, harness: Harness, key: unknown): Promise<SetModelKeyAnswer> {
      if (!mayManageConnections(caller.role)) return { kind: 'not_allowed' };
      if (sealer === null) return { kind: 'not_configured' };
      const checked = checkModelKey(key);
      if (!checked.ok) return { kind: 'invalid_key', problem: checked.problem };
      const row: ModelKeyRow = {
        workspaceId: caller.workspaceId,
        harness,
        sealed: sealer.seal(checked.key, modelKeyBinding(caller.workspaceId, harness)),
        setBy: caller.personId,
        setAt: clock.nowSeconds(),
      };
      await store.set(row);
      return { kind: 'ok', key: { harness, state: 'set', setAt: row.setAt } };
    },

    async remove(caller: Caller, harness: Harness): Promise<RemoveModelKeyAnswer> {
      if (!mayManageConnections(caller.role)) return { kind: 'not_allowed' };
      if (sealer === null) return { kind: 'not_configured' };
      await store.remove(caller.workspaceId, harness);
      return { kind: 'ok' };
    },

    /**
     * The workspace's key for the harness, opened, or null: none set, or one that no longer opens.
     * It trusts `workspaceId`, which must come from the app's own records (a session's or a
     * lease's row), never from a runner's message.
     */
    async keyFor(workspaceId: string, harness: Harness): Promise<string | null> {
      const row = await store.get(workspaceId, harness);
      return row === null ? null : open(row);
    },

    /**
     * The workspace's key for the harness, telling a missing key (`not_set`) apart from one that
     * cannot be opened (`unavailable`: no `CONNECTION_SECRETS_KEY`, or sealed under another key).
     * Like `keyFor`, it trusts `workspaceId`, which must come from the app's own records.
     */
    async readKeyFor(workspaceId: string, harness: Harness): Promise<ModelKeyRead> {
      if (sealer === null) return { kind: 'unavailable' };
      const row = await store.get(workspaceId, harness);
      if (row === null) return { kind: 'not_set' };
      const key = open(row);
      return key === null ? { kind: 'unavailable' } : { kind: 'ok', key };
    },

    /**
     * The harnesses the workspace has a key for that opens. Like `keyFor`, it trusts
     * `workspaceId`: from the app's own records, never from a runner's message.
     */
    async harnessesWithKeys(workspaceId: string): Promise<Harness[]> {
      const rows = await store.list(workspaceId);
      return HARNESSES.filter((harness) => {
        const row = rows.find((candidate) => candidate.harness === harness);
        return row !== undefined && open(row) !== null;
      });
    },
  };
}
