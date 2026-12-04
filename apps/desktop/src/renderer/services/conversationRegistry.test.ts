import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_HELD_CONVERSATIONS,
  conversationKey,
  heldConversation,
  heldConversationCount,
  holdConversation,
  keepConversationsOf,
  keepSessionsOf,
  onHeldChange,
  onSessionsExisting,
  showConversation,
} from './conversationRegistry';

const conversation = (sessionId: string) => ({ sessionId, close: vi.fn() });

afterEach(() => keepConversationsOf(new Set()));

describe('the conversations a window holds while their panes are away', () => {
  it('keeps a conversation past its view, so a remount finds the same one', () => {
    const one = conversation('s-1');
    holdConversation('s-1:c', one);
    const unmount = showConversation('s-1:c');
    unmount();
    expect(heldConversation('s-1:c')).toBe(one);
    expect(one.close).not.toHaveBeenCalled();
  });

  it('lets go of the least recently shown past the cap, never one a view shows', () => {
    const shown = conversation('s-0');
    holdConversation('s-0:c', shown);
    const stillShown = showConversation('s-0:c');
    const others = Array.from({ length: MAX_HELD_CONVERSATIONS }, (_, index) =>
      conversation(`s-${index + 1}`),
    );
    for (const [index, other] of others.entries()) {
      holdConversation(`s-${index + 1}:c`, other);
      showConversation(`s-${index + 1}:c`)();
    }
    expect(heldConversationCount()).toBe(MAX_HELD_CONVERSATIONS);
    expect(shown.close).not.toHaveBeenCalled();
    expect(others[0]?.close).toHaveBeenCalledOnce();
    expect(heldConversation('s-1:c')).toBeUndefined();
    stillShown();
  });

  it('lets go of every conversation whose session left the window, and nothing else', () => {
    const kept = conversation('s-1');
    const gone = conversation('s-2');
    holdConversation('s-1:c', kept);
    holdConversation('s-2:c', gone);
    const heard: string[][] = [];
    const stop = onSessionsExisting((ids) => heard.push([...ids]));
    keepConversationsOf(new Set(['s-1']));
    expect(gone.close).toHaveBeenCalledOnce();
    expect(kept.close).not.toHaveBeenCalled();
    expect(heldConversation('s-2:c')).toBeUndefined();
    // A workspace switch lets its conversations go, never what is kept beside them.
    expect(heard).toEqual([]);
    // That goes only with its session, gone from every workspace.
    keepSessionsOf(new Set(['s-2']));
    stop();
    expect(heard).toEqual([['s-2']]);
  });
});

describe('what is drawn beside a pane', () => {
  it('hears when a conversation is held or let go, never while the pane that did it renders', async () => {
    const heard = vi.fn();
    const stop = onHeldChange(heard);
    const key = conversationKey({ id: 's-1', claudeSessionId: 'c-1' });
    holdConversation(key, conversation('s-1'));
    expect(heard).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(heard).toHaveBeenCalledOnce();

    keepConversationsOf(new Set());
    expect(heldConversation(key)).toBeUndefined();
    await Promise.resolve();
    expect(heard).toHaveBeenCalledTimes(2);

    stop();
    holdConversation(key, conversation('s-1'));
    await Promise.resolve();
    expect(heard).toHaveBeenCalledTimes(2);
  });
});
