/**
 * Whole turns of a made-up session, for the work log's tests and dev page: the steps an agent takes
 * and the runs they belong to, each at its own second of the fixtures' day. Names are the fictional
 * `sprocket` / `catalog-portal`.
 */
import {
  CheckpointId,
  CheckpointScopeId,
  MessageId,
  NodeId,
  PlanId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
} from '@consola/conversation';
import type {
  OrchestrationV2ProviderSession,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import * as DateTime from 'effect/DateTime';

import type { ItemOf } from '../items/messages.tsx';
import { runOf, runtimeRequestOf } from './composer.ts';
import { assistantMessage, FIXTURE_AT, itemBase, projectionOf, userMessage } from './items.ts';

export const WORKSPACE_ROOT = '/Users/ada/code/sprocket/catalog-portal';
export const RUN_1 = RunId.make('run-sprocket-1');
export const RUN_2 = RunId.make('run-sprocket-2');

type Status = OrchestrationV2TurnItem['status'];

interface StepOptions {
  readonly status?: Status;
  readonly title?: string;
  readonly run?: RunId | null;
  /** Seconds after the fixtures' time that it started and ended. */
  readonly at?: number;
  readonly until?: number;
  /** The item of the harness's own it is, as Claude names one of its tool calls. */
  readonly native?: string;
}

let ordinal = 100;

/** The harness's own name for an item: Claude's, unless it says another. */
export const nativeRef = (
  nativeId: string,
  {
    driver = 'claudeAgent',
    strength = 'strong',
  }: {
    readonly driver?: string;
    readonly strength?: 'strong' | 'weak' | 'none';
  } = {},
): NonNullable<OrchestrationV2TurnItem['nativeItemRef']> => ({
  driver: ProviderDriverKind.make(driver),
  nativeId,
  strength,
});

/** A moment `seconds` after the fixtures' time. */
export const at = (seconds: number): DateTime.Utc => DateTime.add(FIXTURE_AT, { seconds });

const ENDED = new Set<Status>(['completed', 'failed', 'cancelled', 'interrupted']);

/** `item` in a run, at its own time. */
function placed<I extends OrchestrationV2TurnItem>(item: I, options: StepOptions): I {
  const start = options.at ?? 0;
  const end = options.until ?? start;
  return {
    ...item,
    runId: options.run === undefined ? RUN_1 : options.run,
    ...(options.title === undefined ? {} : { title: options.title }),
    ...(options.native === undefined ? {} : { nativeItemRef: nativeRef(options.native) }),
    startedAt: at(start),
    completedAt: ENDED.has(item.status) ? at(end) : null,
    updatedAt: at(end),
  };
}

const base = (id: string, status: Status = 'completed') => {
  ordinal += 1;
  return itemBase(id, ordinal, status);
};

export const prompt = (
  id: string,
  text: string,
  options: StepOptions & { readonly steer?: boolean } = {},
): ItemOf<'user_message'> => {
  ordinal += 1;
  return placed(
    {
      ...userMessage(id, ordinal, text),
      inputIntent: options.steer === true ? 'steer' : 'turn_start',
    },
    options,
  );
};

export const answer = (
  id: string,
  text: string,
  options: StepOptions & { readonly streaming?: boolean } = {},
): ItemOf<'assistant_message'> => {
  ordinal += 1;
  return placed(assistantMessage(id, ordinal, text, options.streaming === true), options);
};

export const command = (
  id: string,
  input: string,
  options: StepOptions & { readonly exitCode?: number; readonly output?: string } = {},
): ItemOf<'command_execution'> =>
  placed(
    {
      ...base(id, options.status),
      type: 'command_execution',
      input,
      ...(options.exitCode === undefined ? {} : { exitCode: options.exitCode }),
      ...(options.output === undefined ? { outputOmitted: true } : { output: options.output }),
    },
    options,
  );

export const thought = (id: string, text: string, options: StepOptions = {}): ItemOf<'reasoning'> =>
  placed(
    {
      ...base(id, options.status),
      type: 'reasoning',
      text,
      streaming: options.status === 'running',
    },
    options,
  );

export const edit = (
  id: string,
  fileName: string,
  options: StepOptions & { readonly additions?: number; readonly deletions?: number } = {},
): ItemOf<'file_change'> =>
  placed(
    {
      ...base(id, options.status),
      type: 'file_change',
      fileName,
      additions: options.additions ?? 2,
      deletions: options.deletions ?? 1,
    },
    options,
  );

export const tool = (
  id: string,
  toolName: string,
  input: unknown,
  options: StepOptions & {
    readonly output?: unknown;
    readonly viewedImagePath?: string;
  } = {},
): ItemOf<'dynamic_tool'> =>
  placed(
    {
      ...base(id, options.status),
      type: 'dynamic_tool',
      toolName,
      input,
      ...(options.output === undefined ? { outputOmitted: true } : { output: options.output }),
      ...(options.viewedImagePath === undefined
        ? {}
        : { viewedImagePath: options.viewedImagePath }),
    },
    options,
  );

export const readFile = (id: string, path: string, options: StepOptions = {}) =>
  tool(id, 'Read', { file_path: path }, { title: `Read ${path}`, ...options });

/** Claude opening an image file. */
export const readImage = (id: string, path: string, options: StepOptions = {}) =>
  tool(
    id,
    'Read',
    { file_path: path },
    {
      title: `Read ${path}`,
      viewedImagePath: path,
      ...options,
    },
  );

export const todos = (
  id: string,
  steps: ReadonlyArray<readonly [string, 'pending' | 'running' | 'completed']>,
  options: StepOptions = {},
): ItemOf<'todo_list'> =>
  placed(
    {
      ...base(id, options.status),
      type: 'todo_list',
      planId: PlanId.make('plan-sprocket-1'),
      steps: steps.map(([text, status], index) => ({ id: `${id}-${index}`, text, status })),
    },
    options,
  );

export const subagent = (
  id: string,
  title: string,
  options: StepOptions & {
    readonly progress?: string;
    readonly result?: string;
    readonly taskId?: string;
  } = {},
): ItemOf<'subagent'> =>
  placed(
    {
      ...base(id, options.status),
      type: 'subagent',
      subagentId: NodeId.make(options.taskId ?? `node-${id}`),
      origin: options.taskId === undefined ? 'provider_native' : 'app_owned',
      driver: ProviderDriverKind.make('claudeAgent'),
      providerInstanceId: ProviderInstanceId.make('claude'),
      childThreadId: null,
      prompt: 'Find every test in `catalog-portal` that sleeps.',
      ...(options.progress === undefined ? {} : { progress: options.progress }),
      result: options.result ?? null,
    },
    { title, ...options },
  );

export const failure = (
  id: string,
  options: StepOptions & { readonly usageLimit?: boolean } = {},
): ItemOf<'error'> =>
  placed(
    {
      ...base(id, options.status ?? 'failed'),
      type: 'error',
      failure: {
        class: options.usageLimit === true ? 'usage_limit' : 'provider_error',
        message:
          options.usageLimit === true
            ? 'You have reached your usage limit.'
            : 'The agent stopped answering.',
        code: null,
        retryable: false,
      },
    },
    options,
  );

export const notice = (
  id: string,
  message: string,
  options: StepOptions & { readonly server?: string } = {},
): ItemOf<'system_notice'> =>
  placed(
    {
      ...base(id),
      type: 'system_notice',
      message,
      ...(options.server === undefined ? {} : { mcpSignIn: { server: options.server } }),
    },
    options,
  );

export const notification = (
  id: string,
  summary: string,
  options: StepOptions = {},
): ItemOf<'notification'> =>
  placed(
    {
      ...base(id),
      type: 'notification',
      source: { kind: 'system' },
      outcome: 'completed',
      summary,
    },
    options,
  );

export const stopResult = (id: string, options: StepOptions = {}): ItemOf<'run_interrupt_result'> =>
  placed({ ...base(id), type: 'run_interrupt_result', message: 'The turn stopped' }, options);

export const stopRequest = (
  id: string,
  options: StepOptions = {},
): ItemOf<'run_interrupt_request'> =>
  placed(
    { ...base(id, 'running'), type: 'run_interrupt_request', message: 'Stopping the turn' },
    options,
  );

export const compaction = (id: string, options: StepOptions = {}): ItemOf<'compaction'> =>
  placed(
    {
      ...base(id, options.status),
      type: 'compaction',
      driver: ProviderDriverKind.make('claudeAgent'),
      beforeTokenCount: 182_000,
      afterTokenCount: 12_000,
    },
    options,
  );

export const checkpoint = (
  id: string,
  files: readonly string[],
  options: StepOptions = {},
): ItemOf<'checkpoint'> =>
  placed(
    {
      ...base(id),
      type: 'checkpoint',
      checkpointId: CheckpointId.make(`checkpoint-${id}`),
      scopeId: CheckpointScopeId.make('scope-sprocket-1'),
      files: files.map((path) => ({ path, kind: 'modified', additions: 2, deletions: 1 })),
    },
    options,
  );

export const approval = (
  id: string,
  status: Status,
  options: StepOptions & { readonly prompt?: string } = {},
): ItemOf<'approval_request'> =>
  placed(
    {
      ...base(id, status),
      type: 'approval_request',
      requestId: RuntimeRequestId.make(`request-${id}`),
      requestKind: 'command',
      prompt: options.prompt ?? 'git push origin fix/flaky-search',
    },
    options,
  );

/** The request of the item `id`, answered with `decision` at that second, or still open. */
export const requestOf = (
  id: string,
  decision?: OrchestrationV2RuntimeRequest['decision'],
  answeredAt = 0,
): OrchestrationV2RuntimeRequest => ({
  ...runtimeRequestOf(`request-${id}`, decision === undefined ? 'pending' : 'resolved'),
  ...(decision === undefined ? {} : { decision, resolvedAt: at(answeredAt) }),
});

/** `thread`, with the requests it lists. */
export const withRequests = (
  thread: OrchestrationV2ThreadProjection,
  ...requests: OrchestrationV2RuntimeRequest[]
): OrchestrationV2ThreadProjection => ({ ...thread, runtimeRequests: requests });

export const question = (
  id: string,
  answered: string | null,
  options: StepOptions = {},
): ItemOf<'user_input_request'> =>
  placed(
    {
      ...base(id, answered === null ? 'waiting' : 'completed'),
      type: 'user_input_request',
      requestId: RuntimeRequestId.make(`request-${id}`),
      questions: [
        {
          id: 'scope',
          header: 'Scope',
          question: 'Change only `catalog-portal`, or its shared helpers too?',
          options: [
            { label: 'Only catalog-portal', description: 'Leave the helpers alone' },
            { label: 'Both', description: 'Fix the helper every package uses' },
          ],
        },
      ],
      ...(answered === null
        ? {}
        : {
            questionAnswer: {
              requestId: `request-${id}`,
              answers: { scope: answered },
              attachmentsByQuestionId: {},
              questionTextById: {
                scope: 'Change only `catalog-portal`, or its shared helpers too?',
              },
            },
          }),
    },
    options,
  );

/** A run of the thread, its `ordinal`th, started and ended at those seconds. */
export const run = (
  id: RunId,
  status: OrchestrationV2Run['status'],
  {
    ordinal: place = 1,
    from = 0,
    to = null,
  }: { readonly ordinal?: number; readonly from?: number; readonly to?: number | null } = {},
): OrchestrationV2Run => ({
  ...runOf(status, id),
  ordinal: place,
  userMessageId: MessageId.make(`message-${id}`),
  requestedAt: at(from),
  startedAt: at(from),
  completedAt: to === null ? null : at(to),
});

/** An attempt of a run, whose items hang from the node `root`. */
export const attempt = (
  id: string,
  root: string,
  status: OrchestrationV2RunAttempt['status'],
  { of = RUN_1, until = null }: { readonly of?: RunId; readonly until?: number | null } = {},
): OrchestrationV2RunAttempt => ({
  id: RunAttemptId.make(id),
  runId: of,
  attemptOrdinal: 1,
  rootNodeId: NodeId.make(root),
  providerInstanceId: ProviderInstanceId.make('claude'),
  providerThreadId: ProviderThreadId.make('provider-thread-claude'),
  providerTurnId: null,
  reason: 'initial',
  status,
  startedAt: at(0),
  completedAt: until === null ? null : at(until),
});

/** `item`, made by the attempt whose root is `root`. */
export const under = <I extends OrchestrationV2TurnItem>(root: string, item: I): I => ({
  ...item,
  nodeId: NodeId.make(root),
});

/** The agent's session, up and running. */
const SESSION: OrchestrationV2ProviderSession = {
  id: ProviderSessionId.make('provider-session-sprocket'),
  driver: ProviderDriverKind.make('claudeAgent'),
  providerInstanceId: ProviderInstanceId.make('claude'),
  status: 'running',
  cwd: WORKSPACE_ROOT,
  model: null,
  // Nothing the view draws reads what a harness can do.
  capabilities: {} as OrchestrationV2ProviderSession['capabilities'],
  extensionStatuses: [],
  createdAt: FIXTURE_AT,
  updatedAt: FIXTURE_AT,
  lastError: null,
};

export function threadOf(
  items: readonly OrchestrationV2TurnItem[],
  runs: readonly OrchestrationV2Run[] = [],
  attempts: readonly OrchestrationV2RunAttempt[] = [],
): OrchestrationV2ThreadProjection {
  return {
    ...projectionOf(items),
    runs: [...runs],
    attempts: [...attempts],
    providerSessions: [SESSION],
  };
}
