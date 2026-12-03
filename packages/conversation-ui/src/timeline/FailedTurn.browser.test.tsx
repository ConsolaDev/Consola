/**
 * A turn that failed, in the work log: its steps one by one, its failure a row of its own with its
 * moves, whatever is folded or hidden; an older one as it was, with one quiet line; and the
 * composer's usage-limit strip in place of its rows.
 */
import { PROVIDER_SIGNED_OUT_CODE } from '@consola/conversation';
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { act } from 'react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vite-plus/test';

import type { ConversationSignIn } from '../items/signIn.ts';
import { CLAUDE_THREAD } from '../testing/composer.ts';
import { frames, render } from '../testing/render.tsx';
import {
  answer,
  command,
  failure,
  prompt,
  run,
  RUN_1,
  RUN_2,
  threadOf,
  thought,
} from '../testing/turns.ts';
import { ConversationTimeline } from './ConversationTimeline.tsx';

type Props = Partial<ComponentProps<typeof ConversationTimeline>>;

const SIGN_IN: ConversationSignIn = {
  agent: 'Claude',
  profile: 'Personal',
  state: { phase: 'signed_out' },
  start: () => undefined,
  cancel: () => undefined,
};

const signedOut = (id: string): OrchestrationV2TurnItem => ({
  ...failure(id),
  providerThreadId: CLAUDE_THREAD.id,
  failure: {
    class: 'provider_error',
    message: 'Claude is signed out. Run `claude auth login` on this machine.',
    code: PROVIDER_SIGNED_OUT_CODE,
    retryable: null,
  },
});

const lost = (id: string): OrchestrationV2TurnItem => ({
  ...failure(id),
  providerThreadId: CLAUDE_THREAD.id,
  failure: {
    class: 'transport_error',
    message: 'The connection to Claude was lost.',
    code: null,
    retryable: true,
  },
});

/** A turn that did a few things, then failed. */
const failed = (item: OrchestrationV2TurnItem) => [
  prompt('ask', 'Fix it.'),
  thought('why', 'The timer is the suspect.'),
  command('a', 'git status', { title: 'See what changed' }),
  command('b', 'pnpm test', { title: 'Run the tests', status: 'failed', exitCode: 1 }),
  item,
];
const FAILED = run(RUN_1, 'failed', { to: 9 });
const threadWith = (items: OrchestrationV2TurnItem[], runs = [FAILED]) => ({
  ...threadOf(items, runs),
  providerThreads: [CLAUDE_THREAD],
});

const draw = async (projection: ReturnType<typeof threadOf>, props: Props = {}) => {
  const ui = (next: typeof projection, more: Props) => (
    <ConversationTimeline
      onTryAgain={async () => undefined}
      projection={next}
      signIn={SIGN_IN}
      status="live"
      {...props}
      {...more}
    />
  );
  const view = await render(ui(projection, {}));
  await frames();
  return {
    container: view.container,
    redraw: async (next: typeof projection, more: Props = {}) => {
      await view.rerender(ui(next, more));
      await frames();
    },
  };
};

const kinds = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('.cui-timeline-row')].map(
    ({ dataset }) => dataset['entryKind'],
  );
const errors = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>('[data-item-kind="error"]'),
];
/** The buttons of a row that show before anything is unfolded. */
const moves = (row: HTMLElement | undefined) =>
  [...(row?.querySelectorAll('button') ?? [])]
    .filter((button) => button.checkVisibility())
    .map((button) => button.textContent);

describe('a turn that failed', () => {
  it('lists its steps, and ends with its failure and the way on', async () => {
    const { container } = await draw(threadWith(failed(signedOut('out-1'))));
    expect(kinds(container)).toEqual(['item', 'work', 'work', 'work', 'item']);
    expect(container.textContent).toContain('Run the tests');
    expect(container.textContent).not.toContain('Ran 2 commands');
    expect(errors(container)).toHaveLength(1);
    expect(errors(container)[0]?.textContent).toContain('Claude is signed out');
    expect(moves(errors(container)[0])).toEqual(['Sign in']);
    expect(container.querySelector('.cui-log-turn-button')).toBeNull();
  });

  it('sends its message again on a press, for a failure that may pass', async () => {
    const onTryAgain = vi.fn(async () => undefined);
    const { container } = await draw(threadWith(failed(lost('lost-1'))), { onTryAgain });
    const [row] = errors(container);
    expect(moves(row)).toHaveLength(1);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 700)));
    await act(async () => row?.querySelector<HTMLButtonElement>('button')?.click());
    expect(onTryAgain).toHaveBeenCalledExactlyOnceWith(RUN_1);
  });

  it.each(['hideSuccessful', 'hideAll', 'zen'] as const)(
    'keeps its failure and its moves with steps hidden: %s',
    async (toolCallVisibility) => {
      const { container } = await draw(threadWith(failed(signedOut(`out-${toolCallVisibility}`))), {
        toolCallVisibility,
      });
      expect(errors(container)).toHaveLength(1);
      expect(moves(errors(container)[0])).toEqual(['Sign in']);
    },
  );

  it('is as it was once the thread moved on, its failure one quiet line', async () => {
    const before = failed(signedOut('out-2'));
    const { container, redraw } = await draw(threadWith(before));
    const steps = kinds(container);
    await redraw(
      threadWith(
        [
          ...before,
          prompt('again', 'Try once more.', { run: RUN_2 }),
          command('c', 'pnpm test', { run: RUN_2 }),
          command('d', 'pnpm lint', { run: RUN_2 }),
          answer('end', 'Fixed.', { run: RUN_2 }),
        ],
        [FAILED, run(RUN_2, 'completed', { ordinal: 2, from: 20, to: 40 })],
      ),
    );
    expect(kinds(container)).toEqual([...steps, 'item', 'turn_fold', 'item']);
    expect(errors(container)).toHaveLength(1);
    expect(moves(errors(container)[0])).toEqual([]);
    expect(errors(container)[0]?.querySelector('.cui-failure')).toBeNull();
    // Both messages have their mark, and neither turn runs.
    expect(container.querySelectorAll('.cui-rail-bar')).toHaveLength(2);
    expect(container.querySelector('.cui-rail-bar[data-running]')).toBeNull();
  });

  it('leaves its usage-limit rows to the strip, and keeps its steps', async () => {
    const limit = {
      ...failure('limit', { usageLimit: true }),
      providerThreadId: CLAUDE_THREAD.id,
    };
    const { container, redraw } = await draw(threadWith(failed(limit)), {
      hideUsageLimitNotice: true,
    });
    expect(errors(container)).toEqual([]);
    expect(container.textContent).not.toContain('usage limit');
    expect(container.textContent).toContain('Ran 2 commands');
    await redraw(threadWith(failed(limit)), { hideUsageLimitNotice: false });
    expect(errors(container)).toHaveLength(1);
    expect(errors(container)[0]?.textContent).toContain('usage limit');
    expect(moves(errors(container)[0])).toEqual([]);
  });
});
