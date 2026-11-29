// Consola's file (42.14, Linear CON-182): the cases of t3's `AntigravityProvider.test.ts` (at
// t3's c1bc3845) that merge Antigravity's snapshots through the provider registry's
// `mergeProviderSnapshot`, which is the orchestration's. `@consola/harness-antigravity` (42.13,
// CON-181) kept every other case of that file, and the first half of the third case here; its
// provider runs here on its own test kit (`@consola/harness-antigravity/testing`), so the
// orchestration still names no harness in its source.
import { describe, expect, it } from '@effect/vitest';
import { ANTIGRAVITY_DEFAULT_MODEL } from '@consola/harness-core';
import type { ServerProvider } from '@consola/harness-core';
import * as Effect from 'effect/Effect';
import {
  buildAntigravityModelsFromSession,
  driver,
  instanceId,
  layerTest,
  makeHarness,
  modelConfig,
  started,
} from '@consola/harness-antigravity/testing';
import type { SessionConfigOption } from '@consola/harness-antigravity/testing';

import { mergeProviderSnapshot } from './ProviderRegistry.ts';

describe("the provider registry over Antigravity's snapshots", () => {
  it("keeps each model's probed thinking levels after a restart observes only the active model", () => {
    const thinking = (levels: ReadonlyArray<string>) =>
      ({
        id: 'thinking_level',
        name: 'Thinking Level',
        category: 'thought_level',
        type: 'select',
        currentValue: 'low',
        options: levels.map((value) => ({ value, name: value })),
      }) satisfies SessionConfigOption;
    const deep = thinking(['low', 'medium', 'high', 'xhigh']);
    const models = {
      ...modelConfig,
      currentValue: 'neon',
      options: [
        { value: 'neon', name: 'Neon' },
        { value: 'carbon', name: 'Carbon' },
        { value: 'fixed', name: 'Fixed effort' },
      ],
    } satisfies SessionConfigOption;
    const setup = { configOptions: [models, deep] };
    const provider = {
      instanceId,
      driver,
      status: 'ready',
      enabled: true,
      installed: true,
      version: null,
      auth: { status: 'authenticated' },
      checkedAt: '2026-11-23T00:00:00.000Z',
      slashCommands: [],
      skills: [],
    } as const;
    // Sign-in or Refresh models walks every model, so each reports its own levels.
    const probed = {
      ...provider,
      models: buildAntigravityModelsFromSession(
        setup,
        new Map([
          ['carbon', thinking(['low', 'medium', 'high'])],
          ['fixed', null],
        ]),
      ),
    } satisfies ServerProvider;
    // After a restart the provider has observed only the session's model.
    const restarted = {
      ...provider,
      checkedAt: '2026-11-23T01:00:00.000Z',
      models: buildAntigravityModelsFromSession(setup, new Map([['neon', deep]])),
    } satisfies ServerProvider;

    const merged = mergeProviderSnapshot(probed, restarted);
    const levelsOf = (slug: string) => {
      const descriptor = merged.models.find((model) => model.slug === slug)?.capabilities
        ?.optionDescriptors?.[0];
      return descriptor?.type === 'select' ? descriptor.options.map((option) => option.id) : [];
    };

    expect(levelsOf('neon')).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(levelsOf('carbon')).toEqual(['low', 'medium', 'high']);
    expect(levelsOf('fixed')).toEqual([]);
  });
});

