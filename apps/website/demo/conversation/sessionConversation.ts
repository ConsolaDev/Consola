/**
 * The demo's stand-in for the renderer's `services/sessionConversation.ts`, which the site's Vite
 * config puts in its place (`demoConversations` in `vite.config.mjs`). The desktop's pane
 * (`ConversationPane`, with conversation-ui's timeline and composer) is drawn unchanged; what it
 * draws is a recorded thread (`threads.ts`), held in this page's memory, with no machine host, no
 * port and no socket, as cloud-web draws an ended session's stored record. A session the demo
 * made has an empty one.
 *
 * A row the visitor opens reads the demo's record, as one in the app reads its host: a thread's
 * rows hold no output and no change, and `itemSourceOf` answers the item whole.
 *
 * A subagent's row opens its thread, recorded with the turn that started it (`recordedSubagent`).
 *
 * The composer works against it: a message is drawn and answered with `DEMO_ANSWER`, an
 * approval's answer finishes its turn, and Stop stops a turn. What a visitor does stays until the
 * page reloads, as a conversation the window lets go of comes back from its host.
 *
 * It exports what the live module exports to the renderer, typed by it, so a change there is a
 * type error here; it imports nothing of the live module but types, since every import of that
 * module resolves here.
 */
import type { ChatAttachment } from '@consola/conversation';
import * as DateTime from 'effect/DateTime';
import type * as Live from '../../../desktop/src/renderer/services/sessionConversation';
import {
  conversationKey,
  heldConversation,
  holdConversation,
} from '../../../desktop/src/renderer/services/conversationRegistry';
import type { HeldConversation } from '../../../desktop/src/renderer/services/conversationRegistry';
import { makeConversationSubagents } from '../../../desktop/src/renderer/services/conversationSubagents';
import type { FollowedThread } from '../../../desktop/src/renderer/services/conversationSubagents';
import {
  DEMO_ANSWER,
  PUSH_APPROVAL,
  recordedSubagent,
  recordedThread,
  ThreadWriter,
} from './threads';
import { makeConversationRunning } from '../../../desktop/src/renderer/services/conversationRunning';
import type { TurnWriter } from './threads';

export type {
  ConversationAccess,
  SessionConversation,
  SessionConversationView,
} from '../../../desktop/src/renderer/services/sessionConversation';

type SessionRef = Parameters<typeof Live.sessionConversationFor>[0];
type ConversationState = NonNullable<Live.SessionConversationView['conversation']>;
type Projection = NonNullable<ConversationState['stream']['projection']>;
type ComposerCommand = Parameters<Live.SessionConversation['runCommand']>[0];

/** How long the demo takes to answer, so a turn is seen running. */
export const DEMO_TURN_MS = 900;

/** What refuses a message while a turn waits on an approval. */
export const ANSWER_THE_APPROVAL_FIRST =
  'This turn waits for your approval. Answer it first: the demo takes one turn at a time.';
/** What refuses a message while the demo's answer is on its way. */
export const ONE_TURN_AT_A_TIME = 'The demo takes one turn at a time. Wait for its answer.';
/** What refuses a command no demo thread can call for. */
export const NOT_IN_THE_DEMO = 'Nothing in this demo asks for that.';

/**
 * A session's thread as the demo keeps it, in place of the machine host's record: it outlives
 * every conversation the window opens on it, so a conversation let go and opened again finds
 * what the visitor did.
 */
interface DemoThread {
  projection: Projection;
  sequence: number;
  /** The demo's next step of the turn under way, if one is due. */
  timer: ReturnType<typeof setTimeout> | null;
  readonly listeners: Set<() => void>;
}

const threads = new Map<string, DemoThread>();

function threadOf(session: SessionRef): DemoThread {
  const kept = threads.get(session.claudeSessionId);
  if (kept) return kept;
  const thread: DemoThread = {
    projection:
      recordedThread(session.claudeSessionId) ??
      new ThreadWriter(session.claudeSessionId, 'New Session').projection(),
    sequence: 1,
    timer: null,
    listeners: new Set(),
  };
  threads.set(session.claudeSessionId, thread);
  return thread;
}

/** Writes `change` into `thread`, as the host would apply an event, and tells its conversations. */
function write(thread: DemoThread, change: (writer: ThreadWriter) => void): number {
  const writer = new ThreadWriter(thread.projection.thread.id, '', thread.projection);
  change(writer);
  thread.projection = writer.projection();
  thread.sequence += 1;
  for (const listener of thread.listeners) listener();
  return thread.sequence;
}

