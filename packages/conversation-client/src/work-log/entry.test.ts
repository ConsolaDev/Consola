import { NodeId, PlanId, ProviderDriverKind, ProviderInstanceId } from '@consola/conversation';
import { ThreadId, TurnItemId } from '@consola/conversation';
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import * as DateTime from 'effect/DateTime';
import { describe, expect, it } from 'vite-plus/test';

import { todoListLabel, turnItemTimes, workEntryIsVisible, workEntryLabel } from './entry.ts';
import { isCommandDescription, workLogEntryOf } from './entry.ts';
import { summarizeToolGroup } from './presentation.ts';
import { expectQuick, LONG } from '../testing/quick.ts';

const ROOT = '/Users/ada/code/sprocket/catalog-portal';
const AT = DateTime.makeUnsafe('2026-12-03T10:00:00.000Z');

type Kind = OrchestrationV2TurnItem['type'];
type ItemOf<K extends Kind> = Extract<OrchestrationV2TurnItem, { type: K }>;

const base = (
  status: OrchestrationV2TurnItem['status'] = 'completed',
  title: string | null = null,
) => ({
  id: TurnItemId.make('item-1'),
  threadId: ThreadId.make('thread-sprocket'),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status,
  title,
  startedAt: AT,
  completedAt: null,
  updatedAt: DateTime.add(AT, { seconds: 4 }),
});

const command = (
  input: string,
  title: string | null = null,
  status: OrchestrationV2TurnItem['status'] = 'completed',
): ItemOf<'command_execution'> => ({ ...base(status, title), type: 'command_execution', input });

const tool = (
  toolName: string,
  input: unknown,
  title: string | null = null,
): ItemOf<'dynamic_tool'> => ({
  ...base('completed', title),
  type: 'dynamic_tool',
  toolName,
  input,
});

const labelOf = (item: OrchestrationV2TurnItem) => workEntryLabel(workLogEntryOf(item), ROOT);

describe('isCommandDescription', () => {
  it.each(['Find the auth code', 'Run command tests', 'bash the stale lock', 'List'])(
    '%j describes a command',
    (title) => {
      expect(isCommandDescription(title, 'ls -la')).toBe(true);
    },
  );

  it.each([
    null,
    undefined,
    '',
    '  ',
    'Ran command',
    'Run command',
    'Command',
    // A harness that says how it went says no more of what it was.
    'Ran command completed',
    'bash',
    'Bash',
    'run_shell_command',
    'exec_command',
    'ls -la',
    '`ls  -la`',
  ])('%j does not', (title) => {
    expect(isCommandDescription(title, 'ls -la')).toBe(false);
  });
});

describe("a command's label", () => {
  it("is the agent's own words for it, on one line", () => {
    expect(labelOf(command(`cd ${ROOT} && grep -rn auth src`, 'Find the\n auth code'))).toBe(
      'Find the auth code',
    );
  });

  it('is the command when nothing says more: no folder change, short paths', () => {
    const input = `cd ${ROOT} && pnpm vitest run ${ROOT}/src/search.test.ts`;
    for (const title of [null, '', 'bash', 'Ran command', 'Command run', `\`${input}\``]) {
      expect(labelOf(command(input, title)), String(title)).toBe(
        'pnpm vitest run src/search.test.ts',
      );
    }
  });

  it('says what happened to one with no text', () => {
    expect(labelOf(command(' '))).toBe('Ran command');
    expect(labelOf(command('', null, 'running'))).toBe('Running command');
    expect(labelOf(command('', null, 'failed'))).toBe('Failed command');
  });
});

