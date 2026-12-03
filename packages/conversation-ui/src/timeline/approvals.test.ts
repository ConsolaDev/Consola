/**
 * A step and the approval it waited for are one line: which approval is about which step, what the
 * person's answer makes of it, and what a step is doing now (it runs, it waits for the person, or
 * the agent thinks).
 */
import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import {
  groupSummary,
  openedGroupLine,
  stepDoing,
  stepLabel,
  stepOutcome,
} from '../log/present.ts';
import { MCP_APP_TOOL } from '../testing/items.ts';
import {
  answer,
  approval,
  at,
  attempt,
  command,
  edit,
  nativeRef,
  prompt,
  question,
  requestOf,
  run,
  RUN_1,
  RUN_2,
  subagent,
  thought,
  threadOf,
  tool,
  under,
  withRequests,
} from '../testing/turns.ts';
import { makeTimelineEntries, timelineEntries } from './entries.ts';
import type { TimelineEntriesInput, TimelineEntry, WorkEntry } from './entries.ts';
import type { WorkStep } from './nodes.ts';
import { timelineRows } from './rows.ts';

type Options = Partial<Omit<TimelineEntriesInput, 'projection' | 'rows'>>;

const running = [run(RUN_1, 'running')];
const asked = prompt('ask', 'Fix src/clock.js.');

const entriesOf = (projection: OrchestrationV2ThreadProjection, options: Options = {}) =>
  timelineEntries({ projection, rows: timelineRows(projection), live: true, ...options });

const idOf = (key: string) => key.slice(key.lastIndexOf('/') + 1);

const marked = (step: WorkStep, live: WorkEntry['live']) => {
  const doing = stepDoing(step, live);
  return `${idOf(step.key)}${doing === null ? '' : `:${doing}`}`;
};

/** An entry in a few words: each step with what it does now, and what the line says the agent does. */
function said(entry: TimelineEntry): string {
  switch (entry.kind) {
    case 'work': {
      const steps = entry.steps.map((step) => marked(step, entry.live)).join(' ');
      return entry.live === null ? `[${steps}]` : `${entry.live.doing}[${steps}]`;
    }
    case 'working':
      return 'Working';
    case 'thinking':
    case 'turn_fold':
    case 'attempt_fold':
      return entry.label;
    default:
      return idOf(entry.key);
  }
}

const read = (
  items: readonly OrchestrationV2TurnItem[],
  requests: readonly OrchestrationV2RuntimeRequest[] = [],
  options: Options = {},
) => entriesOf(withRequests(threadOf(items, running), ...requests), options).map(said);

const workOf = (entries: readonly TimelineEntry[]): WorkEntry => {
  const work = entries.find((entry) => entry.kind === 'work');
  if (work?.kind !== 'work') throw new Error('No steps are drawn.');
  return work;
};

const stepsOf = (
  items: readonly OrchestrationV2TurnItem[],
  requests: readonly OrchestrationV2RuntimeRequest[] = [],
) => workOf(entriesOf(withRequests(threadOf(items, running), ...requests))).steps;

const FIND = 'Search more widely for src/clock.js';
/** The turn the owner watched: what real Claude records, in its order. */
const why = thought('why', 'I can’t find the files. I will look wider.', { at: 1 });
const find = (status: 'running' | 'completed' | 'failed' = 'running') =>
  command('find', 'find /Users/ada -name clock.js', {
    at: 2,
    title: FIND,
    status,
    native: 'toolu_find',
  });
const mayFind = (status: 'waiting' | 'completed' | 'cancelled') =>
  approval('may-find', status, {
    at: 2,
    prompt: 'find /Users/ada -name clock.js',
    native: 'toolu_find',
  });
const grep = command('grep', 'grep -rn clock .', {
  at: 9,
  status: 'running',
  native: 'toolu_grep',
});
const mayGrep = approval('may-grep', 'waiting', { at: 9, native: 'toolu_grep' });

