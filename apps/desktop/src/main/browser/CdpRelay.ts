import type { Debugger, WebContents } from 'electron';
import type { ConnectOverCDPTransport } from 'playwright-core';
import { createRelayConnection, MAX_COMMANDS_IN_FLIGHT } from './cdpRelayProtocol';
import type { RelayConnection, RelayPage } from './cdpRelayProtocol';

/** The guest page the relay serves; a `WebContents` is one. */
export type RelayGuest = Pick<
  WebContents,
  'debugger' | 'getUserAgent' | 'isDestroyed' | 'isDevToolsOpened' | 'on' | 'removeListener'
>;

/** What the relay answers when the person has DevTools open on the tab. */
export const DEVTOOLS_OPEN_MESSAGE =
  'DevTools is open on this tab; close it to let the agent use the page.';

/** What the relay answers when main does not hold the page's debugger, so there is none to share. */
export const NOT_HELD_MESSAGE = 'Could not attach to the page: Consola does not hold its debugger.';

export interface CdpRelayOptions {
  /** Called once, when the relay closes for any reason, `close()` included. */
  onClose?: (reason: string) => void;
  /** Tests lower it; the default is `MAX_COMMANDS_IN_FLIGHT`. */
  maxCommandsInFlight?: number;
  /**
   * Makes sure main holds the page's debugger before the relay shares it,
   * attaching again if Chromium let go of it (`PageDebuggers.attachAgain`).
   */
  ensureAttached?: () => void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Lets `playwright-core` drive one guest page: pass the relay itself to
 * `chromium.connectOverCDP(relay)`, so the agent's browser tools get
 * Playwright's element finding and waiting on top of a page the person can
 * see, rather than a browser of its own the person cannot.
 *
 * It is Playwright's in-process transport, not a server. Nothing listens on
 * any port, so there is no address for another process or a web page to
 * find, and Consola never starts with `--remote-debugging-port`, which would
 * expose every window, its own included. The only way in is the object main
 * holds. What CDP it speaks is `cdpRelayProtocol`'s, which presents one page
 * and holds the page's own sessions to that page: Chromium would otherwise
 * answer them for every target in the app, Consola's windows included, and
 * for the disk.
 *
 * The page's debugger attachment is main's (`PageDebuggers`), which holds it
 * for as long as the page lives and keeps the tab's colour scheme on the page
 * through it. The relay shares it: from `open` to `close` it has a session of
 * its own on the page, opened through that attachment
 * (`Target.attachToTarget`, flattened), which it presents to Playwright as
 * the page's own. Ending that session as the relay closes ends whatever
 * Playwright set up on the page (its scripts, its domains, its frames'
 * sessions) and leaves main's session and what it set alone. Main's session
 * is never the agent's: none of its events reaches Playwright, and no command
 * of Playwright's goes to it. A relay carries one Playwright connection: once
 * closed it stays closed, and a new connection needs a new relay, so nothing
 * one connection set up on the page carries into the next.
 *
 * The person comes first. Electron 43 lets DevTools and the attachment share
 * a `<webview>` guest (despite its docs, opening DevTools does not end the
 * attachment), so the relay steps aside itself: it will not open while
 * DevTools is open on the page, and it closes when DevTools opens. Electron's
 * own `detach` (the page closing, its renderer going away), Chromium ending
 * the relay's session, and the page being destroyed close it too.
 *
 * A destroyed web contents throws on everything read from it, and inside an
 * event handler that throw is swallowed, leaving the close half done (the
 * ordinary case: an agent's connection stays open between calls, and a window
 * closing destroys its pages). So the debugger is read once, as the relay
 * opens, and nothing is read off the page once it is destroyed.
 *
 * Memory: nothing is queued. Events go to Playwright as Electron delivers
 * them (but for what the page logs, which Playwright would keep), and
 * answers as the page gives them. A page that sends more than a connection
 * may carry (`relayBudget`), or leaves too many commands waiting
 * (`MAX_COMMANDS_IN_FLIGHT`), closes the relay.
 */
export class CdpRelay implements ConnectOverCDPTransport {
  /** Set by Playwright when it takes the transport. */
  public onmessage?: (message: object) => void;
  /** Set by Playwright; told when the relay closes, whoever closed it. */
  public onclose?: (reason?: string) => void;

