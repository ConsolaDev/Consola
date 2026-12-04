import { beforeEach, describe, expect, it } from 'vitest';
import type { SessionConversation } from '../../services/sessionConversation';
import { isInFront } from '../../sidePanel/layout';
import { layoutOf, useSidePanelStore } from '../../stores/sidePanelStore';
import { startSideChatIn } from './sideChatStart';

type Start = Awaited<ReturnType<SessionConversation['startSideChat']>>;

/** Two sessions of the window: the side chat is A's, and the person moves to B. */
const A = 'session-a';
const B = 'session-b';

const sidePanel = () => useSidePanelStore.getState();
const input = {
  message: undefined,
  runtimeMode: 'approval-required' as const,
  modelSelection: undefined,
};

/** A conversation whose host answers the start only when the test says so. */
function slowHost() {
  let answer: (start: Start) => void = () => {};
  const conversation = {
    startSideChat: () =>
      new Promise<Start>((resolve) => {
        answer = resolve;
      }),
  };
  return { conversation, answer: (start: Start) => answer(start) };
}

beforeEach(() => {
  useSidePanelStore.setState(useSidePanelStore.getInitialState(), true);
});

describe('startSideChatIn', () => {
  it('opens the Side chats tab in its own session, though the person moved to another meanwhile', async () => {
    const host = slowHost();
    const starting = startSideChatIn(A, host.conversation, input);

    // While the host answers, the person is on B and opens its side panel.
    sidePanel().openKind(B, 'files');
    const b = layoutOf(sidePanel(), B);

    host.answer({ started: true, threadId: 'thread-side' } as Start);
    expect((await starting).started).toBe(true);
    expect(isInFront(layoutOf(sidePanel(), A), 'side-chats')).toBe(true);
    expect(layoutOf(sidePanel(), B)).toBe(b);
  });

  it('opens nothing when the host does not start it', async () => {
    const host = slowHost();
    const starting = startSideChatIn(A, host.conversation, input);
    host.answer({ started: false, reason: 'The conversation was closed.' });
    expect(await starting).toEqual({ started: false, reason: 'The conversation was closed.' });
    expect(sidePanel().layouts).toEqual({});
  });
});
