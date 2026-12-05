import { describe, expect, it } from 'vitest';
import type { CloudSession } from '../domain/cloudSession';
import type { FactorySessionAnswer } from '../domain/factorySession';
import { factorySessionDraftOf, setFactorySessionDraft } from './factorySessionDrafts';
import {
  clearFactorySessionProblem,
  factorySessionStartOf,
  sendFactorySession,
  showFactorySessionPage,
} from './factorySessionStarts';
import type { FactorySessionStartDeps } from './factorySessionStarts';

const session = (id: string, status: CloudSession['status'] = 'starting'): CloudSession => ({
  id,
  workspaceId: 'w-1',
  personId: 'p-ada',
  repository: null,
  harness: 'claude',
  status,
  title: 'Price it',
  hostUrl: null,
  error: null,
  errorCode: status === 'failed' ? 'runner_unreachable' : null,
  runnerId: 'runner-1',
  createdAt: 1_795_000_000,
  endedAt: status === 'failed' ? 1_795_000_000 : null,
  origin: {
    kind: 'web',
    factoryId: 'f-1',
    factoryName: 'Code review',
    agent: 'orchestrator',
    title: 'Price it',
  },
  agentRun: null,
  waiting: null,
});

/** A start whose answer the test hands over when it chooses, and the addresses opened. */
function stand() {
  const opened: string[] = [];
  const sent: string[] = [];
  let answer: (value: FactorySessionAnswer) => void = () => {};
  const deps: FactorySessionStartDeps = {
    start: (_workspaceId, _factoryId, text) => {
      sent.push(text);
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
    open: (hash) => opened.push(hash),
  };
  return { deps, opened, sent, answer: (value: FactorySessionAnswer) => answer(value) };
}

/** A factory of its own per test, so no test sees another's start. */
let factories = 0;
const aFactory = () => ({ id: `f-${++factories}`, name: 'Code review' });

describe("a factory's start", () => {
  it('is on its way for the factory, beyond the page, and refuses a second one', async () => {
    const factory = aFactory();
    const { deps, sent, answer } = stand();
    const hide = showFactorySessionPage('w-1', factory.id);
    const first = sendFactorySession('w-1', factory, 'Price it', deps);
    expect(factorySessionStartOf('w-1', factory.id)).toEqual({ sending: true, problem: null });
    // The page that sent it goes; another of the same factory shows it on its way, and may not
    // send another.
    hide();
    const again = showFactorySessionPage('w-1', factory.id);
    expect(factorySessionStartOf('w-1', factory.id).sending).toBe(true);
    expect(await sendFactorySession('w-1', factory, 'Price it', deps)).toBe('busy');
    expect(sent).toEqual(['Price it']);
    // Another factory, or the same in another workspace, is not held by it.
    expect(factorySessionStartOf('w-2', factory.id).sending).toBe(false);
    answer({ kind: 'started', session: session('cs-1') });
    expect(await first).toBe('opened');
    again();
  });

  it('opens the run of the session it started, and lets the draft go, while the page is shown', async () => {
    const factory = aFactory();
    const { deps, opened, answer } = stand();
    setFactorySessionDraft('w-1', factory.id, 'Price it');
    const hide = showFactorySessionPage('w-1', factory.id);
    const sent = sendFactorySession('w-1', factory, 'Price it', deps);
    answer({ kind: 'started', session: session('cs-1') });
    expect(await sent).toBe('opened');
    expect(opened).toEqual(['#/runs/cs-1']);
    expect(factorySessionDraftOf('w-1', factory.id)).toBe('');
    expect(factorySessionStartOf('w-1', factory.id)).toEqual({ sending: false, problem: null });
    hide();
  });

  it('moves nobody once they left the page: the run is in Runs', async () => {
    const factory = aFactory();
    const { deps, opened, answer } = stand();
    setFactorySessionDraft('w-1', factory.id, 'Price it');
    const hide = showFactorySessionPage('w-1', factory.id);
    const sent = sendFactorySession('w-1', factory, 'Price it', deps);
    hide();
    answer({ kind: 'started', session: session('cs-1') });
    expect(await sent).toBe('started');
    expect(opened).toEqual([]);
    expect(factorySessionDraftOf('w-1', factory.id)).toBe('');
  });

  it('keeps the draft and its sentence for the person’s return, until they change the text', async () => {
    const factory = aFactory();
    const { deps, opened, answer } = stand();
    setFactorySessionDraft('w-1', factory.id, 'Price it');
    const hide = showFactorySessionPage('w-1', factory.id);
    const sent = sendFactorySession('w-1', factory, 'Price it', deps);
    hide();
    answer({ kind: 'refused', refusal: { code: 'no_orchestrator' } });
    expect(await sent).toBe('refused');
    expect(opened).toEqual([]);
    expect(factorySessionDraftOf('w-1', factory.id)).toBe('Price it');
    const back = showFactorySessionPage('w-1', factory.id);
    expect(factorySessionStartOf('w-1', factory.id)).toEqual({
      sending: false,
      problem: expect.stringContaining('Code review has no orchestrator'),
    });
    clearFactorySessionProblem('w-1', factory.id);
    expect(factorySessionStartOf('w-1', factory.id)).toEqual({ sending: false, problem: null });
    back();
  });

  it('says a session that ended at once or was not saved, and the refusals every page shares, keeping the draft', async () => {
    const factory = aFactory();
    setFactorySessionDraft('w-1', factory.id, 'Price it');
    const hide = showFactorySessionPage('w-1', factory.id);
    for (const [answered, words] of [
      [{ kind: 'started', session: session('cs-2', 'failed') }, 'ended at once'],
      [{ kind: 'refused', refusal: { code: 'not_saved' } }, 'nothing started. Try again.'],
      [{ kind: 'signed-out' }, 'signed out'],
    ] as const) {
      const { deps, opened, answer } = stand();
      const sent = sendFactorySession('w-1', factory, 'Price it', deps);
      answer(answered);
      expect(await sent).toBe('refused');
      expect(opened).toEqual([]);
      expect(factorySessionStartOf('w-1', factory.id).problem).toContain(words);
    }
    expect(factorySessionDraftOf('w-1', factory.id)).toBe('Price it');
    hide();
  });

  it('reads a start that throws as the API not answering', async () => {
    const factory = aFactory();
    const deps: FactorySessionStartDeps = {
      start: () => Promise.reject(new Error('no network')),
      open: () => {},
    };
    expect(await sendFactorySession('w-1', factory, 'Price it', deps)).toBe('refused');
    expect(factorySessionStartOf('w-1', factory.id).problem).toContain('isn’t answering');
  });

  it('counts each page shown once, however often it is hidden', () => {
    const factory = aFactory();
    const first = showFactorySessionPage('w-1', factory.id);
    const second = showFactorySessionPage('w-1', factory.id);
    first();
    first();
    // The second page still shows, so a start that lands would open its run.
    const { deps, opened, answer } = stand();
    const sent = sendFactorySession('w-1', factory, 'Price it', deps);
    answer({ kind: 'started', session: session('cs-3') });
    return sent.then((outcome) => {
      expect(outcome).toBe('opened');
      expect(opened).toEqual(['#/runs/cs-3']);
      second();
    });
  });
});