describe('a step and its approval', () => {
  it('are one line once the person answered, and the step runs', () => {
    const items = [asked, why, find(), mayFind('completed')];
    expect(read(items, [requestOf('may-find', 'accept', 60)])).toEqual([
      'ask',
      'Working',
      'running[why find:running]',
    ]);
  });

  it('are the step, which waits, and the card, while the person has not answered', () => {
    expect(read([asked, why, find(), mayFind('waiting')], [requestOf('may-find')])).toEqual([
      'ask',
      'Working',
      'waiting[why find:waiting]',
      'may-find',
    ]);
  });

  it('are told apart where one runs and another waits', () => {
    const items = [asked, why, find(), mayFind('completed'), grep, mayGrep];
    expect(read(items, [requestOf('may-find', 'accept', 8), requestOf('may-grep')])).toEqual([
      'ask',
      'Working',
      'running[why find:running grep:waiting]',
      'may-grep',
    ]);
  });

  it('keep steps that run side by side together, with the cards that wait after them', () => {
    const items = [asked, why, find(), mayFind('waiting'), grep, mayGrep];
    expect(read(items, [requestOf('may-find'), requestOf('may-grep')])).toEqual([
      'ask',
      'Working',
      'waiting[why find:waiting grep:waiting]',
      'may-find',
      'may-grep',
    ]);
  });

  it('are joined by the harness’s own name for the item alone', () => {
    const request = requestOf('may-find', 'accept', 60);
    const own = ['ask', 'Working', 'running[why find:running may-find]'];
    const joins = (change: Partial<OrchestrationV2TurnItem>) =>
      read([asked, why, find(), { ...mayFind('completed'), ...change } as never], [request]);
    expect(joins({ nativeItemRef: null })).toEqual(own);
    expect(joins({ nativeItemRef: nativeRef('toolu_find', { strength: 'weak' }) })).toEqual(own);
    expect(joins({ nativeItemRef: nativeRef('toolu_find', { strength: 'none' }) })).toEqual(own);
    expect(joins({ nativeItemRef: nativeRef('toolu_find', { driver: 'codex' }) })).toEqual(own);
    expect(joins({ nativeItemRef: nativeRef('toolu_other') })).toEqual(own);
    expect(joins({ nativeItemRef: { ...nativeRef('x'), nativeId: null } })).toEqual(own);
    // Nor by a step whose own name is weak.
    const weak = { ...find(), nativeItemRef: nativeRef('toolu_find', { strength: 'weak' }) };
    expect(read([asked, why, weak, mayFind('completed')], [request])).toEqual(own);
  });

  it('are never joined across runs or threads, or where no run is known', () => {
    const request = requestOf('may-find', 'accept', 60);
    const other = { ...mayFind('completed'), runId: RUN_2 };
    const runs = [run(RUN_1, 'running'), run(RUN_2, 'running', { ordinal: 2 })];
    const drawn = (item: OrchestrationV2TurnItem, step: OrchestrationV2TurnItem = find()) =>
      entriesOf(withRequests(threadOf([asked, step, item], runs), request), { live: false })
        .flatMap((entry) => (entry.kind === 'work' ? entry.steps : []))
        .map((step_) => idOf(step_.key));
    expect(drawn(other)).toEqual(['find', 'may-find']);
    expect(drawn({ ...mayFind('completed'), threadId: 'thread-other' as never })).toEqual([
      'find',
      'may-find',
    ]);
    expect(drawn({ ...mayFind('completed'), runId: null }, { ...find(), runId: null })).toEqual([
      'find',
      'may-find',
    ]);
    expect(drawn(mayFind('completed'))).toEqual(['find']);
  });

  it('stay two where the step has a card of its own', () => {
    const app = { ...MCP_APP_TOOL, runId: RUN_1, nativeItemRef: nativeRef('toolu_app') };
    const may = approval('may', 'completed', { native: 'toolu_app' });
    const drawn = (drawsApps: boolean) =>
      entriesOf(withRequests(threadOf([asked, app, may], running), requestOf('may', 'accept')), {
        live: false,
        drawsApps,
      }).map(said);
    expect(drawn(true)).toContain('[may]');
    expect(drawn(false)).not.toContain('[may]');
  });

  it('are joined for an edit, a tool and a subagent, and in either order', () => {
    const steps = [
      edit('it', 'src/clock.js', { status: 'running', native: 'toolu' }),
      tool('it', 'Write', {}, { status: 'running', native: 'toolu' }),
      { ...subagent('it', 'Look', { status: 'running' }), nativeItemRef: nativeRef('toolu') },
    ];
    const may = approval('may', 'waiting', { native: 'toolu' });
    for (const step of steps) {
      expect(read([asked, step, may], [requestOf('may')]), step.type).toEqual([
        'ask',
        'Working',
        'waiting[it:waiting]',
        'may',
      ]);
      const answered = { ...may, status: 'completed' as const };
      expect(read([asked, answered, step], [requestOf('may', 'accept')]), step.type).toEqual([
        'ask',
        'Working',
        'running[it:running]',
        ...(step.type === 'subagent' ? ['Waiting on a subagent'] : []),
      ]);
    }
  });
});

