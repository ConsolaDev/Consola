import type {
  ModelKeyHarness,
  ModelKeyProblem,
  ModelKeys,
  ModelKeyView,
} from '../domain/modelKeys';
import type { Refusal } from '../domain/refusal';
import type { ApiOptions } from './api';
import { codeOf, UNAVAILABLE, workspaceCalls } from './workspaceCalls';

/*
 * A workspace's model keys, from the API: their states, one set and one removed. Every call
 * names the workspace the page shows, through `workspaceCalls`, answers in domain types and never
 * throws; anything it does not expect is `unavailable`. A key goes out once, in the body of
 * `set`, and is never kept, logged or answered.
 */

type Answer = { data?: unknown; error?: unknown; response: Response };
export type ModelKeyFailure = Refusal | { kind: 'not-allowed' } | { kind: 'not-configured' };

// oxlint-disable-next-line quality/no-unsafe-dictionary-type -- a guard over a parsed JSON body; every field is checked before use.
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function problemOf(error: unknown): ModelKeyProblem | null {
  const problem: unknown = isObject(error) && 'problem' in error ? error.problem : undefined;
  return problem === 'empty' ||
    problem === 'too_short' ||
    problem === 'too_long' ||
    problem === 'not_text'
    ? problem
    : null;
}

function isKnownHarness(value: unknown): boolean {
  return value === 'claude' || value === 'codex';
}

function isKnownState(value: unknown): boolean {
  return value === 'set' || value === 'not_set' || value === 'needs_entering';
}

function isKeyView(value: unknown): value is ModelKeyView {
  return (
    isObject(value) &&
    isKnownHarness(value.harness) &&
    isKnownState(value.state) &&
    (value.setAt === null || typeof value.setAt === 'number')
  );
}

/**
 * The list as the page reads it. The web app and the API deploy apart, so an entry may name a
 * harness or a state this build does not know: it is skipped, and the rest are read. An entry
 * that names known ones but is malformed, and an answer of the wrong shape, are still refused.
 */
function modelKeysOf(value: unknown): ModelKeys | null {
  if (
    !isObject(value) ||
    typeof value.configured !== 'boolean' ||
    typeof value.canManage !== 'boolean' ||
    !Array.isArray(value.keys)
  ) {
    return null;
  }
  const keys: ModelKeyView[] = [];
  for (const entry of value.keys as unknown[]) {
    if (!isObject(entry)) return null;
    if (!isKnownHarness(entry.harness) || !isKnownState(entry.state)) continue;
    if (!isKeyView(entry)) return null;
    keys.push(entry);
  }
  return { configured: value.configured, canManage: value.canManage, keys };
}

/** The answers the two changing routes share, or null for one a call reads itself. */
function sharedAnswer(answer: Answer): ModelKeyFailure | null {
  const { status } = answer.response;
  const code = codeOf(answer.error);
  if (status === 403 && code === 'not_allowed') return { kind: 'not-allowed' };
  if (status === 503 && code === 'keys_not_configured') return { kind: 'not-configured' };
  return null;
}

export type ModelKeysService = {
  load(workspace: { id: string }): Promise<{ kind: 'loaded'; keys: ModelKeys } | ModelKeyFailure>;
  /** Sends the key in the body, once. */
  set(
    workspace: { id: string },
    harness: ModelKeyHarness,
    key: string,
  ): Promise<
    | { kind: 'saved'; key: ModelKeyView }
    | { kind: 'invalid'; problem: ModelKeyProblem }
    | ModelKeyFailure
  >;
  remove(
    workspace: { id: string },
    harness: ModelKeyHarness,
  ): Promise<{ kind: 'removed' } | ModelKeyFailure>;
};

/** The model keys service. The page uses `modelKeysService`; a test builds its own. */
export function createModelKeysService(options: ApiOptions = {}): ModelKeysService {
  const onWorkspace = workspaceCalls(options);

  return {
    async load(workspace) {
      try {
        const answer = await onWorkspace(workspace.id, (api) => api.GET('/api/model-keys'));
        if ('kind' in answer) return answer;
        const keys = answer.response.status === 200 ? modelKeysOf(answer.data) : null;
        return keys === null ? UNAVAILABLE : { kind: 'loaded', keys };
      } catch {
        return UNAVAILABLE;
      }
    },

    async set(workspace, harness, key) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.PUT('/api/model-keys/{harness}', { params: { path: { harness } }, body: { key } }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        if (response.status === 200 && isKeyView(data)) return { kind: 'saved', key: data };
        if (response.status === 400 && codeOf(error) === 'invalid_key') {
          const problem = problemOf(error);
          if (problem !== null) return { kind: 'invalid', problem };
        }
        return sharedAnswer(answer) ?? UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async remove(workspace, harness) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.DELETE('/api/model-keys/{harness}', { params: { path: { harness } } }),
        );
        if ('kind' in answer) return answer;
        if (answer.response.status === 204) return { kind: 'removed' };
        return sharedAnswer(answer) ?? UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },
  };
}

export const modelKeysService = createModelKeysService();
