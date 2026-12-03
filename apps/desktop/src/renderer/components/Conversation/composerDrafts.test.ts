import { describe, expect, it } from 'vitest';
import type { UnconfirmedMessage } from '@consola/conversation-ui';
import { keepConversationsOf, keepSessionsOf } from '../../services/conversationRegistry';
import {
  composerDraftOf,
  pasteIntoComposerDraft,
  questionDraftsOf,
  updateComposerDraft,
  updateQuestionDrafts,
} from './composerDrafts';

describe("a session's composer draft", () => {
  it('outlives a workspace switch, as terminal text does, and goes only with its session', () => {
    updateComposerDraft('s-1', (draft) => ({ ...draft, text: 'A draft for later' }));
    updateComposerDraft('s-2', (draft) => ({ ...draft, text: 'Another' }));

    // The window shows another workspace: its conversations are let go, their drafts kept.
    keepConversationsOf(new Set());
    keepSessionsOf(new Set(['s-1', 's-2']));
    expect(composerDraftOf('s-1').text).toBe('A draft for later');

    // The second session is deleted: its draft goes with it.
    keepSessionsOf(new Set(['s-1']));
    expect(composerDraftOf('s-1').text).toBe('A draft for later');
    expect(composerDraftOf('s-2').text).toBe('');
    keepSessionsOf(new Set());
  });

  it('takes pasted text at its end, after a space, and stops saying the last refusal', () => {
    pasteIntoComposerDraft('s-3', '@src/catalog.ts (line 4) ');
    expect(composerDraftOf('s-3').text).toBe('@src/catalog.ts (line 4) ');
    pasteIntoComposerDraft('s-3', 'and @src/portal.ts (lines 1-2) ');
    expect(composerDraftOf('s-3').text).toBe(
      '@src/catalog.ts (line 4) and @src/portal.ts (lines 1-2) ',
    );

    const command = {} as UnconfirmedMessage['command'];
    updateComposerDraft('s-4', (draft) => ({
      ...draft,
      text: 'Fix the flaky test',
      unconfirmed: { text: 'Fix the flaky test', attachmentIds: [], command, reason: 'Refused.' },
    }));
    pasteIntoComposerDraft('s-4', 'Read the CI log first.');
    expect(composerDraftOf('s-4').text).toBe('Fix the flaky test Read the CI log first.');
    expect(composerDraftOf('s-4').unconfirmed?.reason).toBeNull();
    keepSessionsOf(new Set());
  });

  it('keeps a paste apart while a message is on its way, so the sent text is not left to resend', () => {
    const sending: UnconfirmedMessage = {
      text: 'Fix the flaky test',
      attachmentIds: [],
      command: {} as UnconfirmedMessage['command'],
      reason: null,
    };
    // As the composer sends: the box keeps the text, read-only, while the host has not answered.
    const send = (sessionId: string) =>
      updateComposerDraft(sessionId, (draft) => ({
        ...draft,
        text: 'Fix the flaky test',
        unconfirmed: { ...sending, onItsWay: true },
      }));

    send('s-5');
    pasteIntoComposerDraft('s-5', '@src/catalog.ts (line 4)');
    pasteIntoComposerDraft('s-5', 'Read the CI log first.');
    expect(composerDraftOf('s-5').text).toBe('Fix the flaky test');
    // The host took it (the composer's `confirmed`): the box empties, then takes what was pasted.
    updateComposerDraft('s-5', (draft) => ({ ...draft, text: '', unconfirmed: null }));
    expect(composerDraftOf('s-5')).toMatchObject({
      text: '@src/catalog.ts (line 4) Read the CI log first.',
      unconfirmed: null,
    });

    send('s-6');
    pasteIntoComposerDraft('s-6', 'Read the CI log first.');
    // The host refused it (the composer's `refused`): the paste joins the refused text, which is
    // then a new message.
    updateComposerDraft('s-6', (draft) => ({
      ...draft,
      unconfirmed: { ...sending, reason: 'Refused.', onItsWay: false },
    }));
    expect(composerDraftOf('s-6').text).toBe('Fix the flaky test Read the CI log first.');
    expect(composerDraftOf('s-6').unconfirmed?.reason).toBeNull();

    // A paste held for a session that is deleted goes with it.
    send('s-7');
    pasteIntoComposerDraft('s-7', 'Never shown.');
    keepSessionsOf(new Set());
    updateComposerDraft('s-7', (draft) => ({ ...draft, text: '', unconfirmed: null }));
    expect(composerDraftOf('s-7').text).toBe('');
    keepSessionsOf(new Set());
  });
});

describe("a session's half-filled answers", () => {
  const said = (customAnswer: string) => ({ 'request-1': { scope: { customAnswer } } });

  it('are kept for each of its threads, outlive a workspace switch, and go with the session', () => {
    updateQuestionDrafts('q-1', 'thread-1', () => said('Both'));
    updateQuestionDrafts('q-1', 'side-chat-1', () => said('Neither'));
    updateQuestionDrafts('q-2', 'thread-2', () => said('Only one'));
    keepConversationsOf(new Set());
    keepSessionsOf(new Set(['q-1', 'q-2']));
    expect(questionDraftsOf('q-1', 'thread-1')).toEqual(said('Both'));
    expect(questionDraftsOf('q-1', 'side-chat-1')).toEqual(said('Neither'));

    // One thread's answered question says nothing of another's.
    updateQuestionDrafts('q-1', 'side-chat-1', () => ({}));
    expect(questionDraftsOf('q-1', 'side-chat-1')).toEqual({});
    expect(questionDraftsOf('q-1', 'thread-1')).toEqual(said('Both'));

    keepSessionsOf(new Set(['q-2']));
    expect(questionDraftsOf('q-1', 'thread-1')).toEqual({});
    expect(questionDraftsOf('q-2', 'thread-2')).toEqual(said('Only one'));
    keepSessionsOf(new Set());
  });

  it('are the same object until they change, so nothing is drawn again for them', () => {
    expect(questionDraftsOf('q-3', 'thread-3')).toBe(questionDraftsOf('q-4', 'thread-4'));
    updateQuestionDrafts('q-3', 'thread-3', () => said('Both'));
    const before = questionDraftsOf('q-3', 'thread-3');
    updateQuestionDrafts('q-3', 'thread-3', (current) => current);
    expect(questionDraftsOf('q-3', 'thread-3')).toBe(before);
    keepSessionsOf(new Set());
  });
});
