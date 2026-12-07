import { EnvironmentId, ThreadId } from '@consola/conversation';
import type { ChatAttachment, ModelSelection, RuntimeMode } from '@consola/conversation';
import {
  ConnectionBlockedError,
  ConnectionTransientError,
  Connectivity,
  EnvironmentSupervisor,
  HostConnectionTarget,
  MessagePortConnection,
  Wakeups,
} from '@consola/conversation-client/connection';
import type {
  ConnectionAttemptError,
  HostPort,
  PortProvider,
  SupervisorConnectionState,
} from '@consola/conversation-client/connection';
import { errorDisplayMessage } from '@consola/conversation-client/errors';
import { composerCommand } from '@consola/conversation-client/operations';
import type { ComposerCommand } from '@consola/conversation-client/operations';
import { readAttachmentImage } from '@consola/conversation-client/operations/attachment-read';
import { makeSideChatStarter } from '@consola/conversation-client/operations/side-chat';
import { worktreeSetupAction } from '@consola/conversation-client/operations/worktree-setup';
import type { WorktreeSetupAction } from '@consola/conversation-client/operations/worktree-setup';
import type {
  SideChatMessage,
  SideChatStart,
} from '@consola/conversation-client/operations/side-chat';
import {
  runningServers,
  stopRunningCommand,
  stopRunningServer,
} from '@consola/conversation-client/state/running';
import { followSideChats } from '@consola/conversation-client/state/side-chats';
import type { SessionSideChat } from '@consola/conversation-client/state/side-chats';
import { followThread } from '@consola/conversation-client/state/thread';
import { followWorktreeSetup } from '@consola/conversation-client/state/worktree-setup';
import type { WorktreeSetupSnapshot } from '@consola/conversation-client/state/worktree-setup';
import { HOST_WS_METHODS, subscribe } from '@consola/conversation-client/rpc';
import type { HostConfigStreamEvent } from '@consola/conversation-client/rpc';
import {
  ConversationRecordReadError,
  openLiveConversation,
} from '@consola/conversation-client/state/conversation';
import {
  EMPTY_COMPOSER_CATALOG,
  makeSessionComposerCatalog,
  searchComposerPaths,
} from '@consola/conversation-client/state/composer-catalog';
import type {
  ComposerCatalog,
  ComposerCatalogKeeper,
} from '@consola/conversation-client/state/composer-catalog';
import type { ComposerPathEntry } from '@consola/conversation-client/composer-menu';
import { makeItemSource } from '@consola/conversation-client/state/item-source';
import type { ItemSource, ItemSourceApp } from '@consola/conversation-client/state/item-source';
import { mcpAppCommand } from '@consola/conversation-client/state/mcp-apps';
import type {
  McpAppCommand,
  McpAppCommandAnswers,
} from '@consola/conversation-client/state/mcp-apps';
import type { McpAppReference } from '@consola/conversation/mcpApp';
import type {
  Conversation,
  ConversationState,
} from '@consola/conversation-client/state/conversation';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import type {
  ConversationFolderAnswer,
  ConversationFolderQuestion,
} from '../../shared/machineConversation';
import type { Session } from '../../shared/workspace';
import { AttachmentImages } from './attachmentImages';
import { conversationBridge } from './conversationBridge';
import type { OpenedConversation } from './conversationBridge';
import { conversationKey, heldConversation, holdConversation } from './conversationRegistry';
import type { HeldConversation } from './conversationRegistry';
import { makeConversationSubagents } from './conversationSubagents';
import type { ConversationSubagents, FollowedThread, ThreadFollow } from './conversationSubagents';
import { makeConversationRunning } from './conversationRunning';
import type { ConversationRunning } from './conversationRunning';

export { conversationKey };

