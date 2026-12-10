// Codex app-server replay transcripts, as the adapter's tests build them: a session's
// preamble, its turns, the config reads Codex asks before each turn, and the background command
// fixtures. The orchestration's Codex replays (in t3's server tree) build on the same ones
// through the package's `./testing` entry.
import type { ModelSelection } from '@consola/conversation';
import type * as CodexClient from '@consola/codex-protocol/client';
import type * as CodexReplay from '@consola/codex-protocol/replay';
import * as Predicate from 'effect/Predicate';

import * as CodexAdapterV2 from './CodexAdapterV2.ts';
import { CODEX_CLIENT_VERSION } from './CodexProvider.ts';

export const CODEX_TEST_MODEL_SELECTION = {
  instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
  model: 'gpt-5.4',
} satisfies ModelSelection;

export const CODEX_TEST_THREAD_TITLE = 'Codex continuation test';

export function makeCodexReplayTurn(input: {
  readonly id: string;
  readonly status: 'inProgress' | 'completed' | 'interrupted' | 'failed';
}): Record<string, unknown> {
  const terminal =
    input.status === 'completed' || input.status === 'interrupted' || input.status === 'failed';
  return {
    id: input.id,
    items: [],
    itemsView: 'notLoaded',
    status: input.status,
    error: null,
    startedAt: 1_782_622_440,
    completedAt: terminal ? 1_782_622_450 : null,
    durationMs: null,
  };
}

export function codexReplayPreamble(input: {
  readonly nativeThreadId: string;
  readonly nativeTurnId: string;
  readonly prompt: string;
  readonly sentPrompt?: string;
  readonly effort?: string;
  readonly interactionMode?: 'plan' | 'default';
  readonly turnPolicy?: Pick<
    typeof CodexClient.V2TurnStartParams.Type,
    'approvalPolicy' | 'sandboxPolicy'
  >;
}): CodexReplay.CodexAppServerReplayEntry[] {
  return [
    {
      type: 'expect_outbound',
      label: 'initialize',
      frame: {
        id: 1,
        method: 'initialize',
        params: {
          clientInfo: { name: 'Consola', title: 'Consola', version: CODEX_CLIENT_VERSION },
          capabilities: {
            experimentalApi: true,
            optOutNotificationMethods: ['turn/diff/updated'],
            extensions: {
              'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
            },
          },
        },
      },
    },
    {
      type: 'emit_inbound',
      label: 'initialize',
      frame: {
        id: 1,
        result: {
          userAgent: 'Consola/0.156.1',
          codexHome: '/tmp/codex-home',
          platformFamily: 'unix',
          platformOs: 'macos',
        },
      },
    },
    { type: 'expect_outbound', label: 'initialized', frame: { method: 'initialized' } },
    {
      type: 'expect_outbound',
      label: 'thread/start',
      frame: {
        id: 2,
        method: 'thread/start',
        params: { config: CodexAdapterV2.CODEX_THREAD_CONFIG },
      },
    },
    {
      type: 'emit_inbound',
      label: 'thread/start',
      frame: {
        id: 2,
        result: {
          thread: {
            id: input.nativeThreadId,
            sessionId: input.nativeThreadId,
            projectId: null,
            forkedFromId: null,
            preview: '',
            ephemeral: false,
            modelProvider: 'openai',
            createdAt: 1_782_622_440,
            updatedAt: 1_782_622_440,
            status: { type: 'idle' },
            path: `/tmp/${input.nativeThreadId}.jsonl`,
            cwd: '/workspace',
            cliVersion: '0.144.0',
            source: 'vscode',
            threadSource: null,
            agentNickname: null,
            agentRole: null,
            gitInfo: null,
            name: null,
            turns: [],
          },
          model: 'gpt-5.4',
          modelProvider: 'openai',
          serviceTier: null,
          cwd: '/workspace',
          instructionSources: [],
          approvalPolicy: 'on-request',
          approvalsReviewer: 'user',
          sandbox: { type: 'workspaceWrite', writableRoots: [], networkAccess: false },
          reasoningEffort: 'medium',
        },
      },
    },
    {
      type: 'expect_outbound',
      label: 'turn/start',
      frame: {
        id: 3,
        method: 'turn/start',
        params: {
          threadId: input.nativeThreadId,
          input: [{ type: 'text', text: input.sentPrompt ?? input.prompt }],
          cwd: '/workspace',
          model: 'gpt-5.4',
          approvalPolicy: 'never',
          approvalsReviewer: 'user',
          sandboxPolicy: { type: 'dangerFullAccess' },
          ...input.turnPolicy,
          summary: 'auto',
          ...(input.effort === undefined ? {} : { effort: input.effort }),
          collaborationMode: {
            mode: input.interactionMode ?? 'default',
            settings: {
              model: 'gpt-5.4',
              ...(input.effort === undefined ? {} : { reasoning_effort: input.effort }),
            },
          },
        },
      },
    },
    {
      type: 'emit_inbound',
      label: 'turn/start',
      frame: {
        id: 3,
        result: { turn: makeCodexReplayTurn({ id: input.nativeTurnId, status: 'inProgress' }) },
      },
    },
    {
      type: 'emit_inbound',
      label: 'turn/started',
      frame: {
        method: 'turn/started',
        params: {
          threadId: input.nativeThreadId,
          turn: makeCodexReplayTurn({ id: input.nativeTurnId, status: 'inProgress' }),
        },
      },
    },
  ];
}

