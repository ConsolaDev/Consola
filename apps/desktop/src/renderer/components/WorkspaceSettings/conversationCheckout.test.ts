import { describe, expect, it } from 'vitest';
import {
  CONVERSATION_CHECKOUT_CHOICES,
  conversationCheckoutOf,
  conversationCheckoutUpdate,
} from './conversationCheckout';

describe("a workspace's choice for new conversations", () => {
  it('reads absent as the current checkout', () => {
    expect(conversationCheckoutOf({})).toBe('current');
    expect(conversationCheckoutOf({ conversationCheckout: 'new-worktree' })).toBe('new-worktree');
  });

  it('writes the current checkout as no field at all', () => {
    expect(conversationCheckoutUpdate('current')).toEqual({ conversationCheckout: undefined });
    expect(conversationCheckoutUpdate('new-worktree')).toEqual({
      conversationCheckout: 'new-worktree',
    });
  });

  it('lists the current checkout first', () => {
    expect(CONVERSATION_CHECKOUT_CHOICES.map((each) => each.choice)).toEqual([
      'current',
      'new-worktree',
    ]);
    expect(CONVERSATION_CHECKOUT_CHOICES.map((each) => each.label)).toEqual([
      'The current checkout',
      'A new worktree',
    ]);
  });
});
