import { describe, expect, it } from 'vitest';
import {
  conversationShowingOf,
  keptAppDocumentIds,
  keptAppDocumentsOf,
  recordNoticeOf,
  throughGateway,
} from './sessionChat';

describe('whether the chat takes the address as the session gateway’s', () => {
  it('is what the pass says, and only `host` drops the check', () => {
    expect(throughGateway({ via: 'gateway' })).toBe(true);
    expect(throughGateway({ via: 'host' })).toBe(false);
  });

  it('keeps the check for a `via` it does not know: it fails closed', () => {
    for (const via of ['Host', 'sandbox', '', undefined, null]) {
      expect(throughGateway({ via } as unknown as { via: 'gateway' })).toBe(true);
    }
  });
});

describe('where an ended session’s record stands, in words', () => {
  const seen = 'This page shows what it saw while the session ran.';

  it('says nothing while the session runs, or once its whole record shows', () => {
    expect(recordNoticeOf({ kind: 'not-read' }, 'host')).toBeNull();
    expect(
      recordNoticeOf({ kind: 'sealed', cutOff: null, droppedAppDocuments: [] }, 'record'),
    ).toBeNull();
  });

  it('says it reads the record, saves it, and tries again after a read with no answer', () => {
    const waiting = (answer: 'none' | 'copying' | null, error: string | null = null) =>
      recordNoticeOf({ kind: 'waiting', answer, error }, null);
    expect(waiting(null)).toEqual({
      tone: 'reading',
      words: 'Reading this session’s conversation…',
      retry: false,
      detail: null,
    });
    expect(waiting('none')).toMatchObject({ words: 'Saving this session’s conversation…' });
    expect(waiting('copying')).toMatchObject({ words: 'Saving this session’s conversation…' });
    expect(waiting('copying', 'Consola could not be reached.')).toMatchObject({
      tone: 'reading',
      words: 'Consola could not be reached. Trying again…',
      retry: false,
    });
  });

  it('says a session with no record has none, and one half kept was not saved, with Try again', () => {
    expect(recordNoticeOf({ kind: 'never-kept', answer: 'none' }, null)).toEqual({
      tone: 'problem',
      words: 'This session’s conversation was not kept.',
      retry: true,
      detail: null,
    });
    expect(recordNoticeOf({ kind: 'never-kept', answer: 'copying' }, null)).toMatchObject({
      words: 'This session’s conversation was not saved in full.',
      retry: true,
    });
    // A page that followed the session live keeps what it saw, and says so.
    expect(recordNoticeOf({ kind: 'never-kept', answer: 'none' }, 'host')).toMatchObject({
      words: `This session’s conversation was not kept. ${seen}`,
    });
  });

  it('says a read that got no answer in its words, with Try again', () => {
    expect(
      recordNoticeOf({ kind: 'unavailable', error: 'Consola could not be reached.' }, null),
    ).toEqual({
      tone: 'problem',
      words: 'Consola could not be reached.',
      retry: true,
      detail: null,
    });
  });

  it('says a record it cannot read, naming the field, and offers nothing to try', () => {
    expect(recordNoticeOf({ kind: 'unreadable', reason: '`events` is not a list' }, null)).toEqual({
      tone: 'problem',
      words: 'This session’s conversation was kept, but can’t be read.',
      retry: false,
      detail: '`events` is not a list',
    });
  });

  it.each([
    ['copy-fell-behind', 'its copy fell behind'],
    ['too-large', 'it grew too large to keep whole'],
    ['unfinished', 'the session stopped before it was saved in full'],
  ] as const)('says a record cut off (%s) may end early', (cutOff, reason) => {
    expect(recordNoticeOf({ kind: 'sealed', cutOff, droppedAppDocuments: [] }, 'record')).toEqual({
      tone: 'note',
      words: `This conversation may end early: ${reason}.`,
      retry: false,
      detail: null,
    });
    // Cut short of what the page saw live, which stays on screen.
    expect(
      recordNoticeOf({ kind: 'sealed', cutOff, droppedAppDocuments: [] }, 'host'),
    ).toMatchObject({
      words: `What was kept of this conversation ends early: ${reason}. ${seen}`,
    });
  });

  it('says the app views a record left out, alone or after a cut-off', () => {
    const dropped = { index: 0, reason: '`sha256` is not the document’s', by: 'sealer' };
    expect(
      recordNoticeOf({ kind: 'sealed', cutOff: null, droppedAppDocuments: [dropped] }, 'record'),
    ).toMatchObject({
      tone: 'note',
      words: 'An app in this conversation was not kept, so its tool shows as a plain row.',
    });
    expect(
      recordNoticeOf(
        { kind: 'sealed', cutOff: 'too-large', droppedAppDocuments: [dropped, dropped] },
        'record',
      ),
    ).toMatchObject({
      words:
        'This conversation may end early: it grew too large to keep whole. 2 apps in this conversation were not kept, so their tools show as plain rows.',
    });
  });
});

