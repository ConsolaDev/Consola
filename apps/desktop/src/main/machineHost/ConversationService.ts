import type { FolderQuestion } from '@consola/runner-protocol';
import type { ConversationRuntimeMode } from '../../shared/preferences';
import { launchFieldsFor } from '../../shared/harness';
import type { Harness } from '../../shared/harness';
import type {
  ConversationFolderAnswer,
  ConversationFolderAnswerResult,
  ConversationPortAnswer,
} from '../../shared/machineConversation';
import { MACHINE_DRIVERS } from '../../shared/machineConversation';
import type { NewSessionFields, Session, Workspace } from '../../shared/workspace';
import { toHarnessConfig } from '../drivers/HarnessDriver';
import type {
  MachineAppDocument,
  MachineHarnessRecord,
  MachineHostCalls,
  MachineOpenAnswer,
  MachineOpenRequest,
  MachineWorktrees,
} from './machineHostClient';
import { MachineHostAnswerTooLarge } from './machineHostClient';
import type { MachineHostState } from './MachineHostProcess';
import type { Relay, RelayPort } from './relay';

/**
 * A session's conversation on the machine host, as main hands it to a window (42.37, CON-205).
 *
 * Reaching the host's socket is running any binary as the person: an open names its harness
 * record whole, and the host runs that record's binary with the person's user, environment and
 * login. So the window names a session and nothing else. Main finds the session in its own
 * records, checks the window holds that session's workspace, and builds the open itself: the
 * harness record the session runs on (`machineHarnessRecord`), the folder it launches in
 * (`sessionFolder`), its model, the person's answer for that folder (`FolderAnswerStore`) and
 * the access mode a new thread opens in, the person's last choice (`Preferences`).
 * Only then does it open the host's socket for that one session and hand the window a port to it
 * (`relay.ts`), so the port reaches no other session.
 *
 * Folder trust (CON-234): an open in a folder the harness's CLI does not trust, with no answer,
 * comes back as a question, which the window shows the person (`question`); main keeps it for the
 * session, and the answer (`answerFolder`) is recorded under the folder's real path, which every
 * later open there sends. A no closes every session open in that folder that loads its settings
 * (`harness-<id>`): the host judges an answer only as a session opens, and a conversation that
 * began loading the folder is then refused, in words, as it reopens. A refusal without a question
 * is final.
 *
 * The conversation outlives its ports: a port closing ends only its socket, and the session runs
 * on in the host until it is deleted (`prune`) or Consola quits.
 */

export { MACHINE_DRIVERS };

/** The prefix of the instance a session runs on when it loads its folder's own settings. */
const FOLDER_LOADING_INSTANCE = 'harness-';

/**
 * The session's id on the machine host: its conversation's, so a conversation the record replaces
 * (a fresh one, a harness switch) is a new thread there, never the old one reopened elsewhere.
 */
export function hostSessionIdOf(session: Pick<Session, 'claudeSessionId'>): string {
  return session.claudeSessionId;
}

/**
 * The record the host runs a session on: the harness's launch fields, from main's own record,
 * read as a terminal launch of it reads them (`toHarnessConfig`). A path typed from home
 * (`~/.claude-work`) goes as the home folder's, a blank one as none; the host takes only an
 * absolute path, so `~someone/` goes as written and the host refuses it, in words.
 */
export function machineHarnessRecord(harness: Harness): MachineHarnessRecord {
  const { binaryPath, configDir, extraArgs } = toHarnessConfig(launchFieldsFor(harness));
  return {
    id: harness.id,
    driverId: harness.driverId,
    ...(binaryPath ? { binaryPath } : {}),
    ...(configDir ? { configDir } : {}),
    extraArgs: [...extraArgs],
  };
}

/** The folder a session launches in: its own checkout, else its scope's. Never `agentCwd`. */
export function sessionFolder(workspace: Workspace, session: Session): string | undefined {
  if (session.cwd) return session.cwd;
  return workspace.scopes.find((scope) => scope.id === session.scopeId)?.path;
}

