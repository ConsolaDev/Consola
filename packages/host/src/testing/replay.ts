// @effect-diagnostics nodeBuiltinImport:off - Each session gets temporary folders of its own.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandId, MessageId, ThreadId } from '@consola/conversation';
import type { ServerProvider } from '@consola/harness-core';
import type {
  ModelSelection,
  OrchestrationV2Command,
  OrchestrationV2ThreadProjection,
} from '@consola/conversation';
import {
  ClaudeReplayHarness,
  makeClaudeRestartReplayHarness,
} from '@consola/harness-claude/testing';
import type { ClaudeReplayMcp } from '@consola/harness-claude/testing';
import {
  decodeCodexReplayTranscript,
  makeReplayDriver,
  replayAdapter,
} from '@consola/harness-codex/testing';
import type { AnyProviderDriver, ProviderInstance } from '@consola/harness-core/server/driver';
import type {
  BranchNameGenerationInput,
  ThreadTitleGenerationInput,
} from '@consola/harness-core/server/textGeneration';
import { formatGeneratedBranchName } from '@consola/harness-core/shared/git';
import type { ProviderReplayGate } from '@consola/harness-testing/replayGate';
import { materializeReplayTranscriptWorkspace } from '@consola/harness-testing/replayTranscript';
import { checkpointWorkspace } from '@consola/harness-testing/replayWorkspace';
import {
  ORCHESTRATOR_REPLAY_FIXTURES,
  ProviderReplayFixtures,
} from '@consola/orchestration/testing';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Stream from 'effect/Stream';
import { materializeReplayTranscriptRuntimeInstructions } from '@consola/orchestration/orchestration-v2/testkit/ReplayRuntimeInstructions.ts';
import type { SessionSpec } from '../core/sessionSpec.ts';
import { hostDriverFor } from '../runtime/drivers.ts';
import type { HostDriversEnv } from '../runtime/drivers.ts';
import type { ThreadHandle } from '../runtime/threadRuntime.ts';

/** A replay runs a whole recorded turn through t3's orchestrator; under load that takes a while. */
export const REPLAY_TIMEOUT_MS = 60_000;

/** The title the replay's text generation gives every thread. */
export const REPLAY_TITLE = 'Sprocket replay title';

/**
 * The branch name the replay's text generation gives every worktree, formatted as a harness
 * formats one (`formatGeneratedBranchName` with the request's naming): a conversation's worktree
 * branch is renamed to `consola/replay-branch`.
 */
export const REPLAY_BRANCH = 'replay-branch';

/**
 * The title an instance of `replayClaudeDriverPerInstance` gives the `asked`th thread title it is
 * asked for (from 1): a thread's title says which instance titled it, and how many titles that
 * instance had been asked for by then.
 */
export const replayTitleOn = (instanceId: string, asked: number) =>
  `${REPLAY_TITLE} on ${instanceId}, ${asked}`;

/** t3's settings for a test: no update checks, so nothing asks npm or GitHub. */
const TEST_SETTINGS = { enableProviderUpdateChecks: false };

/**
 * A state folder for one session, removed when `use` ends, with t3's settings file
 * (`<stateDir>/userdata/settings.json`): `TEST_SETTINGS` and `settings`.
 */
export const withState = <A, E, R>(
  use: (stateDir: string) => Effect.Effect<A, E, R>,
  settings: Record<string, unknown> = {},
) => {
  const settingsFile = JSON.stringify({ ...TEST_SETTINGS, ...settings });
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const stateDir = mkdtempSync(join(tmpdir(), 'consola-host-state-'));
      mkdirSync(join(stateDir, 'userdata'), { recursive: true });
      writeFileSync(join(stateDir, 'userdata', 'settings.json'), settingsFile);
      return stateDir;
    }),
    use,
    (stateDir) => Effect.sync(() => rmSync(stateDir, { recursive: true, force: true })),
  );
};

/** The replay stands in for an installed, signed-in Claude: t3 asks it for thread titles. */
const asInstalled = (provider: ServerProvider): ServerProvider => ({
  ...provider,
  enabled: true,
  installed: true,
  status: 'ready',
  auth: { ...provider.auth, status: 'authenticated' },
});

const snapshotAsInstalled = (snapshot: ProviderInstance['snapshot']) => ({
  ...snapshot,
  getSnapshot: snapshot.getSnapshot.pipe(Effect.map(asInstalled)),
  refresh: snapshot.refresh.pipe(Effect.map(asInstalled)),
  streamChanges: snapshot.streamChanges.pipe(Stream.map(asInstalled)),
});

export type ReplayTranscript = Effect.Success<
  ReturnType<typeof ClaudeReplayHarness.decodeTranscript>