describe('the person’s answer', () => {
  it.each(['accept', 'acceptForSession', 'acceptAlways'] as const)(
    'allows the step and says nothing on its line: %s',
    (decision) => {
      const [, step] = stepsOf(
        [asked, why, find(), mayFind('completed')],
        [requestOf('may-find', decision, 60)],
      );
      expect(step?.request?.state).toBe('allowed');
      expect(step && stepLabel(step, undefined)).toBe(FIND);
      expect(step && stepOutcome(step)).toEqual({ failed: false, words: null, spoken: null });
    },
  );

  it('is when the step began to run, not when it was asked', () => {
    const [, step] = stepsOf(
      [asked, why, find(), mayFind('completed')],
      [requestOf('may-find', 'accept', 60)],
    );
    expect(step?.request?.answeredAt).toBe(at(60).epochMilliseconds);
  });

  it.each([
    ['decline', 'failed'],
    ['decline', 'running'],
    ['decline', 'interrupted'],
    ['cancel', 'failed'],
    ['cancel', 'cancelled'],
    ['decline', 'completed'],
  ] as const)('refuses the step, which is declined: %s, %s', (decision, status) => {
    const step_ = command('find', 'find / -name clock.js', {
      title: FIND,
      status,
      exitCode: status === 'failed' ? 1 : undefined,
      native: 'toolu_find',
    } as never);
    const steps = stepsOf(
      [asked, why, step_, mayFind('completed')],
      [requestOf('may-find', decision, 5)],
    );
    const step = steps.at(-1);
    expect(steps).toHaveLength(2);
    expect(step?.request?.state).toBe('refused');
    expect(step && stepOutcome(step)).toEqual({ failed: false, words: 'declined', spoken: null });
    expect(step && stepDoing(step, null)).toBeNull();
  });

  it('that refuses is no step that runs, and the agent thinks on', () => {
    const items = [asked, why, find(), mayFind('completed')];
    expect(read(items, [requestOf('may-find', 'decline', 5)])).toEqual([
      'ask',
      'Working',
      '[why find]',
      'Thinking',
    ]);
  });

  it('that refuses is never a step that ran, or failed', () => {
    const items = [
      asked,
      command('ok', 'ls'),
      find('failed'),
      mayFind('completed'),
      edit('edit', 'src/clock.js', { status: 'failed', native: 'toolu_edit' }),
      approval('may-edit', 'completed', { native: 'toolu_edit' }),
    ];
    const steps = stepsOf(items, [
      requestOf('may-find', 'decline', 5),
      requestOf('may-edit', 'decline', 6),
    ]);
    expect(groupSummary(steps)).toEqual({ label: 'Ran 1 command', failed: 0, declined: 2 });
    expect(groupSummary(steps.slice(1))).toEqual({ label: '2 steps', failed: 0, declined: 2 });
    expect(groupSummary(steps.slice(1, 2))).toEqual({ label: '1 step', failed: 0, declined: 1 });
    const last = steps.at(-1);
    expect(last && stepLabel(last, undefined)).toBe('Edit src/clock.js');
  });

  it('that this build does not know says nothing, and is no row of its own', () => {
    const request = { ...requestOf('may-find', 'accept', 5), decision: 'acceptOnce' as never };
    const steps = stepsOf([asked, find('completed'), mayFind('completed')], [request]);
    expect(steps.map((step) => idOf(step.key))).toEqual(['find']);
    expect(steps[0]?.request?.state).toBe('over');
    expect(steps[0] && stepOutcome(steps[0]).words).toBeNull();
  });

  it('that was never kept says nothing either', () => {
    for (const status of ['completed', 'cancelled'] as const) {
      const steps = stepsOf([asked, find('completed'), mayFind(status)]);
      expect(steps.map((step) => idOf(step.key))).toEqual(['find']);
      expect(steps[0]?.request?.state).toBe('over');
    }
  });

  it('is the last one, where a step was asked about more than once', () => {
    const again = approval('again', 'completed', { at: 4, native: 'toolu_find' });
    const state = (first: 'accept' | 'decline', second: 'accept' | 'decline') =>
      stepsOf(
        [asked, find(), mayFind('completed'), again],
        [requestOf('may-find', first, 3), requestOf('again', second, 5)],
      )[0]?.request;
    expect(state('accept', 'accept')).toMatchObject({ state: 'allowed', ran: true });
    // What the first answer let run may have left something behind.
    expect(state('accept', 'decline')).toMatchObject({ state: 'refused', ran: true });
    expect(state('decline', 'accept')).toMatchObject({ state: 'allowed', ran: true });
    expect(state('decline', 'decline')).toMatchObject({ state: 'refused', ran: false });
    expect(
      stepsOf(
        [asked, find(), mayFind('completed'), { ...again, status: 'waiting' }],
        [requestOf('may-find', 'accept', 3), requestOf('again')],
      )[0]?.request?.state,
    ).toBe('waiting');
  });
});