/** Why a session runs in a terminal, in words: it was made one, and stays one until it is closed. */
export const TERMINAL_SESSION_WORDS =
  'This session runs in a terminal, and stays one until it is closed.';

/**
 * Whether a session a window asks main to make starts as a conversation on the machine host
 * (42.39, CON-207), from main's own records: an interactive session with no tool policy, on a
 * harness the host runs, while this app has a machine host to run it on (`hostOffered`: a
 * packaged or staged host, or the one a test run names, that is not failing to start). Every
 * other new session is a terminal, as before. Main decides it as it creates the session; a
 * window never does.
 */
export function startsAsConversation(
  fields: Pick<NewSessionFields, 'kind' | 'toolPolicy' | 'automation'>,
  harness: Harness | undefined,
  hostOffered: boolean,
): boolean {
  if (!hostOffered || !harness || harness.archived) return false;
  if (fields.toolPolicy || fields.automation) return false;
  if ((fields.kind ?? 'interactive') !== 'interactive') return false;
  return MACHINE_DRIVERS.includes(harness.driverId);
}

/**
 * Why a session cannot be a conversation on the machine host, in words; null when it can.
 *
 * Only a session main made a conversation (`onMachineHost`) is opened there. Every other is a
 * terminal session, and stays one until it is closed (CON-204): its conversation is the CLI's
 * transcript, which the host never reads, and a thread opened beside it would be a second agent
 * in its folder. A conversation session that somehow ran in a terminal (`hasStarted`), or has one
 * running now, is refused the same way.
 */
export function conversationRefusal(
  session: Session,
  harness: Harness | undefined,
  terminalRunning = false,
): string | null {
  if (session.toolPolicy || session.automation) {
    return "A session with a tool policy runs in a terminal, under its policy, never on the Mac's machine host.";
  }
  if (session.kind === 'conductor') return 'A conductor runs in a terminal.';
  if (!session.onMachineHost || session.hasStarted || terminalRunning) {
    return TERMINAL_SESSION_WORDS;
  }
  if (!harness) return "This session's harness is gone.";
  if (!MACHINE_DRIVERS.includes(harness.driverId)) {
    return `Conversations do not run on ${harness.driverId} yet.`;
  }
  return null;
}

/** A window, as the service sees it: its web contents' id, its workspace, and its delivery. */
export interface ConversationWindow {
  readonly id: number;
  /** The workspace the window holds now (main's registry), or none. */
  workspaceId(): string | null | undefined;
  /** Hands the window the port's far end under the ask's id (the main frame's `postMessage`). */
  deliver(requestId: string, port: unknown): void;
}

export interface ConversationServiceDeps {
  /**
   * The machine host's socket, once it is ready; rejects in words when it is not there. Its
   * `status` says whether main gave up on it (`failed`).
   */
  host: { ready(): Promise<string>; readonly status?: MachineHostState };
  calls: MachineHostCalls;
  /** The session with this id, and the workspace that holds it, from main's records. */
  locate(sessionId: string): { workspace: Workspace; session: Session } | undefined;
  /** The harness record with this id, archived ones included. */
  harness(harnessId: string): Harness | undefined;
  answers: {
    get(realPath: string): ConversationFolderAnswer | undefined;
    set(realPath: string, answer: ConversationFolderAnswer): void;
  };
  realpath(folder: string): Promise<string>;
  /**
   * The access mode a new thread opens in: the person's last choice in a conversation's switcher
   * (`Preferences.conversationRuntimeMode`). Left out, the host opens it in `approval-required`.
   */
  runtimeMode?(): ConversationRuntimeMode;
  /** Whether the session's terminal (by its `instanceId`) is running now (`TerminalManager`). */
  terminalRunning?(instanceId: string): boolean;
  /** Makes the session's folder exist: a worktree a cleanup rule removed is rebuilt. Throws in words. */
  prepareFolder(workspace: Workspace, session: Session): Promise<void>;
  /** A new channel: the end main keeps, and the far end a window is handed. */
  channel(): { local: RelayPort; remote: unknown };
  relay(options: { socketPath: string; sessionId: string; port: RelayPort }): Promise<Relay>;
  log?: (line: string) => void;
}

