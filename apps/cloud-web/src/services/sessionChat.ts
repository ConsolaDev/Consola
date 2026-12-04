import { EnvironmentId, ThreadId } from '@consola/conversation';
import type { ModelSelection, RuntimeMode } from '@consola/conversation';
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
import { makeSideChatStarter } from '@consola/conversation-client/operations/side-chat';
import type {
  SideChatMessage,
  SideChatStart,
} from '@consola/conversation-client/operations/side-chat';
import { followSideChats } from '@consola/conversation-client/state/side-chats';
import type { SessionSideChat } from '@consola/conversation-client/state/side-chats';
import { followThread } from '@consola/conversation-client/state/thread';
import type { ConversationThreadState } from '@consola/conversation-client/state/thread';
import type { ComposerPathEntry } from '@consola/conversation-client/composer-menu';
import { makeItemSource } from '@consola/conversation-client/state/item-source';
import type { ItemSource, ItemSourceApp } from '@consola/conversation-client/state/item-source';
import {
  EMPTY_COMPOSER_CATALOG,
  makeSessionComposerCatalog,
  searchComposerPaths,
} from '@consola/conversation-client/state/composer-catalog';
import type {
  ComposerCatalog,
  ComposerCatalogKeeper,
} from '@consola/conversation-client/state/composer-catalog';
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
  openStoredConversation,
} from '@consola/conversation-client/state/conversation';
import type {
  Conversation,
  ConversationRecordSource,
  ConversationState,
} from '@consola/conversation-client/state/conversation';
import * as DateTime from 'effect/DateTime';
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
import { recordNoticeOf, throughGateway } from '../domain/sessionChat';
import type { ThreadFacts } from '../domain/runFacts';
import type { ChatConnection, RecordNotice } from '../domain/sessionChat';
import type { ApiOptions } from './api';
import { createCloudSessionsService } from './cloudSessions';
import { threadFactsOf } from './threadFacts';
import { UNAVAILABLE, workspaceCalls } from './workspaceCalls';

/*
 * A session's chat: the one connection to its host while it runs, through
 * `@consola/conversation-client`, and its conversation read from the record the API keeps once it
 * has ended, which `ui/SessionChat.tsx` draws with `@consola/conversation-ui` and never touches
 * itself.
 *
 * It signs in with the pass the page asked for as it read the session running, at the address
 * that pass names (the session gateway's unless its `via` says the host's own, `throughGateway`),
 * and asks the API for a new one each time the client wants one (renewal, a refused ticket, a
 * reconnect), only while the session runs.
 * It follows the session's thread (`openLiveConversation`), runs the composer's commands through
 * it, and reads the host's provider list for the page's model picker: the thread's own provider,
 * since a session keeps its harness. The client reaches the host itself, with
 * the page's `WebSocket` and `fetch` (Effect's `Socket` and `FetchHttpClient`): the host is not
 * the API, whose calls (the pass, the record) still go through `createApi`'s typed client.
 *
 * Once the page reads the session ended (`ended`), the host is let go and the same conversation
 * is read from the session's record, which replaces what was seen live once it is sealed and
 * holds as much: the conversation on screen stays as it was. A session that had ended before the
 * page held its chat is read from its record alone (`openStoredSessionChat`), with no host, no
 * pass and no connection.
 *
 * What a row shows once it is opened (a command's output, an edit's change, an image) is read
 * over the same connection while the session runs (`itemSource`). The record keeps none of it, so
 * an ended session has no source and its opened rows say the output was not kept.
 *
 * What it hands the page is the client's own state (`ConversationState`), since
 * `@consola/conversation-ui` draws exactly that, beside the connection and where the record
 * stands, in domain words.
 */

type Workspace = { id: string };

/** How the client names the host in its sentences ("This session did not respond…"). */
export const CHAT_HOST_LABEL = 'This session';