/** After `DEMO_TURN_MS`, the turn under way goes on with what `rest` writes, and ends. */
function finishTurn(thread: DemoThread, rest: (turn: TurnWriter) => void): void {
  if (thread.timer !== null) clearTimeout(thread.timer);
  thread.timer = setTimeout(() => {
    thread.timer = null;
    write(thread, (writer) => {
      const run = writer.activeRun();
      if (!run) return;
      const at = DateTime.makeUnsafe(Date.now());
      writer.extend(run.id, at, rest);
      writer.settle(run.id, 'completed', at);
    });
  }, DEMO_TURN_MS);
}

/** The images a visitor attached, by the id the thread names each one under. */
const sentImages = new Map<string, Promise<Blob>>();

/** What a sent attachment reads as in the thread: the file, as the host would have stored it. */
function storedAttachment(
  attachment: Extract<
    ComposerCommand,
    { type: 'send-message' }
  >['input']['message']['attachments'][number],
): ChatAttachment {
  if (!('uploadId' in attachment)) return attachment;
  if (attachment.type === 'image') {
    sentImages.set(
      attachment.uploadId,
      attachment
        .read(0, attachment.sizeBytes)
        .then((bytes) => new Blob([new Uint8Array(bytes)], { type: attachment.mimeType })),
    );
  }
  const stored = {
    id: attachment.uploadId,
    name: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
  };
  return attachment.type === 'image' ? { type: 'image', ...stored } : { type: 'file', ...stored };
}

/** Runs one of the composer's commands on the demo's thread, as the host would. */
function run(thread: DemoThread, command: ComposerCommand): number {
  const now = () => DateTime.makeUnsafe(Date.now());
  const active = new ThreadWriter(thread.projection.thread.id, '', thread.projection).activeRun();
  switch (command.type) {
    case 'send-message': {
      if (active?.status === 'waiting') throw new Error(ANSWER_THE_APPROVAL_FIRST);
      if (active) throw new Error(ONE_TURN_AT_A_TIME);
      const { message } = command.input;
      const sequence = write(thread, (writer) => {
        writer.turn('running', now(), (turn) =>
          turn.user(message.text, message.messageId, message.attachments.map(storedAttachment)),
        );
      });
      finishTurn(thread, (turn) => turn.answer(DEMO_ANSWER));
      return sequence;
    }
    case 'answer-approval': {
      const { requestId, decision } = command.input;
      const allowed = decision !== 'decline' && decision !== 'cancel';
      const sequence = write(thread, (writer) => {
        const run = writer.activeRun();
        if (!run || !writer.waitingApproval(requestId)) {
          throw new Error('This approval was already answered.');
        }
        writer.closeOpenItems(run.id, allowed ? 'completed' : 'cancelled', now());
        writer.settle(run.id, 'running', now());
      });
      const known = requestId === PUSH_APPROVAL.requestId;
      finishTurn(thread, (turn) => {
        if (!known) turn.answer(DEMO_ANSWER);
        else if (allowed) PUSH_APPROVAL.allowed(turn);
        else PUSH_APPROVAL.refused(turn);
      });
      return sequence;
    }
    case 'interrupt': {
      if (thread.timer !== null) clearTimeout(thread.timer);
      thread.timer = null;
      return write(thread, (writer) => {
        const run = writer.activeRun();
        if (!run) return;
        writer.closeOpenItems(run.id, 'interrupted', now());
        writer.extend(run.id, now(), (turn) => turn.notice('The turn stopped'));
        writer.settle(run.id, 'interrupted', now());
      });
    }
    default:
      throw new Error(NOT_IN_THE_DEMO);
  }
}

const connected: Live.ConversationAccess = { kind: 'connected' };

function stateOf(thread: DemoThread): ConversationState {
  return {
    threadId: thread.projection.thread.id,
    phase: 'live',
    thread: 'live',
    error: null,
    record: { kind: 'not-read' },
    projectionFrom: 'host',
    stream: {
      projection: thread.projection,
      sequence: thread.sequence,
      partial: null,
      historyCursor: null,
    },
  };
}

/** What an opened row reads: the demo's own record of its thread, which holds no image. */
function itemSourceOf(thread: DemoThread): Live.SessionConversationView['itemSource'] {
  return {
    item: async ({ threadId, itemId }) => {
      const read =
        threadId === thread.projection.thread.id ? thread.projection : recordedSubagent(threadId);
      return read?.turnItems.find((item) => item.id === itemId) ?? null;
    },
    image: async () => undefined,
  };
}

/**
 * What the pane draws of the demo's thread. No host lists models here, so there is no provider and
 * the pane shows no model picker; the thread still says what it runs on.
 */
