// t3's tests of its provider workspace snapshot refresh atom (`client-runtime`'s
// `providerSkills.test.ts`), against the composer catalog that runs the same plan as an effect,
// on Effect's test clock.
import { ProviderDriverKind, ProviderInstanceId } from '@consola/conversation';
import type { ServerProvider } from '@consola/harness-core';
import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as TestClock from 'effect/testing/TestClock';

import { composerPathQuery, makeComposerCatalog } from './composerCatalog.ts';

const cwd = '/workspace/catalog-portal';
const provider = {
  instanceId: ProviderInstanceId.make('claudeAgent'),
  driver: ProviderDriverKind.make('claudeAgent'),
  enabled: true,
  installed: true,
  version: '1.0.0',
  status: 'ready',
  auth: { status: 'authenticated' },
  checkedAt: '2026-01-01T00:00:00.000Z',
  models: [],
  slashCommands: [{ name: 'global' }],
  skills: [{ name: 'global', path: '/global/SKILL.md', enabled: true }],
  workspaceSnapshots: [],
} satisfies ServerProvider;

const withSnapshot = (checkedAt: string, slashCommandsPending?: boolean): ServerProvider => ({
  ...provider,
  workspaceSnapshots: [
    {
      cwd,
      checkedAt,
      slashCommands: [{ name: 'project' }],
      skills: [{ name: 'project', path: `${cwd}/.claude/skills/project/SKILL.md`, enabled: true }],
      ...(slashCommandsPending ? { slashCommandsPending } : {}),
    },
  ],
});

/** A host whose scans answer in turn: a provider list, or a failure (`null`). */
const fakeHost = (answers: Array<ServerProvider | null>) => {
  const scans: Array<{ instanceId: string; cwd: string; fresh: boolean }> = [];
  return {
    scans,
    answers,
    host: {
      folder: Effect.succeed(cwd),
      scan: (input: { instanceId: ProviderInstanceId; cwd: string; fresh: boolean }) =>
        Effect.suspend(() => {
          scans.push(input);
          const answer = answers.shift() ?? null;
          return answer === null ? Effect.fail('offline' as const) : Effect.succeed([answer]);
        }),
    },
  };
};

const start = TestClock.setTime(Date.parse('2026-01-01T00:00:00.000Z'));