/** What the page draws: the conversation, how its connection stands, and the models on offer. */
export type SessionChatView = {
  /** The conversation as the client holds it, drawn as it is; null until it is opened. */
  readonly conversation: ConversationState | null;
  readonly connection: ChatConnection;
  /** Where the ended session's record stands, in words; null while it runs, or once it shows whole. */
  readonly record: RecordNotice | null;
  /**
   * The thread's own provider as its host lists it (its models, their thinking levels), for the
   * next message: a session keeps its harness, so no other. Null until both are known.
   */
  readonly provider: HostProvider | null;
  /** What the thread runs on, once it is loaded: its model, with its options (a thinking level). */
  readonly threadModel: ModelSelection | null;
  /**
   * The thread's access mode, once it is loaded; the session host offers no way to change it
   * (a cloud session's mode is not set in its chat).
   */
  readonly runtimeMode: RuntimeMode | null;
  /**
   * What the thread says of how it ran, once it is loaded, live or from its record: the same
   * object until something in it changes, which a reply streaming does not.
   */
  readonly facts: ThreadFacts | null;
  /**
   * Reads what an opened row shows, of the session's thread and its side chats, while the session
   * runs; null once it ended. It follows a command's output as it runs once the host's config
   * says it streams one.
   */
  readonly itemSource: ItemSource | null;
  /** The sandbox's folder the session works in, as its host's config says; null until then. */
  readonly workspaceRoot: string | null;
  /**
   * What the composer's `/` and `$` menus list for the session's folder (CON-262): its commands
   * and skills, kept fresh by `conversation-client`'s composer catalog on the thread's provider.
   */
  readonly composerCatalog: ComposerCatalog;
  /** The host starts a fresh context in the same thread (`/clear`): its config says so. */
  readonly freshContext: boolean;
  /**
   * Whether the host offers side chats (`/side` and `/btw`, CON-262): its config says so (an
   * agent run's does not). Null until its config has come; false once the session has ended.
   */
  readonly sideChatsOffered: boolean | null;
  /** The session's side chats, oldest first, as its host lists them. */
  readonly sideChats: readonly SessionSideChat[];
  /** The side chat the panel beside the chat shows, or null for none chosen. */
  readonly selectedSideChat: ThreadId | null;
};

/** One side chat's thread as the page follows it (`SessionChat.sideChat`). */
export type SideChatFollow = {
  /** Its thread now: null until the follower has a state. */
  readonly view: () => ConversationThreadState | null;
  /** Calls `onChange` after each change; answers the way to stop. */
  readonly subscribe: (onChange: () => void) => () => void;
};

/** A side chat the page does not follow: an ended session's, or none chosen. */
export const NO_SIDE_CHAT: SideChatFollow = { view: () => null, subscribe: () => () => {} };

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
  /**
   * What the next message carries for the person's pick: the pick on the thread's own instance,
   * of a model its provider lists, with only the options that model offers (its thinking level,
   * with a value it takes); undefined for any other pick, or before the thread and its provider
   * are known.
   */
  readonly modelSelection: (picked: ModelSelection) => ModelSelection | undefined;
  /** The composer's catalog looks again: a scan when the folder's is missing or stale. */
  readonly checkComposerCatalog: () => void;
  /** The composer's catalog scans the folder again (after `/reload-skills`). */
  readonly reloadComposerCatalog: () => void;
  /** The session folder's files and folders for the `@` menu (120 ms after the query). */
  readonly searchComposerPaths: (
    query: string,
    signal: AbortSignal,
  ) => Promise<readonly ComposerPathEntry[]>;
  /** Tries to connect again now: the person's Try again, for a connection that is blocked. */
  readonly retry: () => void;
  /** Follows the thread again now: the person's Try again, for a thread the host refused. */
  readonly followAgain: () => void;
  /**
   * Says the session has ended (the page read it so): the host is let go, no pass is asked for
   * again, and the conversation stays open, read from its record until that is sealed or the
   * client's grace passes. Only the first call counts.
   */
  readonly ended: () => void;
  /** Reads the record again now: the person's Try again, once the session has ended. */
  readonly readRecordNow: () => void;
  /**
   * Starts a side chat of the session's thread (`/side`, `/btw`): with `message`, or empty
   * without, in `runtimeMode`, on `modelSelection` when given. One at a time; once started it is
   * the one the panel shows.
   */
  readonly startSideChat: (input: {
    readonly message: SideChatMessage | undefined;
    readonly runtimeMode: RuntimeMode;
    readonly modelSelection: ModelSelection | undefined;
  }) => Promise<SideChatStart>;
  /** Chooses the side chat the panel shows. */
  readonly selectSideChat: (threadId: ThreadId) => void;
  /** One side chat's thread, followed over the chat's connection from the first ask on. */
  readonly sideChat: (threadId: ThreadId) => SideChatFollow;
  /** Lets the conversation go: the socket closes, the record's reads stop, and no pass is asked for. */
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