/**
 * A session's conversation on the machine host, as the window holds it (42.39, CON-207): the one
 * client of `@consola/conversation-client` per session, over the port main relays to the host
 * (`conversationBridge`), which the pane draws with `@consola/conversation-ui` and never touches
 * itself. It is the desktop's `services/sessionChat.ts`, as cloud-web has it, over a port in place
 * of a socket and a pass. The website's demo, which has no host, builds the renderer with a
 * stand-in in this module's place (`apps/website/demo/conversation/sessionConversation.ts`), so
 * what the renderer imports from here, the stand-in exports too.
 *
 * - **The window names a session, nothing else.** Each attempt asks main for a port by the
 *   session's id; main builds the open from its own records. The target is the session's thread
 *   on the host (its id there is the conversation's, `claudeSessionId`), and `local`, so an
 *   offline report never parks it.
 * - **The folder is the person's to answer.** An open main answers with the host's question
 *   (a folder its CLI does not trust) blocks the connection with no attempt of its own, and the
 *   view shows the question (`access.kind === 'question'`); the person's answer goes to main
 *   (`answerFolder`), which keeps it by the folder, and only then is the port asked for again.
 *   Nothing here answers it: no default, no timer, no message from the page.
 * - **A refusal waits for the person** in main's words (a session that runs in a terminal, a
 *   folder answered no after its conversation began loading it, a folder not there): the
 *   connection stays blocked, and says so, until the person's Try again (`retry`), which the pane
 *   also calls when it is shown again, since some refusals do not last. A host that is not there
 *   yet (starting, restarting) is tried again with backoff.
 * - **It outlives its view.** The pane unmounts on every tab switch; the client stays connected,
 *   held by the window (`conversationRegistry.ts`), so the conversation runs on in the host and a
 *   remount draws what it holds and follows on from its last sequence. A host that restarts
 *   closes the port; the client asks for another and follows on the same way.
 * - **An MCP app's document is main's to serve** (42.43, CON-211): its address is asked of main
 *   by the session and the attachment its tool row names (`appDocumentUrl`), and its commands run
 *   through the conversation as the composer's do (`runAppCommand`).
 * - **A message's images are the host's** (`loadAttachmentImage`): the thread names an image by the
 *   id the host stored it under, so the window reads its bytes over the same port and keeps the
 *   ones it drew last (`attachmentImages.ts`). An image shows the same just sent, after a restart
 *   or in another window.
 * - **The models are the host's, of the thread's own provider.** It follows the config the host
 *   streams (`subscribeServerConfig`, as cloud-web's chat does) and hands the pane the thread's
 *   own provider instance as the host lists it (`provider`): a session keeps its harness, so
 *   never another's. The person's pick goes with the next message, checked here first
 *   (`modelSelection`); the host refuses a model of another instance anyway.
 * - **The composer's menus are the host's too** (CON-262): the session folder's commands and
 *   skills, kept fresh by `conversation-client`'s composer catalog on the thread's own provider
 *   (`composerCatalog`, `checkComposerCatalog`, `reloadComposerCatalog`), the folder's files
 *   (`searchComposerPaths`), and whether the host starts a fresh context (`freshContext`, its
 *   config's capability), which `/clear` needs.
 * - **Side chats are the session's** (CON-262): the host lists them (`sideChats`, followed over
 *   the same port), `/side` starts one through the conversation (`startSideChat`, one at a time,
 *   on the thread's own access mode and the next message's model), and each one the side panel
 *   shows is followed over the same port too (`sideChat`), for as long as the conversation is
 *   held. Which one the side panel shows is kept here (`selectedSideChat`), so it outlives the
 *   tab's view.
 * - **Its subagents** are threads of their own on the host, which a window may read and never write
 *   to, on a host that says so (`subagentThreads`). Which are open, and what follows each, is
 *   `conversationSubagents.ts`; each is followed over the same port.
 * - **What its agent has running** is the host's too (`running`, `conversationRunning.ts`): the
 *   commands come with the thread, and the servers are followed over the same port only while the
 *   info panel shows them. A stop names what was listed, and the host checks its own list first.
 * - **What a row shows once opened is read over the conversation too** (`itemSource`,
 *   `conversation-client`'s `makeItemSource`): a command's output, an edit's change, an image, by
 *   the row's own thread and item, so a side chat's rows read through it as well. It follows a
 *   command's output as it runs only once the host's config says it streams one. Letting the
 *   conversation go ends every read and follow, and refuses the next.
 * - **A first message's worktree is the host's to make.** The composer sends the place the person
 *   chose with the first message; while the host prepares the worktree, its stages are followed
 *   over the same port (`worktreeSetup`, `conversation-client`'s `followWorktreeSetup`, only while
 *   the host offers worktrees and a run prepares), and the setup card's moves go to the host
 *   (`worktreeSetupAction`), which says in words why one did not apply.
 */

