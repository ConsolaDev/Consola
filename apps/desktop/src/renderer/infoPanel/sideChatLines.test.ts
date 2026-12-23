import { describe, expect, it } from 'vitest';
import { sideChatLabels } from './sideChatLines';

const chats = (...titles: string[]) => titles.map((title) => ({ title }));

describe("what side chats' rows are called", () => {
  it('is each title as it is', () => {
    expect(sideChatLabels(chats('Why a mutex?', 'Rename the flag'))).toEqual([
      'Why a mutex?',
      'Rename the flag',
    ]);
  });

  it('numbers the ones that share a title, oldest first, and no other', () => {
    expect(sideChatLabels(chats('Side chat', 'Why a mutex?', 'Side chat', 'Side chat'))).toEqual([
      'Side chat 1',
      'Why a mutex?',
      'Side chat 2',
      'Side chat 3',
    ]);
  });

  it('is nothing for none', () => {
    expect(sideChatLabels([])).toEqual([]);
  });
});
