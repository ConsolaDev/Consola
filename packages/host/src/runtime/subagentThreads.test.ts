import { CommandId, MessageId, ThreadId } from '@consola/conversation';
import type {
  OrchestrationV2AppThreadLineage,
  OrchestrationV2Command,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  RuntimeMode,
} from '@consola/conversation';
import type { AnyProviderDriver } from '@consola/harness-core/server/driver';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Option from 'effect/Option';
import type * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import { describe, expect, it } from 'vite-plus/test';
import type { SessionSpec } from '../core/sessionSpec.ts';
import { isolateMachine } from '../testing/machine.ts';
import {
  loadCodexReplay,
  loadReplay,
  REPLAY_TIMEOUT_MS,
  replayClaudeDriver,
  replayCodexDriver,
  sendMessage,
  sessionSpec,
  statuses,
  waitForSnapshot,
  withState,
} from '../testing/replay.ts';
import type { HostDriversEnv } from './drivers.ts';
import * as ThreadRuntime from './threadRuntime.ts';

/** Every test runs on a machine of its own, with fake CLIs (`../testing/machine.ts`). */
isolateMachine();

type Replay = {
  readonly spec: SessionSpec;
  readonly handle: ThreadRuntime.ThreadHandle;
  readonly subagents: ThreadRuntime.SubagentThreads;
  readonly orchestrator: ThreadRuntime.OpenedThread['orchestrator'];
  /** The session's thread once the recorded turn has ended. */
  readonly ended: OrchestrationV2ThreadProjection;
};

type TurnOptions = {
  /** The mode the fixture was recorded in. */
  readonly runtimeMode?: RuntimeMode;
  /** Allows the one thing the turn asks, on the session's thread, as a client does. */
  readonly approves?: boolean;
};

/** Opens a session on `driver`'s recording, in full access, runs its turn, then `body`. */
const withTurn = <A, E>(
  spec: SessionSpec,
  driver: AnyProviderDriver<HostDriversEnv>,
  prompt: OrchestrationV2Command,
  body: (replay: Replay) => Effect.Effect<A, E, Scope.Scope>,
  { runtimeMode = 'full-access', approves = false }: TurnOptions = {},
) =>
  withState((stateDir) =>
    Effect.gen(function* () {
      const runtime = yield* ThreadRuntime.ThreadRuntime;
      let orchestrator: Replay['orchestrator'] | undefined;
      const { handle } = yield* runtime.openWith(spec, {
        // Nothing added, as `open` adds nothing: only the orchestrator is kept.
        open: (thread) =>
          Effect.sync(() => {
            orchestrator = thread.orchestrator;
            return null;
          }),
      });
      yield* handle.dispatch(prompt);
      if (approves) {
        const asking = yield* waitForSnapshot(handle, (current) =>
          current.runtimeRequests.some((request) => request.status === 'pending'),
        );
        const request = asking.runtimeRequests.find(({ status }) => status === 'pending');
        if (request === undefined) return yield* Effect.die(new Error('nothing asked'));
        // Among the rows the thread shows, which the composer reads what it asks from.
        expect(
          asking.visibleTurnItems.flatMap(({ item }) =>
            item.type === 'approval_request' ? [[item.requestId, item.status]] : [],
          ),
        ).toEqual([[request.id, 'waiting']]);
        yield* handle.dispatch({
          type: 'runtime-request.respond',
          commandId: CommandId.make(`command:${spec.sessionId}:respond`),
          threadId: ThreadId.make(spec.sessionId),
          requestId: request.id,
          decision: 'accept',
        });
      }
      const ended = yield* waitForSnapshot(handle, (current) =>
        statuses(current).includes('completed'),
      );
      const { subagents } = handle;
      if (subagents === null || orchestrator === undefined) {
        return yield* Effect.die(new Error('the session offers no subagents’ threads'));
      }
      return yield* body({ spec, handle, subagents, orchestrator, ended });
    }).pipe(
      Effect.scoped,
      Effect.provide(ThreadRuntime.layerForTests({ stateDir }, { drivers: [driver], runtimeMode })),
    ),
  );

