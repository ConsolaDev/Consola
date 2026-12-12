// Where a thread's title is generated: the thread's own title model, when the host hands one in
// (`ThreadTitleModel`), before its project's and the server's.
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from '@consola/conversation';
import type {
  ModelSelection,
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
} from '@consola/conversation';
import { it } from '@effect/vitest';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { expect } from 'vite-plus/test';

import * as ServerSettings from '../serverSettings.ts';
import * as TextGeneration from '../textGeneration/TextGeneration.ts';
import * as ProjectStore from './ProjectStore.ts';
import * as ThreadManagementService from './ThreadManagementService.ts';
import * as ThreadTitleModel from './ThreadTitleModel.ts';
import * as ThreadTitleRegenerationService from './ThreadTitleRegenerationService.ts';

const threadId = ThreadId.make('thread-sprocket');
const projectId = ProjectId.make('project-catalog-portal');
const messageId = MessageId.make('message-sprocket-1');
const requestId = CommandId.make('command-sprocket-title');
// The thread runs on a Claude instance of its own (another account's, say).
const work = ProviderInstanceId.make('harness-work');
const threadModel: ModelSelection = { instanceId: work, model: 'claude-opus-5-5' };
const projectTitles: ModelSelection = {
  instanceId: ProviderInstanceId.make('harness-personal'),
  model: 'claude-haiku-5-5',
};
const serverTitles: ModelSelection = {
  instanceId: ProviderInstanceId.make('codex'),
  model: 'gpt-5.4-mini',
};

type Records = ThreadManagementService.ThreadManagementService['Service']['getThreadRecords'];

const titleOf = (
  port: ThreadTitleModel.ThreadTitleModelShape | undefined,
  settings: {
    readonly project?: ModelSelection;
    readonly worktreePath?: string;
  } = {},
) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const thread: OrchestrationV2AppThread = {
      createdBy: 'user',
      creationSource: 'web',
      id: threadId,
      projectId,
      title: 'Fix the sprocket',
      providerInstanceId: work,
      modelSelection: threadModel,
      runtimeMode: 'full-access',
      interactionMode: 'default',
      branch: settings.worktreePath === undefined ? null : 'consola/sprocket-fix',
      worktreePath: settings.worktreePath ?? null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
      titleRegeneration: { requestId, startedAt: now },
    };
    const message: OrchestrationV2ConversationMessage = {
      createdBy: 'user',
      creationSource: 'web',
      id: messageId,
      threadId,
      runId: null,
      nodeId: null,
      role: 'user',
      text: 'Fix the sprocket in catalog-portal',
      attachments: [],
      streaming: false,
      createdAt: now,
      updatedAt: now,
    };
    const asked: TextGeneration.ThreadTitleRequest[] = [];
    const completed: unknown[] = [];
    const service = yield* ThreadTitleRegenerationService.ThreadTitleRegenerationService.pipe(
      Effect.provide(
        ThreadTitleRegenerationService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(ThreadManagementService.ThreadManagementService)({
                // The service reads the thread and its first message alone.
                getThreadRecords: (() =>
                  Effect.succeed({ thread, messages: [message] })) as unknown as Records,
                dispatch: (command) =>
                  Effect.sync(() => {
                    completed.push(command);
                    return { sequence: 1, storedEvents: [] };
                  }),
              }),
              Layer.mock(ProjectStore.ProjectStoreV2)({
                get: () =>
                  Effect.succeedSome({
                    workspaceRoot: '/tmp/catalog-portal',
                    title: 'catalog-portal',
                  } as ProjectStore.ProjectRow),
              }),
              ServerSettings.layerTest({
                providerInstances: {
                  [work]: { driver: ProviderDriverKind.make('claudeAgent'), config: {} },
                  [projectTitles.instanceId]: {
                    driver: ProviderDriverKind.make('claudeAgent'),
                    config: {},
                  },
                },
                textGenerationModelSelection: serverTitles,
                ...(settings.project === undefined
                  ? {}
                  : {
                      projectSettingsOverrides: {
                        [projectId]: { textGenerationModelSelection: settings.project },
                      },
                    }),
              }),
              Layer.mock(TextGeneration.TextGeneration)({
                generateThreadTitle: (input) =>
                  Effect.sync(() => {
                    asked.push(input);
                    return { title: 'Sprocket fix' };
                  }),
              }),
              port === undefined
                ? Layer.empty
                : Layer.succeed(ThreadTitleModel.ThreadTitleModel, port),
            ),
          ),
        ),
      ),
    );
    yield* service.execute({ threadId, requestId, kind: { type: 'initial', messageId } });
    return {
      asked: asked.map((input) => ({
        modelSelection: input.modelSelection,
        instanceOnly: input.instanceOnly,
      })),
      cwds: asked.map((input) => input.cwd),
      completed,
    };
  });

