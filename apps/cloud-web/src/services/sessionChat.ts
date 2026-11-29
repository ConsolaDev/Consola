import { EnvironmentId, ThreadId } from '@consola/conversation';
import type { ModelSelection } from '@consola/conversation';
import {
  ConnectionBlockedError,
  ConnectionTransientError,
  Connectivity,
  EnvironmentSupervisor,
  HostConnection,
  HostConnectionTarget,
  Wakeups,
} from '@consola/conversation-client/connection';
import type {
  ConnectionAttemptError,
  PassProvider,
  SupervisorConnectionState,
} from '@consola/conversation-client/connection';
import { errorDisplayMessage } from '@consola/conversation-client/errors';
import { composerCommand } from '@consola/conversation-client/operations';
import { mcpAppCommand } from '@consola/conversation-client/state/mcp-apps';
import type {
  McpAppCommand,
  McpAppCommandAnswers,
} from '@consola/conversation-client/state/mcp-apps';
import type { ComposerCommand } from '@consola/conversation-client/operations';
import { HOST_WS_METHODS, subscribe } from '@consola/conversation-client/rpc';
import type { HostConfigStreamEvent } from '@consola/conversation-client/rpc';
import {
  ConversationRecordReadError,
  openLiveConversation,
} from '@consola/conversation-client/state/conversation';
import type {
  Conversation,
  ConversationRecordSource,
  ConversationState,
} from '@consola/conversation-client/state/conversation';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Socket from 'effect/socket/Socket';
import type { CloudSessionPass, PassAnswer } from '../domain/cloudSession';
import { CHAT_UNREACHABLE_WORDS, messageForPassAnswer } from '../domain/cloudSessionMessages';
import { messageForRefusal } from '../domain/refusal';
import { throughGateway } from '../domain/sessionChat';
import type { ChatConnection, ModelChoice } from '../domain/sessionChat';
import type { ApiOptions } from './api';
import { createCloudSessionsService } from './cloudSessions';
import { UNAVAILABLE, workspaceCalls } from './workspaceCalls';

/*
 * A running session's chat: the one connection to its host, through `@consola/conversation-client`,
 * which `ui/SessionChat.tsx` draws with `@consola/conversation-ui` and never touches itself.
 *
 * It signs in with the pass the page asked for as it read the session running, at the address
 * that pass names (the session gateway's unless its `via` says the host's own, `throughGateway`),
 * and asks the API for a new one each time the client wants one (renewal, a refused ticket, a
 * reconnect), only while the session runs.
 * It follows the session's thread (`openLiveConversation`), runs the composer's commands through
 * it, and reads the host's models for the page's picker. The client reaches the host itself, with
 * the page's `WebSocket` and `fetch` (Effect's `Socket` and `FetchHttpClient`): the host is not
 * the API, whose calls (the pass, the record) still go through `createApi`'s typed client.
 *
 * What it hands the page is the client's own state (`ConversationState`), since
 * `@consola/conversation-ui` draws exactly that, beside the connection, in domain words.
 */

type Workspace = { id: string };

/** How the client names the host in its sentences ("This session did not respond…"). */
export const CHAT_HOST_LABEL = 'This session';

/** What the page draws: the conversation, how its connection stands, and the models on offer. */
export type SessionChatView = {
  /** The conversation as the client holds it, drawn as it is; null until it is opened. */
  readonly conversation: ConversationState | null;
  readonly connection: ChatConnection;
  /** The models the session's harness offers on its host, for the next message. */
  readonly models: readonly ModelChoice[];
  /** The model the thread runs on, once it is loaded. */
  readonly threadModel: string | null;
};

export type SessionChat = {
  /** The view now: the same object until something in it changes. */
  readonly view: () => SessionChatView;
  /** Calls `onChange` after each change of the view; answers the way to stop. */
  readonly subscribe: (onChange: () => void) => () => void;
  /** The composer's runner: one of its commands, run on the host through the conversation. */
  readonly runCommand: (command: ComposerCommand) => Promise<{ readonly sequence: number }>;
  /**
   * An MCP app's runner (42.45, CON-213): one of an app's commands, run on the host through the
   * conversation as the composer's are, so an ended conversation runs none.
   */
  readonly runAppCommand: <C extends McpAppCommand>(
    command: C,
  ) => Promise<McpAppCommandAnswers[C['type']]>;
  /** The selection for a model the picker offers, by its slug; undefined for one it does not. */
  readonly modelSelection: (slug: string) => ModelSelection | undefined;
  /** Tries to connect again now: the person's Try again, for a connection that is blocked. */
  readonly retry: () => void;
  /** Lets the host go: the socket closes, and no pass is asked for again. */
  readonly close: () => void;
};

export type SessionChatOptions = {
  /** The pass the page asked for as it read the session running, and where its host is. */
  first: CloudSessionPass;
  /** Whether the page may ask for another pass: only while the session runs (`shouldRenewPass`). */
  mayRenew: () => boolean;
  /** The API has no pass for the session: it may have ended, so the page reads it now. */
  onNoPass: () => void;
  /** Where the API's calls go: a test's `fetch` and address. */
  api?: ApiOptions;
};