/**
 * A thread start, resume or fork follows a config/read unless it retries a failed request or the
 * transcript reads config itself. A thread's first turn on a connection names it unless the
 * transcript names it itself, and reuses the config/read prefetched by thread/start or
 * thread/resume (with matching cwd); later turns read config/read again. Inserts those exchanges
 * and shifts later client ids.
 */
export function withConfigReadBeforeTurnStart(
  entries: readonly CodexReplay.CodexAppServerReplayEntry[],
  threadName = CODEX_TEST_THREAD_TITLE,
): CodexReplay.CodexAppServerReplayEntry[] {
  const result: CodexReplay.CodexAppServerReplayEntry[] = [];
  let offset = 0;
  let clientIds = new Map<number, number>();
  let namedThreads = new Set<unknown>();
  let transcriptReads = 0;
  let previousOutbound: { readonly method: string; readonly id: number } | undefined;
  let failedMethod: string | undefined;
  let lastConfigRead:
    | { readonly id: number | undefined; readonly cwd: string | undefined; failed: boolean }
    | undefined;
  let lastFailedResumeConfig:
    | { readonly id: number | undefined; readonly cwd: string | undefined; failed: boolean }
    | undefined;
  let pendingThreadRequests = new Map<
    number,
    {
      readonly method: 'thread/start' | 'thread/resume';
      readonly paramsThreadId: string | undefined;
      readonly paramsCwd: string | undefined;
      readonly configRead:
        | { readonly id: number | undefined; readonly cwd: string | undefined; failed: boolean }
        | undefined;
    }
  >();
  // null means thread/start omitted params.cwd in the fixture (subset match) so Turn 1 matches.
  let prefetchedThreads = new Map<unknown, string | null>();
  for (const entry of entries) {
    const frame = entry.type === 'runtime_exit' ? undefined : entry.frame;
    if (!Predicate.isObject(frame) || typeof frame.id !== 'number') {
      result.push(entry);
      continue;
    }
    if (entry.type === 'expect_outbound' && typeof frame.method === 'string') {
      const params = Predicate.isObject(frame.params) ? frame.params : {};
      if (frame.method === 'initialize') {
        offset = 0;
        clientIds = new Map();
        namedThreads = new Set();
        transcriptReads = 0;
        previousOutbound = undefined;
        failedMethod = undefined;
        lastConfigRead = undefined;
        lastFailedResumeConfig = undefined;
        pendingThreadRequests = new Map();
        prefetchedThreads = new Map();
      }
      if (frame.method === 'thread/name/set') namedThreads.add(params.threadId);
      if (frame.method === 'thread/unsubscribe' || frame.method === 'thread/archive') {
        prefetchedThreads.delete(params.threadId);
      }
      const exchanges: Array<readonly [string, unknown, unknown]> = [];
      const isThreadRequest =
        frame.method === 'thread/start' ||
        frame.method === 'thread/resume' ||
        frame.method === 'thread/fork';
      const paramsCwd = typeof params.cwd === 'string' ? params.cwd : undefined;
      let threadConfigRead:
        | { readonly id: number | undefined; readonly cwd: string | undefined; failed: boolean }
        | undefined;
      if (frame.method === 'config/read') {
        transcriptReads += 1;
        lastConfigRead = { id: frame.id, cwd: paramsCwd, failed: false };
      } else if (isThreadRequest && transcriptReads > 0) {
        transcriptReads -= 1;
        threadConfigRead = lastConfigRead;
      } else if (
        isThreadRequest &&
        failedMethod !== frame.method &&
        previousOutbound?.method !== 'thread/unarchive'
      ) {
        exchanges.push([
          'config/read',
          { ...(params.cwd === undefined ? {} : { cwd: params.cwd }), includeLayers: false },
          { config: {}, origins: {} },
        ]);
        threadConfigRead = { id: undefined, cwd: paramsCwd, failed: false };
      } else if (
        frame.method === 'thread/resume' &&
        previousOutbound?.method === 'thread/unarchive'
      ) {
        threadConfigRead = lastFailedResumeConfig;
      }
      if (frame.method === 'thread/start' || frame.method === 'thread/resume') {
        pendingThreadRequests.set(frame.id, {
          method: frame.method,
          paramsThreadId: typeof params.threadId === 'string' ? params.threadId : undefined,
          paramsCwd,
          configRead: threadConfigRead,
        });
      }
      if (frame.method === 'turn/start') {
        if (!namedThreads.has(params.threadId)) {
          namedThreads.add(params.threadId);
          exchanges.push(['thread/name/set', { threadId: params.threadId, name: threadName }, {}]);
        }
        const prefetchedCwd = prefetchedThreads.get(params.threadId);
        prefetchedThreads.delete(params.threadId);
        const usesPrefetchedConfig =
          prefetchedCwd !== undefined && (prefetchedCwd === null || prefetchedCwd === params.cwd);
        if (!usesPrefetchedConfig) {
          exchanges.push([
            'config/read',
            { cwd: params.cwd, includeLayers: false },
            { config: {}, origins: {} },
          ]);
        }
      }
      for (const [method, requestParams, response] of exchanges) {
        const id = frame.id + offset;
        result.push(
          {
            type: 'expect_outbound',
            label: method,
            frame: { id, method, params: requestParams },
          },
          { type: 'emit_inbound', label: method, frame: { id, result: response } },
        );
        offset += 1;
      }
      previousOutbound = { method: frame.method, id: frame.id };
      failedMethod = undefined;
      clientIds.set(frame.id, frame.id + offset);
      result.push(withReplayRequestId(entry, frame.id + offset));
      continue;
    }
    if (entry.type === 'emit_inbound' && frame.method === undefined) {
      if (frame.id === previousOutbound?.id && 'error' in frame) {
        failedMethod = previousOutbound.method;
      }
      if (lastConfigRead?.id === frame.id && 'error' in frame) {
        lastConfigRead.failed = true;
      }
      const pendingThread = pendingThreadRequests.get(frame.id);
      if (pendingThread !== undefined) {
        pendingThreadRequests.delete(frame.id);
        if ('error' in frame) {
          if (pendingThread.method === 'thread/resume') {
            lastFailedResumeConfig = pendingThread.configRead;
          }
        } else {
          const responseResult = Predicate.isObject(frame.result) ? frame.result : undefined;
          const responseThread =
            responseResult && Predicate.isObject(responseResult.thread)
              ? responseResult.thread
              : undefined;
          const threadId =
            (typeof responseThread?.id === 'string' ? responseThread.id : undefined) ??
            pendingThread.paramsThreadId;
          if (threadId !== undefined) {
            if (pendingThread.configRead !== undefined && !pendingThread.configRead.failed) {
              if (pendingThread.method === 'thread/start') {
                prefetchedThreads.set(
                  threadId,
                  pendingThread.paramsCwd ?? pendingThread.configRead.cwd ?? null,
                );
              } else {
                const resumedCwd = pendingThread.paramsCwd ?? pendingThread.configRead.cwd;
                if (resumedCwd !== undefined) prefetchedThreads.set(threadId, resumedCwd);
                else prefetchedThreads.delete(threadId);
              }
            } else {
              prefetchedThreads.delete(threadId);
            }
          }
        }
      }
    }
    const mapped = clientIds.get(frame.id);
    result.push(
      entry.type === 'emit_inbound' && frame.method === undefined && mapped !== undefined
        ? withReplayRequestId(entry, mapped)
        : entry,
    );
  }
  return result;
}

