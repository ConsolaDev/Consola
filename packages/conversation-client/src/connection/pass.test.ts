import { describe, expect, it } from '@effect/vitest';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Logger from 'effect/Logger';
import * as Option from 'effect/Option';
import * as Redacted from 'effect/Redacted';
import * as Ref from 'effect/Ref';
import * as References from 'effect/References';
import * as TestClock from 'effect/testing/TestClock';

import { fakePass, fakePassProvider } from '../testing/fakePass.ts';
import { ConnectionTransientError } from './model.ts';
import { makePassKeeper, passLifetimeMs, RENEW_BEFORE_EXPIRY_MS, renewalTimeMs } from './pass.ts';

const providerOf = fakePassProvider;

describe("a pass's lifetime", () => {
  it('is read from its own iat and exp, and is none for what is not a pass', () => {
    expect(
      passLifetimeMs(fakePass({ serial: 1, issuedAtSeconds: 1_000, lifetimeSeconds: 300 })),
    ).toEqual(Option.some(300_000));
    expect(passLifetimeMs('not-a-pass')).toEqual(Option.none());
    expect(passLifetimeMs('a.b.c')).toEqual(Option.none());
    expect(
      passLifetimeMs(fakePass({ serial: 1, issuedAtSeconds: 10, lifetimeSeconds: 0 })),
    ).toEqual(Option.none());
  });

  it('is renewed 30 seconds before it runs out, or a quarter of a short life before', () => {
    expect(RENEW_BEFORE_EXPIRY_MS).toBe(30_000);
    expect(renewalTimeMs(0, 300_000)).toBe(270_000);
    expect(renewalTimeMs(5_000, 4_000)).toBe(8_000);
  });
});

