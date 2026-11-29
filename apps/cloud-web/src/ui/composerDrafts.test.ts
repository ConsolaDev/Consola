import { describe, expect, it } from 'vitest';
import { composerDraftOf, updateComposerDraft } from './composerDrafts';

describe("a session's composer draft", () => {
  it('is held per session, and an update applies to what is held when it lands', () => {
    updateComposerDraft('cs-1', (draft) => ({ ...draft, text: 'Fix the login' }));
    updateComposerDraft('cs-2', (draft) => ({ ...draft, text: 'Another session' }));
    // A send that settles later applies to the text typed since.
    updateComposerDraft('cs-1', (draft) => ({ ...draft, text: `${draft.text} page` }));
    expect(composerDraftOf('cs-1')).toEqual({
      text: 'Fix the login page',
      attachments: [],
      unconfirmed: null,
    });
    expect(composerDraftOf('cs-2')).toEqual({
      text: 'Another session',
      attachments: [],
      unconfirmed: null,
    });
  });

  it('holds nothing once emptied, and starts empty for a session with none', () => {
    updateComposerDraft('cs-1', () => ({ text: '', attachments: [], unconfirmed: null }));
    expect(composerDraftOf('cs-1')).toEqual({ text: '', attachments: [], unconfirmed: null });
    expect(composerDraftOf('cs-never')).toEqual({ text: '', attachments: [], unconfirmed: null });
  });

  it('keeps a draft of attachments alone', () => {
    const file = new Blob(['Sprocket'], { type: 'text/plain' });
    const attachment = {
      uploadId: '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a',
      file,
      type: 'file',
      name: 'notes.txt',
      mimeType: 'text/plain',
      sizeBytes: 8,
    } as const;
    updateComposerDraft('cs-3', (draft) => ({ ...draft, attachments: [attachment] }));
    expect(composerDraftOf('cs-3').attachments).toEqual([attachment]);
  });
});