/** What refuses anything asked of a chat the page closed. */
const CLOSED_WORDS = 'The chat was closed.';

const CONNECTING: ChatConnection = { kind: 'connecting' };
const CONNECTED: ChatConnection = { kind: 'connected' };
const NO_CONNECTION: ChatConnection = { kind: 'none' };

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

/** A provider instance as the session's host lists it: its models, and what each offers. */
export type HostProvider = HostProviders[number];

/** The providers a config event says the host has now, or undefined when it says nothing of them. */
function providersIn(event: HostConfigStreamEvent): HostProviders | undefined {
  if (event.type === 'snapshot') return event.config.providers;
  if (event.type === 'providerStatuses') return event.payload.providers;
  return undefined;
}

/**
 * The thread's own provider among those the host lists, with models to offer: a session's harness
 * is fixed, so never another's. Null before the thread is loaded, or for an instance the host
 * does not list.
 */
export function providerOf(
  providers: HostProviders,
  instanceId: string | undefined,
): HostProvider | null {
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  return provider !== undefined && provider.models.length > 0 ? provider : null;
}

/**
 * What the next message carries for `picked` (`SessionChat.modelSelection`): only on `provider`
 * (the thread's own), of a model it lists, with the options that model offers, each with a value
 * it takes; undefined otherwise.
 */
export function selectionToSend(
  provider: HostProvider | null,
  picked: ModelSelection,
): ModelSelection | undefined {
  if (provider === null || picked.instanceId !== provider.instanceId) return undefined;
  const model = provider.models.find((each) => each.slug === picked.model);
  if (model === undefined) return undefined;
  const descriptors = model.capabilities?.optionDescriptors ?? [];
  const options = (picked.options ?? []).filter((option) => {
    const descriptor = descriptors.find((each) => each.id === option.id);
    if (descriptor === undefined) return false;
    return descriptor.type === 'select'
      ? descriptor.options.some((choice) => choice.id === option.value)
      : typeof option.value === 'boolean';
  });
  return options.length > 0
    ? { instanceId: provider.instanceId, model: model.slug, options }
    : { instanceId: provider.instanceId, model: model.slug };
}