describe('what other steps say', () => {
  it("is a thought's first sentence", () => {
    expect(
      labelOf({
        ...base(),
        type: 'reasoning',
        text: 'The timer is the **suspect**. It only fails on a slow machine.',
        streaming: false,
      }),
    ).toBe('The timer is the suspect.');
    const empty = { ...base('running'), type: 'reasoning', text: ' ', streaming: true } as const;
    expect(labelOf(empty)).toBe('Thinking');
    expect(workEntryIsVisible(workLogEntryOf(empty))).toBe(false);
  });

  it('is what an edit did to its file', () => {
    const edit: ItemOf<'file_change'> = {
      ...base(),
      type: 'file_change',
      fileName: `${ROOT}/src/search.ts`,
      additions: 2,
      deletions: 1,
    };
    expect(labelOf(edit)).toBe('Edited src/search.ts');
    expect(
      labelOf({
        ...edit,
        changes: [
          { path: 'src/a.ts', operation: 'create' },
          { path: 'src/b.ts', operation: 'create' },
        ] as ItemOf<'file_change'>['changes'],
      }),
    ).toBe('Created src/a.ts +1 more');
  });

  it('never says that what runs, waits or was declined has been done', () => {
    const declined = { status: 'cancelled', toolNonExecutionKind: 'declined' } as const;
    const said = (item: OrchestrationV2TurnItem) =>
      [{ status: 'running' } as const, { status: 'waiting' } as const, declined].map((change) =>
        labelOf({ ...item, ...change } as OrchestrationV2TurnItem),
      );
    const all = (words: string) => [words, words, words];
    const edit: ItemOf<'file_change'> = {
      ...base(),
      type: 'file_change',
      fileName: `${ROOT}/src/search.ts`,
    };
    expect(said(edit)).toEqual(all('Edit src/search.ts'));
    for (const [operation, words] of [
      ['create', 'Create'],
      ['delete', 'Delete'],
      ['move', 'Move'],
      ['rename', 'Rename'],
    ]) {
      const changes = [{ path: 'src/a.ts', operation }] as ItemOf<'file_change'>['changes'];
      expect(said({ ...edit, changes })).toEqual(all(`${words} src/a.ts`));
    }
    expect(said(tool('Grep', { pattern: 'clock', path: `${ROOT}/src` }))).toEqual(
      all('Search clock in src'),
    );
    expect(said({ ...base(), type: 'file_search', pattern: 'sleep(' })).toEqual(
      all('Search sleep('),
    );
    expect(said({ ...base(), type: 'web_search', patterns: ['fake timers'] })).toEqual(
      all('Search the web for “fake timers”'),
    );
    expect(said({ ...base(), type: 'web_search' })).toEqual(all('Search the web'));
    expect(said(tool('lookup', {}, 'Searched for it'))).toEqual(all('Search for it'));
  });

  it('is the file read, the search made and the tool used', () => {
    expect(labelOf(tool('Read', { file_path: `${ROOT}/src/search.ts` }, 'Read search.ts'))).toBe(
      'Read src/search.ts',
    );
    expect(labelOf(tool('Grep', { pattern: 'clock', path: `${ROOT}/src` }))).toBe(
      'Searched clock in src',
    );
    expect(labelOf(tool('Skill', { skill: 'impeccable' }))).toBe('Skill: impeccable');
    expect(labelOf(tool('mcp__sprocket__lookup_ticket', {}))).toBe('sprocket.lookup_ticket');
    expect(labelOf(tool('sprocket.lookup_ticket', {}))).toBe('sprocket.lookup_ticket');
    expect(labelOf(tool('lookup', {}, 'Look up CAT-42'))).toBe('Look up CAT-42');
    // A tool's name in words starts as a sentence does; a name in code, and the agent's words, stay.
    expect(labelOf(tool('mcp__sprocket__lookup_ticket', {}, 'lookup ticket'))).toBe(
      'Lookup ticket',
    );
    expect(labelOf(tool('sprocket.lookup_ticket', {}, 'lookup ticket'))).toBe('Lookup ticket');
    expect(labelOf(tool('lookup', {}))).toBe('Lookup');
    expect(labelOf(tool('lookup_ticket', {}))).toBe('lookup_ticket');
    expect(labelOf(tool('lookup_ticket', {}, 'npm run build'))).toBe('npm run build');
    expect(labelOf(tool('open', {}, 'src/open'))).toBe('src/open');
    // Claude's Monitor is a tool, with the agent's description as its title.
    expect(labelOf(tool('Monitor', { command: 'tail -f a.log' }, 'Watch the log'))).toBe(
      'Watch the log',
    );
    expect(labelOf({ ...base(), type: 'file_search', pattern: 'sleep(' })).toBe('Searched sleep(');
    expect(labelOf({ ...base(), type: 'web_search', patterns: ['fake timers'] })).toBe(
      'Searched the web for “fake timers”',
    );
    expect(
      labelOf({
        ...base(),
        type: 'subagent',
        subagentId: NodeId.make('node-1'),
        origin: 'provider_native',
        driver: ProviderDriverKind.make('claudeAgent'),
        providerInstanceId: ProviderInstanceId.make('claude'),
        childThreadId: null,
        prompt: 'Find the tests that sleep.',
        result: null,
      }),
    ).toBe('Subagent');
  });

  it('is how far a to-do list is, and what it is on', () => {
    const list: ItemOf<'todo_list'> = {
      ...base(),
      type: 'todo_list',
      planId: PlanId.make('plan-1'),
      steps: [
        { id: '1', text: 'Find the test', status: 'completed' },
        { id: '2', text: 'Use the test clock', status: 'running' },
      ],
    };
    expect(todoListLabel(list)).toBe('Tasks 1/2 · Use the test clock');
    expect(
      todoListLabel({ ...list, steps: list.steps.map((s) => ({ ...s, status: 'completed' })) }),
    ).toBe('Tasks 2/2');
  });
});

