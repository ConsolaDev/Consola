/**
 * The machine host's sessions: many on one composition of the orchestration (the core's
 * `buildComposition`, over t3's SQLite file in the state folder), each on the harness instance its
 * harness record becomes (`harnessInstanceOf`), which this writes into the orchestration's settings
 * for t3's settings watcher to hydrate. A session opens once; opening it again while it is open
 * answers it as it is, and after a restart opens it over its record, which still holds its thread.
 * Closing it lets its provider sessions go (t3's `detach`, which ends a CLI no other thread uses)
 * and stops following it; its thread stays in the record.
 */
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import * as Scope from 'effect/Scope';
import * as Semaphore from 'effect/Semaphore';
import { ThreadId } from '@consola/conversation';
import type { RuntimeMode } from '@consola/conversation';
import * as ProviderSessionManager from '@consola/orchestration/orchestration-v2/ProviderSessionManager.ts';
import * as ProviderRegistry from '@consola/orchestration/provider/ProviderRegistry.ts';
import * as ServerSettings from '@consola/orchestration/serverSettings.ts';
import type { SessionSpec } from '../../core/sessionSpec.ts';
import {
  buildComposition,
  HOST_RUNTIME_MODE,
  NOTHING_ADDED,
  openSessionIn,
} from '../../runtime/threadRuntime.ts';
import type {
  Composition,
  CompositionLayer,
  ThreadHandle,
  ThreadRuntimeError,
} from '../../runtime/threadRuntime.ts';
import type { CompositionOptions } from '../../runtime/orchestration.ts';
import { harnessInstanceOf, modelSelectionOn } from '../core/harnessRecord.ts';
import type { HarnessInstance } from '../core/harnessRecord.ts';
import type { OpenRequest, OpenSessionView } from '../core/requests.ts';

/** A request the machine host does not carry out, and why, in words. */
export class MachineRefused extends Schema.TaggedError<MachineRefused>()('MachineRefused', {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

/** The machine host could not build or start its composition. */
export class MachineStartFailed extends Schema.TaggedError<MachineStartFailed>()(
  'MachineStartFailed',
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return 'The machine host could not start its orchestration.';
  }
}

/** An open session: what the list answers, and its thread. */
export type MachineSession = OpenSessionView & { readonly handle: ThreadHandle };

export interface MachineSessions {
  /** Opens a session, or answers it as it is when it is open on the same harness and folder. */
  readonly open: (
    request: OpenRequest,
  ) => Effect.Effect<MachineSession, MachineRefused | ThreadRuntimeError>;
  /** The open sessions, in the order they opened. */
  readonly list: () => readonly MachineSession[];
  /** An open session, or undefined. */
  readonly get: (sessionId: string) => MachineSession | undefined;
  /** Closes an open session; false when none of that id is open. */
  readonly close: (sessionId: string) => Effect.Effect<boolean>;
}

/** How long a harness instance just written has to appear in t3's provider list. */
const INSTANCE_WAIT = Duration.seconds(30);

/** The composition the machine host runs: its instances from the settings, its record a file. */
export const machineComposition = (stateDir: string): CompositionOptions => ({
  stateDir,
  instances: { fromSettings: true },
  record: 'file',
});

const sameConfig = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * The machine host's sessions over `composition` (`layerComposition(machineComposition(...))` in
 * production), built and started in the caller's scope: closing it closes every session, then
 * shuts the orchestration's providers down.
 */