describe('the app documents a sealed record keeps, which alone the page asks an address for', () => {
  const sealed = (...ids: string[]) =>
    ({ kind: 'sealed', appDocuments: ids.map((attachmentId) => ({ attachmentId })) }) as const;

  it('are none before the record is sealed: a running session, or a record still read', () => {
    for (const record of [
      undefined,
      { kind: 'not-read' },
      { kind: 'waiting' },
      { kind: 'never-kept' },
      { kind: 'unavailable' },
      { kind: 'unreadable' },
    ] as const) {
      expect(keptAppDocumentsOf(record)).toBeNull();
    }
    expect(keptAppDocumentIds(null)).toEqual(new Set());
  });

  it('are the entries of a sealed record, the same key for the same list', () => {
    const kept = keptAppDocumentsOf(sealed('s-1-html-1', 's-1-html 2\n', 's-1-html-😀'));
    expect(kept).toBe(keptAppDocumentsOf(sealed('s-1-html-1', 's-1-html 2\n', 's-1-html-😀')));
    expect(keptAppDocumentIds(kept)).toEqual(
      new Set(['s-1-html-1', 's-1-html 2\n', 's-1-html-😀']),
    );
    expect(keptAppDocumentsOf(sealed())).toBe('');
    expect(keptAppDocumentIds(keptAppDocumentsOf(sealed()))).toEqual(new Set());
    expect(keptAppDocumentsOf(sealed('s-1-html-1'))).not.toBe(kept);
  });
});

describe('whether a chat’s conversation is on its way, which the run’s page lays itself out by', () => {
  it('shows once there is a conversation, whatever the record says', () => {
    expect(conversationShowingOf(true, undefined)).toBe('shown');
    expect(conversationShowingOf(true, { kind: 'waiting', answer: 'copying', error: null })).toBe(
      'shown',
    );
    expect(conversationShowingOf(true, { kind: 'never-kept', answer: 'none' })).toBe('shown');
  });

  it('is on its way while nothing was read yet, and while the first read waits for its answer', () => {
    expect(conversationShowingOf(false, undefined)).toBe('coming');
    expect(conversationShowingOf(false, { kind: 'not-read' })).toBe('coming');
    expect(conversationShowingOf(false, { kind: 'waiting', answer: null, error: null })).toBe(
      'coming',
    );
  });

  it('is not on its way while the record is saved or read again, nor once it will not show', () => {
    for (const answer of ['none', 'copying'] as const) {
      expect(conversationShowingOf(false, { kind: 'waiting', answer, error: null })).toBe(
        'not-coming',
      );
      expect(conversationShowingOf(false, { kind: 'never-kept', answer })).toBe('not-coming');
    }
    expect(
      conversationShowingOf(false, { kind: 'waiting', answer: null, error: 'No answer.' }),
    ).toBe('not-coming');
    expect(conversationShowingOf(false, { kind: 'unavailable', error: 'No answer.' })).toBe(
      'not-coming',
    );
    expect(conversationShowingOf(false, { kind: 'unreadable', reason: 'events' })).toBe(
      'not-coming',
    );
  });
});