const CONNECTING: ChatConnection = { kind: 'connecting' };
const CONNECTED: ChatConnection = { kind: 'connected' };

/** The failure the client is handed for an answer that gave no pass, in the page's words. */
export function passFailureOf(
  answer: Exclude<PassAnswer, { kind: 'issued' }>,
): ConnectionAttemptError {
  const detail = messageForPassAnswer(answer);
  switch (answer.kind) {
    // The session ended, or its host has not said its address yet: the page reads it again.
    case 'not-found':
      return new ConnectionTransientError({ reason: 'session-pending', detail });
    case 'signed-out':
      return new ConnectionBlockedError({ reason: 'authentication', detail });
    case 'switched':
      return new ConnectionBlockedError({ reason: 'permission', detail });
    case 'no-runner':
    case 'unavailable':
      return new ConnectionTransientError({ reason: 'remote-unavailable', detail });
  }
}

/**
 * Where the client gets its passes: the one the page already holds, once, then the API's pass
 * route each time (`ask`), while `mayRenew` says the session runs. An answer of none tells the
 * page (`onNoPass`), so it reads the session at once instead of at its poll's pace.
 */
export function passProviderOf(
  first: string,
  ask: () => Promise<PassAnswer>,
  options: Pick<SessionChatOptions, 'mayRenew' | 'onNoPass'>,
): PassProvider {
  let held: string | null = first;
  const none = (answer: Exclude<PassAnswer, { kind: 'issued' }>) => {
    if (answer.kind === 'not-found') options.onNoPass();
    return Effect.fail(passFailureOf(answer));
  };
  return Effect.suspend(() => {
    if (held !== null) {
      const pass = held;
      held = null;
      return Effect.succeed(pass);
    }
    if (!options.mayRenew()) return none({ kind: 'not-found' });
    return Effect.tryPromise({ try: ask, catch: () => passFailureOf(UNAVAILABLE) }).pipe(
      Effect.flatMap((answer) =>
        answer.kind === 'issued' ? Effect.succeed(answer.pass.pass) : none(answer),
      ),
    );
  });
}

/**
 * Where the client reads the session's record once it has ended: the API's record route, its
 * answer handed in as the typed client gives it, so a change to the route the client's port does
 * not take fails this app's typecheck. A read that gets no answer fails in the page's words.
 */
export function recordSourceOf(
  workspace: Workspace,
  sessionId: string,
  options: ApiOptions = {},
): ConversationRecordSource {
  const onWorkspace = workspaceCalls(options);
  const failed = (message: string) => new ConversationRecordReadError({ message });
  return {
    read: Effect.tryPromise({
      try: () =>
        onWorkspace(workspace.id, (api) =>
          api.GET('/api/cloud-sessions/{sessionId}/record', { params: { path: { sessionId } } }),
        ),
      catch: () => failed(messageForRefusal(UNAVAILABLE)),
    }).pipe(
      Effect.flatMap((answer) => {
        if ('kind' in answer) return Effect.fail(failed(messageForRefusal(answer)));
        if (answer.response.status === 200 && answer.data !== undefined) {
          return Effect.succeed(answer.data);
        }
        return Effect.fail(failed(messageForRefusal(UNAVAILABLE)));
      }),
    ),
  };
}

/** How the connection stands, in the page's terms, from the client's supervisor. */
export function connectionOf(state: SupervisorConnectionState): ChatConnection {
  const words = () => errorDisplayMessage(state.lastFailure) ?? CHAT_UNREACHABLE_WORDS;
  switch (state.phase) {
    case 'connected':
      return CONNECTED;
    case 'blocked':
      return { kind: 'blocked', words: words() };
    case 'backoff':
      return { kind: 'retrying', words: words() };
    default:
      // A first attempt, or one after a failure, whose words stay until it is up.
      return state.lastFailure === null ? CONNECTING : { kind: 'retrying', words: words() };
  }
}

type HostProviders = Extract<
  HostConfigStreamEvent,
  { type: 'providerStatuses' }
>['payload']['providers'];

/** The providers a config event says the host has now, or undefined when it says nothing of them. */
function providersIn(event: HostConfigStreamEvent): HostProviders | undefined {
  if (event.type === 'snapshot') return event.config.providers;
  if (event.type === 'providerStatuses') return event.payload.providers;
  return undefined;
}

/** The models the thread's own harness offers: a session's harness is fixed, so no other's. */
export function modelsOf(
  providers: HostProviders,
  instanceId: string | undefined,
): readonly ModelChoice[] {
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  return provider?.models.map((model) => ({ slug: model.slug, name: model.name })) ?? [];
}

/**
 * Opens a running session's chat: the client's layers over the page's `WebSocket`, `fetch` and
 * `crypto` (a command's id), in a runtime of its own that `close` ends.
 */
