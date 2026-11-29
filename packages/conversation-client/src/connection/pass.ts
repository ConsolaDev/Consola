/**
 * The session pass: asked of the app, held in memory, renewed before it runs out, and asked for
 * once more when the host refuses it.
 *
 * A cloud session's pass lives five minutes at most (`@consola/runner-protocol`'s
 * `PASS_MAX_LIFETIME_SECONDS`), and the host closes a socket at the `exp` of the pass its ticket
 * was issued for. So the keeper reads the pass's own lifetime from its claims, `exp - iat` (both
 * the signer's clock, so a page whose clock is off renews on time all the same), counted from when
 * the app handed it over, and asks the app for the next one `RENEW_BEFORE_EXPIRY_MS` before it
 * runs out (a quarter of its life before, for a pass shorter than two minutes), but never sooner
 * than `RENEW_NO_SOONER_THAN_MS` after its session opened, and tries again, with a short backoff,
 * while time remains when the app fails or hands back the same pass. The driver then opens a
 * socket with the new pass in the old one's place, before the host would close it. Nothing is
 * verified here: the host and the session gateway check the signature; the claims only time the
 * renewal. A pass whose `iat` and `exp` cannot be read is used until the host refuses it.
 *
 * The pass is held as a `Redacted` value, in memory, for as long as the driver lives: never in
 * storage, a URL, a log, an error or a span. It leaves only as the ticket request's bearer
 * header.
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Base64Url from "effect/encoding/Base64Url";

import { safeErrorLogAttributes } from "../errors/safeLog.ts";
import type { ConnectionAttemptError } from "./model.ts";

/**
 * Where the app's passes come from: an effect that fetches a fresh one (cloud-web: cloud-api's
 * `POST /api/cloud-sessions/{id}/pass`). Its failure is the attempt's, as the app words it: a
 * `ConnectionTransientError` is retried with backoff, a `ConnectionBlockedError` parks the
 * connection until the app retries.
 */
export type PassProvider = Effect.Effect<string, ConnectionAttemptError>;

/** How long before a pass runs out it is renewed, at most. */
export const RENEW_BEFORE_EXPIRY_MS = 30_000;

/**
 * How soon after a session opened a renewal may replace it, at the earliest: a provider that
 * hands out passes of a second or two cannot make the client reconnect as fast as a connection
 * completes. Such a pass runs out first, and the host's close is a lost session, retried with
 * backoff.
 */
export const RENEW_NO_SOONER_THAN_MS = 5_000;

/** The first wait before a failed renewal is tried again; each next wait doubles, up to the cap. */
export const RENEWAL_RETRY_FIRST_MS = 1_000;
export const RENEWAL_RETRY_MAX_MS = 8_000;

/** How long before the pass runs out a failing renewal stops being tried again. */
export const RENEWAL_STOPS_BEFORE_EXPIRY_MS = 3_000;

/** The two claims that time a pass, read from its payload without checking its signature. */
const PassTimes = Schema.fromJsonString(
  Schema.Struct({ iat: Schema.Finite, exp: Schema.Finite }),
);
const decodePassTimes = Schema.decodeUnknownOption(PassTimes);

/**
 * A pass's life in milliseconds, from its own `iat` and `exp` claims, or none when it is no
 * compact JWS whose payload holds both as numbers with `exp` after `iat`.
 */
export const passLifetimeMs = (pass: string): Option.Option<number> => {
  const parts = pass.split(".");
  if (parts.length !== 3) return Option.none();
  const payload = Base64Url.decodeString(parts[1] ?? "");
  if (Result.isFailure(payload)) return Option.none();
  return decodePassTimes(payload.success).pipe(
    Option.map(({ exp, iat }) => (exp - iat) * 1000),
    Option.filter((lifetime) => lifetime > 0),
  );
};

/**
 * When a pass received at `receivedAtMs` and living `lifetimeMs` is renewed:
 * `RENEW_BEFORE_EXPIRY_MS` before it runs out, or a quarter of its life before for a shorter pass.
 */
export const renewalTimeMs = (receivedAtMs: number, lifetimeMs: number): number =>
  receivedAtMs + lifetimeMs - Math.min(RENEW_BEFORE_EXPIRY_MS, lifetimeMs / 4);

interface HeldPass {
  readonly pass: Redacted.Redacted<string>;
  /** When to ask for the next one, or null when its claims do not say. */
  readonly renewAtMs: number | null;
  /** When it runs out, by this client's clock, or null when its claims do not say. */
  readonly expiresAtMs: number | null;
  /** The host refused it. */
  readonly refused: boolean;
}

const samePass = (a: Redacted.Redacted<string>, b: Redacted.Redacted<string>): boolean =>
  Redacted.value(a) === Redacted.value(b);

/** Why a try at renewing brought no new pass. */
type RenewalMiss =
  | { readonly _tag: "Failed"; readonly error: ConnectionAttemptError }
  | { readonly _tag: "SamePass" };