/** What both kinds of chat hold: the view and who listens to it, and the conversation once open. */
function chatHolder(first: SessionChatView) {
  let view = first;
  const listeners = new Set<() => void>();
  let closed = false;
  let opened: (conversation: Conversation) => void = () => {};
  let refused: (reason: Error) => void = () => {};
  const conversation = new Promise<Conversation>((resolve, reject) => {
    opened = resolve;
    refused = reject;
  });
  // A command sent before the conversation opened, or after the chat closed, fails, not hangs.
  conversation.catch(() => {});
  return {
    view: () => view,
    show(next: Partial<SessionChatView>) {
      if (closed) return;
      view = { ...view, ...next };
      for (const listener of listeners) listener();
    },
    subscribe(onChange: () => void) {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    conversation,
    opened: (open: Conversation) => opened(open),
    isClosed: () => closed,
    close() {
      closed = true;
      listeners.clear();
      refused(new Error(CLOSED_WORDS));
    },
  };
}

type ChatHolder = ReturnType<typeof chatHolder>;

/**
 * What the view shows of a conversation's state: it, its model and access mode, how it ran, and its
 * record's standing. `facts` are those shown before, kept while they say the same.
 */
function shownOf(
  state: ConversationState,
  facts: ThreadFacts | null,
): Pick<SessionChatView, 'conversation' | 'record' | 'threadModel' | 'runtimeMode' | 'facts'> {
  const projection = state.stream.projection;
  const thread = projection?.thread;
  const read = projection ? threadFactsOf(projection) : null;
  return {
    conversation: state,
    record: recordNoticeOf(state.record, state.projectionFrom),
    threadModel: thread?.modelSelection ?? null,
    runtimeMode: thread?.runtimeMode ?? null,
    facts: JSON.stringify(read) === JSON.stringify(facts) ? facts : read,
  };
}

/** Runs one of the conversation's own effects once it is open, unless the chat has closed. */
function onceOpen<R>(
  holder: ChatHolder,
  runtime: ManagedRuntime.ManagedRuntime<R, never>,
  effect: (conversation: Conversation) => Effect.Effect<void>,
): void {
  if (holder.isClosed()) return;
  void holder.conversation
    .then((open) => (holder.isClosed() ? undefined : runtime.runPromise(effect(open))))
    .catch(() => {});
}

/** One of the composer's commands, run through the conversation, which refuses it once ended. */
function runThrough<R>(
  holder: ChatHolder,
  runtime: ManagedRuntime.ManagedRuntime<R | SecureRandom.SecureRandom, never>,
  command: ComposerCommand,
): Promise<{ readonly sequence: number }> {
  if (holder.isClosed()) return Promise.reject(new Error(CLOSED_WORDS));
  return holder.conversation.then((open) =>
    runtime.runPromise(open.command(composerCommand(command))),
  );
}

/**
 * One of an MCP app's commands (42.45, CON-213), run through the conversation as the composer's
 * are, so an ended conversation refuses it in its own words.
 */
function runAppThrough<R, C extends McpAppCommand>(
  holder: ChatHolder,
  runtime: ManagedRuntime.ManagedRuntime<R | SecureRandom.SecureRandom, never>,
  command: C,
): Promise<McpAppCommandAnswers[C['type']]> {
  if (holder.isClosed()) return Promise.reject(new Error(CLOSED_WORDS));
  return holder.conversation.then((open) =>
    runtime.runPromise(open.command(mcpAppCommand(command))),
  );
}

/**
 * Opens a running session's chat: the client's layers over the page's `WebSocket`, `fetch` and
 * `crypto` (a command's id), in a runtime of its own that `close` ends. Once the page reads the
 * session ended it says so (`ended`): the host is let go, no pass is asked for again, and the
 * conversation stays open, read from its record and switched to it once it is sealed.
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

  const holder = chatHolder({
    conversation: null,
    connection: CONNECTING,
    record: null,
    provider: null,
    threadModel: null,
    runtimeMode: null,
    facts: null,
    itemSource: null,
    workspaceRoot: null,
    composerCatalog: EMPTY_COMPOSER_CATALOG,
    freshContext: false,
    sideChatsOffered: null,
    sideChats: [],
    selectedSideChat: null,
  });
  const { show } = holder;
  const itemSourceApp: ItemSourceApp = {
    conversation: holder.conversation,
    run: (effect, options) =>
      holder.isClosed()
        ? Promise.reject(new Error(CLOSED_WORDS))
        : runtime.runPromise(effect, options),
  };
  const itemSource = makeItemSource(itemSourceApp, { commandOutput: false });
  const streamingItemSource = makeItemSource(itemSourceApp, { commandOutput: true });
  show({ itemSource });
  let providers: HostProviders = [];
  let catalog: ComposerCatalogKeeper | null = null;
  const sideChatStarter = makeSideChatStarter();
  const sideChatFollows = new Map<string, SideChatFollow>();
  // Once the page said the session ended there is no host left, and the connection says nothing.
  let ended = false;
  const thread = () => holder.view().conversation?.stream.projection?.thread;
  const showModels = () => {
    const provider = providerOf(providers, thread()?.providerInstanceId);
    if (provider !== holder.view().provider) show({ provider });
    // The composer's catalog follows the thread's provider as the host lists it.
    if (catalog !== null && !holder.isClosed() && !ended) {
      runtime.runFork(catalog.provider(provider));
    }
  };

  // A failure is logged as it first shows, and again only once it says something else: the
  // client's words, which hold no pass and no address.
  let logged: string | null = null;
  const onConnection = (state: SupervisorConnectionState) => {
    if (ended) return;
    const connection = connectionOf(state);
    if (connection.kind === 'retrying' || connection.kind === 'blocked') {
      const line = `A session's chat could not connect (${connection.kind}): ${connection.words}`;
      if (line !== logged) console.warn(line);
      logged = line;
    } else if (connection.kind === 'connected') {
      logged = null;
    }
    const shown = holder.view().connection;
    if (connection.kind !== shown.kind || !sameWords(connection, shown)) show({ connection });
  };

  runtime.runFork(
    Effect.gen(function* () {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      yield* SubscriptionRef.changes(supervisor.state).pipe(
        Stream.runForEach((state) => Effect.sync(() => onConnection(state))),
        Effect.forkScoped,
      );
      catalog = yield* makeSessionComposerCatalog();
      yield* SubscriptionRef.changes(catalog.catalog).pipe(
        Stream.runForEach((composerCatalog) => Effect.sync(() => show({ composerCatalog }))),
        Effect.forkScoped,
      );
      yield* subscribe(HOST_WS_METHODS.subscribeServerConfig, {}).pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if (event.type === 'snapshot') {
              const capabilities = event.config.environment.capabilities;
              const freshContext = capabilities?.freshContext === true;
              if (freshContext !== holder.view().freshContext) show({ freshContext });
              const sideChatsOffered = capabilities?.sideChats === true;
              if (sideChatsOffered !== holder.view().sideChatsOffered) show({ sideChatsOffered });
              const source =
                capabilities?.commandOutputStreaming === true ? streamingItemSource : itemSource;
              if (!ended && source !== holder.view().itemSource) show({ itemSource: source });
              const workspaceRoot = event.config.cwd;
              if (workspaceRoot !== holder.view().workspaceRoot) show({ workspaceRoot });
            }
            const next = providersIn(event);
            if (next === undefined) return;
            providers = next;
            showModels();
          }),
        ),
        Effect.ignore,
        Effect.forkScoped,
      );
      const sideChats = yield* followSideChats();
      yield* SubscriptionRef.changes(sideChats.sideChats).pipe(
        Stream.runForEach((listed) => Effect.sync(() => show({ sideChats: listed }))),
        Effect.forkScoped,
      );
      const live = yield* openLiveConversation(ThreadId.make(sessionId), {
        source: recordSourceOf(workspace, sessionId, options.api),
      });
      holder.opened(live);
      yield* SubscriptionRef.changes(live.state).pipe(
        Stream.runForEach((state) =>
          Effect.sync(() => {
            const before = thread();
            show(shownOf(state, holder.view().facts));
            if (thread()?.providerInstanceId !== before?.providerInstanceId) showModels();
          }),
        ),
      );
    }).pipe(Effect.scoped),
  );

  return {
    view: holder.view,
    subscribe: holder.subscribe,
    runCommand: (command) => runThrough(holder, runtime, command),
    runAppCommand: (command) => runAppThrough(holder, runtime, command),
    modelSelection: (picked) =>
      thread() === undefined ? undefined : selectionToSend(holder.view().provider, picked),
    checkComposerCatalog() {
      if (catalog !== null && !holder.isClosed() && !ended) runtime.runFork(catalog.check);
    },
    reloadComposerCatalog() {
      if (catalog !== null && !holder.isClosed() && !ended) runtime.runFork(catalog.reload);
    },
    searchComposerPaths(query, signal) {
      if (holder.isClosed() || ended) return Promise.resolve([]);
      return runtime
        .runPromise(searchComposerPaths(query), { signal })
        .then((answer) => answer.entries);
    },
    retry() {
      if (holder.isClosed() || ended) return;
      runtime.runFork(
        Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          yield* supervisor.retryNow;
        }),
      );
    },
    followAgain: () => onceOpen(holder, runtime, (live) => live.followAgain),
    async startSideChat({ message, runtimeMode, modelSelection }) {
      if (holder.isClosed() || ended) {
        return { started: false, reason: 'This session has ended: it starts no side chat.' };
      }
      // A conversation that has ended starts none, and says so in its words.
      const started: SideChatStart = await holder.conversation
        .then((open) =>
          runtime.runPromise(
            open.command(
              sideChatStarter.start({
                sourceThreadId: ThreadId.make(sessionId),
                runtimeMode,
                modelSelection,
                message,
              }),
            ),
          ),
        )
        .catch((error: unknown) => ({
          started: false,
          reason: errorDisplayMessage(error) ?? 'Could not start a side chat.',
        }));
      if (started.started) show({ selectedSideChat: started.threadId });
      return started;
    },
    selectSideChat(threadId) {
      if (threadId !== holder.view().selectedSideChat) show({ selectedSideChat: threadId });
    },
    sideChat(threadId) {
      const known = sideChatFollows.get(threadId);
      if (known !== undefined) return known;
      if (holder.isClosed() || ended) return NO_SIDE_CHAT;
      let state: ConversationThreadState | null = null;
      const listeners = new Set<() => void>();
      runtime.runFork(
        Effect.gen(function* () {
          const followed = yield* followThread(threadId);
          yield* SubscriptionRef.changes(followed.state).pipe(
            Stream.runForEach((next) =>
              Effect.sync(() => {
                state = next;
                for (const listener of listeners) listener();
              }),
            ),
          );
        }).pipe(Effect.scoped),
      );
      const follow: SideChatFollow = {
        view: () => state,
        subscribe(onChange) {
          listeners.add(onChange);
          return () => {
            listeners.delete(onChange);
          };
        },
      };
      sideChatFollows.set(threadId, follow);
      return follow;
    },
    ended() {
      if (holder.isClosed() || ended) return;
      ended = true;
      // The host is gone: its side chats can be neither started nor followed. The ended
      // session's record keeps its own thread alone, and no output: no row is read any more.
      show({ connection: NO_CONNECTION, sideChatsOffered: false, itemSource: null });
      onceOpen(holder, runtime, (live) => live.ended);
    },
    readRecordNow: () => onceOpen(holder, runtime, (live) => live.readRecordNow),
    close() {
      if (holder.isClosed()) return;
      holder.close();
      void runtime.dispose();
    },
  };
}

export type StoredSessionChatOptions = {
  /** When the session ended, in the API's epoch seconds; null when it gave none. */
  endedAt: number | null;
  /** Where the API's calls go: a test's `fetch` and address. */
  api?: ApiOptions;
};

