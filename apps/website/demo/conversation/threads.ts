/**
 * The demo's recorded conversations: the threads its conversation sessions draw, each a
 * projection as the machine host would hand one to the desktop's client, and the writer a demo
 * turn adds to one with. Names are the fictional Sprocket's (`sprocket/catalog-portal`).
 */
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from '@consola/conversation';
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import * as DateTime from 'effect/DateTime';

export type ItemOf<K extends OrchestrationV2TurnItem['type']> = Extract<
  OrchestrationV2TurnItem,
  { readonly type: K }
>;

const CLAUDE = ProviderInstanceId.make('claude');
const CLAUDE_DRIVER = ProviderDriverKind.make('claudeAgent');
const MODEL = { instanceId: CLAUDE, model: 'claude-sonnet-4-6' };

/** A moment `minutes` before now. */
export const minutesAgo = (minutes: number) => DateTime.makeUnsafe(Date.now() - minutes * 60_000);

/** A subagent of a recorded turn, which is done. */
export interface RecordedSubagent {
  /** Its thread's id. */
  readonly id: string;
  readonly title: string;
  readonly task: string;
  readonly result: string;
  /** How long it took. */
  readonly seconds: number;
  /** Its own work, between its task and its answer. */
  readonly work: (turn: TurnWriter) => void;
}

/** What a turn writes, in order: each item takes the thread's next ordinal. */
export interface TurnWriter {
  /** How long the next item takes. */
  takes(seconds: number): void;
  user(
    text: string,
    messageId?: MessageId,
    attachments?: ItemOf<'user_message'>['attachments'],
  ): void;
  reasoning(text: string): void;
  search(pattern: string, results: ItemOf<'file_search'>['results']): void;
  /** A command, with what it is for in the agent's words (Claude's description of it). */
  command(description: string, input: string, output: string, exitCode: number): void;
  fileChange(fileName: string, diff: string, additions: number, deletions: number): void;
  approval(requestId: string, prompt: string, reason: string): void;
  /** Subagents started together: the next item waits for the slowest. */
  subagents(agents: readonly RecordedSubagent[]): void;
  answer(text: string): void;
  notice(message: string): void;
}

/** The statuses of a turn still under way. */
export const ACTIVE_RUN: ReadonlySet<OrchestrationV2Run['status']> = new Set([
  'preparing',
  'starting',
  'running',
  'waiting',
]);

const STILL_OPEN: ReadonlySet<OrchestrationV2TurnItem['status']> = new Set([
  'pending',
  'running',
  'waiting',
]);

/**
 * An item as the thread hands it over, as the host's wire does: without a command's output or an
 * edit's change, which a row reads once it is opened (`ThreadWriter`'s `turnItems` keep them).
 */
function handedOver(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (item.type === 'command_execution' && item.output !== undefined) {
    const { output: _output, ...rest } = item;
    return { ...rest, outputOmitted: true };
  }
  if (item.type === 'file_change') {
    const { diffStr: _diffStr, ...rest } = item;
    return rest;
  }
  return item;
}

/** The recorded subagents' own threads, written with the turn that started each. */
const subagentThreads = new Map<string, OrchestrationV2ThreadProjection>();

/** The thread of a recorded subagent, if `threadId` is one's. */
export function recordedSubagent(threadId: string): OrchestrationV2ThreadProjection | undefined {
  return subagentThreads.get(threadId);
}

/** Every item of a recorded subagent's thread has no run, and its work is one root turn. */
function subagentThread(
  parent: ThreadId,
  { id, title, task, result, work }: RecordedSubagent,
  startedAt: DateTime.Utc,
  completedAt: DateTime.Utc,
): OrchestrationV2ThreadProjection {
  const writer = new ThreadWriter(id, title);
  writer.turn('completed', startedAt, (turn) => {
    turn.user(task);
    work(turn);
    turn.answer(result);
  });
  const projection = writer.projection();
  const threadId = writer.threadId;
  const root = NodeId.make(`${id}:root`);
  const runless = (item: OrchestrationV2TurnItem) => ({ ...item, runId: null });
  return {
    ...projection,
    thread: {
      ...projection.thread,
      createdBy: 'agent',
      creationSource: 'provider',
      lineage: {
        rootThreadId: parent,
        parentThreadId: parent,
        relationshipToParent: 'subagent',
      },
    },
    runs: [],
    nodes: [
      {
        id: root,
        threadId,
        runId: null,
        parentNodeId: null,
        rootNodeId: root,
        kind: 'root_turn',
        status: 'completed',
        countsForRun: false,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt,
        completedAt,
      },
    ],
    turnItems: projection.turnItems.map(runless),
    visibleTurnItems: projection.visibleTurnItems.map((row) => ({
      ...row,
      item: runless(row.item),
    })),
  };
}