export function withConfigReads(
  transcript: CodexReplay.CodexAppServerReplayTranscript,
  threadName?: string,
): CodexReplay.CodexAppServerReplayTranscript {
  return { ...transcript, entries: withConfigReadBeforeTurnStart(transcript.entries, threadName) };
}

export function makeCodexReplayTranscript(input: {
  readonly scenario: string;
  readonly entries: readonly CodexReplay.CodexAppServerReplayEntry[];
}): CodexReplay.CodexAppServerReplayTranscript {
  return {
    provider: 'codex',
    protocol: 'codex.app-server',
    version: '0.144.0',
    scenario: input.scenario,
    entries: input.entries,
  };
}

export function withReplayRequestId(
  entry: CodexReplay.CodexAppServerReplayEntry,
  id: number,
): CodexReplay.CodexAppServerReplayEntry {
  return entry.type !== 'runtime_exit' && Predicate.isObject(entry.frame)
    ? { ...entry, frame: { ...entry.frame, id } }
    : entry;
}

export const BG_SCENARIO = 'codex-bg-exec-wake';
export const BG_NATIVE_THREAD = 'native-codex-bg-thread';
export const BG_NATIVE_TURN = 'native-codex-bg-turn';
export const BG_COMMAND_ITEM = 'call-codex-bg-command';
export const BG_COMMAND = 'sleep 20 && echo CODEX_BG_WAKE_DONE';
export const BG_PROMPT = 'Start the sleep in the background and reply STARTED.';