/** How the client names the host in its sentences ("This conversation did not respond…"). */
export const CONVERSATION_HOST_LABEL = 'This conversation';

/** What refuses anything asked of a conversation the window let go. */
export const CLOSED_WORDS = 'The conversation was closed.';

/** What the window may say of the connection to the conversation. */
export type ConversationAccess =
  | { kind: 'connecting' }
  | { kind: 'connected' }
  /** The host asks the person about the session's folder before it opens. */
  | {
      kind: 'question';
      question: ConversationFolderQuestion;
      answering: boolean;
      words: string | null;
    }
  /** Main will not open this session as a conversation, in its words. */
  | { kind: 'refused'; words: string }
  /** It could not connect, and tries again by itself. */
  | { kind: 'retrying'; words: string }
  /** It could not connect, and waits for the person's Try again. */
  | { kind: 'blocked'; words: string };

export interface SessionConversationView {
  /** The conversation as the client holds it, drawn as it is. */
  readonly conversation: ConversationState | null;
  readonly access: ConversationAccess;
  /**
   * The thread's own provider as the host lists it (its models, their thinking levels), for the
   * next message: a session keeps its harness, so no other. Null until both are known.
   */
  readonly provider: HostProvider | null;
  /** What the thread runs on, once it is loaded: its model, with its options (a thinking level). */
  readonly threadModel: ModelSelection | null;
  /** The thread's access mode, once it is loaded; the host offers no way to change it. */
  readonly runtimeMode: RuntimeMode | null;
  /**
   * Reads what an opened row shows, of the session's thread, its side chats and subagents: one of two
   * sources for the conversation's whole life, with a command's output as it runs once the host's
   * config says it streams one, and without it before.
   */
  readonly itemSource: ItemSource;
  /** What the composer's `/` and `$` menus list for the session's folder. */
  readonly composerCatalog: ComposerCatalog;
  /** The host starts a fresh context in the same thread (`/clear`): its config says so. */
  readonly freshContext: boolean;
  /**
   * Whether the host offers side chats (`/side` and `/btw`): its config says so. Null until its
   * config has come.
   */
  readonly sideChatsOffered: boolean | null;
  /** The session's side chats, oldest first, as the host lists them. */
  readonly sideChats: readonly SessionSideChat[];
  /** The side chat the side panel shows, or null for none chosen. */
  readonly selectedSideChat: ThreadId | null;
  /**
   * The worktree the thread's first message waits on, as the host reports its setup now, or null:
   * none asked for, none reported yet, or none any more.
   */
  readonly worktreeSetup: WorktreeSetupSnapshot | null;
}

/** One side chat's thread as the window follows it (`SessionConversation.sideChat`). */
export type SideChatFollow = ThreadFollow;