it.layer(layerTest)("the provider registry over Antigravity's live snapshots", (it) => {
  it.effect(
    'does not let live session thinking-level or model changes overwrite catalog defaults',
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        yield* harness.initialize;
        const thinking = (
          currentValue: string,
          levels: ReadonlyArray<string> = ['low', 'medium', 'high', 'xhigh'],
        ) =>
          ({
            id: 'thought_level',
            name: 'Thinking Level',
            category: 'thought_level',
            type: 'select',
            currentValue,
            options: levels.map((value) => ({ value, name: value })),
          }) satisfies SessionConfigOption;
        const catalogModels = {
          ...modelConfig,
          currentValue: 'neon',
          options: [
            { value: 'neon', name: 'Neon' },
            { value: 'carbon', name: 'Carbon' },
          ],
        } satisfies SessionConfigOption;
        yield* harness.provider.onSessionStarted(
          {
            ...started,
            sessionSetupResult: {
              sessionId: 'session-fresh',
              configOptions: [catalogModels, thinking('high')],
            },
          },
          '/workspace',
        );

        // A live chat session setting thought_level=xhigh must not pollute the catalog default.
        yield* harness.provider.onConfigOptionsUpdated([catalogModels, thinking('xhigh')]);
        // A live chat session switching to another model with a custom level must neither move
        // isDefault nor overwrite cached thinking defaults for that model.
        const switchedToCarbon = {
          ...catalogModels,
          currentValue: 'carbon',
        } satisfies SessionConfigOption;
        yield* harness.provider.onConfigOptionsUpdated([
          switchedToCarbon,
          thinking('low', ['low', 'medium', 'high']),
        ]);

        const snapshot = yield* harness.provider.snapshot.getSnapshot;
        const neon = snapshot.models.find((model) => model.slug === 'neon');
        const carbon = snapshot.models.find((model) => model.slug === 'carbon');
        expect(neon?.isDefault).toBe(true);
        expect(neon?.aliases).toContain(ANTIGRAVITY_DEFAULT_MODEL);
        expect(neon?.capabilities?.optionDescriptors?.[0]).toMatchObject({
          id: 'thought_level',
          currentValue: 'high',
        });
        expect(carbon?.isDefault).toBeUndefined();
        expect(carbon?.capabilities?.optionDescriptors).toEqual([]);

        // Updating an observed model's choices keeps its recorded default while still offered,
        // and falls back if the agent removes that default.
        yield* harness.provider.onConfigOptionsUpdated([
          catalogModels,
          thinking('max', ['low', 'medium', 'high', 'xhigh', 'max']),
        ]);
        const expanded = (yield* harness.provider.snapshot.getSnapshot).models.find(
          (model) => model.slug === 'neon',
        )?.capabilities?.optionDescriptors?.[0];
        expect(expanded).toMatchObject({
          id: 'thought_level',
          currentValue: 'high',
          options: [
            { id: 'low' },
            { id: 'medium' },
            { id: 'high' },
            { id: 'xhigh' },
            { id: 'max' },
          ],
        });

        yield* harness.provider.onConfigOptionsUpdated([
          catalogModels,
          thinking('medium', ['low', 'medium']),
        ]);
        const narrowed = (yield* harness.provider.snapshot.getSnapshot).models.find(
          (model) => model.slug === 'neon',
        )?.capabilities?.optionDescriptors?.[0];
        expect(narrowed).toMatchObject({
          id: 'thought_level',
          currentValue: 'medium',
          options: [{ id: 'low' }, { id: 'medium' }],
        });

        // A catalog probe records each model's default level and keeps the default model intact.
        yield* harness.provider.onConfigOptionsUpdated(
          [switchedToCarbon, thinking('medium', ['low', 'medium', 'high'])],
          { fromCatalogProbe: true },
        );
        const probed = yield* harness.provider.snapshot.getSnapshot;
        expect(probed.models.find((model) => model.slug === 'neon')?.isDefault).toBe(true);
        expect(
          probed.models.find((model) => model.slug === 'carbon')?.capabilities
            ?.optionDescriptors?.[0],
        ).toMatchObject({ id: 'thought_level', currentValue: 'medium' });

        // After a restart, resuming a session on another model at xhigh leaves unobserved
        // models and default identity unset so the registry retains the cached defaults.
        const restarted = yield* makeHarness();
        yield* restarted.initialize;
        yield* restarted.provider.onSessionStarted(
          {
            ...started,
            sessionSetupResult: {
              sessionId: 'session-resumed',
              configOptions: [switchedToCarbon, thinking('xhigh')],
            },
          },
          '/workspace',
          { resumed: true },
        );
        const merged = mergeProviderSnapshot(
          probed,
          yield* restarted.provider.snapshot.getSnapshot,
        );
        const mergedNeon = merged.models.find((model) => model.slug === 'neon');
        const mergedCarbon = merged.models.find((model) => model.slug === 'carbon');
        expect(mergedNeon?.isDefault).toBe(true);
        expect(mergedNeon?.aliases).toContain(ANTIGRAVITY_DEFAULT_MODEL);
        expect(mergedNeon?.capabilities?.optionDescriptors?.[0]).toMatchObject({
          id: 'thought_level',
          currentValue: 'medium',
        });
        expect(mergedCarbon?.isDefault).toBeUndefined();
        expect(mergedCarbon?.aliases).toBeUndefined();
        expect(mergedCarbon?.capabilities?.optionDescriptors?.[0]).toMatchObject({
          id: 'thought_level',
          currentValue: 'medium',
        });

        // A later authoritative session start replaces the cached default model.
        yield* restarted.provider.onSessionStarted(
          {
            ...started,
            sessionSetupResult: {
              sessionId: 'session-fresh-after-restart',
              configOptions: [switchedToCarbon, thinking('low', ['low', 'medium', 'high'])],
            },
          },
          '/workspace',
        );
        const updatedAfterFresh = mergeProviderSnapshot(
          merged,
          yield* restarted.provider.snapshot.getSnapshot,
        );
        expect(updatedAfterFresh.models.find((model) => model.slug === 'neon')?.isDefault).toBe(
          undefined,
        );
        expect(updatedAfterFresh.models.find((model) => model.slug === 'carbon')?.isDefault).toBe(
          true,
        );
        expect(
          updatedAfterFresh.models.find((model) => model.slug === 'carbon')?.aliases,
        ).toContain(ANTIGRAVITY_DEFAULT_MODEL);
      }),
  );

  it.effect('a skill scan leaves the folder entry it scanned from unchanged', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      yield* harness.provider.onSessionStarted(started, '/workspace');
      const published = yield* harness.provider.snapshot.getSnapshot;
      const entryOf = (provider: ServerProvider) =>
        provider.workspaceSnapshots?.find((entry) => entry.cwd === '/workspace');
      const skills = [{ name: 'deploy', path: '/workspace/.agent/skills/deploy', enabled: true }];

      yield* harness.provider.snapshotForCwd('/workspace', skills);
      // ProviderRegistry saves the scan only if the entry it scanned from is still published.
      const republished = mergeProviderSnapshot(
        published,
        yield* harness.provider.snapshot.getSnapshot,
      );
      expect(entryOf(republished)).toEqual(entryOf(published));
    }),
  );
});
