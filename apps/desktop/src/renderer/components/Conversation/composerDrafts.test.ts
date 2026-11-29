import { describe, expect, it } from 'vitest';
import { keepConversationsOf, keepSessionsOf } from '../../services/conversationRegistry';
import { composerDraftOf, updateComposerDraft } from './composerDrafts';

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
});
