import { describe, expect, it } from 'vitest';
import {
  SLACK_THREAD_MESSAGES_MAX,
  SLACK_THREAD_TEXT_MAX,
  slackThreadOf,
  tsBefore,
  tsTime,
} from './slackThread.js';
import type { SlackThreadEntry } from './slackThread.js';

const BOT = 'U0BOT';
const HANDLED = '1795000900.000100';

const said = (ts: string, userId: string | null, text: string, subtype: string | null = null) =>
  ({ ts, userId, subtype, text }) satisfies SlackThreadEntry;

describe("a thread's timestamps", () => {
  it('compare exactly, whatever their digits', () => {
    expect(tsBefore('1795000000.000100', '1795000000.000200')).toBe(true);
    expect(tsBefore('1795000000.0002', '1795000000.000100')).toBe(false);
    expect(tsBefore('999999999.999999', '1795000000.000001')).toBe(true);
    expect(tsBefore('1795000000.000100', '1795000000.000100')).toBe(false);
  });

  it('read as an ISO time', () => {
    expect(tsTime('1795000000.000100')).toBe('2026-11-18T11:06:40.000Z');
    expect(tsTime('1795000000.250000')).toBe('2026-11-18T11:06:40.250Z');
  });
});

describe('what a request is told of its thread', () => {
  it('is what was said before its message, oldest first, with who and when, the bot marked', () => {
    const thread = slackThreadOf(
      [
        said('1795000100.000100', BOT, 'Priced the catalog in euros.'),
        said('1795000000.000100', 'U0DANA', '<@U0BOT> price the catalog in euros'),
        said(HANDLED, 'U0FAY', 'summarize what has been said here'),
        said('1795000950.000100', 'U0DANA', 'Written after it.'),
        said('1795000200.000100', null, 'A deploy finished.', 'bot_message'),
      ],
      { botUserId: BOT, before: HANDLED },
    );
    expect(thread).toEqual({
      messages: [
        {
          author: 'U0DANA',
          fromBot: false,
          at: tsTime('1795000000.000100'),
          text: '<@U0BOT> price the catalog in euros',
        },
        {
          author: BOT,
          fromBot: true,
          at: tsTime('1795000100.000100'),
          text: 'Priced the catalog in euros.',
        },
        {
          author: null,
          fromBot: false,
          at: tsTime('1795000200.000100'),
          text: 'A deploy finished.',
        },
      ],
      leftOut: 0,
    });
  });

  it('keeps only what says something: no empty message, aside, join or notice', () => {
    const thread = slackThreadOf(
      [
        said('1795000000.000100', 'U0DANA', 'Kept.'),
        said('1795000001.000100', 'U0DANA', '   '),
        said('1795000002.000100', 'U0DANA', '(aside) not for the bot'),
        said('1795000003.000100', 'U0FAY', 'joined', 'channel_join'),
        said('1795000004.000100', 'U0FAY', 'Also kept.', 'thread_broadcast'),
      ],
      { botUserId: BOT, before: HANDLED },
    );
    expect(thread.messages.map((message) => message.text)).toEqual(['Kept.', 'Also kept.']);
    expect(thread.leftOut).toBe(0);
  });

  it(`keeps the newest ${SLACK_THREAD_MESSAGES_MAX}, saying how many earlier ones were left out`, () => {
    const many = Array.from({ length: SLACK_THREAD_MESSAGES_MAX + 7 }, (_, index) =>
      said(`1795000${String(index).padStart(3, '0')}.000100`, 'U0DANA', `Message ${index}`),
    );
    const thread = slackThreadOf(many, { botUserId: BOT, before: HANDLED });
    expect(thread.messages).toHaveLength(SLACK_THREAD_MESSAGES_MAX);
    expect(thread.messages[0]?.text).toBe('Message 7');
    expect(thread.messages.at(-1)?.text).toBe(`Message ${SLACK_THREAD_MESSAGES_MAX + 6}`);
    expect(thread.leftOut).toBe(7);
  });

  it(`keeps the newest whole messages within ${SLACK_THREAD_TEXT_MAX} characters`, () => {
    const half = 'x'.repeat(SLACK_THREAD_TEXT_MAX / 2);
    const thread = slackThreadOf(
      [
        said('1795000000.000100', 'U0DANA', `${half}old`),
        said('1795000001.000100', 'U0DANA', half),
        said('1795000002.000100', 'U0DANA', half),
      ],
      { botUserId: BOT, before: HANDLED },
    );
    expect(thread.messages.map((message) => message.at)).toEqual([
      tsTime('1795000001.000100'),
      tsTime('1795000002.000100'),
    ]);
    expect(thread.leftOut).toBe(1);
  });

  it('cuts the newest message to fit when it alone is longer, and keeps nothing older', () => {
    const thread = slackThreadOf(
      [
        said('1795000000.000100', 'U0DANA', 'Older.'),
        said('1795000001.000100', 'U0DANA', '🙂'.repeat(SLACK_THREAD_TEXT_MAX + 10)),
      ],
      { botUserId: BOT, before: HANDLED },
    );
    const [only] = thread.messages;
    expect(thread.messages).toHaveLength(1);
    expect([...String(only?.text)]).toHaveLength(SLACK_THREAD_TEXT_MAX);
    expect(only?.text.endsWith('🙂…')).toBe(true);
    expect(thread.leftOut).toBe(1);
  });
});