describe('a question that waits', () => {
  it('makes its step wait, and keeps its card', () => {
    const step = tool('ask-tool', 'AskUserQuestion', {}, { status: 'running', native: 'toolu_q' });
    const waits = { ...question('asks', null), nativeItemRef: nativeRef('toolu_q') };
    const entries = entriesOf(
      withRequests(threadOf([asked, step, waits], running), requestOf('asks')),
    );
    expect(entries.map(said)).toEqual(['ask', 'Working', 'waiting[ask-tool:waiting]', 'asks']);
    expect(workOf(entries).steps[0]?.request?.asks).toBe('answer');
    // Answered, it keeps its own line, as it did.
    const done = { ...question('asks', 'Both'), nativeItemRef: nativeRef('toolu_q') };
    expect(read([asked, step, done])).toEqual([
      'ask',
      'Working',
      'running[ask-tool:running]',
      'asks',
    ]);
  });
});

describe('what the agent is doing now', () => {
  it('is the step it runs, however a thought came after it', () => {
    const server = command('server', 'pnpm dev', { status: 'running' });
    const thinks = thought('now', 'The server runs.', { status: 'running' });
    const entries = entriesOf(threadOf([asked, server, thinks], running));
    expect(entries.map(said)).toEqual(['ask', 'Working', 'running[server:running now:running]']);
    expect(workOf(entries).live?.step?.item.id).toBe('server');
  });

  it('is every step that runs at once, and the line names the latest', () => {
    const items = ['a', 'b', 'c'].map((id) => command(id, 'sleep 9', { status: 'running' }));
    const work = workOf(entriesOf(threadOf([asked, ...items], running)));
    expect(said(work)).toBe('running[a:running b:running c:running]');
    expect(work.live?.step?.item.id).toBe('c');
    expect(work.live?.running).toHaveLength(3);
  });

  it('is thinking after a thought, between steps, and after one that failed', () => {
    const between = (...items: OrchestrationV2TurnItem[]) => {
      const entries = entriesOf(threadOf([asked, ...items], running));
      return [entries.map(said).at(-1), workOf(entries).live?.since];
    };
    const ls = command('a', 'ls', { at: 3, until: 5 });
    expect(between(ls)).toEqual(['thinking[a]', at(5).epochMilliseconds]);
    expect(between(ls, thought('t', 'So.', { at: 6, until: 7 }))).toEqual([
      'thinking[a t]',
      at(7).epochMilliseconds,
    ]);
    // A step that ended after the last one to start is the one it thinks since.
    expect(
      between({ ...ls, completedAt: at(9), updatedAt: at(9) }, command('b', 'ls', { at: 4 })),
    ).toEqual(['thinking[a b]', at(9).epochMilliseconds]);
    const broke = command('a', 'ls', { status: 'failed', exitCode: 1 });
    expect(between(broke)[0]).toBe('thinking[a]');
    // A thought that still comes is what it does, since it began.
    expect(between(ls, thought('t', 'So.', { at: 6, until: 8, status: 'running' }))).toEqual([
      'thinking[a t:running]',
      at(6).epochMilliseconds,
    ]);
  });

  it('is nothing in a stored record, whatever its items say', () => {
    const items = [asked, why, find(), mayFind('completed'), grep, mayGrep];
    const requests = [requestOf('may-find', 'accept', 8), requestOf('may-grep')];
    expect(read(items, requests, { live: false })).toEqual(['ask', '[why find grep]', 'may-grep']);
    const declined = [requestOf('may-find', 'decline', 8), requestOf('may-grep')];
    const entries = entriesOf(withRequests(threadOf(items, running), ...declined), { live: false });
    const step = workOf(entries).steps[1];
    expect(step && stepOutcome(step).words).toBe('declined');
  });

  it('is nothing in an earlier turn, however its steps were left', () => {
    const late = [
      ...[asked, find(), mayFind('waiting')],
      prompt('again', 'More.', { run: RUN_2 }),
      command('b', 'ls', { run: RUN_2, status: 'running' }),
    ];
    const runs = [
      run(RUN_1, 'interrupted', { to: 5 }),
      run(RUN_2, 'running', { ordinal: 2, from: 9 }),
    ];
    const entries = entriesOf(withRequests(threadOf(late, runs), requestOf('may-find')));
    expect(entries.map(said).at(-1)).toBe('running[b:running]');
    expect(entries.map(said)).not.toContain('waiting[find:waiting]');
  });
});

