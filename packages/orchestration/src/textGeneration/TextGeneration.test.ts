// t3's text generation service: which instance a request goes to, and its fallbacks. These cases
// sat in Codex's text generation tests (`CodexTextGeneration.test.ts`), which left this tree with
// Codex's harness (`@consola/harness-codex`); they test the server's routing, not Codex's CLI.
import { DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER } from '@consola/harness-core';
import type { ServerProvider } from '@consola/harness-core';
import { ProjectId, ProviderDriverKind, ProviderInstanceId } from '@consola/conversation';
import type { ModelSelection } from '@consola/conversation';
import type { ProviderInstance } from '@consola/harness-core/server/driver';
import { it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import { expect } from 'vite-plus/test';

import * as ProviderInstallationGate from '@consola/harness-core/server/ProviderInstallationGate';
import * as ProviderInstanceRegistry from '../provider/ProviderInstanceRegistry.ts';
import * as ServerSettings from '../serverSettings.ts';
import * as SourceControlProviderRegistry from '../sourceControl/SourceControlProviderRegistry.ts';
import * as TextGeneration from './TextGeneration.ts';
import * as TextGenerators from './TextGenerators.ts';

const PREFLIGHT_PRIMARY_STATES = [
  'ready',
  'pending',
  'exhausted',
  'not installed',
  'not installed, fallback disabled for project',
  'not installed, fallback model cannot generate text',
  'signed out',
  'signed out, fallback failed',
  'cannot generate text',
  'model cannot generate text',
  'disabled',
  'disabled, thread default model cannot generate text',
  'disabled, fallback disabled for project',
] as const;

it.effect.each(PREFLIGHT_PRIMARY_STATES)('text generation preflight: %s', (primaryState) =>
  Effect.gen(function* () {
    const primary = ProviderInstanceId.make('codex');
    const fallback = ProviderInstanceId.make('claude_work');
    const projectId = ProjectId.make('project-a');
    const selection = {
      instanceId: primary,
      model: 'chat-model',
      options: [{ id: 'effort', value: 'high' }],
    };
    const threadDefault = {
      instanceId: fallback,
      model: 'z-ai/glm-5.3-flash',
      options: [{ id: 'thinking', value: false }],
    };
    const calls: ModelSelection[] = [];
    const instances: ProviderInstance[] = [primary, fallback].map((instanceId) => {
      const driver = ProviderDriverKind.make(instanceId === primary ? 'codex' : 'claudeAgent');
      const snapshot: ServerProvider = {
        instanceId,
        driver,
        enabled: true,
        installed: true,
        status: 'ready',
        auth: { status: 'authenticated' },
        version: null,
        checkedAt: '1970-01-01T00:00:00Z',
        models: [],
        slashCommands: [],
        skills: [],
        ...(primaryState === 'pending' && instanceId === primary
          ? { installed: false, status: 'warning', auth: { status: 'unknown' } }
          : {}),
        ...(primaryState.startsWith('not installed') && instanceId === primary
          ? { installed: false, status: 'error', auth: { status: 'unknown' } }
          : {}),
        ...(primaryState.startsWith('signed out') && instanceId === primary
          ? { status: 'error', auth: { status: 'unauthenticated' } }
          : {}),
        ...(primaryState === 'signed out, fallback failed' && instanceId === fallback
          ? { status: 'error', auth: { status: 'unknown' } }
          : {}),
        ...(primaryState === 'cannot generate text' && instanceId === primary
          ? { supportsTextGeneration: false }
          : {}),
        ...(primaryState === 'model cannot generate text' && instanceId === primary
          ? {
              models: [
                {
                  slug: selection.model,
                  name: selection.model,
                  isCustom: false,
                  supportsTextGeneration: false,
                  capabilities: null,
                },
              ],
            }
          : {}),
        ...((primaryState === 'not installed, fallback model cannot generate text' ||
          primaryState === 'disabled, thread default model cannot generate text') &&
        instanceId === fallback
          ? {
              models: [
                {
                  slug: threadDefault.model,
                  name: threadDefault.model,
                  isCustom: true,
                  supportsTextGeneration: false,
                  capabilities: null,
                },
              ],
            }
          : {}),
        ...(primaryState.startsWith('disabled') && instanceId === primary
          ? { enabled: false, status: 'disabled' }
          : {}),
        ...(primaryState === 'exhausted' && instanceId === primary
          ? {
              usageLimits: {
                checkedAt: '1970-01-01T00:00:00Z',
                windows: [{ id: 'session', kind: 'session', label: 'Session', usedPercent: 100 }],
              },
            }
          : {}),
      };
      return {
        instanceId,
        driverKind: driver,
        continuationIdentity: { driverKind: driver, continuationKey: instanceId },
        displayName: undefined,
        enabled: true,
        snapshot: { getSnapshot: Effect.succeed(snapshot) } as ProviderInstance['snapshot'],
        orchestrationAdapter: {} as ProviderInstance['orchestrationAdapter'],
        textGeneration: TextGeneration.TextGeneration.of({
          generateCommitMessage: () => Effect.die('unused'),
          generatePrContent: () => Effect.die('unused'),
          generateBranchName: () => Effect.die('unused'),
          generateReviewGuide: () => Effect.die('unused'),
          generateTranscriptionPostProcessing: () => Effect.die('unused'),
          generateThreadTitle: (input) =>
            Effect.sync(() => {
              calls.push(input.modelSelection);
              return { title: 'Generated title' };
            }),
        }),
      };
    });
    const service = yield* TextGeneration.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
            listInstances: Effect.succeed(instances),
            getInstance: (id) =>
              Effect.succeed(instances.find((instance) => instance.instanceId === id)),
          }),
          ServerSettings.layerTest({
            providerInstances: {
              [fallback]: {
                driver: ProviderDriverKind.make('claudeAgent'),
                config: { customModels: [threadDefault.model] },
              },
            },
            defaultModelSelection: threadDefault,
            ...(primaryState.endsWith('fallback disabled for project')
              ? {
                  projectSettingsOverrides: {
                    [projectId]: { providerInstances: { [fallback]: { enabled: false } } },
                  },
                }
              : {}),
          }),
          Layer.mock(TextGenerators.TextGenerators)({ runner: () => Effect.undefined }),
          Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
            resolveLink: () => Effect.die('unused'),
          }),
          ProviderInstallationGate.layer,
        ),
      ),
    );
    const generated = yield* service
      .generateThreadTitle({
        cwd: '/tmp',
        message: 'hello',
        linkedContext: '',
        modelSelection:
          primaryState === 'disabled, thread default model cannot generate text'
            ? threadDefault
            : selection,
        projectId,
      })
      .pipe(Effect.exit);
    if (primaryState === 'disabled, fallback disabled for project') {
      expect(Exit.isFailure(generated)).toBe(true);
      expect(calls).toEqual([]);
      return;
    }
    expect(generated).toEqual(Exit.succeed({ title: 'Generated title' }));
    expect(calls).toEqual([
      primaryState === 'ready' ||
      primaryState === 'pending' ||
      primaryState === 'not installed, fallback disabled for project' ||
      primaryState === 'signed out, fallback failed'
        ? selection
        : primaryState === 'not installed, fallback model cannot generate text' ||
            primaryState === 'disabled, thread default model cannot generate text'
          ? {
              instanceId: fallback,
              model:
                DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[ProviderDriverKind.make('claudeAgent')],
            }
          : threadDefault,
    ]);
  }),
);

