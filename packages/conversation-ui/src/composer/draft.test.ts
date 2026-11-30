import { describe, expect, it } from 'vite-plus/test';

import {
  type ComposerDraft,
  confirmed,
  EMPTY_DRAFT,
  messageOnItsWay,
  refused,
  sent,
  typed,
  type UnconfirmedMessage,
} from './draft.ts';

const message = (commandId: string): UnconfirmedMessage => ({
  text: 'Fix the flaky test',
  attachmentIds: [],
  command: { commandId } as unknown as UnconfirmedMessage['command'],
  reason: null,
});

const apply = (draft: ComposerDraft, ...updates: ((current: ComposerDraft) => ComposerDraft)[]) =>
  updates.reduce((current, update) => update(current), draft);

describe('messageOnItsWay', () => {
  it('holds from the send until the host takes the message', () => {
    const sending = message('c-1');
    const draft = apply(EMPTY_DRAFT, typed('Fix the flaky test'));
    expect(messageOnItsWay(draft)).toBe(false);
    const onItsWay = apply(draft, sent(sending));
    expect(messageOnItsWay(onItsWay)).toBe(true);
    expect(messageOnItsWay(apply(onItsWay, confirmed(sending)))).toBe(false);
  });

  it('ends with a refusal, and does not come back as the person types the same text again', () => {
    const sending = message('c-2');
    const refusedDraft = apply(
      EMPTY_DRAFT,
      typed('Fix the flaky test'),
      sent(sending),
      refused(sending, 'The provider session restarted.'),
    );
    expect(messageOnItsWay(refusedDraft)).toBe(false);
    // The person typed and took it back: the refusal is no longer said, and nothing is on its way.
    const retyped = apply(refusedDraft, typed('Fix the flaky test!'), typed('Fix the flaky test'));
    expect(retyped.unconfirmed?.reason).toBeNull();
    expect(messageOnItsWay(retyped)).toBe(false);
    // Sent again, the same command is on its way again.
    expect(messageOnItsWay(apply(retyped, sent(sending)))).toBe(true);
  });
});
