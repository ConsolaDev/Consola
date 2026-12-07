import { ThreadId, TurnItemId } from '@consola/conversation';
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import * as DateTime from 'effect/DateTime';
import { describe, expect, it } from 'vite-plus/test';

import { workLogEntryOf } from './entry.ts';
import { toolGroupIcon, workEntryIcon } from './icons.ts';

const AT = DateTime.makeUnsafe('2026-12-03T10:00:00.000Z');
const base = {
  id: TurnItemId.make('item-1'),
  threadId: ThreadId.make('thread-sprocket'),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: 'completed',
  title: null,
  startedAt: AT,
  completedAt: AT,
  updatedAt: AT,
} as const;
const tool = (toolName: string, input: unknown = {}, more: object = {}) =>
  ({ ...base, type: 'dynamic_tool', toolName, input, ...more }) as OrchestrationV2TurnItem;
const icon = (item: OrchestrationV2TurnItem) => workEntryIcon(workLogEntryOf(item));

describe('the icon of a step', () => {
  it('is of what it did', () => {
    expect(icon({ ...base, type: 'command_execution', input: 'ls' })).toBe('terminal');
    expect(icon({ ...base, type: 'reasoning', text: 'So.', streaming: false })).toBe('brain');
    expect(icon({ ...base, type: 'file_change', fileName: 'a.ts' })).toBe('pen');
    expect(icon({ ...base, type: 'file_search', pattern: 'a' })).toBe('search');
    expect(icon({ ...base, type: 'web_search', patterns: ['a'] })).toBe('globe');
    expect(icon(tool('Read', { file_path: 'a.ts' }))).toBe('eye');
    expect(icon(tool('Read', {}, { viewedImagePath: '/tmp/a.png' }))).toBe('image');
    expect(icon(tool('js'))).toBe('code');
    expect(icon(tool('lookup'))).toBe('wrench');
  });
});

describe('the icon of a group', () => {
  it('is of what its steps share, or a hammer', () => {
    expect(toolGroupIcon('command')).toBe('terminal');
    expect(toolGroupIcon('read')).toBe('eye');
    expect(toolGroupIcon('mixed')).toBe('hammer');
  });
});