export const backgroundCommandItem = (
  status: 'inProgress' | 'completed',
): Record<string, unknown> => ({
  type: 'commandExecution',
  id: BG_COMMAND_ITEM,
  command: BG_COMMAND,
  cwd: '/workspace',
  processId: '4242',
  source: 'unifiedExecStartup',
  status,
  commandActions: [{ type: 'unknown', command: BG_COMMAND }],
  aggregatedOutput: status === 'completed' ? 'CODEX_BG_WAKE_DONE\n' : null,
  exitCode: status === 'completed' ? 0 : null,
  durationMs: status === 'completed' ? 25_000 : null,
});

export const backgroundExecTranscript = makeCodexReplayTranscript({
  scenario: BG_SCENARIO,
  entries: [
    ...codexReplayPreamble({
      nativeThreadId: BG_NATIVE_THREAD,
      nativeTurnId: BG_NATIVE_TURN,
      prompt: BG_PROMPT,
    }),
    {
      type: 'emit_inbound',
      label: 'item/started/command',
      frame: {
        method: 'item/started',
        params: {
          item: backgroundCommandItem('inProgress'),
          threadId: BG_NATIVE_THREAD,
          turnId: BG_NATIVE_TURN,
          startedAtMs: 1_782_622_440_500,
        },
      },
    },
    {
      type: 'emit_inbound',
      label: 'item/completed/root-answer',
      frame: {
        method: 'item/completed',
        params: {
          item: {
            type: 'agentMessage',
            id: 'root-answer-bg',
            text: 'STARTED',
            phase: 'final_answer',
            memoryCitation: null,
          },
          threadId: BG_NATIVE_THREAD,
          turnId: BG_NATIVE_TURN,
          completedAtMs: 1_782_622_441_000,
        },
      },
    },
    {
      type: 'emit_inbound',
      label: 'turn/completed',
      frame: {
        method: 'turn/completed',
        params: {
          threadId: BG_NATIVE_THREAD,
          turn: makeCodexReplayTurn({ id: BG_NATIVE_TURN, status: 'completed' }),
        },
      },
    },
    {
      type: 'emit_inbound',
      label: 'item/completed/command-late',
      afterMs: 30_000,
      frame: {
        method: 'item/completed',
        params: {
          item: backgroundCommandItem('completed'),
          threadId: BG_NATIVE_THREAD,
          turnId: BG_NATIVE_TURN,
          completedAtMs: 1_782_622_465_500,
        },
      },
    },
  ],
});