/**
 * Opens the chat of a session that had ended before the page held one: no host, no pass and no
 * connection, only its conversation, read from the record the API keeps
 * (`openStoredConversation`) for the client's grace from the session's end. It takes no command.
 * A session the API gives no end time counts the grace from now.
 */
export function openStoredSessionChat(
  workspace: Workspace,
  sessionId: string,
  options: StoredSessionChatOptions,
): SessionChat {
  // A command's id is the page's `crypto`'s, though the conversation refuses every command.
  const runtime = ManagedRuntime.make(SecureRandom.layerWebCrypto);
  const holder = chatHolder({
    conversation: null,
    connection: NO_CONNECTION,
    record: null,
    provider: null,
    threadModel: null,
    runtimeMode: null,
    facts: null,
    // The record keeps no output, and no host says the sandbox's folder.
    itemSource: null,
    workspaceRoot: null,
    composerCatalog: EMPTY_COMPOSER_CATALOG,
    freshContext: false,
    sideChatsOffered: false,
    sideChats: [],
    selectedSideChat: null,
  });
  const endedAt = DateTime.makeUnsafe(
    options.endedAt === null ? Date.now() : options.endedAt * 1000,
  );

  runtime.runFork(
    Effect.gen(function* () {
      const stored = yield* openStoredConversation(ThreadId.make(sessionId), {
        source: recordSourceOf(workspace, sessionId, options.api),
        endedAt,
      });
      holder.opened(stored);
      yield* SubscriptionRef.changes(stored.state).pipe(
        Stream.runForEach((state) =>
          Effect.sync(() => holder.show(shownOf(state, holder.view().facts))),
        ),
      );
    }).pipe(Effect.scoped),
  );

  return {
    view: holder.view,
    subscribe: holder.subscribe,
    // Refused in the conversation's own words: its session has ended.
    runCommand: (command) => runThrough(holder, runtime, command),
    runAppCommand: (command) => runAppThrough(holder, runtime, command),
    modelSelection: () => undefined,
    // An ended session's chat has no host: no folder to scan or search.
    checkComposerCatalog: () => {},
    reloadComposerCatalog: () => {},
    searchComposerPaths: async () => [],
    retry: () => {},
    followAgain: () => {},
    // An ended session's record keeps its own thread alone: no side chat is kept, started or read.
    startSideChat: async () => ({
      started: false,
      reason: 'This session has ended: it starts no side chat.',
    }),
    selectSideChat: () => {},
    sideChat: () => NO_SIDE_CHAT,
    ended: () => {},
    readRecordNow: () => onceOpen(holder, runtime, (stored) => stored.readRecordNow),
    close() {
      if (holder.isClosed()) return;
      holder.close();
      void runtime.dispose();
    },
  };
}

function sameWords(a: ChatConnection, b: ChatConnection): boolean {
  return ('words' in a ? a.words : null) === ('words' in b ? b.words : null);
}
