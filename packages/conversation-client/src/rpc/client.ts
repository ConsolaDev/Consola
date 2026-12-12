/**
 * Requests and subscriptions over the supervisor's current session: t3's
 * (`client-runtime`'s `rpc/client.ts`), for a conversation's methods. A request goes over the
 * session live now and fails when there is none; a subscription follows the session, opening
 * again on each new one, so a reconnect resubscribes by itself, and a stream that ends while its
 * session stays up resubscribes on the same session.
 *
 * Left behind with t3's other methods: the client-side scope guard (`RpcPermissionGuard`, which
 * read `contracts`' method table; the host refuses a method a pass's scopes do not grant), the
 * observers t3's background activity reporter installs, and the VCS helpers.
 */
import { msg } from '../i18n.ts';
import { MarkedText, translatableMessage } from '../errors/translatable.ts';
import { EnvironmentAuthorizationError, ORCHESTRATION_V2_WS_METHODS } from '@consola/conversation';
import type { RUNNING_WS_METHODS } from '@consola/conversation/running';
import type { SIDE_CHATS_WS_METHODS } from '@consola/conversation/sideChats';
import type { WORKTREES_WS_METHODS } from '@consola/conversation/worktrees';
import * as Cause from 'effect/Cause';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as RpcClientError from 'effect/rpc/RpcClientError';

import * as EnvironmentSupervisor from '../connection/supervisor.ts';
import { HOST_WS_METHODS } from './hostWire.ts';
import type { WsRpcProtocolClient } from './protocol.ts';
import type { RpcSession } from './session.ts';

export class EnvironmentRpcUnavailableError extends Schema.TaggedError<EnvironmentRpcUnavailableError>()(
  'EnvironmentRpcUnavailableError',
  {
    environmentId: Schema.String,
    message: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
  },
) {}

export type EnvironmentRpcTag = keyof WsRpcProtocolClient & string;
type RpcMethod<TTag extends EnvironmentRpcTag> = WsRpcProtocolClient[TTag];

export type EnvironmentSubscriptionRpcTag =
  | typeof ORCHESTRATION_V2_WS_METHODS.subscribeThread
  | typeof ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput
  | typeof ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion
  | typeof ORCHESTRATION_V2_WS_METHODS.searchThreadStream
  | typeof HOST_WS_METHODS.subscribeServerConfig
  | typeof SIDE_CHATS_WS_METHODS.subscribe
  | typeof RUNNING_WS_METHODS.subscribeServers
  | typeof WORKTREES_WS_METHODS.subscribeSetup;

export type EnvironmentStreamRpcTag = EnvironmentSubscriptionRpcTag;

export type EnvironmentUnaryRpcTag = Exclude<EnvironmentRpcTag, EnvironmentStreamRpcTag>;

export const isRpcClientError = Schema.is(RpcClientError.RpcClientError);
const isEnvironmentAuthorizationError = Schema.is(EnvironmentAuthorizationError);

/** A subscription never retries an authorization failure on its own. */
export const isAuthorizationFailure = (cause: Cause.Cause<unknown>) =>
  cause.reasons.some(
    (reason) => reason._tag === 'Fail' && isEnvironmentAuthorizationError(reason.error),
  );

const MAX_EXPECTED_FAILURE_RETRY_DELAY_MS = 30_000;
const STREAM_FAILURE_RETRY_DELAY = Duration.seconds(1);

export const subscriptionRetryDelay = (base: Duration.Input, retries: number) =>
  Duration.millis(
    Math.min(Duration.toMillis(base) * 2 ** retries, MAX_EXPECTED_FAILURE_RETRY_DELAY_MS),
  );

export type EnvironmentRpcInput<TTag extends EnvironmentRpcTag> = Parameters<RpcMethod<TTag>>[0];

export type EnvironmentRpcSuccess<TTag extends EnvironmentUnaryRpcTag> =
  RpcMethod<TTag> extends (input: any, options?: any) => Effect.Effect<infer A, any, any>
    ? A
    : never;