  private readonly connection: RelayConnection;
  private closed = false;
  /** Chromium ended the relay's session (or main's attachment, and it with it): nothing left to end. */
  private dropped = false;
  /** The page was destroyed: nothing more is read off it, and the attachment went with it. */
  private guestGone = false;
  /** The relay's own session on the page, opened through main's attachment. */
  private readonly session: Promise<string>;
  /** Its id once Chromium has answered; null until then. */
  private sessionId: string | null = null;

  /**
   * Shares main's attachment to the page's debugger, and opens a session of
   * the relay's own on the page through it. Throws, starting nothing, if the
   * page cannot be debugged: DevTools is open on it (`DEVTOOLS_OPEN_MESSAGE`),
   * main does not hold its debugger (`NOT_HELD_MESSAGE`), or the page is gone.
   * A session that cannot be opened closes the relay, with the reason.
   */
  public static open(guest: RelayGuest, options: CdpRelayOptions = {}): CdpRelay {
    if (guest.isDevToolsOpened()) throw new Error(DEVTOOLS_OPEN_MESSAGE);
    options.ensureAttached?.();
    const pageDebugger = guest.debugger;
    if (!pageDebugger.isAttached()) throw new Error(NOT_HELD_MESSAGE);
    return new CdpRelay(guest, pageDebugger, options);
  }

  private constructor(
    private readonly guest: RelayGuest,
    private readonly pageDebugger: Debugger,
    private readonly options: CdpRelayOptions,
  ) {
    this.connection = createRelayConnection(
      this.page(),
      {
        // A message with nobody to take it is dropped, never held. Playwright
        // sets `onmessage` before it sends anything, and the relay writes only
        // in answer to what it sent, so this drops only what arrives after
        // Playwright has gone.
        write: (message) => this.onmessage?.(message),
        fail: (reason) => this.close(reason),
      },
      { maxCommandsInFlight: options.maxCommandsInFlight ?? MAX_COMMANDS_IN_FLIGHT },
    );
    pageDebugger.on('message', this.onDebuggerMessage);
    pageDebugger.on('detach', this.onDebuggerDetach);
    guest.on('devtools-opened', this.onDevToolsOpened);
    guest.on('destroyed', this.onGuestDestroyed);
    this.session = this.openSession();
    this.session.catch((error: unknown) =>
      this.close(`Could not attach to the page: ${messageOf(error)}`),
    );
  }

  public get isClosed(): boolean {
    return this.closed;
  }

  /** From Playwright: one CDP command. Answered later, never inside this call. */
  public send(message: object): void {
    if (!this.closed) this.connection.receive(message);
  }

  /**
   * Detaches from the page and disconnects Playwright. Idempotent. Playwright
   * calls it when its browser closes; main calls it when the tab goes away.
   */
  public close(reason = 'The relay was closed.'): void {
    if (this.closed) return;
    this.closed = true;
    this.connection.close();
    // Asked, not read: `isDestroyed` is the one call a destroyed page answers.
    // A page-gone watcher can close the relay before its own listener hears.
    if (!this.guestGone && this.guest.isDestroyed()) this.guestGone = true;
    // The listeners come off first, so this session's end never reads as Chromium's own.
    this.pageDebugger.removeListener('message', this.onDebuggerMessage);
    this.pageDebugger.removeListener('detach', this.onDebuggerDetach);
    if (!this.guestGone) {
      this.guest.removeListener('devtools-opened', this.onDevToolsOpened);
      this.guest.removeListener('destroyed', this.onGuestDestroyed);
    }
    // The relay's session ends; main's attachment stays, with what it set.
    this.endSession();
    // Main first, so it knows why before Playwright reports the disconnect;
    // each on its own, so one that throws cannot keep the other from hearing.
    for (const notify of [this.options.onClose, this.onclose]) {
      try {
        notify?.(reason);
      } catch (error) {
        console.warn('A listener for the relay closing failed:', messageOf(error));
      }
    }
  }

