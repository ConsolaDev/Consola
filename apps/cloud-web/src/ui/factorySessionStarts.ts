import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { opensStartedSession } from '../domain/factorySession';
import type { FactorySessionAnswer } from '../domain/factorySession';
import {
  factorySessionFailedWords,
  factorySessionRefusalWords,
  START_NOT_HANDED_WORDS,
} from '../domain/factorySessionMessages';
import { hashOfRun } from '../domain/runsRoute';
import { openHash } from '../services/address';
import { cloudSessionsService } from '../services/cloudSessions';
import { clearFactorySessionDraft } from './factorySessionDrafts';

/*
 * A start of a session with a factory, from its New session page, belongs to the workspace and
 * the factory, not to the page that sent it: the page can unmount while the start is on its way,
 * and a page of the same factory mounted meanwhile must see it. So it lives here, in the page's
 * memory, beside the drafts (`factorySessionDrafts.ts`), and the page subscribes:
 *
 * - while a start is on its way for a factory, its page shows it sending and sends no other;
 * - a start the API took clears the draft, and opens its run only while that factory's New
 *   session page is still shown (`showFactorySessionPage`); otherwise nothing moves, and the run
 *   is in Runs;
 * - a refusal keeps the draft and its sentence, which the page shows when the person comes back,
 *   until they change the text or send again.
 *
 * Nothing is written to storage, so a reload starts empty.
 */

/** Where a factory's start stands: on its way, or, once refused, the sentence that says why. */
export type FactorySessionStartState = {
  readonly sending: boolean;
  readonly problem: string | null;
};

const IDLE: FactorySessionStartState = { sending: false, problem: null };

const states = new Map<string, FactorySessionStartState>();
const shown = new Map<string, number>();
const listeners = new Set<() => void>();

const keyOf = (workspaceId: string, factoryId: string) => JSON.stringify([workspaceId, factoryId]);

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

function put(key: string, state: FactorySessionStartState): void {
  if (state.sending || state.problem !== null) states.set(key, state);
  else states.delete(key);
  for (const listener of listeners) listener();
}

/** Where the factory's start stands now: idle when none is on its way or refused. */
export function factorySessionStartOf(
  workspaceId: string,
  factoryId: string,
): FactorySessionStartState {
  return states.get(keyOf(workspaceId, factoryId)) ?? IDLE;
}

/**
 * Says the factory's New session page is shown, until the function it answers is called (as the
 * page unmounts). A start that lands opens its run only while one is.
 */
export function showFactorySessionPage(workspaceId: string, factoryId: string): () => void {
  const key = keyOf(workspaceId, factoryId);
  shown.set(key, (shown.get(key) ?? 0) + 1);
  let gone = false;
  return () => {
    if (gone) return;
    gone = true;
    const left = (shown.get(key) ?? 1) - 1;
    if (left > 0) shown.set(key, left);
    else shown.delete(key);
  };
}

/** Lets go of a refusal's sentence: the person changed the text. Nothing on its way is touched. */
export function clearFactorySessionProblem(workspaceId: string, factoryId: string): void {
  const key = keyOf(workspaceId, factoryId);
  const state = states.get(key);
  if (state && !state.sending && state.problem !== null) put(key, IDLE);
}

/** What a start reaches outside the page: the API, and the address bar. Tests hand their own. */
export type FactorySessionStartDeps = {
  start: (workspaceId: string, factoryId: string, text: string) => Promise<FactorySessionAnswer>;
  open: (hash: string) => void;
};

const PAGE_DEPS: FactorySessionStartDeps = {
  start: (workspaceId, factoryId, text) =>
    cloudSessionsService.startFactorySession({ id: workspaceId }, factoryId, text),
  open: openHash,
};

/**
 * Starts a session with the factory with `text`, unless a start is already on its way for it
 * (`busy`, and nothing is sent). Once the API answers: a session it took clears the draft and
 * opens its run, whose id is the session's, if the factory's New session page is still shown
 * (`opened`; else `started`, and nothing moves); a refusal, or a session that ended at once because its runner could not be told, keeps
 * the draft and holds its sentence for the page (`refused`).
 */
export async function sendFactorySession(
  workspaceId: string,
  factory: { id: string; name: string },
  text: string,
  deps: FactorySessionStartDeps = PAGE_DEPS,
): Promise<FactorySessionSendOutcome> {
  const key = keyOf(workspaceId, factory.id);
  if (states.get(key)?.sending) return 'busy';
  put(key, { sending: true, problem: null });
  let answer: FactorySessionAnswer;
  try {
    answer = await deps.start(workspaceId, factory.id, text);
  } catch {
    // The service answers in kinds and never throws; a throw is the API not answering.
    answer = { kind: 'unavailable' };
  }
  if (answer.kind === 'started' && opensStartedSession(answer.session)) {
    clearFactorySessionDraft(workspaceId, factory.id);
    put(key, IDLE);
    if ((shown.get(key) ?? 0) === 0) return 'started';
    deps.open(hashOfRun(answer.session.id));
    return 'opened';
  }
  const problem =
    answer.kind === 'started'
      ? START_NOT_HANDED_WORDS
      : answer.kind === 'refused'
        ? factorySessionRefusalWords(answer.refusal, factory.name)
        : factorySessionFailedWords(answer);
  put(key, { sending: false, problem });
  return 'refused';
}

/** What becomes of a send: refused while one is on its way, opened, started elsewhere, refused. */
export type FactorySessionSendOutcome = 'busy' | 'opened' | 'started' | 'refused';

/** The factory's start as a page holds it: where it stands, a send, and a refusal let go. */
export type FactorySessionStartHandle = {
  state: FactorySessionStartState;
  send: (text: string) => Promise<FactorySessionSendOutcome>;
  clearProblem: () => void;
};

/**
 * The factory's start as the page shows it, kept while the page is shown (`showFactorySessionPage`
 * for as long as it is mounted), and what sends one and clears a refusal's sentence.
 */
export function useFactorySessionStart(
  workspaceId: string,
  factory: { id: string; name: string },
): FactorySessionStartHandle {
  const { id, name } = factory;
  const state = useSyncExternalStore(subscribe, () => factorySessionStartOf(workspaceId, id));
  useEffect(() => showFactorySessionPage(workspaceId, id), [workspaceId, id]);
  const send = useCallback(
    (text: string) => sendFactorySession(workspaceId, { id, name }, text),
    [workspaceId, id, name],
  );
  const clearProblem = useCallback(
    () => clearFactorySessionProblem(workspaceId, id),
    [workspaceId, id],
  );
  return { state, send, clearProblem };
}
