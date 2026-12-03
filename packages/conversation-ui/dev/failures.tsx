/**
 * The dev page's failures (`?view=failures`): a first message, an MCP server that needs a sign-in
 * and a run that failed signed out, in each step of the sign-in, with the row's own buttons moving
 * it on as an app would (a press of Sign in waits, then signs in, or fails with `?then=failed`);
 * the same run in a cloud session, which has no sign-in; a run the agent failed; a connection that
 * dropped; and failures the thread has moved past. `?state=` picks the first step, `?scene=` one
 * scene alone.
 */
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { MessageId, PROVIDER_SIGNED_OUT_CODE, RunId } from '@consola/conversation';
import { useState } from 'react';

import { ConversationTimeline } from '../src/index.ts';
import type { ConversationSignInState } from '../src/index.ts';
import { CLAUDE_THREAD, runOf } from '../src/testing/composer.ts';
import { assistantMessage, itemBase, projectionOf, userMessage } from '../src/testing/items.ts';

const RUN = RunId.make('run-sprocket-1');
const LATER = RunId.make('run-sprocket-2');

const notice = (id: string, ordinal: number, server: string): OrchestrationV2TurnItem => ({
  ...itemBase(id, ordinal),
  type: 'system_notice',
  message: `The ${server} MCP server needs a sign-in before Claude can use it.`,
  mcpSignIn: { server },
});

type Failure = Extract<OrchestrationV2TurnItem, { type: 'error' }>['failure'];

const error = (id: string, ordinal: number, failure: Failure): OrchestrationV2TurnItem => ({
  ...itemBase(id, ordinal, 'failed'),
  providerThreadId: CLAUDE_THREAD.id,
  type: 'error',
  failure,
});

const SIGNED_OUT: Failure = {
  class: 'provider_error',
  message:
    'Claude is signed out. Run `claude auth login` with CLAUDE_CONFIG_DIR set to "/Users/sam/.claude-personal" on this machine, then send the message again. If you use an API key, check this profile\'s key instead.',
  code: PROVIDER_SIGNED_OUT_CODE,
  retryable: null,
};
const FAILED: Failure = {
  class: 'provider_error',
  message:
    'Claude gave up after repeated API errors. Run `claude doctor` in the catalog-portal folder to see what it reports.',
  code: 'api_error',
  retryable: null,
};
const DROPPED: Failure = {
  class: 'transport_error',
  message: 'The provider event stream closed unexpectedly.',
  code: 'stream_closed',
  retryable: null,
};

const ask = { ...userMessage('ask', 0, 'Fix the flaky search test in catalog-portal.') };

const failedWith = (items: readonly OrchestrationV2TurnItem[]) => ({
  ...projectionOf([ask, ...items]),
  providerThreads: [CLAUDE_THREAD],
  runs: [runOf('failed', RUN)],
});

const SCENES = {
  signedOut: failedWith([notice('notion', 1, 'notion'), error('out', 2, SIGNED_OUT)]),
  cloud: failedWith([error('cloud', 1, SIGNED_OUT)]),
  failed: failedWith([
    notice('notion', 1, 'notion'),
    notice('miro', 2, 'miro'),
    error('failed', 3, FAILED),
  ]),
  dropped: failedWith([error('dropped', 1, DROPPED)]),
  history: {
    ...projectionOf([
      ask,
      notice('notion', 1, 'notion'),
      error('out', 2, SIGNED_OUT),
      error('failed', 3, FAILED),
      {
        ...itemBase('limit', 4),
        type: 'system_notice',
        message: 'The session will stop after ten idle minutes.',
        level: 'warning',
      },
      { ...userMessage('again', 5, 'Fix the flaky search test in catalog-portal.'), runId: LATER },
      {
        ...assistantMessage(
          'answer',
          6,
          'The test waits for the index now, so it no longer races.',
        ),
        runId: LATER,
      },
    ]),
    runs: [
      runOf('failed', RUN),
      { ...runOf('completed', LATER), ordinal: 2, userMessageId: MessageId.make('message-again') },
    ],
  },
} as const;
type Scene = keyof typeof SCENES;
const isScene = (name: string | null): name is Scene =>
  name !== null && Object.hasOwn(SCENES, name);

const STATES: Record<string, ConversationSignInState> = {
  signed_out: { phase: 'signed_out' },
  waiting: { phase: 'waiting' },
  signed_in: { phase: 'signed_in', account: 'sam@sprocket.test' },
  failed: {
    phase: 'failed',
    words: 'The browser closed before the sign-in finished. Sign in again.',
  },
};

const shown = new URLSearchParams(globalThis.location.search);
const FAILED_STEP: ConversationSignInState = {
  phase: 'failed',
  words: 'The browser closed before the sign-in finished. Sign in again.',
};

export function FailuresPage() {
  const [state, setState] = useState<ConversationSignInState>(
    STATES[shown.get('state') ?? 'signed_out'] ?? { phase: 'signed_out' },
  );
  const only = shown.get('scene');
  const scenes = isScene(only) ? [only] : (Object.keys(SCENES) as Scene[]);
  const signIn = {
    agent: 'Claude',
    profile: 'Personal',
    state,
    start: () => {
      setState({ phase: 'waiting' });
      setTimeout(
        () =>
          setState((now) =>
            now.phase !== 'waiting'
              ? now
              : shown.get('then') === 'failed'
                ? FAILED_STEP
                : { phase: 'signed_in', account: 'sam@sprocket.test' },
          ),
        1500,
      );
    },
    cancel: () => setState({ phase: 'signed_out' }),
  };
  const onTryAgain = async () => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    throw new Error('The host did not take the message. Try again in a moment.');
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'auto' }}>
      {scenes.map((scene) => (
        <div
          data-scene={scene}
          key={scene}
          style={{ flex: 'none', height: scene === 'history' ? 320 : 230 }}
        >
          <ConversationTimeline
            onTryAgain={scene === 'cloud' ? undefined : onTryAgain}
            projection={SCENES[scene]}
            signIn={scene === 'cloud' ? undefined : signIn}
            status="live"
          />
        </div>
      ))}
    </div>
  );
}