>;

/** The host's own Claude driver: t3's, guarded by `withoutCliCredentialsDriver`. */
const hostClaudeDriver = hostDriverFor('claude');

/**
 * The host's Claude driver with its orchestration adapter replaced by Claude's replay adapter
 * (`@consola/harness-claude/testing`), on the host's own provider host, the way t3's replay harness
 * substitutes it, and a fixed thread title in place of the CLI's. The
 * `claude` on the PATH is the machine's fake, so its snapshot is made to read as installed.
 *
 * Each title t3 asks this instance for is pushed to `titleRequests` (its model selection): a
 * title t3 asked of any other provider never reaches it. A replay `cutShort` may be stopped before
 * its recording is played to its end (a host stopped mid-turn), so its close does not fail on the
 * frames left unplayed.
 */
export const replayClaudeDriver = (
  transcript: ReplayTranscript,
  titleRequests: ModelSelection[] = [],
  mcp?: ClaudeReplayMcp,
  cutShort = false,
  /** Holds the frames it names until a test lets them go. */
  replayGate?: ProviderReplayGate,
): AnyProviderDriver<HostDriversEnv> => ({
  ...hostClaudeDriver,
  create: (input) =>
    replayInstance(
      hostClaudeDriver.create(input),
      transcript,
      (request) => {
        titleRequests.push(request.modelSelection);
        return REPLAY_TITLE;
      },
      mcp,
      { cutShort, ...(replayGate === undefined ? {} : { replayGate }) },
    ),
});

/**
 * `replayClaudeDriver` for a composition with many instances (the machine host's): each instance
 * replays its own copy of the recording, every UUID in it moved by the instance's place in the
 * order the instances were made (the first plays it as recorded). t3 keys a provider's turn items
 * by the native ids the CLI gave them, so one recording played in two threads of one record would
 * write both answers under one id, which no real CLI does. Each instance titles a thread
 * `replayTitleOn(its id, how many it has been asked for)`, counted for the driver's lifetime.
 */