export interface SessionConversation {
  readonly sessionId: string;
  /** The view now: the same object until something in it changes. */
  readonly view: () => SessionConversationView;
  /** Calls `onChange` after each change of the view; answers the way to stop. */
  readonly subscribe: (onChange: () => void) => () => void;
  /** The composer's runner: one of its commands, run on the host through the conversation. */
  readonly runCommand: (command: ComposerCommand) => Promise<{ readonly sequence: number }>;
  /**
   * An MCP app's runner (42.43, CON-211): one of an app's commands, run on the host through the
   * conversation as the composer's are.
   */
  readonly runAppCommand: <C extends McpAppCommand>(
    command: C,
  ) => Promise<McpAppCommandAnswers[C['type']]>;
  /**
   * Where an app's saved document is served for this window: main's address for the session and
   * the app's attachment, asked anew each time an app's frame opens; undefined for none.
   */
  readonly appDocumentUrl: (app: McpAppReference) => Promise<string | undefined>;
  /**
   * An image a message of `threadId` (the session's thread, or one of its side chats) carries, as
   * its bytes; undefined when the host has none to give.
   */
  readonly loadAttachmentImage: (
    threadId: ThreadId,
    attachment: ChatAttachment,
  ) => Promise<Blob | undefined>;
  /**
   * What the next message carries for the person's pick: the pick on the thread's own instance,
   * of a model its provider lists, with only the options that model offers (its thinking level,
   * with a value it takes); undefined for any other pick, or before the thread and its provider
   * are known.
   */
  readonly modelSelection: (picked: ModelSelection) => ModelSelection | undefined;
  /** The person's answer to the folder question the view shows; then the port is asked again. */
  readonly answerFolder: (answer: ConversationFolderAnswer) => Promise<void>;
  /** Tries to connect again now: the person's Try again. */
  readonly retry: () => void;
  /** Follows the thread again now: the person's Try again, for a thread the host refused. */
  readonly followAgain: () => void;
  /** The composer's catalog looks again: a scan when the folder's is missing or stale. */
  readonly checkComposerCatalog: () => void;
  /** The composer's catalog scans the folder again (after `/reload-skills`). */
  readonly reloadComposerCatalog: () => void;
  /** The session folder's files and folders for the `@` menu (120 ms after the query). */
  readonly searchComposerPaths: (
    query: string,
    signal: AbortSignal,
  ) => Promise<readonly ComposerPathEntry[]>;
  /**
   * Starts a side chat of the session's thread (`/side`, `/btw`): with `message`, or empty
   * without, in `runtimeMode`, on `modelSelection` when given. One at a time; it chooses the new
   * side chat for the side panel once started.
   */
  readonly startSideChat: (input: {
    readonly message: SideChatMessage | undefined;
    readonly runtimeMode: RuntimeMode;
    readonly modelSelection: ModelSelection | undefined;
  }) => Promise<SideChatStart>;
  /** Chooses the side chat the side panel shows. */
  readonly selectSideChat: (threadId: ThreadId) => void;
  /** One side chat's thread, followed over the conversation's port from the first ask on. */
  readonly sideChat: (threadId: ThreadId) => SideChatFollow;
  /** The conversation's subagents, and which of them the person has open. */
  readonly subagents: ConversationSubagents;
  /** What the agent has running: its commands, and its local servers while they are followed. */
  readonly running: ConversationRunning;
  /**
   * One of the worktree setup card's moves (cancel, retry, or work in the current checkout), sent
   * to the host for the session's thread. Settles once the host applied it; rejects with the
   * host's words when it did not, or could not be asked.
   */
  readonly worktreeSetupAction: (action: WorktreeSetupAction) => Promise<void>;
  /** Lets the conversation go: the port closes and the client stops. The host's runs on. */
  readonly close: () => void;
}

/** What the service reaches: main, through the bridge. A test hands in its own. */
export interface ConversationPorts {
  openPort(sessionId: string, options: { signal?: AbortSignal }): Promise<OpenedConversation>;
  answerFolder: typeof conversationBridge.answerFolder;
  appDocumentAddress: typeof conversationBridge.appDocumentAddress;
}

/** The words for a folder the host asks about, as the connection's failure. */
export const FOLDER_QUESTION_WORDS =
  'This folder waits for your answer before the conversation opens.';

/** What main answered the last ask with, beyond a port. */
type LastAnswer =
  | { kind: 'none' }
  | { kind: 'question'; question: ConversationFolderQuestion }
  | { kind: 'refused'; words: string };

/**
 * The port provider over main: one ask per attempt, interruptible (the bridge closes a port that
 * arrives after its ask was given up). A question and a refusal block the connection, so the
 * supervisor makes no attempt of its own until the person answers or presses Try again; a host
 * that is not there yet is transient. `onAnswer` hears what main said.
 */
