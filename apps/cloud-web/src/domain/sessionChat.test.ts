import { describe, expect, it } from 'vitest';
import { isGatewayAddress, recordNoticeOf, shownModel } from './sessionChat';

const SESSION_ID = '0b9d4c4e-6f1a-4c9e-9d1e-3a2b1c0d9e8f';
const TAG = '0123456789abcdef0123';

describe('the session gateway’s address', () => {
  it.each([
    [`https://${SESSION_ID}-${TAG}.sessions.sprocket.test`, true],
    [`http://${SESSION_ID}-${TAG}.sessions.localhost:5180`, true],
    // Another session's gateway address is still the gateway's: the client then refuses it.
    [`https://7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f-${TAG}.sessions.sprocket.test`, true],
    // A sandbox's own address, in development and at a provider.
    ['http://127.0.0.1:41817', false],
    ['https://49999-i2k4m6p8r0t2v4x6z8b0.e2b.test', false],
    // A label with no host under it, a short tag, or no address at all.
    [`http://${SESSION_ID}-${TAG}`, false],
    [`https://${SESSION_ID}-0123.sessions.sprocket.test`, false],
    ['not an address', false],
  ])('%s is the gateway’s: %s', (address, gateway) => {
    expect(isGatewayAddress(address)).toBe(gateway);
  });
});

describe('the model the picker shows', () => {
  const choices = [
    { slug: 'claude-opus', name: 'Claude Opus' },
    { slug: 'claude-haiku', name: 'Claude Haiku' },
  ];

  it('is the person’s pick while it is offered, else the thread’s, else none', () => {
    expect(shownModel(choices, 'claude-haiku', 'claude-opus')).toBe('claude-haiku');
    expect(shownModel(choices, null, 'claude-opus')).toBe('claude-opus');
    expect(shownModel(choices, 'gone', 'claude-opus')).toBe('claude-opus');
    expect(shownModel(choices, null, 'not-offered')).toBeNull();
    expect(shownModel([], 'claude-opus', 'claude-opus')).toBeNull();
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
