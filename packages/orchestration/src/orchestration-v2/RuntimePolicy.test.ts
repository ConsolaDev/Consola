// Where a turn runs, and which folder's configuration it loads: a thread in a worktree runs there,
// and names its project's root beside it, the checkout the person trusts.
import { ProjectId, ProviderInstanceId, ThreadId } from '@consola/conversation';
import type { ModelSelection, OrchestrationV2AppThread } from '@consola/conversation';
import { it } from '@effect/vitest';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { expect } from 'vite-plus/test';

import * as ProviderInstanceRegistry from '../provider/ProviderInstanceRegistry.ts';
import * as ServerSettings from '../serverSettings.ts';
import * as WorkspaceFolders from '../workspace/WorkspaceFolders.ts';
import * as ProjectStore from './ProjectStore.ts';
import * as RuntimePolicy from './RuntimePolicy.ts';

const threadId = ThreadId.make('thread-sprocket');
const projectId = ProjectId.make('project-catalog-portal');
const instance = ProviderInstanceId.make('harness-work');
const modelSelection: ModelSelection = { instanceId: instance, model: 'claude-opus-5-5' };
const ROOT = '/tmp/catalog-portal';
const WORKTREE = '/tmp/worktrees/catalog-portal-1a2b3c4d';

const policyFor = (worktreePath: string | null) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const thread: OrchestrationV2AppThread = {
      createdBy: 'user',
      creationSource: 'web',
      id: threadId,
      projectId,
      title: 'Fix the sprocket',
      providerInstanceId: instance,
      modelSelection,
      runtimeMode: 'approval-required',
      interactionMode: 'default',
      branch: worktreePath === null ? null : 'consola/sprocket-fix',
      worktreePath,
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
      titleRegeneration: null,
    };
    const policy = yield* RuntimePolicy.RuntimePolicyV2.pipe(
      Effect.provide(
        RuntimePolicy.layerFromProjectStore.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(ProjectStore.ProjectStoreV2)({
                get: () => Effect.succeedSome({ workspaceRoot: ROOT } as ProjectStore.ProjectRow),
              }),
              Layer.mock(WorkspaceFolders.WorkspaceFolders)({
                forThread: () => Effect.succeed({ folders: [], extraRoots: [] }),
              }),
              Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
                getInstance: () => Effect.undefined,
              }),
              ServerSettings.layerTest(),
            ),
          ),
        ),
      ),
    );
    return yield* policy.resolve({ thread, modelSelection });
  });

it.effect('a thread in its project root runs there, and names no other root', () =>
  Effect.gen(function* () {
    const policy = yield* policyFor(null);
    expect(policy.cwd).toBe(ROOT);
    expect(policy).not.toHaveProperty('projectRoot');
  }),
);

it.effect("a thread in a worktree runs there, and names its project's root", () =>
  Effect.gen(function* () {
    const policy = yield* policyFor(WORKTREE);
    expect(policy.cwd).toBe(WORKTREE);
    expect(policy.projectRoot).toBe(ROOT);
  }),
);