export function portProviderOf(
  sessionId: string,
  ports: Pick<ConversationPorts, 'openPort'>,
  onAnswer: (answer: LastAnswer) => void,
): PortProvider {
  return Effect.callback<HostPort, ConnectionAttemptError>((resume) => {
    const asking = new AbortController();
    ports.openPort(sessionId, { signal: asking.signal }).then(
      (answer) => {
        if (asking.signal.aborted) {
          if (answer.status === 'port') answer.port.close();
          return;
        }
        switch (answer.status) {
          case 'port':
            onAnswer({ kind: 'none' });
            resume(Effect.succeed(answer.port));
            return;
          case 'question':
            onAnswer({ kind: 'question', question: answer.question });
            resume(
              Effect.fail(
                new ConnectionBlockedError({ reason: 'permission', detail: FOLDER_QUESTION_WORDS }),
              ),
            );
            return;
          case 'refused':
            onAnswer({ kind: 'refused', words: answer.reason });
            resume(
              Effect.fail(
                new ConnectionBlockedError({ reason: 'configuration', detail: answer.reason }),
              ),
            );
            return;
          case 'unavailable':
            onAnswer({ kind: 'none' });
            resume(
              Effect.fail(
                new ConnectionTransientError({
                  reason: 'remote-unavailable',
                  detail: answer.reason,
                }),
              ),
            );
        }
      },
      (error: unknown) => {
        if (asking.signal.aborted) return;
        onAnswer({ kind: 'none' });
        resume(
          Effect.fail(
            new ConnectionTransientError({
              reason: 'transport',
              detail: error instanceof Error ? error.message : 'No port came from Consola.',
            }),
          ),
        );
      },
    );
    return Effect.sync(() => asking.abort());
  });
}

/** How the connection stands, in the window's terms, from main's last answer and the supervisor. */
export function accessOf(
  state: SupervisorConnectionState | null,
  last: LastAnswer,
  answering: { busy: boolean; words: string | null },
): ConversationAccess {
  if (last.kind === 'question') {
    return {
      kind: 'question',
      question: last.question,
      answering: answering.busy,
      words: answering.words,
    };
  }
  if (last.kind === 'refused') return { kind: 'refused', words: last.words };
  if (state === null) return { kind: 'connecting' };
  const words = () =>
    errorDisplayMessage(state.lastFailure) ?? 'The conversation could not be reached.';
  switch (state.phase) {
    case 'connected':
      return { kind: 'connected' };
    case 'blocked':
      return { kind: 'blocked', words: words() };
    case 'backoff':
      return { kind: 'retrying', words: words() };
    default:
      return state.lastFailure === null
        ? { kind: 'connecting' }
        : { kind: 'retrying', words: words() };
  }
}

type HostProviders = Extract<
  HostConfigStreamEvent,
  { type: 'providerStatuses' }
>['payload']['providers'];