describe('what the person’s setting hides', () => {
  const items = [asked, find(), mayFind('completed'), answer('end', 'Done.')];
  const allowed = [requestOf('may-find', 'accept', 5)];
  const ended = [asked, find('completed'), mayFind('completed'), answer('end', 'Done.')];

  it('takes a step’s answered approval with it', () => {
    expect(read(items, allowed, { visibility: 'hideAll' })).toEqual([
      'ask',
      'Working',
      'end',
      'Thinking',
    ]);
    expect(read(ended, allowed, { visibility: 'hideSuccessful' }).join()).not.toContain('find');
    // A declined step is not one that went well, whatever its item says.
    expect(
      read(ended, [requestOf('may-find', 'decline', 5)], { visibility: 'hideSuccessful' }),
    ).toContain('[find]');
  });

  it.each(['hideSuccessful', 'hideAll', 'zen'] as const)('never hides a card: %s', (visibility) => {
    const waits = [asked, find(), mayFind('waiting')];
    expect(read(waits, [requestOf('may-find')], { visibility })).toContain('may-find');
  });
});

describe('as it is asked and answered', () => {
  const thread = (
    items: readonly OrchestrationV2TurnItem[],
    ...requests: OrchestrationV2RuntimeRequest[]
  ) => withRequests(threadOf(items, running), ...requests);

  it('keeps every key, and the steps that did not change', () => {
    const entries = makeTimelineEntries();
    const again = (projection: OrchestrationV2ThreadProjection) =>
      entries({ projection, rows: timelineRows(projection), live: true });
    const turn = [asked, why, find()];
    const keys = (list: readonly TimelineEntry[]) => list.map((entry) => entry.key);
    const before = again(thread(turn));
    const waits = again(thread([...turn, mayFind('waiting')], requestOf('may-find')));
    expect(keys(waits).slice(0, 3)).toEqual(keys(before));
    // Another step comes while it waits: the same entry, not one of its own.
    const asked_ = [...turn, mayFind('waiting'), grep, mayGrep];
    const both = again(thread(asked_, requestOf('may-find'), requestOf('may-grep')));
    expect(keys(both).slice(0, 3)).toEqual(keys(before));
    const answered = again(
      thread(
        [...turn, mayFind('completed'), grep, mayGrep],
        requestOf('may-find', 'accept', 20),
        requestOf('may-grep'),
      ),
    );
    expect(keys(answered)).toEqual([...keys(before), keys(both).at(-1)]);
    // Only the step that was answered is another object.
    const [first, second, third] = workOf(answered).steps;
    expect(first).toBe(workOf(both).steps[0]);
    expect(second).not.toBe(workOf(both).steps[1]);
    expect(third).toBe(workOf(both).steps[2]);
    // And nothing is, when nothing changed.
    const same = again(
      thread(
        [...turn, mayFind('completed'), grep, mayGrep],
        requestOf('may-find', 'accept', 20),
        requestOf('may-grep'),
      ),
    );
    expect(workOf(same)).toBe(workOf(answered));
  });

  it('draws what it would draw from nothing, steered and tried again', () => {
    const entries = makeTimelineEntries();
    const items = [
      asked,
      under('root-1', why),
      under('root-1', find()),
      under('root-1', mayFind('waiting')),
      prompt('steer', 'Not there.', { steer: true, at: 5 }),
      under('root-2', grep),
      under('root-2', mayGrep),
      under('root-2', answer('end', 'Done.', { at: 30 })),
    ];
    const attempts = [attempt('one', 'root-1', 'superseded'), attempt('two', 'root-2', 'running')];
    const answers = [undefined, 'accept', 'decline', 'cancel'] as const;
    for (let count = 1; count <= items.length; count += 1) {
      for (const first of answers) {
        for (const second of answers) {
          for (const live of [true, false]) {
            const drawn = items.slice(0, count).map((item) => {
              const decision = item.id === mayFind('waiting').id ? first : second;
              return item.type === 'approval_request' && decision !== undefined
                ? { ...item, status: 'completed' as const }
                : item;
            });
            const projection = withRequests(
              threadOf(drawn, running, attempts),
              requestOf('may-find', first, 6),
              requestOf('may-grep', second, 12),
            );
            const input = { projection, rows: timelineRows(projection), live };
            expect(entries(input)).toEqual(timelineEntries(input));
          }
        }
      }
    }
  });

  it('joins across a steer of the same run, and draws no answered approval after it', () => {
    const items = [
      asked,
      find(),
      prompt('steer', 'Go on.', { steer: true, at: 5 }),
      mayFind('completed'),
      answer('end', 'Done.', { at: 30 }),
    ];
    expect(read(items, [requestOf('may-find', 'accept', 6)])).toEqual([
      'ask',
      'Working',
      'running[find:running]',
      'steer',
      'end',
    ]);
  });
});

