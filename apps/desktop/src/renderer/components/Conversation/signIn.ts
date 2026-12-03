import type { OrchestrationV2ThreadProjection, RunId } from '@consola/conversation';
import { currentFailure, resendCommand } from '@consola/conversation-ui';
import type { ConversationSignIn } from '@consola/conversation-ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { launchFieldsFor } from '../../../shared/harness';
import { SIGNED_OUT } from '../../../shared/harnessSignIn';
import type { HarnessSignInState } from '../../../shared/harnessSignIn';
import { conversationBridge } from '../../services/conversationBridge';
import type { SessionConversation } from '../../services/sessionConversation';
import { useHarnessCapabilitiesStore } from '../../stores/harnessCapabilitiesStore';
import { useHarnessStore } from '../../stores/harnessStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { conversationSignInOf } from './signInFacts';

/** What Try again says of a message that is not the person's, or no longer in the thread. */
export const CANNOT_SEND_AGAIN = "That message can't be sent again from here.";

const words = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Main's answer to where the harness's sign-in stands, followed while the thread has a current
 * failure (`runId`). Pushes are heard before the first answer is asked for, so none is lost, and
 * one that came first is the newer.
 */
function useSignInState(sessionId: string, following: boolean): HarnessSignInState {
  const [state, setState] = useState<HarnessSignInState>(SIGNED_OUT);
  useEffect(() => {
    if (!following) return undefined;
    let live = true;
    let heard = false;
    const stop = conversationBridge.onSignInChanged((change) => {
      if (!change.sessionIds.includes(sessionId)) return;
      heard = true;
      setState(change.state);
    });
    conversationBridge.signInState(sessionId).then(
      (now) => {
        if (live && !heard) setState(now);
      },
      () => undefined,
    );
    return () => {
      live = false;
      stop();
    };
  }, [sessionId, following]);
  return state;
}

/**
 * The sign-in the conversation's failed row offers while the conversation is live, or undefined
 * where there is nothing to sign in. Nothing here starts one but the person's press.
 */
export function useConversationSignIn(
  sessionId: string,
  projection: OrchestrationV2ThreadProjection | null,
  live: boolean,
): ConversationSignIn | undefined {
  const runId = useMemo(() => currentFailure(projection)?.runId ?? null, [projection]);
  const harnessId = useWorkspaceStore(
    (store) =>
      store.workspaces
        .flatMap((workspace) => workspace.sessions)
        .find((session) => session.id === sessionId)?.harnessId,
  );
  const harness = useHarnessStore((store) =>
    store.harnesses.find((candidate) => candidate.id === harnessId),
  );
  const state = useSignInState(sessionId, live && runId !== null);
  const [refusal, setRefusal] = useState<{ runId: string; words: string } | null>(null);

  // Who the harness is signed in as has changed: what the window already shows of it is read again.
  const signedIn = state.phase === 'signed_in';
  useEffect(() => {
    if (!signedIn || harnessId === undefined) return;
    const { getHarness, probeHarness } = useHarnessStore.getState();
    const record = getHarness(harnessId);
    if (record === undefined) return;
    void probeHarness(record);
    const capabilities = useHarnessCapabilitiesStore.getState();
    if (capabilities.get(harnessId).state === 'ready') {
      void capabilities.refresh(harnessId, launchFieldsFor(record));
    }
  }, [signedIn, harnessId]);

  const start = useCallback(() => {
    if (runId === null) return;
    setRefusal(null);
    conversationBridge.signIn(sessionId, runId).then(
      (answer) => {
        if (answer.status === 'refused') setRefusal({ runId, words: answer.reason });
      },
      (error: unknown) => setRefusal({ runId, words: words(error) }),
    );
  }, [sessionId, runId]);
  const cancel = useCallback(() => {
    void conversationBridge.cancelSignIn(sessionId).catch(() => undefined);
  }, [sessionId]);

  return useMemo(
    () =>
      live
        ? (conversationSignInOf({ harness, state, runId, refusal, start, cancel }) ?? undefined)
        : undefined,
    [live, harness, state, runId, refusal, start, cancel],
  );
}

/** Sends a failed run's own message again, on the model the next message would go to. */
export async function sendAgain(
  conversation: Pick<SessionConversation, 'view' | 'runCommand'>,
  runId: RunId,
  modelSelection: ReturnType<SessionConversation['modelSelection']>,
): Promise<void> {
  // Read at the press: the thread may have moved on since the row was drawn.
  const projection = conversation.view().conversation?.stream.projection ?? null;
  const command = projection === null ? null : resendCommand(projection, runId);
  if (command === null) throw new Error(CANNOT_SEND_AGAIN);
  await conversation.runCommand({
    ...command,
    input: {
      ...command.input,
      ...(modelSelection === undefined ? {} : { modelSelection }),
    },
  });
}