/**
 * A thread being written, from nothing or from a projection: its items, and its runs, one per
 * turn. `projection()` hands out what it holds, as the host would.
 */
export class ThreadWriter {
  readonly threadId: ThreadId;
  private readonly title: string;
  private readonly createdAt: DateTime.Utc | null;
  private readonly items: OrchestrationV2TurnItem[];
  private readonly runs: OrchestrationV2Run[];
  private readonly subagents: OrchestrationV2Subagent[];

  constructor(threadId: string, title: string, from?: OrchestrationV2ThreadProjection) {
    this.threadId = ThreadId.make(threadId);
    this.title = from?.thread.title ?? title;
    this.createdAt = from?.thread.createdAt ?? null;
    this.items = from ? [...from.turnItems] : [];
    this.runs = from ? [...from.runs] : [];
    this.subagents = from ? [...from.subagents] : [];
  }

  /** The turn under way, if one is. */
  activeRun(): OrchestrationV2Run | undefined {
    return this.runs.find((run) => ACTIVE_RUN.has(run.status));
  }

  /** The approval `requestId` asks for, while it waits for an answer. */
  waitingApproval(requestId: string): ItemOf<'approval_request'> | undefined {
    return this.items.find(
      (item): item is ItemOf<'approval_request'> =>
        item.type === 'approval_request' &&
        item.requestId === requestId &&
        STILL_OPEN.has(item.status),
    );
  }

  /** A new turn, of `status`, started at `at`: its run, and the items `write` writes. */
  turn(
    status: OrchestrationV2Run['status'],
    at: DateTime.Utc,
    write: (turn: TurnWriter) => void,
  ): RunId {
    const runId = RunId.make(`${this.threadId}:run-${this.runs.length + 1}`);
    let userMessageId = MessageId.make(`${runId}:message`);
    const { turn, now } = this.writer(runId, at, (messageId) => {
      userMessageId = messageId ?? userMessageId;
      return userMessageId;
    });
    write(turn);
    this.runs.push({
      id: runId,
      threadId: this.threadId,
      ordinal: this.runs.length + 1,
      providerInstanceId: CLAUDE,
      modelSelection: MODEL,
      providerThreadId: null,
      userMessageId,
      rootNodeId: null,
      activeAttemptId: null,
      status,
      requestedAt: at,
      startedAt: at,
      completedAt: ACTIVE_RUN.has(status) ? null : now(),
      checkpointId: null,
      contextHandoffId: null,
    });
    return runId;
  }

  /** More of turn `runId`, written at `at`. */
  extend(runId: RunId, at: DateTime.Utc, write: (turn: TurnWriter) => void): void {
    write(
      this.writer(runId, at, (messageId) => messageId ?? MessageId.make(`${runId}:message`)).turn,
    );
  }

  /** Turn `runId` ends `status` at `at`. */
  settle(runId: RunId, status: OrchestrationV2Run['status'], at: DateTime.Utc): void {
    const index = this.runs.findIndex((run) => run.id === runId);
    const run = this.runs[index];
    if (run) this.runs[index] = { ...run, status, completedAt: at };
  }

  /** Every item of turn `runId` still open (waiting, pending or running) ends `status` at `at`. */
  closeOpenItems(runId: RunId, status: OrchestrationV2TurnItem['status'], at: DateTime.Utc): void {
    this.items.forEach((item, index) => {
      if (item.runId === runId && STILL_OPEN.has(item.status)) {
        this.items[index] = { ...item, status, completedAt: at, updatedAt: at };
      }
    });
  }