/** `withTurn` over the Claude variant of one of t3's fixtures. */
const withClaudeTurn = <A, E>(
  name: string,
  body: (replay: Replay) => Effect.Effect<A, E, Scope.Scope>,
) =>
  Effect.gen(function* () {
    const { variant, transcript, text, cwd } = yield* loadReplay(name);
    const spec = sessionSpec(name, cwd, variant.modelSelection);
    const prompt = sendMessage(spec, text, variant.modelSelection);
    return yield* withTurn(spec, replayClaudeDriver(transcript), prompt, body);
  }).pipe(Effect.scoped, Effect.runPromise);

/** `withTurn` over the Codex variant of one of t3's fixtures. */
const withCodexTurn = <A, E>(
  name: string,
  body: (replay: Replay) => Effect.Effect<A, E, Scope.Scope>,
  options?: TurnOptions,
) =>
  Effect.gen(function* () {
    const { variant, transcript, text, cwd } = yield* loadCodexReplay(name);
    const spec: SessionSpec = {
      ...sessionSpec(name, cwd, variant.modelSelection),
      harness: 'codex',
    };
    // Without a `titleSeed`, as the recording's thread is named (`loadCodexReplay`).
    const prompt: OrchestrationV2Command = {
      type: 'message.dispatch',
      createdBy: 'user',
      creationSource: 'web',
      commandId: CommandId.make(`command:${spec.sessionId}:message-1`),
      threadId: ThreadId.make(spec.sessionId),
      messageId: MessageId.make(`message:${spec.sessionId}:1`),
      text,
      attachments: [],
      modelSelection: variant.modelSelection,
      dispatchMode: { type: 'start_immediately' },
    };
    return yield* withTurn(spec, replayCodexDriver(transcript), prompt, body, options);
  }).pipe(Effect.scoped, Effect.runPromise);

/** The thread of `projection`'s only subagent, or its subagent called `title`. */
const childOf = (projection: OrchestrationV2ThreadProjection, title?: string): ThreadId => {
  const subagent = projection.subagents.find(
    (candidate) => title === undefined || candidate.title === title,
  );
  if (subagent?.childThreadId == null) throw new Error(`no subagent ${title ?? ''}`);
  return subagent.childThreadId;
};

/** What a client reads of a subagent's thread, which must be one it may read. */
const read = Effect.fn('read')(function* (subagents: Replay['subagents'], threadId: ThreadId) {
  const readable = yield* subagents.readable(threadId);
  const items = yield* subagents.items(threadId);
  if (readable === undefined || items === undefined) {
    return yield* Effect.die(new Error(`${threadId} is not read`));
  }
  return { readable, items, projection: readable.snapshot() };
});

const messageTo = (spec: SessionSpec, threadId: ThreadId): OrchestrationV2Command => ({
  type: 'message.dispatch',
  createdBy: 'user',
  creationSource: 'web',
  commandId: CommandId.make(`command:${spec.sessionId}:to-${threadId}`),
  threadId,
  messageId: MessageId.make(`message:${spec.sessionId}:to-${threadId}`),
  text: 'Read the other file too.',
  attachments: [],
  dispatchMode: { type: 'start_immediately' },
});

/** What `effect` failed with, or undefined when it did not. */
const refusalOf = <A, E>(effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.exit,
    Effect.map((exit) =>
      Exit.isFailure(exit) ? Option.getOrUndefined(Exit.findErrorOption(exit)) : undefined,
    ),
  );