export const replayClaudeDriverPerInstance = (
  transcript: ReplayTranscript,
  /** Sees every frame each instance's adapter sends the SDK (the replay's `onOutbound`). */
  onOutbound?: (frame: unknown) => void,
  /** The MCP server every instance's CLI answers for (`mcpAppReplay.ts`), when there is one. */
  mcp?: ClaudeReplayMcp,
  /** Claude's temporary folder, whose commands' output files the test writes itself. */
  claudeTemp?: string,
): AnyProviderDriver<HostDriversEnv> => {
  const asked = new Map<string, number>();
  const order: string[] = [];
  const shifted = (instanceId: string): ReplayTranscript => {
    if (!order.includes(instanceId)) order.push(instanceId);
    const place = order.indexOf(instanceId);
    if (place === 0) return transcript;
    const text = JSON.stringify(transcript).replaceAll(
      /\b([0-9a-f]{8})(-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/g,
      (_uuid, head: string, rest: string) =>
        `${((Number.parseInt(head, 16) + place) % 2 ** 32).toString(16).padStart(8, '0')}${rest}`,
    );
    return JSON.parse(text) as ReplayTranscript;
  };
  return {
    ...hostClaudeDriver,
    create: (input) =>
      replayInstance(
        hostClaudeDriver.create(input),
        shifted(input.instanceId),
        () => {
          const count = (asked.get(input.instanceId) ?? 0) + 1;
          asked.set(input.instanceId, count);
          return replayTitleOn(input.instanceId, count);
        },
        mcp,
        {
          ...(onOutbound === undefined ? {} : { onOutbound }),
          ...(claudeTemp === undefined ? {} : { claudeTemp }),
        },
      ),
  };
};

const replayInstance = Effect.fn('replayInstance')(function* <E, R>(
  created: Effect.Effect<ProviderInstance, E, R>,
  transcript: ReplayTranscript,
  titled: (request: ThreadTitleGenerationInput) => string,
  mcp: ClaudeReplayMcp | undefined,
  options: {
    /** Plays on a cursor its close does not check (the restart harness's). */
    readonly cutShort?: boolean;
    /** Sees every frame the adapter sends the SDK (the replay's `onOutbound`). */
    readonly onOutbound?: (frame: unknown) => void;
    readonly replayGate?: ProviderReplayGate;
    readonly claudeTemp?: string;
  } = {},
) {
  const { cutShort = false, onOutbound, replayGate, claudeTemp } = options;
  const instance = yield* created;
  // A replay with an MCP app keeps its CLI's session open after the turn, as a live CLI does, so
  // the app's calls find it running. One cut short plays on a cursor its close does not check
  // (the restart harness's, whose completeness only its caller asks).
  const adapter = yield* (
    cutShort && mcp === undefined
      ? makeClaudeRestartReplayHarness(transcript).harness.makeAdapter(transcript)
      : ClaudeReplayHarness.makeAdapter(transcript, {
          ...(mcp === undefined ? {} : { mcp, holdOpen: true }),
          ...(onOutbound === undefined ? {} : { onOutbound }),
          ...(replayGate === undefined ? {} : { replayGate }),
          ...(claudeTemp === undefined ? {} : { claudeTemp }),
        })
  ).pipe(Effect.orDie);
  return {
    ...instance,
    snapshot: snapshotAsInstalled(instance.snapshot),
    orchestrationAdapter: adapter,
    textGeneration: {
      ...instance.textGeneration,
      generateThreadTitle: (request: ThreadTitleGenerationInput) =>
        Effect.sync(() => ({ title: titled(request) })),
      generateBranchName: (request: BranchNameGenerationInput) =>
        Effect.sync(() => ({ branch: formatGeneratedBranchName(REPLAY_BRANCH, request.naming) })),
    },
  };
});

export type CodexReplayTranscript = Effect.Success<ReturnType<typeof decodeCodexReplayTranscript>>;

/** The host's own Codex driver, guarded as Claude's is. */
const hostCodexDriver = hostDriverFor('codex');

/**
 * The host's Codex driver with its orchestration adapter replaced by Codex's replay adapter
 * (`@consola/harness-codex/testing`), as `replayClaudeDriver` does Claude's, and a fixed thread
 * title.
 */
export const replayCodexDriver = (
  transcript: CodexReplayTranscript,
): AnyProviderDriver<HostDriversEnv> => ({
  ...hostCodexDriver,
  create: (input) =>
    Effect.gen(function* () {
      const instance = yield* hostCodexDriver.create(input);
      const driver = yield* makeReplayDriver(transcript);
      const adapter = yield* replayAdapter({ transcript, driver }).pipe(Effect.orDie);
      return {
        ...instance,
        snapshot: snapshotAsInstalled(instance.snapshot),
        orchestrationAdapter: adapter,
        textGeneration: {
          ...instance.textGeneration,
          generateThreadTitle: () => Effect.succeed({ title: REPLAY_TITLE }),
        },
      };
    }),
});

/**
 * `transcript` with every recorded frame waiting `paceMs` before it is emitted (`afterMs`), so a
 * turn streams for a while: a test's program reads it from `CONSOLA_TEST_REPLAY_PACE_MS`.
 */
export const pacedTranscript = (transcript: ReplayTranscript, paceMs: number): ReplayTranscript =>
  paceMs > 0
    ? {
        ...transcript,
        entries: transcript.entries.map((entry) =>
          entry.type === 'emit_inbound' ? { ...entry, afterMs: paceMs } : entry,
        ),
      }
    : transcript;

/**
 * One CLI process's share of a recording that ran the CLI more than once (`multi_turn_restart`:
 * a turn, a restart, then a turn that resumes the first one's conversation): part `n` (from 1) is
 * the entries from the `n`th `query.open` up to the next, so a host that stops between the two
 * plays each part whole.
 */
export const transcriptPart = (transcript: ReplayTranscript, part: number): ReplayTranscript => {
  const opens = transcript.entries.flatMap((entry, index) =>
    entry.type === 'expect_outbound' && entry.label?.startsWith('query.open') === true
      ? [index]
      : [],
  );
  const start = opens[part - 1];
  if (start === undefined) throw new Error(`the recording has no part ${part}`);
  return { ...transcript, entries: transcript.entries.slice(start, opens[part]) };
};

/** One of t3's recorded fixtures, as its Claude variant replays it. */
export type LoadedReplay = {
  /** The fixture's Claude variant: its model and t3's own checks of the replay. */
  readonly variant: NonNullable<(typeof ORCHESTRATOR_REPLAY_FIXTURES)[number]['providers'][number]>;
  readonly transcript: ReplayTranscript;
  /** The fixture's first message. */
  readonly text: string;
  /** Every message the fixture sends, in order (the first is `text`). */
  readonly messages: readonly string[];
  /** A git workspace of the fixture's own, with its files. */
  readonly cwd: string;
};

/** Reads the Claude variant of one of t3's fixtures and checks out its workspace. */
export const loadReplay = Effect.fn('loadReplay')(function* (name: string) {
  const fixture = ORCHESTRATOR_REPLAY_FIXTURES.find((candidate) => candidate.name === name);
  const variant = fixture?.providers.find((provider) => provider.driver === 'claudeAgent');
  const input = fixture?.buildInput();
  const messages = (input?.steps ?? []).flatMap((step) =>
    step.type === 'message' ? [step.text] : [],
  );
  const message = input?.steps.find((step) => step.type === 'message');
  if (variant === undefined || message?.type !== 'message') {
    return yield* Effect.die(new Error(`t3 has no Claude replay of ${name}`));
  }
  const recorded = yield* ProviderReplayFixtures.readReplayFixtureTranscript(
    variant.transcriptFile,
  );
  const transcript = yield* ClaudeReplayHarness.decodeTranscript(
    materializeReplayTranscriptRuntimeInstructions(recorded, {
      driver: variant.driver,
      model: variant.modelSelection.model,
    }),
  );
  const cwd = yield* checkpointWorkspace(name, input?.workspaceFiles);
  const loaded: LoadedReplay = { variant, transcript, text: message.text, messages, cwd };
  return loaded;
});

type RecordedTranscript = Parameters<typeof decodeCodexReplayTranscript>[0];

/** `transcript`, its recorded thread called `name`: Codex is told its thread's title. */
const withThreadNamed = (name: string, transcript: RecordedTranscript): RecordedTranscript => ({
  ...transcript,
  entries: transcript.entries.map((entry) => {
    if (entry.type !== 'expect_outbound' || entry.label !== 'thread/name/set') return entry;
    const frame = entry.frame as { readonly params: Record<string, unknown> };
    return { ...entry, frame: { ...frame, params: { ...frame.params, name } } };
  }),
});

/**
 * Reads the Codex variant of one of t3's fixtures, as `loadReplay` does the Claude one. Its thread
 * keeps the title a session's opens with, so its first message carries no `titleSeed`.
 */
export const loadCodexReplay = Effect.fn('loadCodexReplay')(function* (name: string) {
  const fixture = ORCHESTRATOR_REPLAY_FIXTURES.find((candidate) => candidate.name === name);
  const variant = fixture?.providers.find((provider) => provider.driver === 'codex');
  const input = fixture?.buildInput();
  const message = input?.steps.find((step) => step.type === 'message');
  if (variant === undefined || message?.type !== 'message') {
    return yield* Effect.die(new Error(`t3 has no Codex replay of ${name}`));
  }
  const recorded = yield* ProviderReplayFixtures.readReplayFixtureTranscript(
    variant.transcriptFile,
  );
  const cwd = yield* checkpointWorkspace(name, input?.workspaceFiles);
  const transcript = yield* decodeCodexReplayTranscript(
    withThreadNamed('New thread', materializeReplayTranscriptWorkspace(recorded, cwd)),
  );
  return { variant, transcript, text: message.text, cwd };
});

export const sessionSpec = (
  name: string,
  cwd: string,
  modelSelection?: ModelSelection,
): SessionSpec => ({
  sessionId: `session-sprocket-${name}`,
  harness: 'claude',
  cwd,
  ...(modelSelection === undefined ? {} : { modelSelection }),
});

/**
 * A thread's message, as t3's chat sends it: its first (`order` 1, the default), whose text seeds
 * the thread's title, or a later one.
 */
export const sendMessage = (
  spec: SessionSpec,
  text: string,
  modelSelection: ModelSelection,
  order = 1,
): OrchestrationV2Command => ({
  type: 'message.dispatch',
  createdBy: 'user',
  creationSource: 'web',
  commandId: CommandId.make(`command:${spec.sessionId}:message-${order}`),
  threadId: ThreadId.make(spec.sessionId),
  messageId: MessageId.make(`message:${spec.sessionId}:${order}`),
  text,
  ...(order === 1 ? { titleSeed: text } : {}),
  attachments: [],
  modelSelection,
  dispatchMode: { type: 'start_immediately' },
});

/**
 * Waits until the handle's snapshot satisfies `done`, reading only `snapshot()`: nothing
 * subscribes to the thread's events while it waits.
 */
export const waitForSnapshot = (
  handle: ThreadHandle,
  done: (projection: OrchestrationV2ThreadProjection) => boolean,
  timeout: Duration.Input = Duration.seconds(30),
) =>
  Effect.gen(function* () {
    while (!done(handle.snapshot())) yield* Effect.sleep(Duration.millis(10));
    return handle.snapshot();
  }).pipe(
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () => {
        const { runs, turnItems } = handle.snapshot();
        const seen = `runs ${runs.map((run) => run.status)}, items ${turnItems.map((item) => (item.type === 'error' ? `error: ${item.failure.message}` : item.type))}`;
        return Effect.die(new Error(`the snapshot never got there: ${seen}`));
      },
    }),
  );

export const statuses = (projection: OrchestrationV2ThreadProjection) =>
  projection.runs.map((candidate) => candidate.status);
