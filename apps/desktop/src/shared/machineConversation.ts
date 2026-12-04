/**
 * A session's conversation on the machine host (`@consola/host`'s `consola-machine-host`), as the
 * renderer reaches it: a `MessagePort` main relays, frame by frame, to the host's socket for that
 * session alone (`main/machineHost/`). The renderer names the session and nothing else; main
 * builds every open from its own records (the harness record, the session's folder, its model),
 * so no binary, folder, harness or instance the renderer sends ever reaches the host.
 */

import type {
  ConversationSignInAnswer,
  ConversationSignInChange,
  HarnessSignInState,
} from './harnessSignIn';

/** The desktop's drivers the machine host runs (`@consola/host`'s `MACHINE_HARNESSES`). */
export const MACHINE_DRIVERS: readonly string[] = ['claude', 'codex'];

/**
 * The origins an image in a conversation may load from: none. An agent's answer is untrusted, and
 * an image URL can carry data out, so `@consola/conversation-ui` draws every web image as a link
 * instead; the renderer's page holds the same behind it (`img-src` in `index.html` names no
 * remote origin). A picture on this computer is main's to read (`conversationAPI.readImage`). Widening it is main's decision and the page's policy's, never a window's.
 */
export const CONVERSATION_IMAGE_ORIGINS: readonly string[] = [];

/**
 * The scheme an MCP app's saved document is served on, by main alone (42.43, CON-211): a
 * privileged standard scheme of its own, so a document's origin is never the renderer's page's
 * or any web page's, and only the window's own session can load it (the in-app browser's pages
 * are in partitions of their own). Its addresses are main's to make
 * (`conversationAPI.appDocumentAddress`); the renderer never names a path.
 */
export const MCP_APP_DOCUMENT_SCHEME = 'consola-app';

/** How the preload hands the renderer a port: `window.postMessage` with this `type`. */
export const CONVERSATION_PORT_MESSAGE = 'consola:conversation-port';

/** A port's correlation id: what the renderer's bridge makes (`crypto.randomUUID()`). */
export const CONVERSATION_REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;

/** The person's answer for a folder: may its own settings, hooks and MCP servers load? */
export type ConversationFolderAnswer = 'yes' | 'no';

/**
 * What the machine host asks before a session opens in a folder its harness's CLI does not
 * trust: the folder's real path, which main keeps the answer by, the harness it would run on,
 * and what that CLI would load as the folder's own (relative paths, each on one line; possibly
 * none, and the answer still counts for whatever the folder holds later).
 */
export interface ConversationFolderQuestion {
  cwd: string;
  harnessId: string;
  loads: string[];
}

/**
 * Main's answer to a port ask.
 *
 * - `port`: the port is on its way, posted to the window under the ask's `requestId`.
 * - `question`: nothing opens until the person answers it (`answerFolder`); then ask again.
 * - `refused`: final for this session as it is, in words (a session with a tool policy, a
 *   harness the machine host does not run, a conversation that began loading its folder and whose
 *   folder is now answered no).
 * - `unavailable`: the machine host is not there yet (starting, restarting, not built); ask
 *   again later.
 */
export type ConversationPortAnswer =
  | { status: 'port' }
  | { status: 'question'; question: ConversationFolderQuestion }
  | { status: 'refused'; reason: string }
  | { status: 'unavailable'; reason: string };

/** Main's answer to the person's answer for a folder. */
export type ConversationFolderAnswerResult =
  | { status: 'answered' }
  | { status: 'refused'; reason: string };

/** A raster picture main read for a conversation's window. */
export interface ConversationImage {
  type: string;
  bytes: Uint8Array;
}

/**
 * Where an empty conversation may start its work, as main reads it for the composer's checkout
 * strip: the session's folder, whether the machine host can give the conversation a worktree of
 * its own there, the bases a new worktree may start from, and the most recent other conversation's
 * worktree of the same repository.
 */
export interface ConversationCheckoutOptions {
  /** The session's folder (`sessionFolder`), which the host's project is rooted at. */
  folder: string;
  /**
   * Whether a new worktree is offered: the session is a conversation, the host was started with a
   * worktrees folder, and the folder is a repository's top level, not a linked worktree.
   */
  offersWorktrees: boolean;
  /** The folder's checkout now. */
  current: { branch: string | null; isWorktree: boolean };
  /** What a new worktree may start from: local branches first, then remote ones. */
  bases: string[];
  /** The current branch, else what `origin/HEAD` names. */
  defaultBase: string | null;
  /** Whether the repository has a remote: "Start from origin" is offered only then. */
  hasRemote: boolean;
  /**
   * The most recently active other session's worktree of the same repository, if any: one of
   * Consola's own worktrees, there now. Null where no worktree is offered.
   */
  previous: { path: string; branch: string | null } | null;
  /**
   * The workspace's choice for new conversations (`Workspace.conversationCheckout`); always
   * `current` where no worktree is offered.
   */
  defaultChoice: 'current' | 'new-worktree';
}

/** What the preload exposes as `window.conversationAPI`. Reach it through `conversationBridge`. */
export interface ConversationAPI {
  /**
   * Asks main for a port to the session's conversation. The port itself comes by
   * `window.postMessage` (`CONVERSATION_PORT_MESSAGE`, with `requestId`), from the window
   * itself, since Electron's bridge cannot pass one.
   */
  openPort: (sessionId: string, requestId: string) => Promise<ConversationPortAnswer>;
  /** The person's answer to the question main last put for this session's folder. */
  answerFolder: (
    sessionId: string,
    answer: ConversationFolderAnswer,
  ) => Promise<ConversationFolderAnswerResult>;
  /**
   * Where an MCP app's document the session's thread drew is served for this window
   * (`MCP_APP_DOCUMENT_SCHEME`, with a grant of a minute for this window, that session and that
   * document), or null when there is none to draw: the window has no conversation of that session
   * open, or its thread saved no such document. Asked each time an app's frame opens.
   */
  appDocumentAddress: (sessionId: string, attachmentId: string) => Promise<string | null>;
  /**
   * A picture on this computer that the session's conversation embeds by its absolute path, or
   * null when main reads none: the session is no conversation of the window's workspace, or the path
   * is not a raster picture in a folder main allows.
   */
  readImage: (sessionId: string, path: string) => Promise<ConversationImage | null>;
  /**
   * Where the session's empty conversation may start its work, for the composer's checkout strip.
   * Main answers only a window that holds the session's workspace; any other gets nothing offered.
   */
  checkoutOptions: (sessionId: string) => Promise<ConversationCheckoutOptions>;
  /**
   * Starts the CLI's own sign-in for the session's harness, from the run that failed signed out.
   * Main builds the command from its own records; how it goes comes by `onSignInChanged`.
   */
  signIn: (sessionId: string, runId: string) => Promise<ConversationSignInAnswer>;
  /** Gives up a sign-in that waits for the person's browser. */
  cancelSignIn: (sessionId: string) => Promise<void>;
  /** Where the session's harness's sign-in stands now. */
  signInState: (sessionId: string) => Promise<HarnessSignInState>;
  /** Hears each change, for the sessions of this window's workspace. Returns the unsubscribe. */
  onSignInChanged: (callback: (change: ConversationSignInChange) => void) => () => void;
}