// A completed turn asks Codex which retained commands still have a live terminal.
export const backgroundTerminalLive = (id: number) => [
  {
    type: 'expect_outbound' as const,
    label: 'list-live-background-terminals',
    frame: {
      id,
      method: 'thread/backgroundTerminals/list',
      params: { threadId: BG_NATIVE_THREAD },
    },
  },
  {
    type: 'emit_inbound' as const,
    label: 'list-live-background-terminals',
    frame: { id, result: { data: [{ processId: '4242' }], nextCursor: null } },
  },
];

export const backgroundStopCases = [true, false, 'still_running', 'thread_unloaded'] as const;
export const makeBackgroundStopTranscript = (terminated: (typeof backgroundStopCases)[number]) => {
  const stillRunning = terminated === 'still_running';
  return makeCodexReplayTranscript({
    scenario: `codex-bg-stop-${terminated}`,
    entries: [
      ...backgroundExecTranscript.entries.slice(0, -1),
      ...backgroundTerminalLive(4),
      {
        type: 'expect_outbound',
        label: 'terminate-background-command',
        frame: {
          id: 5,
          method: 'thread/backgroundTerminals/terminate',
          params: { threadId: BG_NATIVE_THREAD, processId: '4242' },
        },
      },
      {
        type: 'emit_inbound',
        label: 'terminate-background-command',
        frame:
          terminated === 'thread_unloaded'
            ? {
                id: 5,
                error: { code: -32_600, message: `thread not found: ${BG_NATIVE_THREAD}` },
              }
            : { id: 5, result: { terminated: terminated === true } },
      },
      ...(terminated === false || stillRunning
        ? [
            {
              type: 'expect_outbound' as const,
              frame: {
                id: 6,
                method: 'thread/backgroundTerminals/list',
                params: { threadId: BG_NATIVE_THREAD },
              },
            },
            {
              type: 'emit_inbound' as const,
              frame: {
                id: 6,
                result: { data: stillRunning ? [{ processId: '4242' }] : [], nextCursor: null },
              },
            },
          ]
        : []),
      ...(stillRunning
        ? [
            {
              type: 'expect_outbound' as const,
              frame: {
                id: 7,
                method: 'thread/backgroundTerminals/terminate',
                params: { threadId: BG_NATIVE_THREAD, processId: '4242' },
              },
            },
            {
              type: 'emit_inbound' as const,
              frame: { id: 7, result: { terminated: false } },
            },
            {
              type: 'expect_outbound' as const,
              frame: {
                id: 8,
                method: 'thread/backgroundTerminals/list',
                params: { threadId: BG_NATIVE_THREAD },
              },
            },
            {
              type: 'emit_inbound' as const,
              frame: { id: 8, result: { data: [{ processId: '4242' }], nextCursor: null } },
            },
            {
              type: 'expect_outbound' as const,
              frame: {
                id: 9,
                method: 'thread/backgroundTerminals/terminate',
                params: { threadId: BG_NATIVE_THREAD, processId: '4242' },
              },
            },
            {
              type: 'emit_inbound' as const,
              frame: { id: 9, result: { terminated: true } },
            },
          ]
        : []),
      backgroundExecTranscript.entries.at(-1)!,
    ],
  });
};