/** A provider instance as the machine host lists it: its models, and what each offers. */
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
 * What the next message carries for `picked` (`SessionConversation.modelSelection`): only on
 * `provider` (the thread's own), of a model it lists, with the options that model offers, each
 * with a value it takes; undefined otherwise.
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

/**
 * A conversation on this Mac has no record Consola keeps apart from the host's own: the session
 * never ends here, so the client never reads one (`ended` is never called).
 */
const NO_RECORD = {
  read: Effect.fail(
    new ConversationRecordReadError({
      message: 'A conversation on this Mac keeps no other record.',
    }),
  ),
};

/**
 * The window's conversation for a session: the one it holds, or a new one, opened now and held
 * (`conversationRegistry.ts`).
 */
export function sessionConversationFor(
  session: Pick<Session, 'id' | 'claudeSessionId'>,
): SessionConversation {
  const key = conversationKey(session);
  const kept = heldConversation(key);
  if (kept && isSessionConversation(kept)) return kept;
  const opened = openSessionConversation(session);
  holdConversation(key, opened);
  return opened;
}

/**
 * Opens a session's conversation: the client's layers over the port main relays, in a runtime of
 * its own that `close` ends, with the page's `crypto` for a command's id.
 */
export function openSessionConversation(
  session: Pick<Session, 'id' | 'claudeSessionId'>,
  ports: ConversationPorts = conversationBridge,
): SessionConversation {
  const sessionId = session.id;
  let closed = false;
  let opened: (conversation: Conversation) => void = () => {};
  let refused: (reason: Error) => void = () => {};
  const conversation = new Promise<Conversation>((resolve, reject) => {
    opened = resolve;
    refused = reject;
  });
  // What waits for the conversation to open fails once it is let go; nothing may wait for it.
  conversation.catch(() => {});
  const itemSourceApp: ItemSourceApp = {
    conversation,
    run: (effect, options) =>
      closed ? Promise.reject(new Error(CLOSED_WORDS)) : runtime.runPromise(effect, options),
  };
  const itemSource = makeItemSource(itemSourceApp, { commandOutput: false });
  const streamingItemSource = makeItemSource(itemSourceApp, {
    commandOutput: true,
    background: 'after-result',
  });
  // The info panel shows what a command prints, with no call to say the result of.
  const runningItemSource = makeItemSource(itemSourceApp, {
    commandOutput: true,
    background: 'alone',
  });
  let last: LastAnswer = { kind: 'none' };
  let supervisorState: SupervisorConnectionState | null = null;
  let answering = { busy: false, words: null as string | null };
  let view: SessionConversationView = {
    conversation: null,
    access: { kind: 'connecting' },
    provider: null,
    threadModel: null,
    runtimeMode: null,
    itemSource,
    composerCatalog: EMPTY_COMPOSER_CATALOG,
    freshContext: false,
    sideChatsOffered: null,
    sideChats: [],
    selectedSideChat: null,
    worktreeSetup: null,
  };
  let providers: HostProviders = [];
  const sideChatStarter = makeSideChatStarter();
  const sideChatFollows = new Map<string, FollowedThread>();
  let catalog: ComposerCatalogKeeper | null = null;
  const listeners = new Set<() => void>();
  const show = (next: Partial<SessionConversationView>) => {
    if (closed) return;
    view = { ...view, ...next };
    for (const listener of listeners) listener();
  };
  const showAccess = () => {
    const access = accessOf(supervisorState, last, answering);
    if (!sameAccess(access, view.access)) show({ access });
  };
  const thread = () => view.conversation?.stream.projection?.thread;
  const showProvider = () => {
    const provider = providerOf(providers, thread()?.providerInstanceId);
    if (provider !== view.provider) show({ provider });
    // The composer's catalog follows the thread's provider as the host lists it.
    if (catalog !== null && !closed) runtime.runFork(catalog.provider(provider));
  };

  /** Another thread of the session's, followed over its port until it is stopped. */
  const follow = (threadId: ThreadId): FollowedThread => {
    let state: ReturnType<ThreadFollow['view']> = null;
    const heard = new Set<() => void>();
    const fiber = closed
      ? null
      : runtime.runFork(
          Effect.gen(function* () {
            const followed = yield* followThread(threadId);
            yield* SubscriptionRef.changes(followed.state).pipe(
              Stream.runForEach((next) =>
                Effect.sync(() => {
                  state = next;
                  for (const listener of [...heard]) listener();
                }),
              ),
            );
          }).pipe(Effect.scoped),
        );
    return {
      view: () => state,
      subscribe(onChange) {
        heard.add(onChange);
        return () => {
          heard.delete(onChange);
        };
      },
      stop() {
        heard.clear();
        if (fiber !== null) Effect.runFork(Fiber.interrupt(fiber));
      },
    };
  };
  const subagents = makeConversationSubagents({
    projection: () => view.conversation?.stream.projection ?? null,
    follow,
  });
  // A stop's refusal in the host's words, whatever was thrown.
  const stopping = (stop: () => Promise<void>): Promise<void> =>
    closed
      ? Promise.reject(new Error(CLOSED_WORDS))
      : stop().catch((error: unknown) => {
          throw new Error(errorDisplayMessage(error) ?? 'It could not be stopped.');
        });
  const running = makeConversationRunning({
    projection: () => view.conversation?.stream.projection ?? null,
    itemSource: () => runningItemSource,
    followServers(onServers) {
      if (closed) return () => {};
      const fiber = runtime.runFork(
        runningServers().pipe(
          Stream.runForEach((servers) => Effect.sync(() => onServers(servers))),
          Effect.ignore,
        ),
      );
      return () => {
        Effect.runFork(Fiber.interrupt(fiber));
      };
    },
    stopCommand: (command) => stopping(() => runtime.runPromise(stopRunningCommand(command))),
    stopServer: (server) => stopping(() => runtime.runPromise(stopRunningServer(server))),
  });

  const port = portProviderOf(sessionId, ports, (answer) => {
    last = answer;
    showAccess();
  });
  const runtime = ManagedRuntime.make(
    EnvironmentSupervisor.layer(
      new HostConnectionTarget({
        // The session's id on the machine host is its conversation's (main's `hostSessionIdOf`).
        environmentId: EnvironmentId.make(session.claudeSessionId),
        label: CONVERSATION_HOST_LABEL,
        local: true,
      }),
    ).pipe(
      Layer.provide(MessagePortConnection.layer({ port })),
      Layer.provide(Layer.mergeAll(Connectivity.layerUnknown, Wakeups.layerNone)),
      Layer.provideMerge(SecureRandom.layerWebCrypto),
    ),
  );

  const images = new AttachmentImages((threadId, attachment) =>
    runtime.runPromise(readAttachmentImage(threadId, attachment)),
  );

  runtime.runFork(
    Effect.gen(function* () {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      yield* SubscriptionRef.changes(supervisor.state).pipe(
        Stream.runForEach((state) =>
          Effect.sync(() => {
            supervisorState = state;
            showAccess();
          }),
        ),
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
              if (freshContext !== view.freshContext) show({ freshContext });
              const sideChatsOffered = capabilities?.sideChats === true;
              if (sideChatsOffered !== view.sideChatsOffered) show({ sideChatsOffered });
              subagents.changed(capabilities?.subagentThreads === true);
              const source =
                capabilities?.commandOutputStreaming === true ? streamingItemSource : itemSource;
              if (source !== view.itemSource) show({ itemSource: source });
            }
            const next = providersIn(event);
            if (next === undefined) return;
            providers = next;
            showProvider();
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
      const live = yield* openLiveConversation(ThreadId.make(session.claudeSessionId), {
        source: NO_RECORD,
      });
      opened(live);
      // The worktree a first message waits on, followed only while the host can say something.
      const setup = yield* followWorktreeSetup(live.threadId, live.projections);
      yield* SubscriptionRef.changes(setup.worktreeSetup).pipe(
        Stream.runForEach((worktreeSetup) =>
          Effect.sync(() => {
            if (worktreeSetup !== view.worktreeSetup) show({ worktreeSetup });
          }),
        ),
        Effect.forkScoped,
      );
      yield* SubscriptionRef.changes(live.state).pipe(
        Stream.runForEach((state) =>
          Effect.sync(() => {
            const before = thread()?.providerInstanceId;
            const shown = state.stream.projection?.thread;
            show({
              conversation: state,
              threadModel: shown?.modelSelection ?? null,
              runtimeMode: shown?.runtimeMode ?? null,
            });
            if (shown?.providerInstanceId !== before) showProvider();
            subagents.changed();
            running.changed();
          }),
        ),
      );
    }).pipe(Effect.scoped),
  );

  const retryNow = () => {
    if (closed) return;
    runtime.runFork(
      Effect.gen(function* () {
        const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
        yield* supervisor.retryNow;
      }),
    );
  };

  return {
    sessionId,
    view: () => view,
    subscribe(onChange) {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    runCommand(command) {
      if (closed) return Promise.reject(new Error(CLOSED_WORDS));
      return conversation.then((open) =>
        runtime.runPromise(open.command(composerCommand(command))),
      );
    },
    runAppCommand(command) {
      if (closed) return Promise.reject(new Error(CLOSED_WORDS));
      return conversation.then((open) => runtime.runPromise(open.command(mcpAppCommand(command))));
    },
    modelSelection: (picked) =>
      thread() === undefined ? undefined : selectionToSend(view.provider, picked),
    appDocumentUrl(app) {
      if (closed) return Promise.resolve(undefined);
      return ports.appDocumentAddress(sessionId, app.attachmentId);
    },
    loadAttachmentImage(threadId, attachment) {
      return closed ? Promise.resolve(undefined) : images.load(threadId, attachment);
    },
    async answerFolder(answer) {
      if (closed || last.kind !== 'question' || answering.busy) return;
      answering = { busy: true, words: null };
      showAccess();
      try {
        const result = await ports.answerFolder(sessionId, answer);
        if (result.status === 'answered') {
          answering = { busy: false, words: null };
          last = { kind: 'none' };
          showAccess();
          retryNow();
          return;
        }
        answering = { busy: false, words: result.reason };
      } catch (error) {
        answering = {
          busy: false,
          words: error instanceof Error ? error.message : 'Your answer did not reach Consola.',
        };
      }
      showAccess();
    },
    checkComposerCatalog() {
      if (catalog !== null && !closed) runtime.runFork(catalog.check);
    },
    reloadComposerCatalog() {
      if (catalog !== null && !closed) runtime.runFork(catalog.reload);
    },
    searchComposerPaths(query, signal) {
      if (closed) return Promise.resolve([]);
      return runtime
        .runPromise(searchComposerPaths(query), { signal })
        .then((answer) => answer.entries);
    },
    async startSideChat({ message, runtimeMode, modelSelection }) {
      if (closed) return { started: false, reason: CLOSED_WORDS };
      // A conversation that has ended starts none, and says so in its words.
      const started: SideChatStart = await conversation
        .then((open) =>
          runtime.runPromise(
            open.command(
              sideChatStarter.start({
                sourceThreadId: ThreadId.make(session.claudeSessionId),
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
    async worktreeSetupAction(action) {
      if (closed) throw new Error('The conversation was closed.');
      const result = await runtime
        .runPromise(worktreeSetupAction(ThreadId.make(session.claudeSessionId), action))
        .catch((error: unknown) => {
          throw new Error(errorDisplayMessage(error) ?? 'The host could not be asked.');
        });
      if (!result.applied) throw new Error(result.reason ?? 'The host did not do that.');
    },
    selectSideChat(threadId) {
      if (threadId !== view.selectedSideChat) show({ selectedSideChat: threadId });
    },
    sideChat(threadId) {
      const known = sideChatFollows.get(threadId);
      if (known !== undefined) return known;
      const opened = follow(threadId);
      sideChatFollows.set(threadId, opened);
      return opened;
    },
    subagents,
    running,
    retry() {
      if (last.kind === 'question') return;
      last = { kind: 'none' };
      showAccess();
      retryNow();
    },
    followAgain() {
      if (closed) return;
      void conversation
        .then((open) => (closed ? undefined : runtime.runPromise(open.followAgain)))
        .catch(() => {});
    },
    close() {
      if (closed) return;
      closed = true;
      listeners.clear();
      subagents.close();
      for (const sideChat of sideChatFollows.values()) sideChat.stop();
      running.close();
      refused(new Error(CLOSED_WORDS));
      images.clear();
      void runtime.dispose();
    },
  };
}

function isSessionConversation(held: HeldConversation): held is SessionConversation {
  return 'runCommand' in held && 'view' in held;
}

function sameAccess(a: ConversationAccess, b: ConversationAccess): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'question' && b.kind === 'question') {
    return a.question === b.question && a.answering === b.answering && a.words === b.words;
  }
  const words = (access: ConversationAccess) => ('words' in access ? access.words : null);
  return words(a) === words(b);
}
