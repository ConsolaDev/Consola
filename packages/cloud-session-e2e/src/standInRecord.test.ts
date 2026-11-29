/**
 * The runner's stand-in record (`@consola/runner`'s `src/testing/standInRecord.ts`, what its
 * stand-in host prints with `--record`), read as a page's client reads a sealed record: sealed as
 * the runner's cell seals it (runner-protocol's `sealConversationRecord`), through JSON, read with
 * `@consola/conversation`'s `readConversationRecord` and folded with `conversation-client`'s
 * `foldConversationRecord`. It takes no process, so a drift between those events and the wire is
 * seen here before the slow end-to-end case (`cloudSession.test.ts`, the record's case) meets it.
 */
import { readConversationRecord } from '@consola/conversation/conversationRecord';
import { foldConversationRecord } from '@consola/conversation-client/state/conversation';
import {
  STAND_IN_RECORD_NOTICE,
  STAND_IN_RECORD_STARTED_AT,
  STAND_IN_RECORD_TITLES,
  standInRecordEvents,
} from '@consola/runner/src/testing/standInRecord.ts';
import {
  conversationRecordEnd,
  conversationRecordHead,
  sealConversationRecord,
} from '@consola/runner-protocol';
import { describe, expect, it } from 'vite-plus/test';

const THREAD = 'session-sprocket-stand-in-record';

describe("the stand-in host's record", () => {
  it('reads as a whole record of its thread, and folds into the thread it describes', () => {
    const sealed = sealConversationRecord({
      head: conversationRecordHead({ threadId: THREAD, startedAt: STAND_IN_RECORD_STARTED_AT }),
      events: standInRecordEvents(THREAD),
      end: conversationRecordEnd({ endedAt: '2026-11-29T09:10:00.000Z', cutOff: null }),
    });
    expect(sealed.ok ? null : sealed.reason).toBeNull();
    if (!sealed.ok) return;
    expect(sealed.value.droppedAppDocuments).toEqual([]);

    // Through JSON, as the cell keeps the record and the app's route hands it out.
    const read = readConversationRecord(JSON.parse(JSON.stringify(sealed.value.record)));
    expect(read.ok ? null : read.reason).toBeNull();
    if (!read.ok) return;
    // Every event is one the wire knows: none is kept as an unknown one and skipped.
    expect(read.value.events.map((event) => event.kind)).toEqual(['event', 'event', 'event']);

    const folded = foldConversationRecord(read.value);
    expect(folded.sequence).toBe(6);
    expect(folded.projection?.thread).toMatchObject({
      id: THREAD,
      title: STAND_IN_RECORD_TITLES[1],
    });
    expect(folded.projection?.turnItems).toMatchObject([
      { type: 'system_notice', threadId: THREAD, message: STAND_IN_RECORD_NOTICE },
    ]);
  });
});
