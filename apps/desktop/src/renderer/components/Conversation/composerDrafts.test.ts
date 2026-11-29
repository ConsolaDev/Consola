import { describe, expect, it } from 'vitest';
import type { UnconfirmedMessage } from '@consola/conversation-ui';
import { keepConversationsOf, keepSessionsOf } from '../../services/conversationRegistry';
import { composerDraftOf, pasteIntoComposerDraft, updateComposerDraft } from './composerDrafts';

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
});