/** A session main opened on the host: whose it is, its folder's real path, its instance. */
interface Opened {
  sessionId: string;
  folder: string;
  instanceId: string;
}

/** A question the host put for a session's folder, waiting for the person. */
interface Pending {
  folder: string;
  question: FolderQuestion;
}

/** What an open was built for: the session's conversation on the host, and its harness. */
interface Asked {
  hostSessionId: string;
  harnessId: string;
}

/** Why a check failed, in words, and whether it is the session's own or only the window's. */
interface Problem {
  reason: string;
  ofSession: boolean;
}

/** A session whose conversation or harness changed while its open was under way. */
export const CONVERSATION_CHANGED =
  "This session's conversation changed while it opened: ask again.";

const refused = (reason: string) => ({ status: 'refused', reason }) as const;
const unavailable = (reason: string) => ({ status: 'unavailable', reason }) as const;

/** A failed check as the window's answer: a changed conversation is "ask again", the rest final. */
const gaveUp = (problem: Problem): ConversationPortAnswer =>
  problem.reason === CONVERSATION_CHANGED ? unavailable(problem.reason) : refused(problem.reason);

const words = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class ConversationService {
  /** Main's open sessions on the host, by their host id: forgotten when the host ends. */
  private readonly opened = new Map<string, Opened>();
  private readonly pending = new Map<string, Pending>();
  private readonly relaysByWindow = new Map<number, Set<Relay>>();
  private readonly relaysBySession = new Map<string, Set<Relay>>();
  private readonly openedListeners = new Set<() => void>();
  /** Whether the log already said the host's worktree listing is past what main reads. */
  private saidListingTooLarge = false;
  /**
   * Each session whose conversation was open when the host ended, by its host id there, until it
   * is opened again, closed, or its record goes or names another conversation: its window holds
   * its client and opens it again, so the sweep leaves its worktree as it would an open one's.
   */
  private readonly openBeforeRestart = new Map<string, string>();
  /** Each session whose conversation main is closing on the host now, until it is closed. */
  private readonly closing = new Map<string, Promise<void>>();

  constructor(private readonly deps: ConversationServiceDeps) {}

  /** Opens the session's conversation on the host and hands `window` a port to it, or says why not. */
  public async openPort(
    window: ConversationWindow,
    sessionId: string,
    requestId: string,
  ): Promise<ConversationPortAnswer> {
    let found = this.check(window, sessionId);
    if ('reason' in found) return refused(found.reason);
    if (found.session.removedWorktree) {
      try {
        await this.deps.prepareFolder(found.workspace, found.session);
      } catch (error) {
        return refused(words(error));
      }
      found = this.check(window, sessionId);
      if ('reason' in found) return refused(found.reason);
    }
    const { workspace, session, harness } = found;
    // What the open is built for: every check after an await holds the record to it.
    const asked: Asked = { hostSessionId: hostSessionIdOf(session), harnessId: harness.id };
    const { hostSessionId } = asked;
    const cwd = sessionFolder(workspace, session);
    if (!cwd) return refused("This session's folder is gone.");
    let folder: string;
    try {
      folder = await this.deps.realpath(cwd);
    } catch {
      return refused(`This session's folder is not there: ${cwd}`);
    }

    let socketPath: string;
    try {
      socketPath = await this.deps.host.ready();
    } catch (error) {
      // A host main gave up on starts again only with Consola: "Trying again…" would be for good.
      return this.deps.host.status === 'failed' ? refused(words(error)) : unavailable(words(error));
    }
    // The awaits above are a window: the session deleted, a terminal started in it, its
    // conversation replaced, or the window gone elsewhere, opens nothing.
    const before = this.check(window, sessionId, asked);
    if ('reason' in before) return gaveUp(before);
    const answer = this.deps.answers.get(folder);
    const open: MachineOpenRequest = {
      sessionId: hostSessionId,
      cwd,
      harness: machineHarnessRecord(harness),
      ...(session.model ? { model: session.model } : {}),
      ...(answer ? { folderAnswer: answer } : {}),
      // Only main names it: the host takes the mode a thread opens in from main's open alone.
      ...(this.deps.runtimeMode ? { runtimeMode: this.deps.runtimeMode() } : {}),
    };
    let opened: MachineOpenAnswer;
    try {
      opened = await this.deps.calls.open(socketPath, open);
    } catch (error) {
      return unavailable(`The machine host could not open the conversation: ${words(error)}`);
    }
    if (opened.status === 'question') {
      if (opened.question.cwd !== folder) {
        this.log(`The host asked for ${opened.question.cwd}; main keeps the answer for ${folder}.`);
      }
      this.pending.set(sessionId, { folder, question: opened.question });
      const { cwd: questioned, harnessId, loads } = opened.question;
      return { status: 'question', question: { cwd: questioned, harnessId, loads: [...loads] } };
    }
    if (opened.status === 'refused') return refused(opened.reason);
    if (opened.session.sessionId !== hostSessionId || opened.session.harnessId !== harness.id) {
      await this.closeOnHost(socketPath, opened.session.sessionId);
      return refused('The machine host opened another session than the one asked for.');
    }
    // The open took a while too. A session that is no longer this conversation closes on the host
    // at once: a terminal now runs in it (CON-204), or a newer conversation replaced it.
    const after = this.check(window, sessionId, asked);
    if ('reason' in after && after.ofSession) {
      await this.closeOnHost(socketPath, hostSessionId);
      return gaveUp(after);
    }
    this.pending.delete(sessionId);
    this.openBeforeRestart.delete(sessionId);
    const known = this.opened.has(hostSessionId);
    this.opened.set(hostSessionId, { sessionId, folder, instanceId: opened.session.instanceId });
    if (!known) this.openedChanged();
    if ('reason' in after) return gaveUp(after);

    const { local, remote } = this.deps.channel();
    let relay: Relay;
    try {
      relay = await this.deps.relay({ socketPath, sessionId: hostSessionId, port: local });
    } catch (error) {
      return unavailable(words(error));
    }
    const last = this.check(window, sessionId, asked);
    if ('reason' in last) {
      relay.close();
      if (last.ofSession) {
        if (this.opened.delete(hostSessionId)) this.openedChanged();
        await this.closeOnHost(socketPath, hostSessionId);
      }
      return gaveUp(last);
    }
    this.track(window.id, sessionId, relay);
    window.deliver(requestId, remote);
    return { status: 'port' };
  }

  /**
   * The person's answer to the folder question last put for this session, recorded for the
   * folder's real path. A no closes every session open there that loads the folder's settings.
   */
  public async answerFolder(
    window: ConversationWindow,
    sessionId: string,
    answer: ConversationFolderAnswer,
  ): Promise<ConversationFolderAnswerResult> {
    if (answer !== 'yes' && answer !== 'no') return refused('The answer must be yes or no.');
    const held = this.heldBy(window, sessionId);
    if ('reason' in held) return refused(held.reason);
    const pending = this.pending.get(sessionId);
    if (!pending) return refused('No folder question is waiting for this session.');
    this.deps.answers.set(pending.folder, answer);
    // Every question for this folder is answered now.
    for (const [id, other] of this.pending) {
      if (other.folder === pending.folder) this.pending.delete(id);
    }
    if (answer === 'no') await this.closeFolderLoading(pending.folder);
    return { status: 'answered' };
  }

  /** A window closed or left its workspace: its ports close (their sessions run on). */
  public detachWindow(windowId: number): void {
    const relays = this.relaysByWindow.get(windowId);
    if (!relays) return;
    for (const relay of [...relays]) relay.close();
    this.relaysByWindow.delete(windowId);
  }

  /**
   * Closes, on the host and in every window, each session main opened whose record is gone, or
   * whose conversation the record replaced (another host id now). `live` maps each session that
   * exists to its host id.
   */
  public async prune(live: ReadonlyMap<string, string>): Promise<void> {
    for (const sessionId of [...this.pending.keys()]) {
      if (!live.has(sessionId)) this.pending.delete(sessionId);
    }
    for (const [sessionId, hostSessionId] of [...this.openBeforeRestart]) {
      if (live.get(sessionId) !== hostSessionId) this.openBeforeRestart.delete(sessionId);
    }
    const gone = [...this.opened].filter(
      ([hostSessionId, opened]) => live.get(opened.sessionId) !== hostSessionId,
    );
    for (const sessionId of this.relaysBySession.keys()) {
      if (!live.has(sessionId)) this.closeRelaysOf(sessionId);
    }
    if (gone.length === 0) return;
    const done = (async () => {
      const socketPath = await this.deps.host.ready().catch(() => null);
      for (const [hostSessionId, opened] of gone) {
        this.opened.delete(hostSessionId);
        this.closeRelaysOf(opened.sessionId);
        this.openedChanged();
        if (socketPath !== null) await this.closeOnHost(socketPath, hostSessionId);
      }
    })();
    // Each tracked closing settles with `done`, which is awaited here.
    for (const [, opened] of gone) void this.trackClosing(opened.sessionId, done);
    await done;
  }

  /**
   * Closes the session's conversation on the host and in every window, and forgets it: what
   * stopping a session does (`SessionRemover.stop`), so its CLI leaves the folder before a
   * removal looks for processes there. Nothing for a session main has not open.
   */
  public close(sessionId: string): Promise<void> {
    this.pending.delete(sessionId);
    this.openBeforeRestart.delete(sessionId);
    this.closeRelaysOf(sessionId);
    const open = [...this.opened].filter(([, opened]) => opened.sessionId === sessionId);
    if (open.length === 0) return this.whenClosed(sessionId);
    for (const [hostSessionId] of open) this.opened.delete(hostSessionId);
    this.openedChanged();
    return this.trackClosing(
      sessionId,
      (async () => {
        const socketPath = await this.deps.host.ready().catch(() => null);
        if (socketPath === null) return;
        for (const [hostSessionId] of open) await this.closeOnHost(socketPath, hostSessionId);
      })(),
    );
  }

  /**
   * Settles once the session's conversation, if main is closing it on the host now (`close`, or a
   * deleted record's `prune`), is closed there; at once otherwise. Never rejects.
   */
  public whenClosed(sessionId: string): Promise<void> {
    return this.closing.get(sessionId) ?? Promise.resolve();
  }

  /** Keeps `work` as the session's closing until it settles, with any closing already under way. */
  private trackClosing(sessionId: string, work: Promise<void>): Promise<void> {
    const before = this.closing.get(sessionId);
    const done: Promise<void> = Promise.all([before, work]).then(
      () => undefined,
      () => undefined,
    );
    this.closing.set(sessionId, done);
    void done.then(() => {
      if (this.closing.get(sessionId) === done) this.closing.delete(sessionId);
    });
    return done;
  }

  /**
   * Whether main has the session's conversation open on the host (by its own id): open now, or
   * open when the host last ended and not yet opened again, closed or gone.
   */
  public isOpenOnHost(sessionId: string): boolean {
    if (this.openBeforeRestart.has(sessionId)) return true;
    for (const opened of this.opened.values()) if (opened.sessionId === sessionId) return true;
    return false;
  }

  /**
   * The host ended: nothing main opened is open any more (its sockets closed with it). Each one
   * still counts as open for the sweep (`isOpenOnHost`) until it is opened again on the next host,
   * closed, or its record goes: its window opens it again as soon as there is a host.
   */
  public hostEnded(): void {
    if (this.opened.size === 0) return;
    for (const [hostSessionId, opened] of this.opened) {
      this.openBeforeRestart.set(opened.sessionId, hostSessionId);
    }
    this.opened.clear();
    this.openedChanged();
  }

  /** The sessions main has open on the host, by host id: what main's followers follow. */
  public openSessions(): ReadonlyMap<string, Readonly<Opened>> {
    return this.opened;
  }

  /** Hears every change of `openSessions()`, after it is made. Answers the way to stop. */
  public onOpenedChange(listener: () => void): () => void {
    this.openedListeners.add(listener);
    return () => {
      this.openedListeners.delete(listener);
    };
  }

  private openedChanged(): void {
    for (const listener of [...this.openedListeners]) {
      try {
        listener();
      } catch (error) {
        this.log(`A listener of the open sessions failed: ${words(error)}`);
      }
    }
  }

  /**
   * Whether `window` has the session's conversation open now: it holds the session's workspace,
   * and a port main relays to the session is open in it (42.43, CON-211: only such a window may
   * load the session's app documents).
   */
  public isOpenIn(window: ConversationWindow, sessionId: string): boolean {
    if ('reason' in this.heldBy(window, sessionId)) return false;
    const inWindow = this.relaysByWindow.get(window.id);
    const ofSession = this.relaysBySession.get(sessionId);
    if (!inWindow || !ofSession) return false;
    for (const relay of inWindow) if (ofSession.has(relay)) return true;
    return false;
  }

  /**
   * Whether the session is a conversation of the workspace `window` holds, its port open or not: a
   * window draws what it holds of a conversation while the host is away.
   */
  public isDrawnIn(window: ConversationWindow, sessionId: string): boolean {
    const held = this.heldBy(window, sessionId);
    return !('reason' in held) && held.session.onMachineHost === true;
  }

  /**
   * One of the session's saved MCP app documents, as the host serves it: only one the session's
   * thread on the host drew (its id there is `hostSessionIdOf`), with the policy its tool
   * declared. Throws in words when the host is not there or answers what main cannot read.
   */
  public async appDocument(sessionId: string, attachmentId: string): Promise<MachineAppDocument> {
    const located = this.deps.locate(sessionId);
    if (!located) return { status: 'none', reason: 'There is no such session.' };
    const socketPath = await this.deps.host.ready();
    return this.deps.calls.appDocument(socketPath, hostSessionIdOf(located.session), attachmentId);
  }

  /**
   * The worktrees the host's threads name, and the folders it is preparing, or null when the host
   * is not there or answered what main cannot read. Null finds no orphan: main removes a managed
   * worktree no session names only on the host's whole answer.
   */
  public async hostWorktrees(): Promise<MachineWorktrees | null> {
    try {
      const socketPath = await this.deps.host.ready();
      return await this.deps.calls.worktrees(socketPath);
    } catch (error) {
      if (error instanceof MachineHostAnswerTooLarge) {
        // Every sweep would say it again: once is enough to know why none goes.
        if (!this.saidListingTooLarge) {
          this.saidListingTooLarge = true;
          this.log(
            "The machine host's worktree listing is larger than main reads: worktrees no session names are kept, never removed.",
          );
        }
        return null;
      }
      this.log(`The machine host did not list its worktrees: ${words(error)}`);
      return null;
    }
  }

  private async closeFolderLoading(folder: string): Promise<void> {
    const loading = [...this.opened].filter(
      ([, opened]) =>
        opened.folder === folder && opened.instanceId.startsWith(FOLDER_LOADING_INSTANCE),
    );
    if (loading.length === 0) return;
    const socketPath = await this.deps.host.ready().catch(() => null);
    for (const [hostSessionId, opened] of loading) {
      this.opened.delete(hostSessionId);
      this.closeRelaysOf(opened.sessionId);
      this.openedChanged();
      if (socketPath !== null) await this.closeOnHost(socketPath, hostSessionId);
    }
  }

  private async closeOnHost(socketPath: string, hostSessionId: string): Promise<void> {
    try {
      await this.deps.calls.close(socketPath, hostSessionId);
    } catch (error) {
      this.log(`Could not close session ${hostSessionId} on the machine host: ${words(error)}`);
    }
  }

  /**
   * The session as main's records hold it now, with its harness, when `window` holds its
   * workspace and it may be a conversation on the host (`conversationRefusal`, run again on every
   * check); with `asked`, also only while it still names the conversation and harness an open was
   * built for. Else why not, in words, and whether that is the session's own (so that what was
   * opened for it goes) or only the window's.
   */
  private check(
    window: ConversationWindow,
    sessionId: string,
    asked?: Asked,
  ): { workspace: Workspace; session: Session; harness: Harness } | Problem {
    const located = this.deps.locate(sessionId);
    if (!located) return { reason: 'There is no such session.', ofSession: true };
    const { workspace, session } = located;
    const harness = this.deps.harness(session.harnessId);
    const refusal = conversationRefusal(
      session,
      harness,
      this.deps.terminalRunning?.(session.instanceId) ?? false,
    );
    const changed =
      asked !== undefined &&
      (hostSessionIdOf(session) !== asked.hostSessionId || session.harnessId !== asked.harnessId);
    const sessionProblem = refusal ?? (changed ? CONVERSATION_CHANGED : null);
    if (window.workspaceId() !== workspace.id) {
      return {
        reason: "That session is not in this window's workspace.",
        ofSession: sessionProblem !== null,
      };
    }
    if (sessionProblem !== null) return { reason: sessionProblem, ofSession: true };
    if (!harness) return { reason: "This session's harness is gone.", ofSession: true };
    return { workspace, session, harness };
  }

  /** The session, when `window` holds the workspace it is in; else why not, in words. */
  private heldBy(
    window: ConversationWindow,
    sessionId: string,
  ): { workspace: Workspace; session: Session } | { reason: string } {
    const located = typeof sessionId === 'string' ? this.deps.locate(sessionId) : undefined;
    if (!located) return { reason: 'There is no such session.' };
    if (window.workspaceId() !== located.workspace.id) {
      return { reason: "That session is not in this window's workspace." };
    }
    return located;
  }

  private track(windowId: number, sessionId: string, relay: Relay): void {
    const byWindow = this.relaysByWindow.get(windowId) ?? new Set<Relay>();
    byWindow.add(relay);
    this.relaysByWindow.set(windowId, byWindow);
    const bySession = this.relaysBySession.get(sessionId) ?? new Set<Relay>();
    bySession.add(relay);
    this.relaysBySession.set(sessionId, bySession);
    void relay.closed.then(() => {
      byWindow.delete(relay);
      if (byWindow.size === 0 && this.relaysByWindow.get(windowId) === byWindow) {
        this.relaysByWindow.delete(windowId);
      }
      bySession.delete(relay);
      if (bySession.size === 0 && this.relaysBySession.get(sessionId) === bySession) {
        this.relaysBySession.delete(sessionId);
      }
    });
  }

  private closeRelaysOf(sessionId: string): void {
    const relays = this.relaysBySession.get(sessionId);
    if (!relays) return;
    for (const relay of [...relays]) relay.close();
    this.relaysBySession.delete(sessionId);
  }

  private log(line: string): void {
    (this.deps.log ?? ((text: string) => console.warn(`[conversations] ${text}`)))(line);
  }
}
