import { describe, expect, it } from 'vite-plus/test';

import {
  armedFresh,
  confirmed,
  disarmedFresh,
  EMPTY_DRAFT,
  isEmptyDraft,
  messageOnItsWay,
  refused,
  sent,
  typed,
} from './draft.ts';
import type { ComposerDraft, DraftUpdate, UnconfirmedMessage } from './draft.ts';

const message = (commandId: string): UnconfirmedMessage => ({
  text: 'Fix the flaky test',
  attachmentIds: [],
  command: { commandId } as unknown as UnconfirmedMessage['command'],
  reason: null,
});

const apply = (draft: ComposerDraft, ...updates: DraftUpdate[]) =>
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

describe("`/clear`'s arm (t3's fresh session)", () => {
  const fresh = (commandId: string): UnconfirmedMessage => ({
    ...message(commandId),
    command: { commandId, freshContext: true } as unknown as UnconfirmedMessage['command'],
  });

  it('keeps an armed draft, which the undo lets go', () => {
    expect(isEmptyDraft(apply(EMPTY_DRAFT, armedFresh))).toBe(false);
    expect(isEmptyDraft(apply(EMPTY_DRAFT, armedFresh, disarmedFresh))).toBe(true);
  });

  it('is spent by the message that carried it, and kept when made while a message was on its way', () => {
    const carried = fresh('c-3');
    const spent = apply(EMPTY_DRAFT, armedFresh, typed('Fix the flaky test'), sent(carried));
    expect(apply(spent, confirmed(carried)).freshContext).toBeUndefined();
    const plain = message('c-4');
    const later = apply(EMPTY_DRAFT, typed('Fix the flaky test'), sent(plain), armedFresh);
    expect(apply(later, confirmed(plain)).freshContext).toBe(true);
  });
});
