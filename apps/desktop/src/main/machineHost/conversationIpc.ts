import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import { BrowserWindow, MessageChannelMain, app, protocol } from 'electron';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import type { ConversationRuntimeMode } from '../../shared/preferences';
import { IPC_CHANNELS } from '../../shared/constants';
import type { Harness } from '../../shared/harness';
import { CONVERSATION_REQUEST_ID, MCP_APP_DOCUMENT_SCHEME } from '../../shared/machineConversation';
import type {
  ConversationCheckoutOptions,
  ConversationFolderAnswerResult,
  ConversationImage,
  ConversationPortAnswer,
} from '../../shared/machineConversation';
import type { CheckoutContext } from '../../shared/sessionCheckout';
import type { NewSessionFields, Session, Workspace } from '../../shared/workspace';
import { guardedIpc } from '../guardedIpc';
import { getLoginEnv } from '../LoginEnvironment';
import { JsonStateFile } from '../state/JsonStateFile';
import { exposeToTests, isTest } from '../test-mode';
import { getWorkspaceFor } from '../window-manager';
import { AppDocuments } from './appDocuments';
import { answerCheckoutOptions, currentCheckoutOnly } from './checkoutOptions';
import { ConversationFollowers } from './ConversationFollowers';
import { ConversationService, hostSessionIdOf, startsAsConversation } from './ConversationService';
import type { ConversationWindow } from './ConversationService';
import { FolderAnswerStore } from './FolderAnswerStore';
import { loadFollowerModule } from './followerModule';
import type { FolderAnswersStateFile } from './FolderAnswerStore';
import { machineHostFolders, machineHostLogFile, machineHostProgram } from './hostProgram';
import { readLocalImage } from './localImages';
import { MachineHostProcess } from './MachineHostProcess';
import { loadRunnerProtocol, machineHostCalls } from './machineHostClient';
import { openRelay } from './relay';
import type { RelayPort } from './relay';

/**
 * The Electron side of the machine host: it starts the host as Consola starts, stops it as
 * Consola quits, and answers the four calls a window makes (`conversation:open-port`,
 * `conversation:answer-folder`, `conversation:app-document-address`, `conversation:read-image`),
 * each registered through `guardedIpc`, so only a Consola window's main frame reaches them. A port
 * goes to that frame alone (`senderFrame.postMessage`), one end of a `MessageChannelMain` whose
 * other end main relays to the host (`relay.ts`). An MCP app's saved document is served on main's own scheme
 * (`MCP_APP_DOCUMENT_SCHEME`, registered privileged in `index.ts`, handled here on the windows'
 * session alone), to an address main made for one window (`appDocuments.ts`).
 */

/** The longest session id a window may name: the host's own limit. */
const SESSION_ID_MAX = 200;

export interface ConversationRecordsAccess {
  workspaces: { getAll(): Workspace[]; onChange(listener: (all: Workspace[]) => void): () => void };
  harnesses: { getAll(): Harness[] };
  /** Rebuilds a removed worktree before anything starts in it (`WorktreeRebuilder`). */
  prepareFolder(workspace: Workspace, session: Session): Promise<void>;
  /** Whether a session's terminal is running now: a terminal session never opens on the host. */
  terminalRunning(instanceId: string): boolean;
  /** The access mode a new conversation opens in: the person's last choice (`Preferences`). */
  runtimeMode(): ConversationRuntimeMode;
  /**
   * The managed worktrees folder (`WorktreeService.worktreeRoot`): the host puts a conversation's
   * own worktrees there, so main's rules for its worktrees hold for them.
   */
  worktreesDir: string;
  /** Whether a folder is one of Consola's own worktrees (`WorktreeService.isManagedPath`). */
  isManagedPath(dir: string): boolean;
  /** A folder's branches and worktrees (`SessionCheckoutService.list`). */
  checkoutContext(folder: string): Promise<CheckoutContext>;
}

