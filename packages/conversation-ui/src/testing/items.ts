/**
 * One item of each of the wire's 26 kinds, as a host sends it (`ITEM_FIXTURES`, which the
 * typecheck holds to every kind), a projection to draw them in (`projectionOf`), and the hostile
 * text the Markdown tests draw. The tests and the dev page (`dev/`) draw them. Names are the
 * fictional `sprocket` / `catalog-portal`.
 */
import {
  CheckpointId,
  CheckpointScopeId,
  ContextHandoffId,
  MessageId,
  NodeId,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from '@consola/conversation';
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import * as DateTime from 'effect/DateTime';

import type { ItemOf } from '../items/messages.tsx';
import type { TurnItemKind } from '../items/TurnItemView.tsx';

export const FIXTURE_AT = DateTime.makeUnsafe('2026-11-28T10:00:00.000Z');
export const FIXTURE_THREAD = ThreadId.make('thread-sprocket-catalog-portal');
const RUN = RunId.make('run-sprocket-1');
const CLAUDE = ProviderInstanceId.make('claude');
const CODEX = ProviderInstanceId.make('codex');

/** The fields every item has, for an item `id` in `status`. */
export const itemBase = (
  id: string,
  ordinal: number,
  status: OrchestrationV2TurnItem['status'] = 'completed',
) => ({
  id: TurnItemId.make(id),
  threadId: FIXTURE_THREAD,
  runId: RUN,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  status,
  title: null,
  startedAt: FIXTURE_AT,
  completedAt: status === 'completed' ? FIXTURE_AT : null,
  updatedAt: FIXTURE_AT,
});

const withoutProviderThread = <A extends { readonly providerThreadId: null }>({
  providerThreadId: _providerThreadId,
  ...rest
}: A): Omit<A, 'providerThreadId'> => rest;

/** A user message of `text`. */
export const userMessage = (id: string, ordinal: number, text: string): ItemOf<'user_message'> => ({
  ...itemBase(id, ordinal),
  type: 'user_message',
  createdBy: 'user',
  creationSource: 'web',
  messageId: MessageId.make(`message-${id}`),
  inputIntent: 'turn_start',
  text,
  attachments: [],
});

/** An agent's answer of `text`. */
export const assistantMessage = (
  id: string,
  ordinal: number,
  text: string,
  streaming = false,
): ItemOf<'assistant_message'> => ({
  ...itemBase(id, ordinal, streaming ? 'running' : 'completed'),
  type: 'assistant_message',
  messageId: MessageId.make(`message-${id}`),
  text,
  streaming,
});

/** One item of every kind the wire has, each with what a host fills in. */
export const ITEM_FIXTURES = {
  notification: {
    ...itemBase('notification', 0),
    type: 'notification',
    source: { kind: 'system' },
    outcome: 'completed',
    summary: 'The catalog-portal build finished',
    detail: 'All **42** checks passed.',
  },
  user_message: {
    ...userMessage('user-message', 1, 'Can you fix the *flaky* test in `catalog-portal`?'),
    attachments: [
      {
        type: 'image',
        id: 'attachment-sprocket-1',
        name: 'failing-run.png',
        mimeType: 'image/png',
        sizeBytes: 20_480,
      },
    ],
  },
  assistant_message: assistantMessage(
    'assistant-message',
    2,
    'The test waits on a timer. Here is the fix:\n\n```ts\nawait clock.advance(1000);\n```\n\nSee [the run](https://ci.sprocket.test/runs/42).',
  ),
  reasoning: {
    ...itemBase('reasoning', 3),
    type: 'reasoning',
    text: 'The failure only shows on a **slow** machine, so the timer is the suspect.',
    streaming: false,
  },
  proposed_plan: {
    ...itemBase('proposed-plan', 4),
    type: 'proposed_plan',
    planId: PlanId.make('plan-sprocket-1'),
    markdown: '1. Replace the real timer with the test clock.\n2. Run the suite ten times.',
    streaming: false,
  },
  todo_list: {
    ...itemBase('todo-list', 5),
    type: 'todo_list',
    planId: PlanId.make('plan-sprocket-1'),
    steps: [
      { id: 'step-1', text: 'Find the flaky test', status: 'completed' },
      { id: 'step-2', text: 'Use the test clock', status: 'running' },
      { id: 'step-3', text: 'Run the suite ten times', status: 'pending' },
    ],
  },
  user_input_request: {
    ...itemBase('user-input-request', 6, 'waiting'),
    type: 'user_input_request',
    requestId: RuntimeRequestId.make('request-sprocket-input'),
    questions: [
      {
        id: 'scope',
        header: 'Scope',
        question: 'Should I change only `catalog-portal`, or its shared helpers too?',
        options: [
          { label: 'Only catalog-portal', description: 'Leave the helpers alone' },
          { label: 'Both', description: 'Fix the helper every package uses' },
        ],
      },
    ],
  },
  file_change: {
    ...itemBase('file-change', 7),
    type: 'file_change',
    fileName: 'src/catalog/search.test.ts',
    additions: 2,
    deletions: 1,
    diffStr:
      '@@ -10,3 +10,4 @@\n-  await sleep(1000);\n+  await clock.advance(1000);\n+  expect(results).toHaveLength(3);\n   done();',
  },
  command_execution: {
    ...itemBase('command-execution', 8),
    type: 'command_execution',
    input: 'pnpm --filter catalog-portal test',
    output: ' ✓ src/catalog/search.test.ts (3 tests)\n Test Files  1 passed (1)',
    exitCode: 0,
  },
  file_search: {
    ...itemBase('file-search', 9),
    type: 'file_search',
    pattern: 'sleep(',
    results: [
      {
        fileName: 'src/catalog/search.test.ts',
        line: 10,
        column: 9,
        preview: 'await sleep(1000);',
      },
      { fileName: 'src/catalog/index.test.ts', line: 4, preview: 'await sleep(50);' },
    ],
  },
  web_search: {
    ...itemBase('web-search', 10),
    type: 'web_search',
    patterns: ['vitest fake timers advance'],
    results: [
      {
        title: 'Fake timers',
        url: 'https://docs.sprocket.test/testing/timers',
        snippet: 'Advance the clock by hand.',
      },
    ],
  },
  approval_request: {
    ...itemBase('approval-request', 11, 'waiting'),
    type: 'approval_request',
    requestId: RuntimeRequestId.make('request-sprocket-approval'),
    requestKind: 'command',
    prompt: 'git push origin fix/flaky-search',
    reason: 'Pushes the fix for review.',
  },
  checkpoint: {
    ...itemBase('checkpoint', 12),
    type: 'checkpoint',
    checkpointId: CheckpointId.make('checkpoint-sprocket-1'),
    scopeId: CheckpointScopeId.make('scope-sprocket-1'),
    files: [{ path: 'src/catalog/search.test.ts', kind: 'modified', additions: 2, deletions: 1 }],
  },
  run_interrupt_request: {
    ...itemBase('run-interrupt-request', 13, 'running'),
    type: 'run_interrupt_request',
    message: 'Stopping the turn',
  },
  run_interrupt_result: {
    ...itemBase('run-interrupt-result', 14),
    type: 'run_interrupt_result',
    message: 'The turn stopped',
  },
  system_notice: {
    ...itemBase('system-notice', 15),
    type: 'system_notice',
    message: 'The session will stop after ten idle minutes.',
    level: 'warning',
  },
  error: {
    ...itemBase('error', 16, 'failed'),
    type: 'error',
    failure: {
      class: 'usage_limit',
      message: 'You have reached your usage limit.',
      code: null,
      retryable: false,
    },
  },
  compaction: {
    ...itemBase('compaction', 17),
    type: 'compaction',
    driver: ProviderDriverKind.make('claudeAgent'),
    summary: 'We fixed the flaky search test.',
    beforeTokenCount: 182_000,
    afterTokenCount: 12_000,
  },
  handoff: {
    ...itemBase('handoff', 18),
    type: 'handoff',
    contextHandoffId: ContextHandoffId.make('handoff-sprocket-1'),
    fromProviderThreadIds: [ProviderThreadId.make('provider-thread-claude')],
    toProviderThreadId: ProviderThreadId.make('provider-thread-codex'),
    fromProviderInstanceIds: [CLAUDE],
    toProviderInstanceId: CODEX,
    toModel: 'gpt-5.4',
    strategy: 'full_thread_summary',
    summary: 'Fix the flaky test in `catalog-portal`.',
  },
  fork: {
    // A fork names its own provider thread, or none, in place of the base field.
    ...withoutProviderThread(itemBase('fork', 19)),
    type: 'fork',
    source: { type: 'run', threadId: FIXTURE_THREAD, runId: RUN },
    targetThreadId: ThreadId.make('thread-sprocket-fork'),
  },
  thread_created: {
    ...itemBase('thread-created', 20),
    type: 'thread_created',
    targetThreadId: ThreadId.make('thread-sprocket-side'),
    targetRunId: null,
    targetProviderInstanceId: CLAUDE,
    targetModel: 'claude-sonnet-4-6',
  },
  secret_request: {
    ...itemBase('secret-request', 21, 'waiting'),
    type: 'secret_request',
    label: 'SPROCKET_NPM_TOKEN',
    reason: 'Installs the private catalog packages.',
    secretStatus: 'pending',
  },
  link_request: {
    ...itemBase('link-request', 22, 'waiting'),
    type: 'link_request',
    reason: 'Runs the benchmark on the build machine.',
    linkStatus: 'pending',
  },
  feedback_request: {
    ...itemBase('feedback-request', 23, 'waiting'),
    type: 'feedback_request',
    preview: {
      kind: 'bug',
      subject: 'The search tool skips test files',
      expected: 'Test files are searched.',
      actual: 'They are skipped.',
      workaround: 'Search with a shell command.',
      trace: null,
    },
    feedbackStatus: 'pending',
  },
  subagent: {
    ...itemBase('subagent', 24),
    type: 'subagent',
    subagentId: NodeId.make('node-sprocket-subagent'),
    origin: 'provider_native',
    driver: ProviderDriverKind.make('claudeAgent'),
    providerInstanceId: CLAUDE,
    childThreadId: null,
    prompt: 'Find every test in `catalog-portal` that sleeps.',
    progress: 'Read 12 files',
    result: 'Two tests sleep: `search.test.ts` and `index.test.ts`.',
  },
  dynamic_tool: {
    ...itemBase('dynamic-tool', 25),
    type: 'dynamic_tool',
    toolName: 'sprocket.lookup_ticket',
    input: { ticket: 'CAT-42' },
    output: 'CAT-42: The search test is flaky.',
  },
} satisfies { readonly [K in TurnItemKind]: ItemOf<K> };

/** A tool whose output names an MCP app of its own (drawn as a placeholder until 42.42). */
export const MCP_APP_TOOL: ItemOf<'dynamic_tool'> = {
  ...itemBase('dynamic-tool-app', 26),
  type: 'dynamic_tool',
  toolName: 'sprocket.show_dashboard',
  input: {},
  // As the host stores it: the app's reference beside the tool's own result.
  output: {
    t3McpApp: {
      attachmentId: 'thread-sprocket-dashboard-html',
      server: 'sprocket',
      tool: 'show_dashboard',
      resourceUri: 'ui://sprocket/dashboard',
    },
    result: { content: [{ type: 'text', text: 'The dashboard' }] },
  },
};

/** The thread every fixture belongs to, holding `items` in order. */
export function projectionOf(
  items: readonly OrchestrationV2TurnItem[],
): OrchestrationV2ThreadProjection {
  const projectId = ProjectId.make('project-sprocket');
  const rows: OrchestrationV2ProjectedTurnItem[] = items.map((item, position) => ({
    position,
    visibility: 'local',
    sourceThreadId: FIXTURE_THREAD,
    sourceItemId: item.id,
    item,
  }));
  return {
    thread: {
      id: FIXTURE_THREAD,
      projectId,
      title: 'Fix the flaky search test',
      providerInstanceId: CLAUDE,
      modelSelection: { instanceId: CLAUDE, model: 'claude-sonnet-4-6' },
      runtimeMode: 'full-access',
      interactionMode: 'default',
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { rootThreadId: FIXTURE_THREAD, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdBy: 'user',
      creationSource: 'web',
      createdAt: FIXTURE_AT,
      updatedAt: FIXTURE_AT,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [...items],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: rows,
    updatedAt: FIXTURE_AT,
  };
}

/** Raw HTML no item may run or style with: each must draw harmless. */
export const HOSTILE_MARKDOWN = [
  'Before <script>window.__conversationUiPwned = "script"</script> after.',
  '<img src="x" onerror="window.__conversationUiPwned = \'onerror\'" alt="broken">',
  '<p style="position:fixed;inset:0;background:red" onclick="window.__conversationUiPwned = \'onclick\'">styled</p>',
  '<iframe src="https://evil.sprocket.test/frame"></iframe>',
  '<style>body { display: none }</style>',
  '<form action="https://evil.sprocket.test/steal"><input name="token"><button>Send</button></form>',
  '<a href="javascript:window.__conversationUiPwned = \'href\'">a link</a>',
  '<object data="https://evil.sprocket.test/x"></object><embed src="https://evil.sprocket.test/y">',
].join('\n\n');

/** What agents write that Markdown cannot, which the allowlist keeps. */
export const ALLOWED_HTML = [
  '<details><summary>Logs</summary>\n\nThe whole log.\n\n</details>',
  'Press <kbd>Ctrl</kbd>+<kbd>C</kbd>.',
  'H<sub>2</sub>O and x<sup>2</sup>.',
  'Line one<br>line two.',
  '<picture><img src="https://assets.sprocket.test/logo.png" alt="the logo"></picture>',
].join('\n\n');