  /**
   * Main's own switch for focus emulation, sent through the same attachment.
   * The relay swallows Playwright's request for it, so a page the person is
   * not looking at is never told it has focus for as long as the agent stays
   * connected; main turns it on only while the agent acts.
   *
   * Seen on Electron 43, in a window that never had OS focus: turned on and
   * off with nothing in between, `document.hasFocus()` returns to false.
   * The relay refuses CDP keys, text and presses (`cdpRelayProtocol`: they
   * land wherever the window's keyboard is), and acts press and type inside
   * the page; this emulation is what gives them the focus events and
   * `hasFocus()` a rich editor waits for.
   */
  public async setFocusEmulation(enabled: boolean): Promise<void> {
    if (this.closed) throw new Error('The relay is closed.');
    // On the relay's own session, so it ends with it whatever happens.
    const own = await this.session;
    await this.pageDebugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled }, own);
  }

  /** Asks Chromium for a session of the relay's own on this page. */
  private async openSession(): Promise<string> {
    const { targetId } = await this.page().targetInfo();
    const answer = (await this.pageDebugger.sendCommand('Target.attachToTarget', {
      targetId,
      flatten: true,
    })) as { sessionId?: unknown } | undefined;
    if (typeof answer?.sessionId !== 'string') {
      throw new Error('The page gave no session to attach to.');
    }
    this.sessionId = answer.sessionId;
    // Closed while it was opening: it ends as it arrives.
    if (this.closed) this.endSession();
    return answer.sessionId;
  }

  /**
   * Ends the relay's session, never main's attachment. Nothing to end once
   * Chromium ended it or the page went; one still opening ends as it arrives.
   */
  private endSession(): void {
    const sessionId = this.sessionId;
    if (sessionId === null || this.dropped || this.guestGone) return;
    try {
      this.pageDebugger.sendCommand('Target.detachFromTarget', { sessionId }).catch(() => {});
    } catch (error) {
      // A page destroyed under the relay has nothing left to end.
      console.warn("Could not end the agent's session on the page:", messageOf(error));
    }
  }

  private page(): RelayPage {
    const { pageDebugger } = this;
    const chrome = process.versions.chrome;
    return {
      // The page's own commands go to the relay's session; a frame's or a
      // worker's to the session Chromium announced for it on that one.
      send: (method, params, sessionId) =>
        sessionId === undefined
          ? this.session.then((own) => pageDebugger.sendCommand(method, params, own))
          : pageDebugger.sendCommand(method, params, sessionId),
      targetInfo: async () => {
        const answer = (await pageDebugger.sendCommand('Target.getTargetInfo')) as
          | { targetInfo?: { targetId?: unknown; url?: unknown; title?: unknown } }
          | undefined;
        const info = answer?.targetInfo;
        if (typeof info?.targetId !== 'string') {
          throw new Error('The page did not say which target it is.');
        }
        return {
          targetId: info.targetId,
          url: typeof info.url === 'string' ? info.url : '',
          title: typeof info.title === 'string' ? info.title : '',
        };
      },
      // Playwright reads the Chromium major version from this to pick behaviour.
      product: chrome ? `Chrome/${chrome}` : 'Chrome',
      userAgent: this.guest.getUserAgent(),
    };
  }

  private readonly onDebuggerMessage = (
    _event: unknown,
    method: string,
    params: unknown,
    sessionId: string,
  ): void => {
    // Main's own session: none of it is the agent's, but the end of the relay's.
    if (!sessionId) {
      const ended = (params as { sessionId?: unknown } | null)?.sessionId;
      if (
        method === 'Target.detachedFromTarget' &&
        this.sessionId !== null &&
        ended === this.sessionId
      ) {
        this.dropped = true;
        this.close("The agent's session on the page ended.");
      }
      return;
    }
    // The relay's session is the page's own to Playwright; any other is a
    // frame's or a worker's, which the protocol holds to what the page announced.
    this.connection.event(method, params, sessionId === this.sessionId ? '' : sessionId);
  };

  private readonly onDebuggerDetach = (_event: unknown, reason: string): void => {
    this.dropped = true;
    this.close(`The page's debugger detached (${reason}).`);
  };

  private readonly onDevToolsOpened = (): void => {
    this.close(DEVTOOLS_OPEN_MESSAGE);
  };

  private readonly onGuestDestroyed = (): void => {
    this.guestGone = true;
    this.close("The tab's page went away.");
  };
}
