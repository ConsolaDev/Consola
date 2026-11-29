/**
 * The link between an MCP app's frame and its bridge (`./host.ts`), from t3's web app
 * (`apps/web/src/components/chat/mcpAppDocumentLink.ts` at c1bc3845), edited as it was forked:
 * the page's origin is handed in, so this module names no global.
 *
 * A frame is sandboxed without same-origin access, so its document's origin is opaque (`"null"`)
 * and no message can be addressed to it by origin. So the bridge trusts a message only by where it
 * came from and where it can be answered:
 *
 * - a message counts only when its `source` is this frame's own window (`frame.contentWindow`):
 *   another frame, another window or the page itself cannot speak as the app;
 * - the frame's first message must be its document's bootstrap
 *   (`@consola/conversation/mcpApp`'s `injectMcpAppDocumentBootstrap`, which every server of
 *   saved documents puts first: `mcpAppDocumentResponse`), handing over a private port, and every
 *   answer goes over that port alone, never to the window. A frame whose first message is anything
 *   else gets no bridge (`onMissing`);
 * - a frame's window outlives its document, so a later message is delivered only once the
 *   document that holds the port confirms it is still there (a probe over the port): a document
 *   the app navigated to cannot answer it, and cannot take the first one's place;
 * - and the bridge learns when that document has gone: it says so over its port as it leaves
 *   (`{ left: true }`, from its bootstrap's `pagehide`), which ends the link (`onLeft`), and the
 *   frame asks it whether it is still there each time a document loads (`confirmDocument`), since
 *   a document can hold its own load open and leave before it, so that the only load is the next
 *   document's. How long to wait for that answer is the frame's to decide: this module keeps no
 *   timer.
 */
import { MCP_APP_DOCUMENT_MESSAGE } from "@consola/conversation/mcpApp";

/** At most this many of a frame's messages wait for their document's confirmation. */
const MAX_UNCONFIRMED_MESSAGES = 256;

/** What the link reads of the frame: its window, and nothing of its document. */
export interface McpAppFrameWindow {
  readonly contentWindow: unknown;
}

/** What the link reads of a message the page's window received. */
export interface McpAppFrameMessage {
  readonly source: unknown;
  readonly data: unknown;
  readonly ports: ReadonlyArray<McpAppDocumentPort>;
}

/** The document's private port, as the link uses it. */
export interface McpAppDocumentPort {
  postMessage(message: unknown): void;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
}

interface DocumentLink {
  // `null` until the frame's first message, `false` once that message was not the document's port.
  link: McpAppDocumentPort | false | null;
  // Set once the document that holds the port said it left: nothing is delivered or sent after.
  left: boolean;
  nextProbe: number;
  deliver: (data: unknown) => void;
  onMissing: () => void;
  onLeft: () => void;
  readonly unconfirmed: Map<number, unknown>;
  // Probes asking whether the document is still there (`confirmDocument`), each with its answer.
  readonly checks: Map<number, () => void>;
}

// Kept per frame, not per bridge: a bridge that re-attaches to the same frame must not take the
// frame's next message for a first one.
const documentLinks = new WeakMap<McpAppFrameWindow, DocumentLink>();

const isDocumentMessage = (data: unknown): boolean =>
  typeof data === "object" &&
  data !== null &&
  Reflect.get(data, "t3") === MCP_APP_DOCUMENT_MESSAGE;

const probeOf = (data: unknown): unknown =>
  typeof data === "object" && data !== null ? Reflect.get(data, "alive") : undefined;

const isLeftNotice = (data: unknown): boolean =>
  typeof data === "object" && data !== null && Reflect.get(data, "left") === true;

export interface McpAppDocumentLink {
  /** Takes one message the page's window received; anything not from the frame is ignored. */
  readonly receive: (event: McpAppFrameMessage) => void;
  /** Sends the bridge's message to the frame's first document, over its port alone. */
  readonly post: (message: unknown) => void;
  /**
   * Asks the frame's first document whether it is still there (a probe over its port, sent once
   * the port is in hand), and calls `answered` when it says so. A document the app navigated to
   * cannot answer, so a frame that waits too long for the answer stops the app. Returns a cancel.
   */
  readonly confirmDocument: (answered: () => void) => () => void;
  /**
   * Where the link stands: `waiting` for the frame's first message, `linked` to its document,
   * `missing` once that message was not the document's port, or `left` once the document said so.
   */
  readonly status: () => "waiting" | "linked" | "missing" | "left";
}

/**
 * Ties the bridge to the frame's first document. `hostOrigin` is the page's own origin, which the
 * document's bootstrap hands its app as each message's `origin`. `onMissing` is called when the
 * frame's first message is not its document's port, and `onLeft` when that document says it left.
 */
export function attachMcpAppDocumentLink(
  frame: McpAppFrameWindow,
  hostOrigin: string,
  deliver: (data: unknown) => void,
  onMissing: () => void,
  onLeft: () => void,
): McpAppDocumentLink {
  let state = documentLinks.get(frame);
  if (state === undefined) {
    state = {
      link: null,
      left: false,
      nextProbe: 0,
      deliver,
      onMissing,
      onLeft,
      unconfirmed: new Map(),
      checks: new Map(),
    };
    documentLinks.set(frame, state);
  }
  const current = state;
  current.deliver = deliver;
  current.onMissing = onMissing;
  current.onLeft = onLeft;
  const probe = (port: McpAppDocumentPort, id: number) => port.postMessage({ alive: id });
  return {
    receive: (event) => {
      // The one check every message passes first: it came from this frame's own window.
      if (event.source === null || event.source !== frame.contentWindow) return;
      if (current.link === false || current.left) return;
      if (current.link === null) {
        const port = isDocumentMessage(event.data) ? (event.ports[0] ?? null) : null;
        if (port === null) {
          current.link = false;
          current.onMissing();
          return;
        }
        current.link = port;
        port.onmessage = (reply) => {
          if (current.left) return;
          if (isLeftNotice(reply.data)) {
            current.left = true;
            current.unconfirmed.clear();
            current.checks.clear();
            current.onLeft();
            return;
          }
          const id = probeOf(reply.data);
          if (typeof id !== "number") return;
          const answered = current.checks.get(id);
          if (answered !== undefined) {
            current.checks.delete(id);
            answered();
            return;
          }
          if (!current.unconfirmed.has(id)) return;
          const data = current.unconfirmed.get(id);
          current.unconfirmed.delete(id);
          current.deliver(data);
        };
        // A check asked before the port came is sent now.
        for (const id of current.checks.keys()) probe(port, id);
        return;
      }
      // Only the first document can answer, so a reply proves it sent this message.
      if (current.unconfirmed.size >= MAX_UNCONFIRMED_MESSAGES) return;
      current.unconfirmed.set(current.nextProbe, event.data);
      probe(current.link, current.nextProbe);
      current.nextProbe += 1;
    },
    post: (message) => {
      if (current.link && !current.left) current.link.postMessage({ message, origin: hostOrigin });
    },
    status: () =>
      current.left
        ? "left"
        : current.link === false
          ? "missing"
          : current.link === null
            ? "waiting"
            : "linked",
    confirmDocument: (answered) => {
      if (current.link === false || current.left) return () => undefined;
      if (current.checks.size >= MAX_UNCONFIRMED_MESSAGES) return () => undefined;
      const id = current.nextProbe;
      current.nextProbe += 1;
      current.checks.set(id, answered);
      if (current.link !== null) probe(current.link, id);
      return () => {
        current.checks.delete(id);
      };
    },
  };
}