it.effect(
  "with no title model of its own, a thread titles on its project's, else the server's",
  () =>
    Effect.gen(function* () {
      expect((yield* titleOf(undefined, { project: projectTitles })).asked).toEqual([
        { modelSelection: projectTitles, instanceOnly: undefined },
      ]);
      expect((yield* titleOf(undefined)).asked).toEqual([
        // The test settings keep t3's default options for the server's model.
        { modelSelection: expect.objectContaining(serverTitles), instanceOnly: undefined },
      ]);
    }),
);

it.effect(
  "on its own instance, a thread titles there, before its project's model, and keeps to it",
  () =>
    Effect.gen(function* () {
      const titled = yield* titleOf(ThreadTitleModel.ON_THREAD_INSTANCE, {
        project: projectTitles,
      });
      // The project titles on another instance: the thread's own takes t3's text model for
      // Claude, and its text generation never falls back to another instance.
      expect(titled.asked).toEqual([
        { modelSelection: { instanceId: work, model: 'claude-haiku-5-5' }, instanceOnly: true },
      ]);
      expect(titled.completed).toEqual([
        expect.objectContaining({
          type: 'thread.title.regeneration.complete',
          threadId,
          requestId,
          title: 'Sprocket fix',
        }),
      ]);
      // A title model chosen on the thread's own instance is kept.
      const chosen: ModelSelection = { instanceId: work, model: 'claude-sonnet-5-5' };
      expect(
        (yield* titleOf(ThreadTitleModel.ON_THREAD_INSTANCE, { project: chosen })).asked,
      ).toEqual([{ modelSelection: chosen, instanceOnly: true }]);
    }),
);

it.effect('a title model the host hands in for the thread comes first', () =>
  Effect.gen(function* () {
    const handedIn: ModelSelection = { instanceId: work, model: 'claude-haiku-5-5' };
    const seen: ThreadTitleModel.ThreadTitleModelInput[] = [];
    const port: ThreadTitleModel.ThreadTitleModelShape = {
      forThread: (input) => {
        seen.push(input);
        return input.thread.id === threadId ? handedIn : undefined;
      },
    };
    expect((yield* titleOf(port, { project: projectTitles })).asked).toEqual([
      { modelSelection: handedIn, instanceOnly: true },
    ]);
    expect(seen.map(({ driver, configured }) => ({ driver, configured }))).toEqual([
      { driver: ProviderDriverKind.make('claudeAgent'), configured: projectTitles },
    ]);
  }),
);

// A worktree's branch may hold commits the person never saw, with project settings of their own:
// a title is generated from the project's root, never from the thread's worktree.
it.effect("a thread in a worktree is titled from its project's root", () =>
  Effect.gen(function* () {
    expect((yield* titleOf(undefined)).cwds).toEqual(['/tmp/catalog-portal']);
    expect(
      (yield* titleOf(undefined, { worktreePath: '/tmp/worktrees/catalog-portal-1a2b3c4d' })).cwds,
    ).toEqual(['/tmp/catalog-portal']);
  }),
);