describe('an entry', () => {
  it('is counted by t3’s summary of a group', () => {
    const entries = [
      command('ls'),
      command('pwd'),
      tool('Read', { file_path: 'a.ts' }, 'Read a.ts'),
    ].map(workLogEntryOf);
    expect(summarizeToolGroup(entries)).toEqual({
      summary: 'Ran 2 commands and read 1 file',
      hasFailure: false,
    });
  });

  it('keeps when its item started and last changed', () => {
    const item = command('ls');
    expect(turnItemTimes(item)).toEqual({
      startedAt: Date.parse('2026-12-03T10:00:00.000Z'),
      updatedAt: Date.parse('2026-12-03T10:00:04.000Z'),
      completedAt: null,
    });
    expect(workLogEntryOf(item).createdAt).toBe('2026-12-03T10:00:00.000Z');
  });
});

describe('a label with characters that do not show', () => {
  const HIDDEN = '\u202e\u200b\u{e0041}\u0007';
  const dirty = (words: string) => `${HIDDEN}${words.replace(' ', ` ${HIDDEN}`)}${HIDDEN}`;

  it.each<[string, OrchestrationV2TurnItem, string]>([
    ['a command’s title', command('ls', dirty('List files')), 'List files'],
    ['a command', command(dirty('ls -la')), 'ls -la'],
    ['a tool’s title', tool('x', {}, dirty('Approved by')), 'Approved by'],
    ['a tool’s name', tool(dirty('Look up'), {}), 'Look up'],
    ['an MCP tool', tool(`mcp__sprocket__${HIDDEN}lookup`, {}), 'sprocket.lookup'],
    ['a file read', tool('Read', { file_path: `${ROOT}/src/${HIDDEN}a.ts` }), 'Read src/a.ts'],
    [
      'a file changed',
      { ...base(), type: 'file_change', fileName: `${ROOT}/src/${HIDDEN}a.ts` },
      'Edited src/a.ts',
    ],
    [
      'a thought',
      { ...base(), type: 'reasoning', text: dirty('Look again.'), streaming: false },
      'Look again.',
    ],
    [
      'a search of the web',
      { ...base(), type: 'web_search', patterns: [dirty('fake timers')] },
      'Searched the web for “fake timers”',
    ],
  ])('%s is clean', (_what, item, expected) => {
    // A control character in a command is shown as its picture, never as itself.
    expect(labelOf(item).replaceAll('␇', '').replaceAll(/ {2,}/gu, ' ').trim()).toBe(expected);
    expect(workLogEntryOf(item).label).not.toMatch(/[\p{Cf}\p{Cc}]/u);
  });

  it('keeps emoji, and the joiners of scripts written with them', () => {
    expect(labelOf(command('ls', '👩‍💻 می‌خواهم'))).toBe('👩‍💻 می‌خواهم');
  });

  it('takes time in proportion to a tool’s name', () => {
    expectQuick(() => labelOf(tool(`${'mcp__'.repeat(LONG / 5)}\n`, {})));
  });
});