export interface Conversations {
  service: ConversationService;
  host: MachineHostProcess;
  /** Main's own followers of every conversation open on the host (42.38). */
  followers: ConversationFollowers;
  /**
   * Whether a session a window asks for starts as a conversation on the machine host
   * (`startsAsConversation`): main's decision, as it creates the session.
   */
  startsAsConversation(fields: NewSessionFields): boolean;
  /** A window left its workspace: its ports close, and its app documents' addresses. */
  detachWindow(contentsId: number): void;
  dispose(): void;
}

/**
 * Where a picture a session's answer embeds may be: the person's home and temporary folders, where
 * agents leave screenshots (often in another worktree than the session's), and the session's own,
 * as the person's records name it: never one the agent reported it moved to (`agentCwd`).
 */
function imageFolders(workspaces: readonly Workspace[], sessionId: string): string[] {
  const folders = [os.homedir(), os.tmpdir()];
  if (process.platform !== 'win32') folders.push('/tmp', '/private/tmp');
  for (const workspace of workspaces) {
    const session = workspace.sessions.find((candidate) => candidate.id === sessionId);
    if (session === undefined) continue;
    for (const folder of [session.cwd, ...workspace.scopes.map((s) => s.path)]) {
      if (folder) folders.push(folder);
    }
  }
  return folders;
}

function windowOf(
  contents: WebContents,
  frame: IpcMainInvokeEvent['senderFrame'],
): ConversationWindow {
  // Read once, while it is alive: a destroyed contents throws on `.id`.
  const id = contents.id;
  return {
    id,
    workspaceId: () => {
      if (contents.isDestroyed()) return undefined;
      const window = BrowserWindow.fromWebContents(contents);
      return window ? getWorkspaceFor(window) : undefined;
    },
    deliver: (requestId, port) => {
      const transferred = port as Electron.MessagePortMain;
      if (!frame || frame.isDestroyed()) {
        transferred.close();
        return;
      }
      frame.postMessage(IPC_CHANNELS.CONVERSATION_PORT, { requestId }, [transferred]);
    },
  };
}

/** Adapts Node's `MessagePort` (one end of a follower's channel) to what a relay uses. */
function nodeRelayPortOf(port: MessagePort): RelayPort {
  return {
    postMessage: (message) => port.postMessage(message),
    start: () => port.start(),
    close: () => port.close(),
    on: (event, listener) =>
      event === 'message'
        ? port.on('message', (data: unknown) => listener({ data }))
        : port.on('close', () => listener({ data: undefined })),
  };
}

/** Adapts Electron's `MessagePortMain` to what a relay uses. */
function relayPortOf(port: Electron.MessagePortMain): RelayPort {
  return {
    postMessage: (message) => port.postMessage(message),
    start: () => port.start(),
    close: () => port.close(),
    on: (event, listener) =>
      event === 'message'
        ? port.on('message', (message) => listener({ data: message.data }))
        : port.on('close', () => listener({ data: undefined })),
  };
}

