// Antigravity's provider under test: the fixtures and the harness `AntigravityProvider.test.ts`
// runs (a fake ACP runtime the test drives), split out so the orchestration's tests of the
// provider registry (`@consola/orchestration`'s `provider/ProviderRegistry.antigravity.test.ts`)
// merge Antigravity's snapshots through it. Test code: only tests and test kits import it.
import * as NodeCrypto from '@effect/platform-node/NodeCrypto';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { ANTIGRAVITY_DEFAULT_MODEL } from '@consola/harness-core';
import { AntigravitySettings } from '../settings.ts';
import { ProviderDriverKind, ProviderInstanceId } from '@consola/conversation';
import type { RuntimeMode } from '@consola/conversation';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Ref from 'effect/Ref';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import * as TestClock from 'effect/testing/TestClock';
import type * as EffectAcpErrors from '@consola/acp-protocol/errors';
import type * as EffectAcpSchema from '@consola/acp-protocol/compat';

import * as TestProviderHost from '@consola/harness-testing/TestProviderHost';
import type * as AcpSessionRuntime from '@consola/harness-acp/server/AcpSessionRuntime';
import type { ServerProvider, ProviderSetupError } from '@consola/harness-core';
import {
  buildAntigravityModelsFromSession,
  makeAntigravityProvider,
} from './AntigravityProvider.ts';

/** The ACP config option Antigravity reports a model's and its thinking level's choices with. */
export type SessionConfigOption = EffectAcpSchema.SessionConfigOption;
// t3's contracts' `isProviderWorkspaceSnapshotPending`: the registry rescans a pending folder.
export const isProviderWorkspaceSnapshotPending = (snapshot: {
  readonly slashCommandsPending?: boolean | undefined;
  readonly modelsPending?: boolean | undefined;
}) => snapshot.slashCommandsPending === true || snapshot.modelsPending === true;
export const decodeSettings = Schema.decodeSync(AntigravitySettings);
export const instanceId = ProviderInstanceId.make('antigravity-test');
export const driver = ProviderDriverKind.make('antigravity');

export const initializeResult = {
  protocolVersion: 1,
  agentCapabilities: {
    loadSession: true,
    promptCapabilities: { image: true, audio: true, embeddedContext: true },
    sessionCapabilities: { list: {}, resume: {} },
  },
  authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }],
  agentInfo: {
    name: 'antigravity-acp',
    title: 'Google Antigravity',
    version: '1.5.12',
  },
} satisfies EffectAcpSchema.InitializeResponse;

export const modelOptions = [
  { value: 'gemini-3.8-flash-high', name: 'Gemini 3.8 Flash (High)' },
  { value: 'gemini-3.8-flash-medium', name: 'Gemini 3.8 Flash (Medium)' },
  { value: 'gemini-3.8-flash-low', name: 'Gemini 3.8 Flash (Low)' },
  { value: 'gemini-3.7-flash-high', name: 'Gemini 3.7 Flash (High)' },
  { value: 'gemini-3.7-flash-medium', name: 'Gemini 3.7 Flash (Medium)' },
  { value: 'gemini-3.7-flash-low', name: 'Gemini 3.7 Flash (Low)' },
  { value: 'gemini-3.6-flash-high', name: 'Gemini 3.6 Flash (High)' },
  { value: 'gemini-3.6-flash-medium', name: 'Gemini 3.6 Flash (Medium)' },
  { value: 'gemini-3.6-flash-low', name: 'Gemini 3.6 Flash (Low)' },
  { value: 'gemini-pro-agent', name: 'Gemini 3.1 Pro (High)' },
  { value: 'gemini-3.1-pro-low', name: 'Gemini 3.1 Pro (Low)' },
];

export const modelConfig = {
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  currentValue: 'gemini-3.7-flash-high',
  options: modelOptions,
} satisfies EffectAcpSchema.SessionConfigOption;