export type EnvironmentRpcFailure<TTag extends EnvironmentUnaryRpcTag> =
  RpcMethod<TTag> extends (input: any, options?: any) => Effect.Effect<any, infer E, any>
    ? E
    : never;

export type EnvironmentRpcStreamValue<TTag extends EnvironmentStreamRpcTag> =
  RpcMethod<TTag> extends (input: any, options?: any) => Stream.Stream<infer A, any, any>
    ? A
    : never;

export type EnvironmentRpcStreamFailure<TTag extends EnvironmentStreamRpcTag> =
  RpcMethod<TTag> extends (input: any, options?: any) => Stream.Stream<any, infer E, any>
    ? E
    : never;

export const currentSession = Effect.fn('EnvironmentRpc.currentSession')(function* () {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  return yield* SubscriptionRef.get(supervisor.session).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(
            new EnvironmentRpcUnavailableError({
              environmentId: supervisor.target.environmentId,
              ...translatableMessage(
                msg('{host} is not connected.', { host: supervisor.target.label }),
              ),
            }),
          ),
        onSome: Effect.succeed,
      }),
    ),
  );
});

export const getInitialServerConfig = Effect.fn('EnvironmentRpc.getInitialServerConfig')(
  function* () {
    const session = yield* currentSession();
    return yield* session.initialConfig;
  },
);

export const requestInSession = Effect.fn('EnvironmentRpc.request')(function* <
  TTag extends EnvironmentUnaryRpcTag,
>(session: RpcSession, tag: TTag, input: EnvironmentRpcInput<TTag>) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  yield* Effect.annotateCurrentSpan({
    'environment.id': supervisor.target.environmentId,
    'rpc.method': tag,
  });
  const method = session.client[tag] as (
    input: EnvironmentRpcInput<TTag>,
  ) => Effect.Effect<EnvironmentRpcSuccess<TTag>, EnvironmentRpcFailure<TTag>>;
  return yield* method(input);
});

/** `tag` over the session live now; fails with `EnvironmentRpcUnavailableError` while there is none. */
export const request = Effect.fnUntraced(function* <TTag extends EnvironmentUnaryRpcTag>(
  tag: TTag,
  input: EnvironmentRpcInput<TTag>,
) {
  return yield* requestInSession(yield* currentSession(), tag, input);
});

interface SubscriptionOptions<TTag extends EnvironmentSubscriptionRpcTag> {
  /** Reports defects; the subscription then waits for the next session or resubscribe. */
  readonly onDefect?: (
    cause: Cause.Cause<EnvironmentRpcStreamFailure<TTag>>,
  ) => Effect.Effect<void, never, never>;
  readonly onExpectedFailure?: (
    cause: Cause.Cause<EnvironmentRpcStreamFailure<TTag>>,
  ) => Effect.Effect<void, never, never>;
  readonly retryExpectedFailureAfter?: Duration.Input;
  readonly resubscribe?: Stream.Stream<unknown, never, never>;
}

function subscribeDynamicMapped<TTag extends EnvironmentSubscriptionRpcTag, A>(
  tag: TTag,
  makeInput: (session: RpcSession) => Effect.Effect<EnvironmentRpcInput<TTag>>,
  mapStream: (
    session: RpcSession,
    input: EnvironmentRpcInput<TTag>,
    stream: Stream.Stream<EnvironmentRpcStreamValue<TTag>, EnvironmentRpcStreamFailure<TTag>>,
  ) => Stream.Stream<A, EnvironmentRpcStreamFailure<TTag>>,
  options?: SubscriptionOptions<TTag>,
): Stream.Stream<
  A,
  EnvironmentRpcStreamFailure<TTag>,
  EnvironmentSupervisor.EnvironmentSupervisor
> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      const sessionChanges = SubscriptionRef.changes(supervisor.session);
      const sessions =
        options?.resubscribe === undefined
          ? sessionChanges
          : Stream.merge(
              sessionChanges,
              options.resubscribe.pipe(
                Stream.mapEffect(() => SubscriptionRef.get(supervisor.session)),
              ),
            );
      return sessions.pipe(
        Stream.switchMap(
          Option.match({
            onNone: () => Stream.empty,
            onSome: (session) => {
              const method = (
                tag === HOST_WS_METHODS.subscribeServerConfig
                  ? session.subscribeServerConfig
                  : session.client[tag]
              ) as (
                input: EnvironmentRpcInput<TTag>,
              ) => Stream.Stream<
                EnvironmentRpcStreamValue<TTag>,
                EnvironmentRpcStreamFailure<TTag>
              >;
              let expectedFailureRetries = 0;
              // Not reset by a first value: a stream can emit before every chunk failure.
              let streamFailureRetries = 0;
              const subscribeToSession = (): Stream.Stream<A, EnvironmentRpcStreamFailure<TTag>> =>
                Stream.suspend(() =>
                  Stream.unwrap(
                    Effect.gen(function* () {
                      const input = yield* makeInput(session);
                      return mapStream(
                        session,
                        input,
                        Stream.suspend(() => method(input)),
                      ).pipe(
                        Stream.onFirst(() =>
                          Effect.sync(() => {
                            expectedFailureRetries = 0;
                          }),
                        ),
                      );
                    }),
                  ).pipe(
                    Stream.tapCause((cause) =>
                      options?.onDefect !== undefined &&
                      cause.reasons.some(
                        (reason) =>
                          reason._tag === 'Die' ||
                          (reason._tag === 'Fail' &&
                            isRpcClientError(reason.error) &&
                            reason.error.reason._tag === 'RpcClientDefect'),
                      )
                        ? options.onDefect(cause)
                        : Effect.void,
                    ),
                    Stream.catchCause((cause) => {
                      const retryAfter = (base: Duration.Input, retries: number) =>
                        Stream.fromEffect(Effect.sleep(subscriptionRetryDelay(base, retries))).pipe(
                          Stream.drain,
                          Stream.concat(subscribeToSession()),
                        );
                      const hasOnlyExpectedFailures =
                        cause.reasons.length > 0 &&
                        cause.reasons.every((reason) => reason._tag === 'Fail');
                      const isTransportFailure =
                        hasOnlyExpectedFailures &&
                        cause.reasons.every(
                          (reason) => reason._tag === 'Fail' && isRpcClientError(reason.error),
                        );
                      // The RPC client dies with a SchemaError when one stream chunk fails to
                      // decode, ending only that request while the socket stays open. A caller
                      // with `onDefect` owns its defect recovery.
                      const isChunkDecodeDefect =
                        options?.onDefect === undefined &&
                        cause.reasons.length > 0 &&
                        cause.reasons.every(
                          (reason) => reason._tag === 'Die' && Schema.isSchemaError(reason.defect),
                        );
                      // Both end one stream while the session can stay healthy, so nothing else
                      // would replace it. A dead session is replaced by the supervisor, which
                      // interrupts this retry through switchMap. A finite search must settle
                      // rather than restart, so it keeps waiting for the next session.
                      const resubscribesOnSameSession =
                        tag !== ORCHESTRATION_V2_WS_METHODS.searchThreadStream;
                      if (isTransportFailure && !resubscribesOnSameSession) {
                        return Stream.fromEffect(
                          Effect.logWarning(
                            'Durable RPC subscription lost its transport; waiting for the next session.',
                            {
                              cause: Cause.pretty(cause),
                              method: tag,
                              environmentId: supervisor.target.environmentId,
                            },
                          ),
                        ).pipe(Stream.drain);
                      }
                      if (
                        resubscribesOnSameSession &&
                        (isTransportFailure || isChunkDecodeDefect)
                      ) {
                        return Stream.fromEffect(
                          Effect.logWarning(
                            'Durable RPC subscription stream ended; resubscribing.',
                            {
                              cause: Cause.pretty(cause),
                              method: tag,
                              environmentId: supervisor.target.environmentId,
                            },
                          ),
                        ).pipe(
                          Stream.drain,
                          Stream.concat(
                            retryAfter(
                              options?.retryExpectedFailureAfter ?? STREAM_FAILURE_RETRY_DELAY,
                              streamFailureRetries++,
                            ),
                          ),
                        );
                      }
                      if (hasOnlyExpectedFailures && options?.onExpectedFailure !== undefined) {
                        const handled = Stream.fromEffect(options.onExpectedFailure(cause)).pipe(
                          Stream.drain,
                        );
                        if (
                          options.retryExpectedFailureAfter === undefined ||
                          isAuthorizationFailure(cause)
                        ) {
                          return handled;
                        }
                        return handled.pipe(
                          Stream.concat(
                            retryAfter(options.retryExpectedFailureAfter, expectedFailureRetries++),
                          ),
                        );
                      }
                      // A reported defect parks until the next session or resubscribe. Failing would
                      // end the whole subscription, so a mounted screen never syncs again.
                      if (options?.onDefect !== undefined && Cause.hasDies(cause)) {
                        return Stream.empty;
                      }
                      return Stream.failCause(cause);
                    }),
                  ),
                );
              return subscribeToSession();
            },
          }),
        ),
      );
    }),
  ).pipe(
    Stream.withSpan('EnvironmentRpc.subscribe', {
      attributes: { 'rpc.method': tag },
    }),
  );
}