it.effect(
  'a review guide aimed at a text generator falls back to an agent that can read the checkout',
  () =>
    Effect.gen(function* () {
      const claude = ProviderInstanceId.make('claudeAgent');
      const driver = ProviderDriverKind.make('claudeAgent');
      const calls: ModelSelection[] = [];
      const instance = {
        instanceId: claude,
        driverKind: driver,
        continuationIdentity: { driverKind: driver, continuationKey: claude },
        displayName: undefined,
        enabled: true,
        snapshot: {
          getSnapshot: Effect.succeed<ServerProvider>({
            instanceId: claude,
            driver,
            enabled: true,
            installed: true,
            status: 'ready',
            auth: { status: 'authenticated' },
            version: null,
            checkedAt: '1970-01-01T00:00:00Z',
            models: [],
            slashCommands: [],
            skills: [],
          }),
        } as ProviderInstance['snapshot'],
        orchestrationAdapter: {} as ProviderInstance['orchestrationAdapter'],
        textGeneration: TextGeneration.TextGeneration.of({
          generateCommitMessage: () => Effect.die('unused'),
          generatePrContent: () => Effect.die('unused'),
          generateBranchName: () => Effect.die('unused'),
          generateThreadTitle: () => Effect.die('unused'),
          generateTranscriptionPostProcessing: () => Effect.die('unused'),
          generateReviewGuide: (input) =>
            Effect.sync(() => {
              calls.push(input.modelSelection);
              return {} as TextGeneration.ReviewGuideGenerationResult;
            }),
        }),
      } satisfies ProviderInstance;
      const serviceWith = (instances: readonly ProviderInstance[]) =>
        TextGeneration.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
                listInstances: Effect.succeed(instances),
                getInstance: (id) =>
                  Effect.succeed(instances.find((candidate) => candidate.instanceId === id)),
              }),
              ServerSettings.layerTest({}),
              Layer.mock(TextGenerators.TextGenerators)({
                runner: (id) =>
                  Effect.succeed(
                    id === 'openrouter'
                      ? () => Effect.die('a text generator cannot investigate')
                      : undefined,
                  ),
              }),
              Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
                resolveLink: () => Effect.die('unused'),
              }),
              ProviderInstallationGate.layer,
            ),
          ),
        );
      const input = {
        cwd: '/tmp',
        projectCwd: '/tmp',
        number: 1,
        title: 'Change',
        description: '',
        baseBranch: 'main',
        baseCommit: 'abc',
        settledReview: '',
        modelSelection: { instanceId: ProviderInstanceId.make('openrouter'), model: 'some/model' },
      };
      yield* (yield* serviceWith([instance])).generateReviewGuide(input);
      expect(calls.map((selection) => selection.instanceId)).toEqual([claude]);

      // With no agent ready, it says what is missing instead of looking up a provider by that id.
      const failure = yield* Effect.flip((yield* serviceWith([])).generateReviewGuide(input));
      expect(failure.detail).toMatch(
        /^Review guides need a coding agent that can read the checkout/,
      );
    }),
);