export function openSessionChat(
  workspace: Workspace,
  sessionId: string,
  options: SessionChatOptions,
): SessionChat {
  const { first } = options;
  const sessions = createCloudSessionsService(options.api);
  const pass = passProviderOf(first.pass, () => sessions.issuePass(workspace, sessionId), options);
  const runtime = ManagedRuntime.make(
    EnvironmentSupervisor.layer(
      new HostConnectionTarget({
        environmentId: EnvironmentId.make(sessionId),
        label: CHAT_HOST_LABEL,
      }),
    ).pipe(
      Layer.provide(
        HostConnection.layerWebSocket({
          httpBaseUrl: first.hostUrl,
          gateway: throughGateway(first),
          pass,
        }),
      ),
      Layer.provide(
        Layer.mergeAll(
          Connectivity.layerUnknown,
          Wakeups.layerNone,
          Socket.layerWebSocketConstructorGlobal,
          FetchHttpClient.layer,
        ),
      ),
      Layer.provideMerge(SecureRandom.layerWebCrypto),
    ),
  );

  let view: SessionChatView = {
    conversation: null,
    connection: CONNECTING,
    models: [],
    threadModel: null,
  };
  let providers: HostProviders = [];
  const listeners = new Set<() => void>();
  let closed = false;

  const show = (next: Partial<SessionChatView>) => {
    if (closed) return;
    view = { ...view, ...next };
    for (const listener of listeners) listener();
  };
  const thread = () => view.conversation?.stream.projection?.thread;
  const showModels = () => show({ models: modelsOf(providers, thread()?.providerInstanceId) });

  // A failure is logged as it first shows, and again only once it says something else: the
  // client's words, which hold no pass and no address.
  let logged: string | null = null;
  const onConnection = (state: SupervisorConnectionState) => {
    const connection = connectionOf(state);
    if (connection.kind === 'retrying' || connection.kind === 'blocked') {
      const line = `A session's chat could not connect (${connection.kind}): ${connection.words}`;
      if (line !== logged) console.warn(line);
      logged = line;
    } else if (connection.kind === 'connected') {
      logged = null;
    }
    if (connection.kind !== view.connection.kind || !sameWords(connection, view.connection)) {
      show({ connection });
    }
  };

  let opened: (conversation: Conversation) => void = () => {};
  let refused: (reason: Error) => void = () => {};
  const conversation = new Promise<Conversation>((resolve, reject) => {
    opened = resolve;
    refused = reject;
  });
  // A command sent before the conversation opened, or after the chat closed, fails, not hangs.
  conversation.catch(() => {});

  runtime.runFork(
    Effect.gen(function* () {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      yield* SubscriptionRef.changes(supervisor.state).pipe(
        Stream.runForEach((state) => Effect.sync(() => onConnection(state))),
        Effect.forkScoped,
      );
      yield* subscribe(HOST_WS_METHODS.subscribeServerConfig, {}).pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            const next = providersIn(event);
            if (next === undefined) return;
            providers = next;
            showModels();
          }),
        ),
        Effect.ignore,
        Effect.forkScoped,
      );
      const live = yield* openLiveConversation(ThreadId.make(sessionId), {
        source: recordSourceOf(workspace, sessionId, options.api),
      });
      opened(live);
      yield* SubscriptionRef.changes(live.state).pipe(
        Stream.runForEach((state) =>
          Effect.sync(() => {
            const before = thread();
            show({
              conversation: state,
              threadModel: state.stream.projection?.thread.modelSelection.model ?? null,
            });
            if (thread()?.providerInstanceId !== before?.providerInstanceId) showModels();
          }),
        ),
      );
    }).pipe(Effect.scoped),
  );

  return {
    view: () => view,
    subscribe(onChange) {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    runCommand: (command) =>
      closed
        ? Promise.reject(new Error('The chat was closed.'))
        : conversation.then((live) => runtime.runPromise(live.command(composerCommand(command)))),
    runAppCommand: (command) =>
      closed
        ? Promise.reject(new Error('The chat was closed.'))
        : conversation.then((live) => runtime.runPromise(live.command(mcpAppCommand(command)))),
    modelSelection(slug) {
      const current = thread();
      if (current === undefined) return undefined;
      if (current.modelSelection.model === slug) return current.modelSelection;
      const provider = providers.find((each) => each.instanceId === current.providerInstanceId);
      const model = provider?.models.find((each) => each.slug === slug);
      return provider && model ? { instanceId: provider.instanceId, model: model.slug } : undefined;
    },
    retry() {
      if (closed) return;
      runtime.runFork(
        Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          yield* supervisor.retryNow;
        }),
      );
    },
    close() {
      if (closed) return;
      closed = true;
      listeners.clear();
      refused(new Error('The chat was closed.'));
      void runtime.dispose();
    },
  };
}

function sameWords(a: ChatConnection, b: ChatConnection): boolean {
  return ('words' in a ? a.words : null) === ('words' in b ? b.words : null);
}