  /**
   * The thread as the host projects it: every item visible, in the order it was written. Its rows
   * hold what the host hands over; `turnItems` is the demo's whole record, which an opened row
   * reads (`sessionConversation.ts`).
   */
  projection(): OrchestrationV2ThreadProjection {
    const at = this.items.at(-1)?.updatedAt ?? DateTime.makeUnsafe(Date.now());
    const visibleTurnItems: OrchestrationV2ProjectedTurnItem[] = this.items.map(
      (item, position) => ({
        position,
        visibility: 'local',
        sourceThreadId: this.threadId,
        sourceItemId: item.id,
        item: handedOver(item),
      }),
    );
    return {
      thread: {
        id: this.threadId,
        projectId: ProjectId.make('project-demo'),
        title: this.title,
        providerInstanceId: CLAUDE,
        modelSelection: MODEL,
        runtimeMode: 'full-access',
        interactionMode: 'default',
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { rootThreadId: this.threadId, parentThreadId: null, relationshipToParent: null },
        forkedFrom: null,
        createdBy: 'user',
        creationSource: 'web',
        createdAt: this.createdAt ?? this.runs[0]?.requestedAt ?? at,
        updatedAt: at,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
      runs: [...this.runs],
      attempts: [],
      nodes: [],
      subagents: [...this.subagents],
      providerSessions: [],
      providerThreads: [],
      providerTurns: [],
      runtimeRequests: [],
      messages: [],
      plans: [],
      turnItems: [...this.items],
      checkpointScopes: [],
      checkpoints: [],
      contextHandoffs: [],
      contextTransfers: [],
      visibleTurnItems,
      updatedAt: at,
    };
  }

  private writer(
    runId: RunId,
    at: DateTime.Utc,
    messageIdOf: (messageId: MessageId | undefined) => MessageId,
  ): { readonly turn: TurnWriter; readonly now: () => DateTime.Utc } {
    let startedAt = at;
    let clock = at;
    /** The fields of the next item: its ids, the next ordinal, and `status`. */
    const next = (kind: string, status: OrchestrationV2TurnItem['status']) => {
      const ordinal = this.items.length;
      const from = startedAt;
      startedAt = clock;
      return {
        id: TurnItemId.make(`${runId}:${kind}-${ordinal}`),
        threadId: this.threadId,
        runId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status,
        title: null,
        startedAt: from,
        completedAt: STILL_OPEN.has(status) ? null : clock,
        updatedAt: clock,
      };
    };
    const add = (item: OrchestrationV2TurnItem) => {
      this.items.push(item);
    };
    const turn: TurnWriter = {
      takes: (seconds) => {
        clock = DateTime.makeUnsafe(clock.epochMilliseconds + seconds * 1000);
      },
      user: (text, messageId, attachments = []) =>
        add({
          ...next('user', 'completed'),
          type: 'user_message',
          createdBy: 'user',
          creationSource: 'web',
          messageId: messageIdOf(messageId),
          inputIntent: 'turn_start',
          text,
          attachments,
        }),
      reasoning: (text) =>
        add({ ...next('reasoning', 'completed'), type: 'reasoning', text, streaming: false }),
      search: (pattern, results) =>
        add({ ...next('search', 'completed'), type: 'file_search', pattern, results }),
      command: (description, input, output, exitCode) =>
        add({
          ...next('command', exitCode === 0 ? 'completed' : 'failed'),
          title: description,
          type: 'command_execution',
          input,
          output,
          exitCode,
        }),
      fileChange: (fileName, diffStr, additions, deletions) =>
        add({
          ...next('file', 'completed'),
          type: 'file_change',
          fileName,
          diffStr,
          additions,
          deletions,
        }),
      approval: (requestId, prompt, reason) =>
        add({
          ...next('approval', 'waiting'),
          type: 'approval_request',
          requestId: RuntimeRequestId.make(requestId),
          requestKind: 'command',
          prompt,
          reason,
        }),
      subagents: (agents) => {
        const from = clock;
        const after = (seconds: number) =>
          DateTime.makeUnsafe(from.epochMilliseconds + seconds * 1000);
        for (const agent of agents) {
          const ended = after(agent.seconds);
          const childThreadId = ThreadId.make(agent.id);
          const nodeId = NodeId.make(`${agent.id}:node`);
          const shared = {
            origin: 'provider_native' as const,
            driver: CLAUDE_DRIVER,
            providerInstanceId: CLAUDE,
            childThreadId,
            prompt: agent.task,
            result: agent.result,
            title: agent.title,
            startedAt: from,
            completedAt: ended,
            updatedAt: ended,
          };
          add({
            ...next('subagent', 'completed'),
            ...shared,
            type: 'subagent',
            subagentId: nodeId,
          });
          this.subagents.push({
            ...shared,
            id: nodeId,
            threadId: this.threadId,
            runId,
            parentNodeId: NodeId.make(`${runId}:root`),
            createdBy: 'agent',
            providerThreadId: null,
            nativeTaskRef: null,
            model: MODEL.model,
            status: 'completed',
          });
          subagentThreads.set(agent.id, subagentThread(this.threadId, agent, from, ended));
        }
        clock = after(Math.max(0, ...agents.map((agent) => agent.seconds)));
        startedAt = clock;
      },
      answer: (text) =>
        add({
          ...next('answer', 'completed'),
          type: 'assistant_message',
          messageId: MessageId.make(`${runId}:answer-${this.items.length}`),
          text,
          streaming: false,
        }),
      notice: (message) =>
        add({ ...next('notice', 'completed'), type: 'run_interrupt_result', message }),
    };
    return { turn, now: () => clock };
  }
}

/** What a demo turn answers, since no agent reads the message. */
export const DEMO_ANSWER = [
  'This is the browser demo of Consola, so no agent read your message and nothing ran.',
  '',
  'In the app, the session’s agent answers here, working in the session’s folder on your Mac.',
].join('\n');

/** The approval the Ship session's turn waits on, and how the turn goes on once it is answered. */
export const PUSH_APPROVAL = {
  requestId: 'request-sprocket-push',
  /** The rest of the turn once the person allowed the push. */
  allowed(turn: TurnWriter): void {
    turn.command(
      'Push the branch to GitHub',
      'git push -u origin fix/flaky-search',
      "To github.com:sprocket/catalog-portal.git\n * [new branch]      fix/flaky-search -> fix/flaky-search\nbranch 'fix/flaky-search' set up to track 'origin/fix/flaky-search'.",
      0,
    );
    turn.answer(
      'Pushed `fix/flaky-search`. Open the pull request on GitHub when you are ready.\n\nThis is the browser demo: the push above is a sample, and nothing left your browser.',
    );
  },
  /** The rest of the turn once the person refused it. */
  refused(turn: TurnWriter): void {
    turn.answer('I left `fix/flaky-search` unpushed. Say when you want it pushed.');
  },
};

/** The recorded threads, by the id of the session that draws each. */
const RECORDED_THREADS = {
  'flaky-search': () => {
    const thread = new ThreadWriter('flaky-search', 'Fix the flaky search test');
    thread.turn('completed', minutesAgo(42), (turn) => {
      turn.user(
        '`search.test.ts` fails about one run in five on CI. Can you find out why and fix it?',
      );
      turn.takes(4);
      turn.reasoning(
        'A test that fails only sometimes usually waits on real time. I will look for sleeps first.',
      );
      turn.takes(2);
      turn.search('sleep(', [
        {
          fileName: 'src/catalog/search.test.ts',
          line: 18,
          column: 11,
          preview: 'await sleep(1000);',
        },
        { fileName: 'src/catalog/index.test.ts', line: 4, preview: 'await sleep(50);' },
      ]);
      turn.takes(19);
      turn.command(
        'Run the search tests',
        'pnpm --filter catalog-portal test -- search',
        ' \u001b[31m✗\u001b[0m search › returns the newest products first\n   Expected 3 results, received 2\n Test Files  1 failed (1)',
        1,
      );
      turn.takes(11);
      turn.fileChange(
        'src/catalog/search.test.ts',
        "@@ -15,6 +15,7 @@\n   it('returns the newest products first', async () => {\n+    vi.useFakeTimers();\n     index.add(products);\n-    await sleep(1000);\n+    await vi.advanceTimersByTimeAsync(1000);\n     const results = await search('lamp');\n     expect(results).toHaveLength(3);",
        2,
        1,
      );
      turn.takes(94);
      turn.command(
        'Run the search tests 20 times',
        'pnpm --filter catalog-portal test -- search --repeat 20',
        ' \u001b[32m✓\u001b[0m src/catalog/search.test.ts (60 tests)\n Test Files  \u001b[32m1 passed\u001b[0m (1)',
        0,
      );
      turn.takes(6);
      turn.answer(
        [
          'The test waited one second of real time for the search index to refresh. On a busy CI machine the refresh took longer, so the search ran early and found two products instead of three.',
          '',
          'It now drives the index with fake timers, so it no longer depends on how fast the machine is:',
          '',
          '- `src/catalog/search.test.ts`: `vi.advanceTimersByTimeAsync(1000)` in place of `sleep(1000)`',
          '- 20 runs in a row pass',
          '',
          '`index.test.ts` sleeps too, for 50 ms. It has not failed yet, but the same change would make it safe.',
        ].join('\n'),
      );
    });
    return thread.projection();
  },
  'ship-search-fix': () => {
    const thread = new ThreadWriter('ship-search-fix', 'Ship the search fix');
    thread.turn('waiting', minutesAgo(6), (turn) => {
      turn.user(
        'Commit the search test fix on a branch and push it, so I can open a pull request.',
      );
      turn.takes(5);
      turn.command(
        'Commit the fix on a new branch',
        'git switch -c fix/flaky-search && git commit -am "test: drive the search index with fake timers"',
        "Switched to a new branch 'fix/flaky-search'\n[fix/flaky-search 3f2a9c1] test: drive the search index with fake timers\n 1 file changed, 2 insertions(+), 1 deletion(-)",
        0,
      );
      turn.takes(3);
      turn.subagents([
        {
          id: 'ship-search-fix:review',
          title: 'Review the commit',
          task: 'Review the last commit on `fix/flaky-search`. Say whether the test still checks what it did before, and whether anything else changed.',
          seconds: 21,
          work: (own) => {
            own.takes(6);
            own.command(
              'Show the commit',
              'git show --stat HEAD',
              ' src/catalog/search.test.ts | 3 ++-\n 1 file changed, 2 insertions(+), 1 deletion(-)',
              0,
            );
            own.takes(9);
            own.command(
              'Run the search tests',
              'pnpm --filter catalog-portal test -- search',
              ' \u001b[32m✓\u001b[0m src/catalog/search.test.ts (3 tests)\n Test Files  \u001b[32m1 passed\u001b[0m (1)',
              0,
            );
            own.takes(6);
          },
          result:
            'The commit changes one file. The test still checks that the newest products come first; only the wait is different. All three tests pass.',
        },
      ]);
      turn.takes(2);
      turn.answer('Committed on `fix/flaky-search`. Pushing it needs your approval.');
      turn.approval(
        PUSH_APPROVAL.requestId,
        'git push -u origin fix/flaky-search',
        'Pushes the branch to sprocket/catalog-portal on GitHub, so you can open a pull request.',
      );
    });
    return thread.projection();
  },
  'catalog-cache': () => {
    const thread = new ThreadWriter('catalog-cache', 'Explain the catalog cache');
    thread.turn('completed', minutesAgo(95), (turn) => {
      turn.user('How does the catalog page cache product data? I want to know before I touch it.');
      turn.takes(3);
      turn.search('productCache', [
        {
          fileName: 'src/catalog/cache.ts',
          line: 12,
          preview: 'export const productCache = new LruCache<Product>({ max: 2000 });',
        },
        {
          fileName: 'src/catalog/page.tsx',
          line: 31,
          preview: 'const products = await productCache.load(ids);',
        },
      ]);
      turn.takes(2);
      turn.subagents([
        {
          id: 'catalog-cache:read',
          title: 'Read the cache',
          task: 'Read `src/catalog/cache.ts`. Say what it keeps, for how long, and how much of it.',
          seconds: 14,
          work: (own) => {
            own.takes(5);
            own.command(
              'Read the cache',
              'cat src/catalog/cache.ts',
              'export const productCache = new LruCache<Product>({ max: 2000, ttl: minutes(5) });\nexport const searchCache = new LruCache<Page>({ max: 500, ttl: seconds(30) });',
              0,
            );
            own.takes(9);
          },
          result:
            'A product is kept for 5 minutes and a page of results for 30 seconds. It holds up to 2,000 products on each server.',
        },
        {
          id: 'catalog-cache:clears',
          title: 'Find what clears it',
          task: 'Find every place that clears the product cache or the search cache.',
          seconds: 19,
          work: (own) => {
            own.takes(4);
            own.search('Cache.delete', [
              {
                fileName: 'src/catalog/prices.ts',
                line: 44,
                preview: 'productCache.delete(product.id);',
              },
              {
                fileName: 'src/catalog/stock.ts',
                line: 27,
                preview: 'productCache.delete(id);',
              },
            ]);
            own.takes(15);
          },
          result:
            'A change to a price or to the stock clears that product. Any product change clears every page of results.',
        },
      ]);
      turn.takes(5);
      turn.answer(
        [
          'The catalog page reads products through one cache, `productCache` in `src/catalog/cache.ts`:',
          '',
          '| What | Kept for | Cleared by |',
          '| --- | --- | --- |',
          '| A product | 5 minutes | a change to its price or stock |',
          '| A page of search results | 30 seconds | any product change |',
          '',
          'It keeps up to 2,000 entries on each server. A deploy starts every server with an empty cache, so the first minute after one is slower.',
          '',
          'Change it in `cache.ts` only: `page.tsx` calls `productCache.load(ids)` and knows nothing of the times.',
        ].join('\n'),
      );
    });
    return thread.projection();
  },
} satisfies Record<string, () => OrchestrationV2ThreadProjection>;

/** The thread recorded for session `sessionId`, if one is: a fresh copy. */
export function recordedThread(sessionId: string): OrchestrationV2ThreadProjection | undefined {
  const recorded = Object.entries(RECORDED_THREADS).find(([id]) => id === sessionId);
  return recorded?.[1]();
}