export function subscribeDynamic<TTag extends EnvironmentSubscriptionRpcTag>(
  tag: TTag,
  makeInput: (session: RpcSession) => Effect.Effect<EnvironmentRpcInput<TTag>>,
  options?: SubscriptionOptions<TTag>,
): Stream.Stream<
  EnvironmentRpcStreamValue<TTag>,
  EnvironmentRpcStreamFailure<TTag>,
  EnvironmentSupervisor.EnvironmentSupervisor
> {
  return subscribeDynamicMapped(tag, makeInput, (_session, _input, stream) => stream, options);
}

/** Tags each value before `switchMap` can buffer it across a session change. */
export function subscribeDynamicWithSession<TTag extends EnvironmentSubscriptionRpcTag>(
  tag: TTag,
  makeInput: (session: RpcSession) => Effect.Effect<EnvironmentRpcInput<TTag>>,
  options?: SubscriptionOptions<TTag>,
): Stream.Stream<
  readonly [session: RpcSession, value: EnvironmentRpcStreamValue<TTag>],
  EnvironmentRpcStreamFailure<TTag>,
  EnvironmentSupervisor.EnvironmentSupervisor
> {
  return subscribeDynamicMapped(
    tag,
    makeInput,
    (session, _input, stream) => stream.pipe(Stream.map((value) => [session, value] as const)),
    options,
  );
}

/**
 * Tags each value with the input of the attempt that produced it. Every
 * `makeInput` call starts an attempt, including a resubscribe on the same
 * session; `makeInput` must return a fresh object so the input identifies it.
 */
export function subscribeDynamicWithInput<TTag extends EnvironmentSubscriptionRpcTag>(
  tag: TTag,
  makeInput: (session: RpcSession) => Effect.Effect<EnvironmentRpcInput<TTag>>,
  options?: SubscriptionOptions<TTag>,
): Stream.Stream<
  readonly [input: EnvironmentRpcInput<TTag>, value: EnvironmentRpcStreamValue<TTag>],
  EnvironmentRpcStreamFailure<TTag>,
  EnvironmentSupervisor.EnvironmentSupervisor
> {
  return subscribeDynamicMapped(
    tag,
    makeInput,
    (_session, input, stream) => stream.pipe(Stream.map((value) => [input, value] as const)),
    options,
  );
}

export function subscribe<TTag extends EnvironmentSubscriptionRpcTag>(
  tag: TTag,
  input: EnvironmentRpcInput<TTag>,
  options?: SubscriptionOptions<TTag>,
): Stream.Stream<
  EnvironmentRpcStreamValue<TTag>,
  EnvironmentRpcStreamFailure<TTag>,
  EnvironmentSupervisor.EnvironmentSupervisor
> {
  return subscribeDynamic(tag, () => Effect.succeed(input), options);
}
