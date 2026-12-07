/**
 * A fake of the window's conversation for a session (`SessionConversation`,
 * `services/sessionConversation.ts`), for a test that draws `ConversationPane`
 * with no machine host. `holdFakeConversation` puts it where the pane looks
 * first (`conversationRegistry`), so the pane draws it and never opens a port.
 * `setup.ts` lets every held conversation go after each test.
 *
 * Its view starts connected with no thread loaded; a test sets what it needs
 * (`setView`). Every command the composer or an app runs is recorded and
 * answered by `onCommand`, which a test may replace.
 */
import { holdConversation } from '../services/conversationRegistry';
import { NOTHING_RUNNING } from '../services/conversationRunning';
import type { ConversationRunning } from '../services/conversationRunning';
import { NO_SUBAGENTS } from '../services/conversationSubagents';
import type { ConversationSubagents } from '../services/conversationSubagents';
import { conversationKey } from '../services/sessionConversation';
import type { SessionConversation, SessionConversationView } from '../services/sessionConversation';
import type { Session } from '../../shared/workspace';

type ComposerCommand = Parameters<SessionConversation['runCommand']>[0];

export interface FakeConversation extends SessionConversation {
  /** Every command `runCommand` was given, oldest first. */
  readonly commands: ComposerCommand[];
  /** How `runCommand` answers; replace it to refuse or hold a command. */
  onCommand: (command: ComposerCommand) => Promise<{ readonly sequence: number }>;
  /** Changes the view and tells the pane, as the client does when its thread moves. */
  setView(change: Partial<SessionConversationView>): void;
  /** Whether the window let it go (`close`). */
  readonly closed: boolean;
}

const NO_SIDE_CHAT: ReturnType<SessionConversation['sideChat']> = {
  view: () => null,
  subscribe: () => () => {},
};

/** No subagent is open, and the conversation lists none: no host serves their threads here. */
const NO_SUBAGENTS_HELD: ConversationSubagents = {
  view: () => NO_SUBAGENTS,
  subscribe: () => () => {},
  open: () => {},
  goTo: () => {},
  back: () => {},
  leave: () => {},
  shown: () => {},
  returned: () => {},
  thread: () => {
    throw new Error('fakeConversation: no subagent threads in this test.');
  },
  changed: () => {},
  close: () => {},
};

/** The agent has nothing running, and no host lists servers. */
const NOTHING_RUNNING_HELD: ConversationRunning = {
  view: () => NOTHING_RUNNING,
  subscribe: () => () => {},
  followServers: () => () => {},
  lookForServers: () => {},
  hasOutput: () => false,
  followOutput: () => undefined,
  stopCommand: () => Promise.reject(new Error('fakeConversation: nothing runs in this test.')),
  stopServer: () => Promise.reject(new Error('fakeConversation: nothing runs in this test.')),
  changed: () => {},
  close: () => {},
};

export function fakeConversation(sessionId: string): FakeConversation {
  const listeners = new Set<() => void>();
  let view: SessionConversationView = {
    conversation: null,
    access: { kind: 'connected' },
    provider: null,
    threadModel: null,
    runtimeMode: null,
    itemSource: { item: async () => null, image: async () => undefined },
    composerCatalog: { slashCommands: [], skills: [], scanning: false },
    freshContext: false,
    sideChatsOffered: false,
    sideChats: [],
    selectedSideChat: null,
    worktreeSetup: null,
  };
  let sequence = 0;
  let closed = false;
  const commands: ComposerCommand[] = [];
  const conversation: FakeConversation = {
    sessionId,
    commands,
    get closed() {
      return closed;
    },
    onCommand: async () => ({ sequence: ++sequence }),
    setView(change) {
      view = { ...view, ...change };
      for (const listener of [...listeners]) listener();
    },
    view: () => view,
    subscribe(onChange) {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    runCommand: (command) => {
      commands.push(command);
      return conversation.onCommand(command);
    },
    runAppCommand: () => Promise.reject(new Error('fakeConversation: no app runs in this test.')),
    appDocumentUrl: async () => undefined,
    loadAttachmentImage: async () => undefined,
    modelSelection: () => undefined,
    answerFolder: async () => {},
    retry: () => {},
    followAgain: () => {},
    checkComposerCatalog: () => {},
    reloadComposerCatalog: () => {},
    searchComposerPaths: async () => [],
    startSideChat: async () => ({ started: false, reason: 'No side chats in this test.' }),
    selectSideChat: () => {},
    sideChat: () => NO_SIDE_CHAT,
    subagents: NO_SUBAGENTS_HELD,
    running: NOTHING_RUNNING_HELD,
    worktreeSetupAction: () =>
      Promise.reject(new Error('fakeConversation: no worktree is set up in this test.')),
    close() {
      closed = true;
      listeners.clear();
    },
  };
  return conversation;
}

/** Holds a fake conversation for `session`, where its pane looks before it opens one. */
export function holdFakeConversation(
  session: Pick<Session, 'id' | 'claudeSessionId'>,
): FakeConversation {
  const conversation = fakeConversation(session.id);
  holdConversation(conversationKey(session), conversation);
  return conversation;
}