const makeSessions = (
  composition: CompositionLayer,
  runtimeMode: RuntimeMode,
): Effect.Effect<MachineSessions, MachineStartFailed, Scope.Scope> =>
  Effect.gen(function* () {
    const context: Composition = yield* buildComposition(
      composition,
      (cause) => new MachineStartFailed({ cause }),
    );
    const machineScope = yield* Effect.scope;
    const lock = yield* Semaphore.make(1);
    const settings = Context.get(context, ServerSettings.ServerSettingsService);
    const providers = Context.get(context, ProviderRegistry.ProviderRegistry);
    const providerSessions = Context.get(context, ProviderSessionManager.ProviderSessionManagerV2);
    const open = new Map<
      string,
      { readonly session: MachineSession; readonly scope: Scope.Closeable }
    >();

    // The record's instance, written into t3's settings when it is not there as it is, then
    // awaited in t3's provider list, which the settings watcher fills.
    const writeInstance = (instance: HarnessInstance) =>
      Effect.gen(function* () {
        const now = yield* settings.getSettings;
        if (!sameConfig(now.providerInstances[instance.instanceId], instance.config)) {
          yield* settings.updateSettings({
            providerInstances: { ...now.providerInstances, [instance.instanceId]: instance.config },
          });
        }
        while (
          !(yield* providers.getProviders).some(
            (provider) => provider.instanceId === instance.instanceId,
          )
        ) {
          yield* Effect.sleep(Duration.millis(20));
        }
      }).pipe(
        Effect.timeoutOrElse({
          duration: INSTANCE_WAIT,
          orElse: () =>
            Effect.fail(
              new MachineRefused({
                reason: `Harness ${instance.config.displayName}'s instance did not come up.`,
              }),
            ),
        }),
        Effect.catchTag('ServerSettingsError', (cause) =>
          Effect.fail(
            new MachineRefused({ reason: `The settings could not be written: ${cause.message}` }),
          ),
        ),
      );

    const closeEntry = Effect.fn('MachineSessions.close')(function* (sessionId: string) {
      const entry = open.get(sessionId);
      if (entry === undefined) return false;
      open.delete(sessionId);
      const threadId = ThreadId.make(sessionId);
      const sessionIds = new Set(
        entry.session.handle
          .snapshot()
          .providerThreads.flatMap((thread) =>
            thread.providerSessionId === null ? [] : [thread.providerSessionId],
          ),
      );
      for (const providerSessionId of sessionIds) {
        yield* providerSessions
          .detach({
            providerSessionId,
            threadId,
            detail: 'The session was closed.',
            revokeMcpCredential: true,
          })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(`Session ${sessionId}'s provider session did not let go.`, cause),
            ),
          );
      }
      yield* Scope.close(entry.scope, Exit.void);
      return true;
    });

    const close = (sessionId: string) => lock.withPermits(1)(closeEntry(sessionId));

    const openSession = (request: OpenRequest) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const existing = open.get(request.sessionId);
          if (existing !== undefined) {
            if (
              existing.session.harnessId === request.harness.id &&
              existing.session.cwd === request.cwd
            ) {
              return existing.session;
            }
            return yield* new MachineRefused({
              reason: `Session ${request.sessionId} is open on harness ${existing.session.harnessId} in ${existing.session.cwd}.`,
            });
          }
          const instance = harnessInstanceOf(request.harness);
          if ('refused' in instance) return yield* new MachineRefused({ reason: instance.refused });
          yield* writeInstance(instance);
          const spec: SessionSpec = {
            sessionId: request.sessionId,
            harness: instance.harness,
            cwd: request.cwd,
            modelSelection: modelSelectionOn(instance, request.model),
          };
          const scope = yield* Scope.fork(machineScope);
          const { handle } = yield* openSessionIn(context, spec, NOTHING_ADDED, {
            runtimeMode,
            titles: 'project',
          }).pipe(
            Scope.provide(scope),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          );
          const session: MachineSession = {
            sessionId: request.sessionId,
            harnessId: request.harness.id,
            cwd: request.cwd,
            handle,
          };
          open.set(request.sessionId, { session, scope });
          // A thread whose stream ended would show a stale conversation: the session closes.
          yield* handle.ended.pipe(
            Effect.catchCause((cause) =>
              Effect.logError(`Session ${request.sessionId} stopped.`, cause).pipe(
                Effect.andThen(close(request.sessionId).pipe(Effect.forkIn(machineScope))),
              ),
            ),
            Effect.forkIn(scope),
          );
          return session;
        }),
      );

    // Every session closes before the composition does.
    yield* Effect.addFinalizer(() => Effect.forEach([...open.keys()], close, { discard: true }));

    const sessions: MachineSessions = {
      open: openSession,
      list: () => [...open.values()].map((entry) => entry.session),
      get: (sessionId) => open.get(sessionId)?.session,
      close,
    };
    return sessions;
  });

/** The machine host's sessions: every thread in `HOST_RUNTIME_MODE`, which asks before it acts. */
export const makeMachineSessions = (composition: CompositionLayer) =>
  makeSessions(composition, HOST_RUNTIME_MODE);

/** What only a test may change: the mode a replayed fixture was recorded in. */
export interface MachineSessionsTestSeam {
  readonly runtimeMode?: RuntimeMode;
}

/**
 * `makeMachineSessions` with the seam t3's replays need, for tests only: `boundary.test.ts`
 * refuses every name ending in `ForTests` outside tests and other seams.
 */
export const makeMachineSessionsForTests = (
  composition: CompositionLayer,
  seam: MachineSessionsTestSeam,
) => makeSessions(composition, seam.runtimeMode ?? HOST_RUNTIME_MODE);