describe('the pass keeper', () => {
  it.effect('asks the app once, reuses the pass, and renews it at its renewal time', () =>
    Effect.gen(function* () {
      const issued = yield* Ref.make<Array<string>>([]);
      const keeper = yield* makePassKeeper(providerOf(issued, 300));
      const first = yield* keeper.current;
      expect(Redacted.value(yield* keeper.current)).toBe(Redacted.value(first));
      expect(yield* Ref.get(issued)).toHaveLength(1);

      const renewal = yield* Effect.forkChild(keeper.renewed(first));
      yield* TestClock.adjust('269 seconds');
      expect(renewal.pollUnsafe()).toBeUndefined();
      expect(yield* Ref.get(issued)).toHaveLength(1);
      yield* TestClock.adjust('1 second');
      yield* Fiber.join(renewal);
      const passes = yield* Ref.get(issued);
      expect(passes).toHaveLength(2);
      // The next ticket takes the renewed pass, without asking again.
      expect(Redacted.value(yield* keeper.current)).toBe(passes[1]);
      expect(yield* Ref.get(issued)).toHaveLength(2);
    }),
  );

  it.effect('asks again for a pass past its renewal time that was never renewed', () =>
    Effect.gen(function* () {
      const issued = yield* Ref.make<Array<string>>([]);
      const keeper = yield* makePassKeeper(providerOf(issued, 8));
      yield* keeper.current;
      yield* TestClock.adjust('5 seconds');
      expect(yield* Ref.get(issued)).toHaveLength(1);
      yield* TestClock.adjust('1 second');
      expect(Redacted.value(yield* keeper.current)).toBe((yield* Ref.get(issued))[1]);
    }),
  );

  it.effect('asks once after a refusal, and gives up when the app hands back the same pass', () =>
    Effect.gen(function* () {
      const issued = yield* Ref.make<Array<string>>([]);
      const keeper = yield* makePassKeeper(providerOf(issued, 300));
      const first = yield* keeper.current;
      const next = yield* keeper.afterRefusal(first);
      expect(Option.map(next, Redacted.value)).toEqual(Option.some((yield* Ref.get(issued))[1]));

      const constant = fakePass({ serial: 9, issuedAtSeconds: 0, lifetimeSeconds: 300 });
      const stuck = yield* makePassKeeper(Effect.succeed(constant));
      const held = yield* stuck.current;
      expect(yield* stuck.afterRefusal(held)).toEqual(Option.none());
    }),
  );

  it.effect('keeps a pass with no readable times until the host refuses it', () =>
    Effect.gen(function* () {
      const asked = yield* Ref.make(0);
      const keeper = yield* makePassKeeper(
        Ref.updateAndGet(asked, (count) => count + 1).pipe(
          Effect.map((count) => `opaque-${count}`),
        ),
      );
      const pass = yield* keeper.current;
      const renewal = yield* Effect.forkChild(keeper.renewed(pass));
      yield* TestClock.adjust('1 day');
      expect(renewal.pollUnsafe()).toBeUndefined();
      expect(Redacted.value(yield* keeper.current)).toBe('opaque-1');
      yield* keeper.refused(pass);
      expect(Redacted.value(yield* keeper.current)).toBe('opaque-2');
    }),
  );

  it.effect('renews no sooner than five seconds after its session opened', () =>
    Effect.gen(function* () {
      const issued = yield* Ref.make<Array<string>>([]);
      // A pass of four seconds would be renewed after three.
      const keeper = yield* makePassKeeper(providerOf(issued, 4));
      const pass = yield* keeper.current;
      const renewal = yield* Effect.forkChild(keeper.renewed(pass));
      yield* TestClock.adjust('4999 millis');
      expect(yield* Ref.get(issued)).toHaveLength(1);
      yield* TestClock.adjust('1 milli');
      yield* Fiber.join(renewal);
      expect(yield* Ref.get(issued)).toHaveLength(2);
    }),
  );

  it.effect('tries a failed renewal again, and ends once the app answers', () =>
    Effect.gen(function* () {
      const issued = yield* Ref.make<Array<string>>([]);
      const asks = yield* Ref.make(0);
      // The app fails the first renewal (the second time it is asked), then answers.
      const blip = Ref.updateAndGet(asks, (count) => count + 1).pipe(
        Effect.flatMap((count) =>
          count === 2
            ? Effect.fail(new ConnectionTransientError({ reason: 'network', detail: 'a blip' }))
            : providerOf(issued, 300),
        ),
      );
      const logs: Array<unknown> = [];
      yield* Effect.gen(function* () {
        const keeper = yield* makePassKeeper(blip);
        const pass = yield* keeper.current;
        const renewal = yield* Effect.forkChild(keeper.renewed(pass));
        yield* TestClock.adjust('270 seconds');
        expect(renewal.pollUnsafe()).toBeUndefined();
        expect(yield* Ref.get(asks)).toBe(2);
        yield* TestClock.adjust('1 second');
        yield* Fiber.join(renewal);
        expect(Redacted.value(yield* keeper.current)).toBe((yield* Ref.get(issued))[1]);
      }).pipe(
        Effect.provide(
          Logger.layer([Logger.make(({ message }) => logs.push(message))], {
            mergeWithExisting: false,
          }),
        ),
      );
      expect(yield* Ref.get(asks)).toBe(3);
      expect(logs).toEqual([]);
    }),
  );

  it.effect(
    'tries again with a doubling wait while time remains, then logs once without the pass',
    () =>
      Effect.gen(function* () {
        const logs: Array<string> = [];
        const issued = yield* Ref.make<Array<string>>([]);
        const askedAt: Array<number> = [];
        const failing = Effect.gen(function* () {
          if ((yield* Ref.get(issued)).length > 0) {
            askedAt.push((yield* Clock.currentTimeMillis) / 1000);
            return yield* new ConnectionTransientError({
              reason: 'network',
              detail: 'cloud-api did not answer.',
            });
          }
          return yield* providerOf(issued, 300);
        });
        yield* Effect.gen(function* () {
          const keeper = yield* makePassKeeper(failing);
          const pass = yield* keeper.current;
          const renewal = yield* Effect.forkChild(keeper.renewed(pass));
          yield* TestClock.adjust('10 minutes');
          expect(renewal.pollUnsafe()).toBeUndefined();
        }).pipe(
          Effect.provide(
            Logger.layer(
              [
                Logger.make(({ message, fiber }) => {
                  logs.push(
                    JSON.stringify({
                      message,
                      annotations: fiber.getRef(References.CurrentLogAnnotations),
                    }),
                  );
                }),
              ],
              { mergeWithExisting: false },
            ),
          ),
        );
        // At 270 s, then 1, 2, 4, 8 and 8 seconds on, the last no later than 3 s before 300 s.
        expect(askedAt).toEqual([270, 271, 273, 277, 285, 293]);
        expect(logs).toHaveLength(1);
        expect(logs[0]).toContain('could not be renewed');
        for (const pass of yield* Ref.get(issued)) {
          expect(logs.join('\n')).not.toContain(pass);
          expect(logs.join('\n')).not.toContain(pass.split('.')[2]);
        }
      }),
  );
});