describe('the composer catalog (t3’s workspace snapshot refresh)', () => {
  it.effect('scans a missing snapshot once and skips a repeat inside the TTL', () =>
    Effect.gen(function* () {
      yield* start;
      const { host, scans } = fakeHost([withSnapshot('2026-01-01T00:00:00.000Z')]);
      const keeper = yield* makeComposerCatalog(host);
      yield* keeper.provider(provider);
      yield* TestClock.adjust('1 millis');
      expect(scans).toEqual([{ instanceId: provider.instanceId, cwd, fresh: false }]);
      yield* keeper.check;
      yield* keeper.check;
      expect(scans).toHaveLength(1);
      // The folder's own commands and skills, from the scan's answer.
      const catalog = yield* SubscriptionRef.get(keeper.catalog);
      expect(catalog.slashCommands.map((command) => command.name)).toEqual(['project']);
      expect(catalog.skills.map((skill) => skill.name)).toEqual(['project']);
      expect(catalog.scanning).toBe(false);
    }),
  );

  it.effect('reports scanning while a missing snapshot is scanned, until it arrives', () =>
    Effect.gen(function* () {
      yield* start;
      const { host } = fakeHost([withSnapshot('2026-01-01T00:00:00.000Z')]);
      const keeper = yield* makeComposerCatalog(host);
      yield* keeper.provider(provider);
      // Before the scan answers, the machine's lists show and more may come.
      const before = yield* SubscriptionRef.get(keeper.catalog);
      expect(before.scanning).toBe(true);
      expect(before.skills.map((skill) => skill.name)).toEqual(['global']);
      yield* TestClock.adjust('1 millis');
      expect((yield* SubscriptionRef.get(keeper.catalog)).scanning).toBe(false);
    }),
  );

  it.effect('does not rescan a current snapshot, and rescans once it ages past the TTL', () =>
    Effect.gen(function* () {
      yield* start;
      const { host, scans } = fakeHost([withSnapshot('2026-01-01T00:05:00.000Z')]);
      const keeper = yield* makeComposerCatalog(host);
      yield* keeper.provider(withSnapshot('2026-01-01T00:00:00.000Z'));
      expect(scans).toHaveLength(0);
      yield* TestClock.adjust('5 minutes');
      yield* keeper.check;
      yield* TestClock.adjust('1 millis');
      expect(scans).toHaveLength(1);
    }),
  );

  it.effect('cools down a failed scan, then retries on its own while the scan stays pending', () =>
    Effect.gen(function* () {
      yield* start;
      const { host, scans } = fakeHost([null, withSnapshot('2026-01-01T00:00:10.000Z')]);
      const keeper = yield* makeComposerCatalog(host);
      yield* keeper.provider(withSnapshot('2025-12-31T23:00:00.000Z', true));
      yield* TestClock.adjust('1 millis');
      expect(scans).toHaveLength(1);
      yield* TestClock.adjust('9 seconds');
      expect(scans).toHaveLength(1);
      yield* TestClock.adjust('2 seconds');
      expect(scans).toHaveLength(2);
      expect((yield* SubscriptionRef.get(keeper.catalog)).scanning).toBe(false);
    }),
  );

  it.effect('does not retry on a timer when the failed scan left no pending snapshot', () =>
    Effect.gen(function* () {
      yield* start;
      const { host, scans } = fakeHost([null, withSnapshot('2026-01-01T00:00:10.000Z')]);
      const keeper = yield* makeComposerCatalog(host);
      yield* keeper.provider(provider);
      yield* TestClock.adjust('1 minute');
      expect(scans).toHaveLength(1);
      // The person types again past the cooldown: a look scans once more.
      yield* keeper.check;
      yield* TestClock.adjust('1 millis');
      expect(scans).toHaveLength(2);
    }),
  );

  it.effect('stops retrying after three failed scans until the TTL lapses', () =>
    Effect.gen(function* () {
      yield* start;
      const { host, scans } = fakeHost([null, null, null, null]);
      const keeper = yield* makeComposerCatalog(host);
      yield* keeper.provider(provider);
      for (let attempt = 0; attempt < 5; attempt++) {
        yield* TestClock.adjust('11 seconds');
        yield* keeper.check;
      }
      yield* TestClock.adjust('1 millis');
      expect(scans).toHaveLength(3);
      expect((yield* SubscriptionRef.get(keeper.catalog)).scanning).toBe(false);
      yield* TestClock.adjust('5 minutes');
      yield* keeper.check;
      yield* TestClock.adjust('1 millis');
      expect(scans).toHaveLength(4);
    }),
  );

  it.effect('scans the folder again, fresh, when asked to reload', () =>
    Effect.gen(function* () {
      yield* start;
      const { host, scans } = fakeHost([withSnapshot('2026-01-01T00:00:01.000Z')]);
      const keeper = yield* makeComposerCatalog(host);
      yield* keeper.provider(withSnapshot('2026-01-01T00:00:00.000Z'));
      yield* keeper.reload;
      expect(scans).toEqual([{ instanceId: provider.instanceId, cwd, fresh: true }]);
    }),
  );
});

describe('the @ menu’s query', () => {
  it('is trimmed, cut to 256 characters, and never ends on half a character', () => {
    expect(composerPathQuery('  src/ma  ')).toBe('src/ma');
    expect(composerPathQuery('a'.repeat(300))).toHaveLength(256);
    expect(composerPathQuery(`${'a'.repeat(255)}😀`)).toBe('a'.repeat(255));
    expect(composerPathQuery('')).toBe('');
  });
});