describe('the line of an opened group the agent is in', () => {
  const lineOf = (
    items: readonly OrchestrationV2TurnItem[],
    requests: readonly OrchestrationV2RuntimeRequest[] = [],
  ) => {
    const { steps, live } = workOf(
      entriesOf(withRequests(threadOf([asked, ...items], running), ...requests)),
    );
    if (live === null) throw new Error('The agent is not there.');
    return openedGroupLine(steps, live);
  };
  const ran = (id: string) => command(id, 'ls');
  const runs = (id: string) => command(id, 'ls', { status: 'running' });

  it('says how many steps it holds, and how many run, with no step’s name', () => {
    expect(lineOf([ran('a'), ran('b'), runs('c')])).toBe('3 steps · 1 running');
    expect(lineOf([runs('a'), runs('b')])).toBe('2 steps · 2 running');
    // A thought is no step, as t3 counts; nor is a request with a line of its own.
    expect(lineOf([why, runs('a')])).toBe('1 step · running');
    expect(lineOf([why, approval('may', 'completed'), runs('a')])).toBe('1 step · running');
  });

  it('says that one waits for the person', () => {
    const waits = [requestOf('may-find')];
    expect(lineOf([why, find(), mayFind('waiting')], waits)).toBe('1 step · waiting for you');
    expect(lineOf([ran('a'), find(), mayFind('waiting')], waits)).toBe('2 steps · waiting for you');
    expect(lineOf([runs('a'), find(), mayFind('waiting')], waits)).toBe(
      '2 steps · 1 running · waiting for you',
    );
    expect(
      lineOf([find(), mayFind('waiting'), grep, mayGrep], [...waits, requestOf('may-grep')]),
    ).toBe('2 steps · 2 waiting for you');
  });

  it('says that the agent thinks, between two steps', () => {
    expect(lineOf([ran('a'), ran('b')])).toBe('2 steps · thinking');
    expect(lineOf([ran('a'), thought('t', 'So.', { status: 'running' })])).toBe(
      '1 step · thinking',
    );
  });
});