// A thread's own title model (`ThreadTitleModel`) keeps to its instance: another instance may be
// another account's, maybe another vendor's.
it.effect.each(['not installed', 'model cannot generate text'] as const)(
  'a title or branch name kept to its instance never falls back to another one: %s',
  (primaryState) =>
    Effect.gen(function* () {
      const primary = ProviderInstanceId.make('codex');
      const other = ProviderInstanceId.make('claude_work');
      const selection = { instanceId: primary, model: 'chat-model' };
      const calls: ModelSelection[] = [];
      const instances: ProviderInstance[] = [primary, other].map((instanceId) => {
        const driver = ProviderDriverKind.make(instanceId === primary ? 'codex' : 'claudeAgent');
        const snapshot: ServerProvider = {
          instanceId,
          driver,
          enabled: true,
          installed: true,
          status: 'ready',
          auth: { status: 'authenticated' },
          version: null,
          checkedAt: '1970-01-01T00:00:00Z',
          models: [],
          slashCommands: [],
          skills: [],
          ...(primaryState === 'not installed' && instanceId === primary
            ? { installed: false, status: 'error', auth: { status: 'unknown' } }
            : {}),
          ...(primaryState === 'model cannot generate text' && instanceId === primary
            ? {
                models: [
                  {
                    slug: selection.model,
                    name: selection.model,
                    isCustom: false,
                    supportsTextGeneration: false,
                    capabilities: null,
                  },
                ],
              }
            : {}),
        };
        return {
          instanceId,
          driverKind: driver,
          continuationIdentity: { driverKind: driver, continuationKey: instanceId },
          displayName: undefined,
          enabled: true,
          snapshot: { getSnapshot: Effect.succeed(snapshot) } as ProviderInstance['snapshot'],
          orchestrationAdapter: {} as ProviderInstance['orchestrationAdapter'],
          textGeneration: TextGeneration.TextGeneration.of({
            generateCommitMessage: () => Effect.die('unused'),
            generatePrContent: () => Effect.die('unused'),
            generateBranchName: (input) =>
              Effect.sync(() => {
                // The harness is asked for a branch name, never told how it was routed.
                expect(input).not.toHaveProperty('instanceOnly');
                calls.push(input.modelSelection);
                return { branch: 'generated-branch' };
              }),
            generateReviewGuide: () => Effect.die('unused'),
            generateTranscriptionPostProcessing: () => Effect.die('unused'),
            generateThreadTitle: (input) =>
              Effect.sync(() => {
                // The harness is asked for a title, never told how it was routed.
                expect(input).not.toHaveProperty('instanceOnly');
                calls.push(input.modelSelection);
                return { title: 'Generated title' };
              }),
          }),
        };
      });
      const service = yield* TextGeneration.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
              listInstances: Effect.succeed(instances),
              getInstance: (id) =>
                Effect.succeed(instances.find((instance) => instance.instanceId === id)),
            }),
            ServerSettings.layerTest({
              providerInstances: {
                [other]: { driver: ProviderDriverKind.make('claudeAgent'), config: {} },
              },
            }),
            Layer.mock(TextGenerators.TextGenerators)({ runner: () => Effect.undefined }),
            Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
              resolveLink: () => Effect.die('unused'),
            }),
            ProviderInstallationGate.layer,
          ),
        ),
      );
      const title = (instanceOnly: boolean) =>
        service.generateThreadTitle({
          cwd: '/tmp',
          message: 'hello',
          linkedContext: '',
          modelSelection: selection,
          instanceOnly,
        });
      // Routed as t3 routes it, the title goes to the other instance.
      yield* title(false);
      expect(calls.map((call) => call.instanceId)).toEqual([other]);
      calls.length = 0;
      // Kept to its instance: that instance's text model, where it can run one, else the
      // instance as asked.
      yield* title(true);
      const keptToItsInstance =
        primaryState === 'model cannot generate text'
          ? {
              instanceId: primary,
              model: DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[ProviderDriverKind.make('codex')],
            }
          : selection;
      expect(calls).toEqual([keptToItsInstance]);
      calls.length = 0;
      // A conversation's worktree branch is named the same way: kept to the thread's instance.
      const branch = (instanceOnly: boolean) =>
        service.generateBranchName({
          cwd: '/tmp',
          message: 'hello',
          modelSelection: selection,
          instanceOnly,
        });
      yield* branch(false);
      expect(calls.map((call) => call.instanceId)).toEqual([other]);
      calls.length = 0;
      yield* branch(true);
      expect(calls).toEqual([keptToItsInstance]);
    }),
);
