import { describe, expect, it } from 'vitest';
import { composerDraftOf, updateComposerDraft } from './composerDrafts';

describe("a session's composer draft", () => {
  it('is held per session, and an update applies to what is held when it lands', () => {
    updateComposerDraft('cs-1', (draft) => ({ ...draft, text: 'Fix the login' }));
    updateComposerDraft('cs-2', (draft) => ({ ...draft, text: 'Another session' }));
    // A send that settles later applies to the text typed since.
    updateComposerDraft('cs-1', (draft) => ({ ...draft, text: `${draft.text} page` }));
    expect(composerDraftOf('cs-1')).toEqual({ text: 'Fix the login page', unconfirmed: null });
    expect(composerDraftOf('cs-2')).toEqual({ text: 'Another session', unconfirmed: null });
  });

  it('holds nothing once emptied, and starts empty for a session with none', () => {
    updateComposerDraft('cs-1', () => ({ text: '', unconfirmed: null }));
    expect(composerDraftOf('cs-1')).toEqual({ text: '', unconfirmed: null });
    expect(composerDraftOf('cs-never')).toEqual({ text: '', unconfirmed: null });
  });
});