export const sessionSetupResult = {
  sessionId: 'session-1',
  models: {
    currentModelId: 'gemini-3.7-flash-high',
    availableModels: modelOptions.map((option) => ({ modelId: option.value, name: option.name })),
  },
  configOptions: [
    modelConfig,
    {
      id: 'mode',
      name: 'Session Mode',
      category: 'mode',
      type: 'select',
      currentValue: 'default',
      options: [
        { value: 'default', name: 'Default' },
        { value: 'yolo', name: 'YOLO' },
      ],
    },
  ],
} satisfies EffectAcpSchema.NewSessionResponse;

export const started = {
  sessionId: 'session-1',
  initializeResult,
  sessionSetupResult,
  modelConfigId: 'model',
} satisfies AcpSessionRuntime.AcpSessionRuntimeStartResult;

export const commands = [
  { name: 'plan', description: 'Create a plan', input: { type: 'text', hint: 'What to plan' } },
  { name: 'logout', description: 'Sign out of Google' },
] satisfies ReadonlyArray<EffectAcpSchema.AvailableCommand>;

export const expectedCommands = [
  { name: 'plan', description: 'Create a plan', input: { hint: 'What to plan' } },
  { name: 'logout', description: 'Sign out of Google' },
];

export const makeLayerTest = (runBackgroundWork: boolean) =>
  TestProviderHost.layer({ runBackgroundWork }).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
export const layerTest = makeLayerTest(false);

export type ProbeError = EffectAcpErrors.AcpError | ProviderSetupError;

export const makeHarness = Effect.fn('makeAntigravityProviderHarness')(function* (
  options: {
    readonly auth?: { readonly type: string; readonly label: string };
    readonly enabled?: boolean;
    readonly safe?: boolean;
    readonly rememberedRuntimeModes?: ReadonlyArray<RuntimeMode>;
  } = {},
) {
  const savedRuntimeModes = yield* Ref.make<ReadonlyArray<ReadonlyArray<RuntimeMode>>>([]);
  const initialProbe = yield* Deferred.make<EffectAcpSchema.InitializeResponse, ProbeError>();
  const probeCalls = yield* Ref.make(0);
  const safetyCalls = yield* Ref.make(0);
  const probe = yield* Ref.make<Effect.Effect<EffectAcpSchema.InitializeResponse, ProbeError>>(
    Deferred.await(initialProbe),
  );
  const safety = yield* Ref.make<Effect.Effect<boolean>>(Effect.succeed(options.safe ?? true));
  const provider = yield* makeAntigravityProvider(
    decodeSettings({ enabled: options.enabled ?? true, customModels: ['do-not-seed-me'] }),
    {
      stampIdentity: (snapshot) => Effect.succeed({ ...snapshot, instanceId, driver }),
      ...(options.auth ? { auth: options.auth } : {}),
      ...(options.rememberedRuntimeModes
        ? { rememberedRuntimeModes: options.rememberedRuntimeModes }
        : {}),
      rememberRuntimeModes: (modes) => Ref.update(savedRuntimeModes, (saved) => [...saved, modes]),
      probe: Ref.update(probeCalls, (count) => count + 1).pipe(
        Effect.andThen(Ref.get(probe)),
        Effect.flatten,
      ),
      supportsTextGeneration: Ref.update(safetyCalls, (count) => count + 1).pipe(
        Effect.andThen(Ref.get(safety)),
        Effect.flatten,
      ),
    },
  );
  const initialUpdate = yield* Stream.toPull(
    provider.snapshot.streamChanges.pipe(
      Stream.filter((snapshot) => snapshot.installed || snapshot.status === 'error'),
    ),
  );
  const initialize = Deferred.succeed(initialProbe, initializeResult).pipe(
    Effect.andThen(initialUpdate),
    Effect.asVoid,
  );
  // Subscribe before the trigger; yield the returned pull to await the publish.
  const nextPublish = (predicate: (snapshot: ServerProvider) => boolean) =>
    Stream.toPull(provider.snapshot.streamChanges.pipe(Stream.filter(predicate))).pipe(
      Effect.map((pull) => pull.pipe(Effect.map((snapshots) => snapshots[0]))),
    );
  return {
    provider,
    probe,
    probeCalls,
    safety,
    safetyCalls,
    initialProbe,
    initialUpdate,
    initialize,
    nextPublish,
    savedRuntimeModes,
  };
});
