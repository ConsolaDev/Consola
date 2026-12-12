import type {
  ConversationSignInAnswer,
  ConversationSignInChange,
  HarnessSignInState,
} from '../../shared/harnessSignIn';
import { CONVERSATION_PORT_MESSAGE } from '../../shared/machineConversation';
import type {
  ConversationCheckoutOptions,
  ConversationFolderAnswer,
  ConversationFolderAnswerResult,
  ConversationFolderQuestion,
  ConversationPortAnswer,
} from '../../shared/machineConversation';

/**
 * A session's conversation on the machine host: the one place the renderer reaches
 * `window.conversationAPI`. It asks main for a port to the session's conversation (main builds
 * the open from its own records and relays the port to the host's socket for that session) and
 * takes the port the preload posts to the window; and it asks where an MCP app's saved document
 * is served for this window (`appDocumentAddress`), by the session and the attachment its tool
 * row names, never a path. A picture an answer embeds by its path on this computer is main's to
 * read (`readImage`), since main decides which files it reads. Where an empty conversation may
 * start its work (the current checkout, a new worktree from a base, the previous worktree) is
 * main's to read too (`checkoutOptions`), by the session alone.
 *
 * - **The port must come from main.** A frame inside the page (an MCP app's) can post to the
 *   window too, so only a message whose source is the window itself, of the preload's type and
 *   the ask's own id, is taken: `@consola/conversation-client`'s transport trusts whatever port
 *   it is handed.
 * - **An ask can be given up** (`signal`: the client's setup timeout, Retry, an unmount). A port
 *   that arrives after that is nobody's, and is closed as it comes.
 */

/** What an ask for a port came to. */
export type OpenedConversation =
  | { status: 'port'; port: MessagePort }
  | { status: 'question'; question: ConversationFolderQuestion }
  | { status: 'refused'; reason: string }
  | { status: 'unavailable'; reason: string };

/** How long the port may take to come once main said it is on its way. */
export const PORT_ARRIVAL_MS = 10_000;

/** A message event, as far as the bridge reads one. */
export interface PortMessageEvent {
  readonly source: unknown;
  readonly data: unknown;
  readonly ports: readonly MessagePort[];
}

/** Where ports are posted: the window, or a stand-in in a test. */
export interface PortTarget {
  addEventListener(type: 'message', listener: (event: PortMessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: PortMessageEvent) => void): void;
}

/**
 * Waits on `target` for the port posted under `requestId` by `self` (the window itself). Once
 * `abandon`ed, a port already come or still to come is closed, and the wait ends after
 * `PORT_ARRIVAL_MS`.
 */
export function awaitPort(
  target: PortTarget,
  self: unknown,
  requestId: string,
): { readonly port: Promise<MessagePort>; abandon(): void } {
  let abandoned = false;
  let arrived: MessagePort | undefined;
  let take: ((port: MessagePort) => void) | undefined;
  let lingering: ReturnType<typeof setTimeout> | undefined;
  const port = new Promise<MessagePort>((resolve) => {
    take = resolve;
  });
  const stop = () => {
    target.removeEventListener('message', listener);
    if (lingering !== undefined) clearTimeout(lingering);
  };
  const listener = (event: PortMessageEvent) => {
    if (event.source !== self) return;
    const data = event.data as { type?: unknown; requestId?: unknown } | null;
    if (data?.type !== CONVERSATION_PORT_MESSAGE || data.requestId !== requestId) return;
    const [posted] = event.ports;
    if (!posted) return;
    stop();
    if (abandoned) {
      posted.close();
      return;
    }
    arrived = posted;
    take?.(posted);
  };
  target.addEventListener('message', listener);
  return {
    port,
    abandon: () => {
      if (abandoned) return;
      abandoned = true;
      if (arrived) {
        arrived.close();
        return;
      }
      lingering = setTimeout(stop, PORT_ARRIVAL_MS);
    },
  };
}

const abortError = () => new DOMException('The ask for a port was given up.', 'AbortError');

export const conversationBridge = {
  /**
   * Asks for a port to the session's conversation: the port, the folder question to put to the
   * person first, a refusal in words, or "not yet". Rejects with an `AbortError` once `signal`
   * aborts, closing any port that comes after.
   */
  async openPort(
    sessionId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<OpenedConversation> {
    const { signal } = options;
    if (signal?.aborted) throw abortError();
    const requestId = crypto.randomUUID();
    const waiting = awaitPort(window, window, requestId);
    let answer: ConversationPortAnswer;
    try {
      answer = await window.conversationAPI.openPort(sessionId, requestId);
    } catch (error) {
      waiting.abandon();
      throw error;
    }
    if (answer.status !== 'port' || signal?.aborted) {
      waiting.abandon();
      if (signal?.aborted) throw abortError();
      return answer.status === 'port' ? { status: 'unavailable', reason: 'No port came.' } : answer;
    }
    return new Promise<OpenedConversation>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanUp();
        waiting.abandon();
        resolve({ status: 'unavailable', reason: 'The port did not come in time.' });
      }, PORT_ARRIVAL_MS);
      const onAbort = () => {
        cleanUp();
        waiting.abandon();
        reject(abortError());
      };
      const cleanUp = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      void waiting.port.then((port) => {
        cleanUp();
        resolve({ status: 'port', port });
      });
    });
  },

  /** The person's answer to the folder question main last put for this session. */
  answerFolder(
    sessionId: string,
    answer: ConversationFolderAnswer,
  ): Promise<ConversationFolderAnswerResult> {
    return window.conversationAPI.answerFolder(sessionId, answer);
  },

  /**
   * Where the session's saved MCP app document `attachmentId` is served for this window (main's
   * own scheme, with a short grant for this window, that session and that document), or
   * undefined when there is none to draw: its tool is then a plain row.
   */
  async appDocumentAddress(sessionId: string, attachmentId: string): Promise<string | undefined> {
    const address = await window.conversationAPI.appDocumentAddress(sessionId, attachmentId);
    return typeof address === 'string' ? address : undefined;
  },

  /**
   * A picture on this computer that the session's conversation embeds by its absolute path, as
   * main read it; undefined when there is none to draw.
   */
  async readImage(sessionId: string, path: string): Promise<Blob | undefined> {
    const image = await window.conversationAPI.readImage(sessionId, path);
    return image ? new Blob([new Uint8Array(image.bytes)], { type: image.type }) : undefined;
  },

  /**
   * Where the session's empty conversation may start its work, as main reads it from the
   * session's folder and records, for the composer's checkout strip: nothing offered beyond the
   * current checkout for a window that does not hold the session's workspace.
   */
  checkoutOptions(sessionId: string): Promise<ConversationCheckoutOptions> {
    return window.conversationAPI.checkoutOptions(sessionId);
  },

  /**
   * Starts the CLI's own sign-in for the session's harness, from the run that failed signed out.
   * The window names the session and the run; main does the rest.
   */
  signIn(sessionId: string, runId: string): Promise<ConversationSignInAnswer> {
    return window.conversationAPI.signIn(sessionId, runId);
  },

  /** Gives up a sign-in that waits for the person's browser. */
  cancelSignIn(sessionId: string): Promise<void> {
    return window.conversationAPI.cancelSignIn(sessionId);
  },

  /** Where the session's harness's sign-in stands now. */
  signInState(sessionId: string): Promise<HarnessSignInState> {
    return window.conversationAPI.signInState(sessionId);
  },

  /** Hears each change of a sign-in, for this window's sessions. Returns the unsubscribe. */
  onSignInChanged(callback: (change: ConversationSignInChange) => void): () => void {
    return window.conversationAPI.onSignInChanged(callback);
  },
};
