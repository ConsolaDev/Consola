/**
 * A conversation of text alone: messages short and long, code in many languages, tables, folds,
 * plans, to-do lists and the lines between them. The tests and the dev page (`?items=text`) draw
 * them.
 */
import { PlanId, ProviderInstanceId, ThreadId, TurnItemId } from '@consola/conversation';
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import * as DateTime from 'effect/DateTime';

import { assistantMessage, FIXTURE_THREAD, ITEM_FIXTURES, itemBase, userMessage } from './items.ts';

export const CODE_ANSWER = [
  'The search waits on a real timer. Move `sleep` to the test clock, in `src/catalog/search.test.ts`:',
  '',
  '```ts title="src/catalog/search.test.ts"',
  "import { clock } from './clock';",
  '',
  '// The clock moves by hand, so nothing waits.',
  "export async function settle(ms: number, label = 'search'): Promise<void> {",
  '  if (ms <= 0) throw new Error(`${label}: ${ms} is not a wait`);',
  '  await clock.advance(ms);',
  '}',
  '```',
  '',
  'Then run it:',
  '',
  '```bash',
  'cd catalog-portal && pnpm test --filter "$PACKAGE" | tail -5 # the last lines',
  '```',
  '',
  'It should answer:',
  '',
  '```json',
  '{ "name": "catalog-portal", "passed": 42, "failed": 0, "flaky": false, "last": null }',
  '```',
  '',
  'What changed:',
  '',
  '```diff',
  '@@ -10,3 +10,3 @@',
  '-  await sleep(1000);',
  '+  await clock.advance(1000);',
  '   expect(results).toHaveLength(3);',
  '```',
  '',
  'And a block with no language:',
  '',
  '```',
  'catalog-portal',
  '├── src',
  '└── test',
  '```',
].join('\n');

export const TABLE_ANSWER = [
  'Before and after, over ten runs:',
  '',
  '| Suite | Before | After | What changed |',
  '| :-- | --: | --: | :-- |',
  '| `search.test.ts` | 4.2 s | 0.3 s | The real timer became the test clock, so nothing waits any more |',
  '| `index.test.ts` | 1.1 s | 0.2 s | The same, in `src/catalog/index.test.ts` |',
  '| `filters.test.ts` | 0.4 s | 0.4 s | Nothing |',
  '',
  '<details><summary>The whole run</summary>',
  '',
  '```shellsession',
  '$ pnpm --filter catalog-portal test',
  ' ✓ src/catalog/search.test.ts (3 tests)',
  '```',
  '',
  '</details>',
  '',
  'Press <kbd>Esc</kbd> to stop it.[^1]',
  '',
  '[^1]: In the terminal.',
].join('\n');

export const LONG_MESSAGE = [
  'Here is what I see when I open the catalog. Can you look at each of these?',
  '',
  ...Array.from(
    { length: 24 },
    (_, index) =>
      `${index + 1}. The row for part ${1000 + index} shows the price twice, once from the list and once from the detail.`,
  ),
  '',
  'See [the catalog](https://catalog.sprocket.test/parts).',
].join('\n');

const LONG_PLAN = [
  '# Move the catalog to the test clock',
  '',
  'The suite waits on real timers in three places.',
  '',
  ...Array.from({ length: 5 }, (_, index) => [
    `## Step ${index + 1}`,
    '',
    `- Replace the timer in \`src/catalog/part-${index + 1}.test.ts\`.`,
    '- Run the suite ten times.',
    '',
  ]).flat(),
  '```ts',
  'await clock.advance(1000);',
  '```',
].join('\n');

const DAY_BEFORE = DateTime.makeUnsafe('2026-11-27T17:05:00.000Z');

export const TEXT_ITEMS: readonly OrchestrationV2TurnItem[] = [
  {
    ...userMessage('text-ask', 0, 'Can you fix the *flaky* test in `catalog-portal`?'),
    startedAt: DAY_BEFORE,
  },
  assistantMessage('text-code', 1, CODE_ANSWER),
  userMessage('text-long', 2, LONG_MESSAGE),
  assistantMessage('text-table', 3, TABLE_ANSWER),
  {
    ...itemBase('text-plan', 4),
    type: 'proposed_plan',
    planId: PlanId.make('plan-sprocket-long'),
    markdown: LONG_PLAN,
    streaming: false,
  },
  ITEM_FIXTURES.todo_list,
  {
    ...itemBase('text-compacting', 6, 'running'),
    type: 'compaction',
    driver: null,
  },
  {
    ...itemBase('text-compacted', 7),
    type: 'compaction',
    driver: null,
    beforeTokenCount: 184_000,
    afterTokenCount: 31_000,
    summary: 'The suite waits on **real** timers in three places.',
  },
  { ...itemBase('text-compaction-failed', 8, 'failed'), type: 'compaction', driver: null },
  ITEM_FIXTURES.handoff,
  { ...ITEM_FIXTURES.fork, id: TurnItemId.make('text-fork'), targetThreadId: FIXTURE_THREAD },
  ITEM_FIXTURES.fork,
  {
    ...itemBase('text-thread', 12),
    type: 'thread_created',
    targetThreadId: ThreadId.make('thread-sprocket-docs'),
    targetRunId: null,
    targetProviderInstanceId: ProviderInstanceId.make('claude'),
    targetModel: 'claude-opus-5-5',
  },
  ITEM_FIXTURES.notification,
  {
    ...ITEM_FIXTURES.notification,
    ...itemBase('text-notification-failed', 14),
    outcome: 'failed',
    summary: 'The catalog-portal deploy failed',
    detail: undefined,
  },
  userMessage('text-again', 15, 'Stop, use the shared helper'),
  {
    ...assistantMessage('text-stopped', 16, 'I will move it to the shared helper, so every'),
    status: 'interrupted',
  },
  { ...itemBase('text-stop', 17), type: 'run_interrupt_result', message: '' },
  assistantMessage(
    'text-streaming',
    18,
    'Writing it now:\n\n```ts\nexport const settle = async (ms: number) => {\n  await clock.adv',
    true,
  ),
];