function viewOf(
  thread: DemoThread,
  itemSource: Live.SessionConversationView['itemSource'],
): Live.SessionConversationView {
  const { modelSelection, runtimeMode } = thread.projection.thread;
  return {
    conversation: stateOf(thread),
    access: connected,
    provider: null,
    threadModel: modelSelection,
    runtimeMode,
    itemSource,
    // No host lists a folder's commands, skills or files here: the composer opens no menu (the
    // pane offers menus only with a provider), and `/clear` is not offered.
    composerCatalog: NO_COMPOSER_CATALOG,
    freshContext: false,
    // No host here forks a thread: the pane offers menus only with a provider, so `/side` is not
    // listed, and the side panel's Side chats tab says the host offers none.
    sideChatsOffered: false,
    sideChats: [],
    selectedSideChat: null,
    // No host makes worktrees here: the pane draws no checkout strip (main's stand-in offers only
    // the current checkout) and no setup card.
    worktreeSetup: null,
  };
}

/** The demo's side chats: none, and none followed. */
const NO_SIDE_CHAT: ReturnType<Live.SessionConversation['sideChat']> = {
  view: () => null,
  subscribe: () => () => {},
};

/** A recorded subagent's thread, as one followed on a host would be; it never changes. */
function followRecorded(threadId: Projection['thread']['id']): FollowedThread {
  const projection = recordedSubagent(threadId) ?? null;
  const state: NonNullable<ReturnType<FollowedThread['view']>> = {
    threadId,
    status: projection === null ? 'failed' : 'live',
    stream: { projection, sequence: 1, partial: null, historyCursor: null },
    synchronizations: 1,
    error: projection === null ? NOT_IN_THE_DEMO : null,
  };
  return { view: () => state, subscribe: () => () => {}, stop: () => {} };
}

/** The demo's composer catalog: nothing listed, nothing coming. */
const NO_COMPOSER_CATALOG: Live.SessionConversationView['composerCatalog'] = {
  slashCommands: [],
  skills: [],
  scanning: false,
};

/** Opens a session's conversation on the demo's thread for it. */
function openDemoConversation(session: SessionRef): Live.SessionConversation {
  const thread = threadOf(session);
  const itemSource = itemSourceOf(thread);
  let view = viewOf(thread, itemSource);
  const listeners = new Set<() => void>();
  const subagents = makeConversationSubagents({
    projection: () => thread.projection,
    follow: followRecorded,
  });
  subagents.changed(true);
  // No machine to read servers from, and nothing in the demo to stop.
  const running = makeConversationRunning({
    projection: () => thread.projection,
    itemSource: () => ({}),
    followServers: () => () => {},
    stopCommand: () => Promise.reject(new Error(NOT_IN_THE_DEMO)),
    stopServer: () => Promise.reject(new Error(NOT_IN_THE_DEMO)),
  });
  running.changed();
  const changed = () => {
    view = viewOf(thread, itemSource);
    for (const listener of listeners) listener();
    subagents.changed();
    running.changed();
  };
  thread.listeners.add(changed);
  return {
    sessionId: session.id,
    view: () => view,
    subscribe(onChange) {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    runCommand: async (command) => ({ sequence: run(thread, command) }),
    // No demo thread offers another model: the pane draws no picker, so nothing is picked.
    modelSelection: () => undefined,
    // No demo thread carries an MCP app: none has a document to serve (a tool row that named
    // one would be drawn plain), and none can call for one of an app's commands.
    runAppCommand: () => Promise.reject(new Error(NOT_IN_THE_DEMO)),
    appDocumentUrl: async () => undefined,
    // No host stores them here: what the visitor attached is kept in the page's memory.
    loadAttachmentImage: async (_threadId, attachment) => sentImages.get(attachment.id),
    // The demo's threads never ask about a folder, refuse, or lose their connection.
    answerFolder: async () => {},
    // No folder to scan or search.
    checkComposerCatalog: () => {},
    reloadComposerCatalog: () => {},
    searchComposerPaths: async () => [],
    // No side chats in the demo.
    startSideChat: async () => ({ started: false, reason: NOT_IN_THE_DEMO }),
    selectSideChat: () => {},
    sideChat: () => NO_SIDE_CHAT,
    subagents,
    running,
    // No first message asks for a worktree here, so no setup card offers a move.
    worktreeSetupAction: () => Promise.reject(new Error(NOT_IN_THE_DEMO)),
    retry: () => {},
    followAgain: () => {},
    close() {
      thread.listeners.delete(changed);
      listeners.clear();
      subagents.close();
      running.close();
    },
  };
}

function isDemoConversation(held: HeldConversation): held is Live.SessionConversation {
  return 'runCommand' in held && 'view' in held;
}

export { conversationKey };

/** The window's conversation for a session: the one it holds, or one opened now and held. */
export const sessionConversationFor: typeof Live.sessionConversationFor = (session) => {
  const key = conversationKey(session);
  const kept = heldConversation(key);
  if (kept && isDemoConversation(kept)) return kept;
  const opened = openDemoConversation(session);
  holdConversation(key, opened);
  return opened;
};
