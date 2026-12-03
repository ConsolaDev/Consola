import type { OrchestrationV2RuntimeRequest, OrchestrationV2TurnItem } from '@consola/conversation';
import { RuntimeRequestId } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import { runtimeRequestOf } from '../testing/composer.ts';
import { approval, command, edit, question, run, RUN_1, threadOf } from '../testing/turns.ts';
import { timelineEntries } from '../timeline/entries.ts';
import { timelineRows } from '../timeline/rows.ts';
import { groupIcon, groupSummary, stepLabel, stepOutcome } from './present.ts';

type Decision = OrchestrationV2RuntimeRequest['decision'];

/** The steps of a turn, with what the person answered its requests. */
function stepsOf(
  items: readonly OrchestrationV2TurnItem[],
  decisions: Readonly<Record<string, Decision>> = {},
) {
  const projection = {
    ...threadOf(items, [run(RUN_1, 'running')]),
    runtimeRequests: Object.entries(decisions).map(([id, decision]) => ({
      ...runtimeRequestOf(`request-${id}`, 'resolved'),
      id: RuntimeRequestId.make(`request-${id}`),
      ...(decision === undefined ? {} : { decision }),
    })),
  };
  const entries = timelineEntries({ projection, rows: timelineRows(projection), live: false });
  return entries.flatMap((entry) => (entry.kind === 'work' ? entry.steps : []));
}

const says = (items: readonly OrchestrationV2TurnItem[], decisions?: Record<string, Decision>) =>
  stepsOf(items, decisions).map((step) => stepLabel(step, undefined));

describe('an approval that was answered', () => {
  it('says first what the person decided, never that the command ran', () => {
    for (const decision of ['accept', 'acceptForSession', 'acceptAlways'] as const) {
      expect(says([approval('a', 'completed')], { a: decision }), decision).toEqual([
        'Approved: git push origin fix/flaky-search',
      ]);
    }
    for (const decision of ['decline', 'cancel'] as const) {
      expect(says([approval('a', 'cancelled')], { a: decision }), decision).toEqual([
        'Declined: git push origin fix/flaky-search',
      ]);
    }
  });

  it('is declined by its decision, however its harness ended the item', () => {
    for (const status of ['completed', 'failed', 'interrupted'] as const) {
      expect(says([approval('a', status)], { a: 'decline' }), status).toEqual([
        'Declined: git push origin fix/flaky-search',
      ]);
    }
  });

  it('is never approved without a decision that allows it', () => {
    expect(says([approval('a', 'completed')])).toEqual([
      'Answered: git push origin fix/flaky-search',
    ]);
    expect(says([approval('a', 'completed')], { a: undefined })).toEqual([
      'Answered: git push origin fix/flaky-search',
    ]);
    const newer = 'acceptWithEdits' as unknown as Decision;
    expect(says([approval('a', 'completed')], { a: newer })).toEqual([
      'Answered: git push origin fix/flaky-search',
    ]);
    expect(says([approval('a', 'cancelled')], { a: newer })).toEqual([
      'Answered: git push origin fix/flaky-search',
    ]);
  });

  it('is closed when nobody answered it', () => {
    for (const status of ['cancelled', 'interrupted', 'failed'] as const) {
      expect(says([approval('a', status)]), status).toEqual([
        'Closed: git push origin fix/flaky-search',
      ]);
    }
    expect(says([{ ...question('q', null), status: 'cancelled' }])).toEqual([
      'Closed: Change only catalog-portal, or its shared helpers too?',
    ]);
  });

  it('has no words after it that say how a command went', () => {
    for (const status of ['completed', 'cancelled', 'interrupted', 'failed'] as const) {
      const [step] = stepsOf([approval('a', status)]);
      expect(step && stepOutcome(step)).toEqual({ failed: false, words: null, spoken: null });
    }
  });

  it('is not counted among the steps of its group', () => {
    const steps = stepsOf([approval('a', 'completed'), command('b', 'ls'), edit('c', 'a.ts')]);
    expect(steps).toHaveLength(3);
    expect(groupSummary(steps)).toEqual({
      label: 'Ran 1 command and changed 1 file',
      failed: 0,
      declined: 0,
    });
    const [first, second] = steps;
    expect(groupIcon(first && second ? [first, second] : [])).toBe('terminal');
  });

  it('is counted as what it is in a group of nothing else', () => {
    const steps = stepsOf([
      approval('a', 'completed'),
      approval('b', 'cancelled'),
      { ...question('q', null), status: 'cancelled' },
    ]);
    expect(groupSummary(steps)).toEqual({
      label: '3 requests',
      failed: 0,
      declined: 0,
    });
    expect(groupIcon(steps)).toBe('message');
  });
});