export function setupConversations(records: ConversationRecordsAccess): Conversations {
  const userData = app.getPath('userData');
  const folders = machineHostFolders({
    userData,
    tmpdir: os.tmpdir(),
    uid: typeof process.getuid === 'function' ? process.getuid() : 0,
  });
  const program = () =>
    machineHostProgram({
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
      execPath: process.execPath,
      isTest,
      testProgram: process.env.CONSOLA_TEST_MACHINE_HOST,
      exists: (file) => fs.existsSync(file),
    });
  const host = new MachineHostProcess({
    program,
    stateDir: folders.stateDir,
    socketPath: folders.socketPath,
    worktreesDir: records.worktreesDir,
    env: getLoginEnv,
    logFile: machineHostLogFile({
      installed: app.isPackaged && !isTest,
      logs: app.getPath('logs'),
      userData,
    }),
  });
  // `@consola/runner-protocol` (ESM) is loaded now, never as main's modules load: should
  // `require` fail on it inside `app.asar`, only conversations stop, and say why.
  void loadRunnerProtocol().catch((error: unknown) =>
    console.error(`[conversations] ${error instanceof Error ? error.message : String(error)}`),
  );
  const answers = new FolderAnswerStore(
    new JsonStateFile<FolderAnswersStateFile>(path.join(userData, 'folder-answers.json')),
  );
  answers.load();

  const locate = (sessionId: string) => {
    for (const workspace of records.workspaces.getAll()) {
      const session = workspace.sessions.find((candidate) => candidate.id === sessionId);
      if (session) return { workspace, session };
    }
    return undefined;
  };
  const service = new ConversationService({
    host,
    calls: machineHostCalls,
    locate,
    harness: (harnessId) => records.harnesses.getAll().find((harness) => harness.id === harnessId),
    answers,
    realpath: (folder) => fs.promises.realpath(folder),
    prepareFolder: records.prepareFolder,
    terminalRunning: records.terminalRunning,
    runtimeMode: records.runtimeMode,
    channel: () => {
      const { port1, port2 } = new MessageChannelMain();
      return { local: relayPortOf(port1), remote: port2 };
    },
    relay: openRelay,
  });

  // Main follows every conversation open on the host, with or without a window on it.
  const followerModule = loadFollowerModule();
  const followers = new ConversationFollowers({
    opened: () => service.openSessions(),
    onOpenedChange: (listener) => service.onOpenedChange(listener),
    host,
    channel: () => {
      const { port1, port2 } = new MessageChannel();
      return { local: nodeRelayPortOf(port1), remote: port2 };
    },
    relay: openRelay,
    follow: (options) =>
      followerModule
        ? followerModule.followConversation(options)
        : {
            send: () => Promise.reject(new Error('Conversations are not followed in this build.')),
            resumeAfterLimit: () =>
              Promise.reject(new Error('Conversations are not followed in this build.')),
            close: () => undefined,
          },
  });
  if (followerModule) followers.start();

  const stopEndingWithHost = host.onExit(() => service.hostEnded());
  const stopPruning = records.workspaces.onChange((all) => {
    const live = new Map<string, string>();
    for (const workspace of all) {
      for (const session of workspace.sessions) live.set(session.id, hostSessionIdOf(session));
    }
    void service.prune(live);
  });

  // An MCP app's saved document, to a window that has its session open (42.43, CON-211).
  const documents = new AppDocuments({
    isOpenIn: (window, sessionId) => service.isOpenIn(window, sessionId),
    read: (sessionId, attachmentId) => service.appDocument(sessionId, attachmentId),
  });
  protocol.handle(MCP_APP_DOCUMENT_SCHEME, (request) => documents.serve(request));

  // A window's ports, and its app documents' addresses, close with it.
  const watched = new Set<number>();
  const watch = (contents: WebContents, id: number) => {
    if (watched.has(id)) return;
    watched.add(id);
    contents.once('destroyed', () => {
      watched.delete(id);
      service.detachWindow(id);
      documents.forgetWindow(id);
    });
  };

  // How many ports main handed a window per session, for a test that a conversation stayed
  // connected while its pane was away, rather than opened again.
  const portsGiven = new Map<string, number>();
  guardedIpc.handle(
    IPC_CHANNELS.CONVERSATION_OPEN_PORT,
    async (event, sessionId: unknown, requestId: unknown): Promise<ConversationPortAnswer> => {
      if (
        typeof sessionId !== 'string' ||
        sessionId.length > SESSION_ID_MAX ||
        typeof requestId !== 'string' ||
        !CONVERSATION_REQUEST_ID.test(requestId)
      ) {
        return {
          status: 'refused',
          reason: 'A port is asked for by a session id and a request id.',
        };
      }
      const window = windowOf(event.sender, event.senderFrame);
      watch(event.sender, window.id);
      const answer = await service.openPort(window, sessionId, requestId);
      if (isTest && answer.status === 'port') {
        portsGiven.set(sessionId, (portsGiven.get(sessionId) ?? 0) + 1);
      }
      return answer;
    },
  );
  guardedIpc.handle(
    IPC_CHANNELS.CONVERSATION_ANSWER_FOLDER,
    async (event, sessionId: unknown, answer: unknown): Promise<ConversationFolderAnswerResult> => {
      if (typeof sessionId !== 'string' || (answer !== 'yes' && answer !== 'no')) {
        return { status: 'refused', reason: 'An answer names a session and says yes or no.' };
      }
      return service.answerFolder(windowOf(event.sender, event.senderFrame), sessionId, answer);
    },
  );
  guardedIpc.handle(
    IPC_CHANNELS.CONVERSATION_APP_DOCUMENT_ADDRESS,
    async (event, sessionId: unknown, attachmentId: unknown): Promise<string | null> => {
      if (typeof sessionId !== 'string' || sessionId.length > SESSION_ID_MAX) return null;
      const window = windowOf(event.sender, event.senderFrame);
      watch(event.sender, window.id);
      return documents.address(window, sessionId, attachmentId);
    },
  );

  guardedIpc.handle(
    IPC_CHANNELS.CONVERSATION_READ_IMAGE,
    async (event, sessionId: unknown, file: unknown): Promise<ConversationImage | null> => {
      if (typeof sessionId !== 'string' || sessionId.length > SESSION_ID_MAX) return null;
      if (!service.isDrawnIn(windowOf(event.sender, event.senderFrame), sessionId)) return null;
      return readLocalImage(file, imageFolders(records.workspaces.getAll(), sessionId));
    },
  );

  guardedIpc.handle(
    IPC_CHANNELS.CONVERSATION_CHECKOUT_OPTIONS,
    async (event, sessionId: unknown): Promise<ConversationCheckoutOptions> => {
      if (typeof sessionId !== 'string' || sessionId.length > SESSION_ID_MAX) {
        return currentCheckoutOnly('');
      }
      // Only a window that holds the session's workspace is told anything of its folder.
      return answerCheckoutOptions(
        windowOf(event.sender, event.senderFrame).workspaceId(),
        locate(sessionId),
        {
          hostOffersWorktrees: host.offersWorktrees,
          isManagedPath: records.isManagedPath,
          checkoutContext: records.checkoutContext,
        },
      );
    },
  );

  host.start();
  // Quitting stops the host: SIGTERM now, and its stdin pipe closes as Consola's process ends.
  const stopHost = () => void host.stop();
  app.on('will-quit', stopHost);
  if (isTest) exposeToTests('machineHost', { pid: () => host.pid, status: () => host.status });
  if (isTest) {
    exposeToTests('conversations', { portsGiven: (id: string) => portsGiven.get(id) ?? 0 });
  }

  return {
    service,
    host,
    followers,
    // A host that is there to start (packaged, staged in development, or a test's) and can be
    // counted on: one starting, or starting again after it ended once it was up, counts. A missing
    // host, one whose last start ended before it was ready, and one main gave up on leave new
    // sessions terminals, so the person can always make a session that works.
    startsAsConversation: (fields) =>
      startsAsConversation(
        fields,
        records.harnesses.getAll().find((harness) => harness.id === fields.harnessId),
        'program' in program() && !host.failing,
      ),
    detachWindow: (contentsId) => {
      service.detachWindow(contentsId);
      documents.forgetWindow(contentsId);
    },
    dispose: () => {
      followers.dispose();
      stopEndingWithHost();
      stopPruning();
      guardedIpc.removeHandler(IPC_CHANNELS.CONVERSATION_OPEN_PORT);
      guardedIpc.removeHandler(IPC_CHANNELS.CONVERSATION_ANSWER_FOLDER);
      guardedIpc.removeHandler(IPC_CHANNELS.CONVERSATION_READ_IMAGE);
      guardedIpc.removeHandler(IPC_CHANNELS.CONVERSATION_APP_DOCUMENT_ADDRESS);
      guardedIpc.removeHandler(IPC_CHANNELS.CONVERSATION_CHECKOUT_OPTIONS);
      if (protocol.isProtocolHandled(MCP_APP_DOCUMENT_SCHEME)) {
        protocol.unhandle(MCP_APP_DOCUMENT_SCHEME);
      }
    },
  };
}
