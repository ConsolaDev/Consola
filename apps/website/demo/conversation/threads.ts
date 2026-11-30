/**
 * The demo's recorded conversations: the threads its conversation sessions draw, each a
 * projection as the machine host would hand one to the desktop's client, and the writer a demo
 * turn adds to one with. Names are the fictional Sprocket's (`sprocket/catalog-portal`).
 */
import {
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from '@consola/conversation';
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import * as DateTime from 'effect/DateTime';

export type ItemOf<K extends OrchestrationV2TurnItem['type']> = Extract<
  OrchestrationV2TurnItem,
  { readonly type: K }
>;

const CLAUDE = ProviderInstanceId.make('claude');
const MODEL = { instanceId: CLAUDE, model: 'claude-sonnet-4-6' };

/** A moment `minutes` before now. */
export const minutesAgo = (minutes: number) => DateTime.makeUnsafe(Date.now() - minutes * 60_000);

/** What a turn writes, in order: each item takes the thread's next ordinal. */
export interface TurnWriter {
  user(
    text: string,
    messageId?: MessageId,
    attachments?: ItemOf<'user_message'>['attachments'],
  ): void;
  reasoning(text: string): void;
  search(pattern: string, results: ItemOf<'file_search'>['results']): void;
  command(input: string, output: string, exitCode: number): void;
  fileChange(fileName: string, diff: string, additions: number, deletions: number): void;
  approval(requestId: string, prompt: string, reason: string): void;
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
 * A thread being written, from nothing or from a projection: its items, and its runs, one per
 * turn. `projection()` hands out what it holds, as the host would.
 */
export class ThreadWriter {
  readonly threadId: ThreadId;
  private readonly title: string;
  private readonly createdAt: DateTime.Utc | null;
  private readonly items: OrchestrationV2TurnItem[];
  private readonly runs: OrchestrationV2Run[];

  constructor(threadId: string, title: string, from?: OrchestrationV2ThreadProjection) {
    this.threadId = ThreadId.make(threadId);
    this.title = from?.thread.title ?? title;
    this.createdAt = from?.thread.createdAt ?? null;
    this.items = from ? [...from.turnItems] : [];
    this.runs = from ? [...from.runs] : [];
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
    write(
      this.writer(runId, at, (messageId) => {
        userMessageId = messageId ?? userMessageId;
        return userMessageId;
      }),
    );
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
      completedAt: ACTIVE_RUN.has(status) ? null : at,
      checkpointId: null,
      contextHandoffId: null,
    });
    return runId;
  }

  /** More of turn `runId`, written at `at`. */
  extend(runId: RunId, at: DateTime.Utc, write: (turn: TurnWriter) => void): void {
    write(this.writer(runId, at, (messageId) => messageId ?? MessageId.make(`${runId}:message`)));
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

  /** The thread as the host projects it: every item visible, in the order it was written. */
  projection(): OrchestrationV2ThreadProjection {
    const at = this.items.at(-1)?.updatedAt ?? DateTime.makeUnsafe(Date.now());
    const visibleTurnItems: OrchestrationV2ProjectedTurnItem[] = this.items.map(
      (item, position) => ({
        position,
        visibility: 'local',
        sourceThreadId: this.threadId,
        sourceItemId: item.id,
        item,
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
      subagents: [],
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
  ): TurnWriter {
    /** The fields of the next item: its ids, the next ordinal, and `status`. */
    const next = (kind: string, status: OrchestrationV2TurnItem['status']) => {
      const ordinal = this.items.length;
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
        startedAt: at,
        completedAt: STILL_OPEN.has(status) ? null : at,
        updatedAt: at,
      };
    };
    const add = (item: OrchestrationV2TurnItem) => {
      this.items.push(item);
    };
    return {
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
      command: (input, output, exitCode) =>
        add({
          ...next('command', exitCode === 0 ? 'completed' : 'failed'),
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
      turn.reasoning(
        'A test that fails only sometimes usually waits on real time. I will look for sleeps first.',
      );
      turn.search('sleep(', [
        {
          fileName: 'src/catalog/search.test.ts',
          line: 18,
          column: 11,
          preview: 'await sleep(1000);',
        },
        { fileName: 'src/catalog/index.test.ts', line: 4, preview: 'await sleep(50);' },
      ]);
      turn.command(
        'pnpm --filter catalog-portal test -- search',
        ' ✗ search › returns the newest products first\n   Expected 3 results, received 2\n Test Files  1 failed (1)',
        1,
      );
      turn.fileChange(
        'src/catalog/search.test.ts',
        "@@ -15,6 +15,7 @@\n   it('returns the newest products first', async () => {\n+    vi.useFakeTimers();\n     index.add(products);\n-    await sleep(1000);\n+    await vi.advanceTimersByTimeAsync(1000);\n     const results = await search('lamp');\n     expect(results).toHaveLength(3);",
        2,
        1,
      );
      turn.command(
        'pnpm --filter catalog-portal test -- search --repeat 20',
        ' ✓ src/catalog/search.test.ts (60 tests)\n Test Files  1 passed (1)',
        0,
      );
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
      turn.command(
        'git switch -c fix/flaky-search && git commit -am "test: drive the search index with fake timers"',
        "Switched to a new branch 'fix/flaky-search'\n[fix/flaky-search 3f2a9c1] test: drive the search index with fake timers\n 1 file changed, 2 insertions(+), 1 deletion(-)",
        0,
      );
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