export interface PassKeeper {
  /**
   * The pass for the next ticket: the one held, unless the host refused it or it is due for
   * renewal, in which case a fresh one from the app.
   */
  readonly current: Effect.Effect<Redacted.Redacted<string>, ConnectionAttemptError>;
  /**
   * The host refused `pass`: asks the app once for another. None when the app hands back the
   * pass refused, so the connection parks rather than asking again.
   */
  readonly afterRefusal: (
    pass: Redacted.Redacted<string>,
  ) => Effect.Effect<Option.Option<Redacted.Redacted<string>>, ConnectionAttemptError>;
  /** The host refused `pass` too: the next `current` asks the app. */
  readonly refused: (pass: Redacted.Redacted<string>) => Effect.Effect<void>;
  /**
   * Ends once `pass`, the pass of a session that just opened, has been renewed: at its renewal
   * time (and no sooner than `RENEW_NO_SOONER_THAN_MS` from now) it asks the app for the next one,
   * and ends when that is a new pass, now held. A renewal that fails, or hands back the same
   * pass, is tried again after `RENEWAL_RETRY_FIRST_MS`, doubling up to `RENEWAL_RETRY_MAX_MS`,
   * while a try can still land `RENEWAL_STOPS_BEFORE_EXPIRY_MS` before the pass runs out. Then
   * it gives up (logged once) and never ends: the socket lasts until the host closes it, and the
   * reconnect asks the app again. It never ends for a pass with no renewal time either.
   */
  readonly renewed: (pass: Redacted.Redacted<string>) => Effect.Effect<void>;
}

/** A keeper of the passes `provider` hands over, for one host. */
export const makePassKeeper = Effect.fnUntraced(function* (provider: PassProvider) {
  const held = yield* Ref.make<Option.Option<HeldPass>>(Option.none());

  const fetchFresh = Effect.gen(function* () {
    const pass = yield* provider;
    const receivedAtMs = yield* Clock.currentTimeMillis;
    const lifetimeMs = Option.getOrNull(passLifetimeMs(pass));
    const next: HeldPass = {
      pass: Redacted.make(pass),
      renewAtMs: lifetimeMs === null ? null : renewalTimeMs(receivedAtMs, lifetimeMs),
      expiresAtMs: lifetimeMs === null ? null : receivedAtMs + lifetimeMs,
      refused: false,
    };
    yield* Ref.set(held, Option.some(next));
    return next;
  });

  const refused = (pass: Redacted.Redacted<string>) =>
    Ref.update(held, (current) =>
      Option.isSome(current) && samePass(current.value.pass, pass)
        ? Option.some({ ...current.value, refused: true })
        : current,
    );

  const current = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const kept = yield* Ref.get(held);
    if (
      Option.isSome(kept) &&
      !kept.value.refused &&
      (kept.value.renewAtMs === null || now < kept.value.renewAtMs)
    ) {
      return kept.value.pass;
    }
    return (yield* fetchFresh).pass;
  });

  const afterRefusal = Effect.fnUntraced(function* (pass: Redacted.Redacted<string>) {
    yield* refused(pass);
    const next = yield* fetchFresh;
    if (!samePass(next.pass, pass)) return Option.some(next.pass);
    yield* refused(next.pass);
    return Option.none<Redacted.Redacted<string>>();
  });

  /** One try at renewing `pass`: the new pass, or why there is none. */
  const tryRenewal = (pass: Redacted.Redacted<string>) =>
    fetchFresh.pipe(
      Effect.map((next) =>
        samePass(next.pass, pass)
          ? Result.fail<RenewalMiss>({ _tag: "SamePass" })
          : Result.succeed(next.pass),
      ),
      Effect.catch((error) => Effect.succeed(Result.fail<RenewalMiss>({ _tag: "Failed", error }))),
    );

  const renewed = (pass: Redacted.Redacted<string>): Effect.Effect<void> =>
    Effect.gen(function* () {
      const kept = yield* Ref.get(held);
      if (Option.isNone(kept) || !samePass(kept.value.pass, pass)) return yield* Effect.never;
      const { renewAtMs, expiresAtMs } = kept.value;
      if (renewAtMs === null) return yield* Effect.never;
      const openedAtMs = yield* Clock.currentTimeMillis;
      const startAtMs = Math.max(renewAtMs, openedAtMs + RENEW_NO_SOONER_THAN_MS);
      if (startAtMs > openedAtMs) yield* Effect.sleep(startAtMs - openedAtMs);
      // Tries land no later than this; one try is made whatever the time.
      const lastTryAtMs =
        expiresAtMs === null ? startAtMs : expiresAtMs - RENEWAL_STOPS_BEFORE_EXPIRY_MS;
      let waitMs = RENEWAL_RETRY_FIRST_MS;
      for (;;) {
        const tried = yield* tryRenewal(pass);
        if (Result.isSuccess(tried)) return;
        const now = yield* Clock.currentTimeMillis;
        if (now + waitMs > lastTryAtMs) {
          const miss = tried.failure;
          yield* (
            miss._tag === "Failed"
              ? Effect.logWarning(
                  "The session's pass could not be renewed before it runs out; the connection asks again once its host closes the socket.",
                ).pipe(Effect.annotateLogs({ ...safeErrorLogAttributes(miss.error) }))
              : Effect.logWarning(
                  "The app answered every renewal with the pass it already held; the connection asks again once its host closes the socket.",
                )
          );
          return yield* Effect.never;
        }
        yield* Effect.sleep(waitMs);
        waitMs = Math.min(waitMs * 2, RENEWAL_RETRY_MAX_MS);
      }
    });

  return { current, afterRefusal, refused, renewed } satisfies PassKeeper;
});
