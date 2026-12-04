import { describe, expect, it } from 'vitest';
import type { HarnessSignInState } from '../../../shared/harnessSignIn';
import { conversationSignInOf } from './signInFacts';

const PERSONAL = { driverId: 'claude', name: 'Personal', isBuiltIn: false } as const;
const BUILT_IN = { driverId: 'claude', name: 'Claude', isBuiltIn: true } as const;
const nothing = () => undefined;

const signInOf = (
  overrides: Partial<Parameters<typeof conversationSignInOf>[0]> & {
    state?: HarnessSignInState;
  } = {},
) =>
  conversationSignInOf({
    harness: PERSONAL,
    state: { phase: 'signed_out' },
    runId: 'run-1',
    refusal: null,
    start: nothing,
    cancel: nothing,
    ...overrides,
  });

describe('the sign-in a failed row offers', () => {
  it('names the agent as the person knows it, and a profile with a name of its own', () => {
    expect(signInOf()).toMatchObject({ agent: 'Claude', profile: 'Personal' });
    expect(signInOf({ harness: BUILT_IN })).toMatchObject({ agent: 'Claude' });
    expect(signInOf({ harness: BUILT_IN })).not.toHaveProperty('profile');
    for (const name of ['Claude', 'Claude Code']) {
      expect(signInOf({ harness: { ...PERSONAL, name } })).not.toHaveProperty('profile');
    }
    expect(
      signInOf({ harness: { driverId: 'codex', name: 'Work', isBuiltIn: false } }),
    ).toMatchObject({ agent: 'Codex', profile: 'Work' });
  });

  it('is nothing for a harness that is gone, or whose CLI Consola cannot sign in', () => {
    expect(signInOf({ harness: undefined })).toBeNull();
    expect(
      signInOf({ harness: { driverId: 'antigravity', name: 'Antigravity', isBuiltIn: false } }),
    ).toBeNull();
  });

  it("reads main's state for the run it was asked for, and as signed out for any other", () => {
    const states: Array<[HarnessSignInState, object]> = [
      [{ phase: 'waiting', runIds: ['run-1'] }, { phase: 'waiting' }],
      [{ phase: 'signed_in', runIds: ['run-1'] }, { phase: 'signed_in' }],
      [
        { phase: 'signed_in', runIds: ['run-0', 'run-1'], account: 'alice@sprocket.test' },
        { phase: 'signed_in', account: 'alice@sprocket.test' },
      ],
      [
        { phase: 'failed', runIds: ['run-1'], words: 'Sign-in did not finish.' },
        { phase: 'failed', words: 'Sign-in did not finish.' },
      ],
    ];
    for (const [state, drawn] of states) {
      expect(signInOf({ state })?.state).toEqual(drawn);
      expect(signInOf({ state, runId: 'run-2' })?.state).toEqual({ phase: 'signed_out' });
      expect(signInOf({ state, runId: null })?.state).toEqual({ phase: 'signed_out' });
    }
  });

  it("says why main did not start it, on that run's row alone", () => {
    const refusal = { runId: 'run-1', words: "This session's harness is gone." };
    expect(signInOf({ refusal })?.state).toEqual({ phase: 'failed', words: refusal.words });
    expect(signInOf({ refusal, runId: 'run-2' })?.state).toEqual({ phase: 'signed_out' });
    // Another window started it since: where it stands is what counts.
    expect(signInOf({ refusal, state: { phase: 'waiting', runIds: ['run-1'] } })?.state).toEqual({
      phase: 'waiting',
    });
  });
});