describe('a session’s subagents’ threads', () => {
  it(
    'subagent: each Claude subagent’s thread is read, with its items, and takes no command',
    () =>
      withClaudeTurn('subagent', ({ spec, handle, subagents, ended }) =>
        Effect.gen(function* () {
          expect(ended.subagents.map((subagent) => subagent.title)).toEqual([
            'Read package.json',
            'Read tsconfig.json',
          ]);
          const child = childOf(ended, 'Read package.json');
          expect(yield* subagents.has(child)).toBe(true);
          const { readable, items, projection } = yield* read(subagents, child);
          expect(projection.thread).toMatchObject({
            id: child,
            creationSource: 'provider',
            lineage: { parentThreadId: spec.sessionId, relationshipToParent: 'subagent' },
          });
          // Its work is a turn with no run: a task, what it did and its answer.
          expect(projection.runs).toEqual([]);
          expect(projection.turnItems.map((item) => item.type)).toEqual([
            'user_message',
            'dynamic_tool',
            'assistant_message',
          ]);
          // Its stored events, from the first, fold up to what it reads as.
          const through = readable.snapshotSequence();
          const events = yield* readable.events().pipe(
            Stream.takeUntil((stored) => stored.sequence >= through),
            Stream.runCollect,
          );
          expect(events.some(({ event }) => event.type === 'turn-item.updated')).toBe(true);
          expect(
            events.every(({ event }) => !('threadId' in event) || event.threadId === child),
          ).toBe(true);
          // The item read whole holds what the tool answered.
          const tool = projection.turnItems.find((item) => item.type === 'dynamic_tool');
          if (tool === undefined) return yield* Effect.die(new Error('no tool'));
          const whole = yield* items.turnItem(tool.id);
          expect(JSON.stringify(whole)).toContain('claude-read-only-fixture');
          // An item of another thread is none of its.
          const parents = ended.turnItems[0];
          if (parents === undefined) return yield* Effect.die(new Error('no item'));
          expect(yield* items.turnItem(parents.id)).toBeNull();

          // Read, never written: every command that names it is refused, and it stays as it was.
          for (const command of [
            messageTo(spec, child),
            {
              type: 'thread.model-selection.set',
              commandId: CommandId.make(`command:${spec.sessionId}:model`),
              threadId: child,
              modelSelection: projection.thread.modelSelection,
            },
            {
              type: 'thread.delete',
              commandId: CommandId.make(`command:${spec.sessionId}:delete`),
              threadId: child,
              onlyIfUnused: true,
            },
          ] satisfies OrchestrationV2Command[]) {
            expect(yield* refusalOf(handle.dispatch(command))).toBeInstanceOf(
              ThreadRuntime.ThreadNotServed,
            );
          }
          expect(
            yield* refusalOf(
              handle.dispatch({
                type: 'thread.fork',
                createdBy: 'user',
                creationSource: 'web',
                commandId: CommandId.make(`command:${spec.sessionId}:fork`),
                sourceThreadId: child,
                targetThreadId: ThreadId.make(`${spec.sessionId}-side-1`),
                sourcePoint: { type: 'latest_stable' },
                title: 'Side chat',
                sideChat: true,
              }),
            ),
          ).toBeInstanceOf(ThreadRuntime.SideChatRefused);
          const after = yield* read(subagents, child);
          expect(after.readable.snapshotSequence()).toBe(through);
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'subagent: nothing else reads as one: the session’s own thread, a forged id, a side chat, a deleted subagent',
    () =>
      withClaudeTurn('subagent', ({ spec, handle, subagents, orchestrator, ended }) =>
        Effect.gen(function* () {
          const own = ThreadId.make(spec.sessionId);
          const sideChat = ThreadId.make(`${spec.sessionId}-side-1`);
          yield* handle.dispatch({
            type: 'thread.fork',
            createdBy: 'user',
            creationSource: 'web',
            commandId: CommandId.make(`command:${spec.sessionId}:fork`),
            sourceThreadId: own,
            targetThreadId: sideChat,
            sourcePoint: { type: 'latest_stable' },
            title: 'Side chat',
            sideChat: true,
          });
          const forged = ThreadId.make('thread:subagent:0000000000000000');
          const deleted = childOf(ended, 'Read tsconfig.json');
          expect(yield* subagents.has(deleted)).toBe(true);
          yield* orchestrator.dispatch({
            type: 'thread.delete',
            commandId: CommandId.make(`command:${spec.sessionId}:delete-child`),
            threadId: deleted,
          });
          for (const threadId of [own, sideChat, forged, deleted]) {
            expect(yield* subagents.has(threadId)).toBe(false);
            expect(yield* subagents.readable(threadId)).toBeUndefined();
            expect(yield* subagents.items(threadId)).toBeUndefined();
          }
          expect(yield* subagents.has(childOf(ended, 'Read package.json'))).toBe(true);
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  // Claude's own nested subagent hangs off the session's thread, beside the one that started it:
  // the record keeps both on the thread whose turn they run in.
  it(
    'claude_nested_subagent_model: a subagent’s own subagent is read too',
    () =>
      withClaudeTurn('claude_nested_subagent_model', ({ spec, subagents, ended }) =>
        Effect.gen(function* () {
          const outer = yield* read(subagents, childOf(ended, 'Nested subagent test'));
          const nested = yield* read(subagents, childOf(ended, 'Test nested agent response'));
          expect(outer.projection.subagents).toEqual([]);
          for (const { projection } of [outer, nested]) {
            expect(projection.thread.lineage.parentThreadId).toBe(spec.sessionId);
            expect(JSON.stringify(projection.turnItems)).toContain('NESTED_LEAF_OK');
          }
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  // Codex's subagents hang off the thread of the one that started them, so each is a level deeper.
  it(
    'subagent_v2_nested: Codex’s subagents are read at every depth, a command’s output included',
    () =>
      withCodexTurn('subagent_v2_nested', ({ spec, handle, subagents, orchestrator, ended }) =>
        Effect.gen(function* () {
          const first = yield* read(subagents, childOf(ended));
          const second = yield* read(subagents, childOf(first.projection));
          const third = yield* read(subagents, childOf(second.projection));
          const parents = [first, second, third].map(
            ({ projection }) => projection.thread.lineage.parentThreadId,
          );
          expect(parents).toEqual([
            spec.sessionId,
            first.projection.thread.id,
            second.projection.thread.id,
          ]);
          expect(JSON.stringify(third.projection.turnItems)).toContain('Hello');

          const command = second.projection.turnItems.find(
            (item) => item.type === 'command_execution',
          );
          if (command === undefined) return yield* Effect.die(new Error('no command'));
          const frames = yield* second.items.commandOutput(command.id).pipe(Stream.runCollect);
          expect(frames.at(-1)).toMatchObject({ kind: 'replace', running: false });

          const leaf = third.projection.thread.id;
          expect(yield* refusalOf(handle.dispatch(messageTo(spec, leaf)))).toBeInstanceOf(
            ThreadRuntime.ThreadNotServed,
          );
          // A deleted subagent leads nowhere: the ones below it are read no more.
          yield* orchestrator.dispatch({
            type: 'thread.delete',
            commandId: CommandId.make(`command:${spec.sessionId}:delete-middle`),
            threadId: second.projection.thread.id,
          });
          expect(yield* subagents.has(leaf)).toBe(false);
          expect(yield* subagents.has(first.projection.thread.id)).toBe(true);
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  // A subagent's thread takes no answer, so what one asks must reach the thread the person writes to.
  it(
    'subagent_v2_approval: what a subagent asks is asked, and answered, on the session’s thread',
    () =>
      withCodexTurn(
        'subagent_v2_approval',
        ({ spec, subagents, ended }) =>
          Effect.gen(function* () {
            const [request, ...others] = ended.runtimeRequests;
            expect(others).toEqual([]);
            expect(request).toMatchObject({ status: 'resolved', decision: 'accept' });
            const node = ended.nodes.find((candidate) => candidate.id === request?.nodeId);
            expect(node).toMatchObject({
              threadId: spec.sessionId,
              parentNodeId: ended.subagents[0]?.id,
            });
            const child = yield* read(subagents, childOf(ended));
            expect(child.projection.runtimeRequests).toEqual([]);
            expect(child.projection.turnItems.map((item) => item.type)).not.toContain(
              'approval_request',
            );
            expect(JSON.stringify(child.projection.turnItems)).toContain('Written.');
          }),
        { runtimeMode: 'approval-required', approves: true },
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'offers none in a session a program added threads to (an agent run’s)',
    () =>
      withState((stateDir) =>
        Effect.gen(function* () {
          const spec = sessionSpec('host', stateDir);
          const { handle } = yield* (yield* ThreadRuntime.ThreadRuntime).openWith(spec, {
            open: () => Effect.succeed({ child: () => undefined }),
          });
          expect(handle.subagents).toBeNull();
        }).pipe(Effect.scoped, Effect.provide(ThreadRuntime.layer({ stateDir }))),
      ).pipe(Effect.runPromise),
    REPLAY_TIMEOUT_MS,
  );
});

describe('makeSubagentThreads', () => {
  const session = 'session-sprocket';
  type Lineage = Pick<
    OrchestrationV2AppThreadLineage,
    'parentThreadId' | 'relationshipToParent' | 'sideChat'
  >;
  const under = (
    parent: string | null,
    kind: 'subagent' | 'fork' | null = 'subagent',
  ): Lineage => ({
    parentThreadId: parent === null ? null : ThreadId.make(parent),
    relationshipToParent: kind,
  });

  /** The subagents' threads of `session` over a record of these threads, and how often it is read. */
  const over = (threads: Readonly<Record<string, Lineage>>) => {
    let reads = 0;
    const subagents = ThreadRuntime.makeSubagentThreads(
      {
        getThreadShell: (id) =>
          Effect.sync(() => {
            reads += 1;
            const lineage = threads[id];
            return lineage === undefined ? null : ({ id, lineage } as OrchestrationV2ThreadShell);
          }),
        getThreadSnapshot: () => Effect.die(new Error('not read here')),
        streamStoredEventsFrom: () => Stream.empty,
      },
      () => ({
        turnItem: () => Effect.succeed(null),
        commandOutput: () => Stream.empty,
        turnItemImage: () => Effect.succeed(null),
      }),
      ThreadId.make(session),
      (operation) => (cause) =>
        new ThreadRuntime.ThreadRuntimeError({ sessionId: session, operation, cause }),
    );
    return {
      has: (id: string) => Effect.runSync(subagents.has(ThreadId.make(id))),
      reads: () => reads,
    };
  };

  it('reads a subagent of the session’s thread or of one of its side chats, at any depth', () => {
    const { has } = over({
      [session]: under(null, null),
      child: under(session),
      grandchild: under('child'),
      side: { ...under(session, 'fork'), sideChat: true },
      sideChild: under('side'),
      sideGrandchild: under('sideChild'),
    });
    expect(['child', 'grandchild', 'sideChild', 'sideGrandchild'].map(has)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect([session, 'side', 'none'].map(has)).toEqual([false, false, false]);
  });

  it('refuses another session’s, a fork’s, another session’s side chat’s and one below a missing thread', () => {
    const { has } = over({
      [session]: under(null, null),
      other: under(null, null),
      otherChild: under('other'),
      otherSide: { ...under('other', 'fork'), sideChat: true },
      otherSideChild: under('otherSide'),
      // A plain fork of the session's thread, and a subagent of it.
      fork: under(session, 'fork'),
      forkChild: under('fork'),
      // A fork of a subagent is not one.
      child: under(session),
      childFork: under('child', 'fork'),
      orphan: under('gone'),
      rootless: under(null),
    });
    const refused = ['otherChild', 'otherSideChild', 'fork', 'forkChild', 'childFork', 'orphan'];
    expect([...refused, 'rootless', 'other'].filter(has)).toEqual([]);
    expect(has('child')).toBe(true);
  });

  it('stops at a chain that comes back to itself, and at one too deep', () => {
    const loop = over({ a: under('b'), b: under('c'), c: under('a') });
    expect(loop.has('a')).toBe(false);
    expect(loop.reads()).toBeLessThanOrEqual(4);

    const depth = ThreadRuntime.MAX_SUBAGENT_DEPTH;
    const chain: Record<string, Lineage> = { [session]: under(null, null) };
    for (let level = 1; level <= depth + 1; level += 1) {
      chain[`level-${level}`] = under(level === 1 ? session : `level-${level - 1}`);
    }
    const deep = over(chain);
    expect(deep.has(`level-${depth}`)).toBe(true);
    expect(deep.has(`level-${depth + 1}`)).toBe(false);
  });
});
