import type { Debugger, WebContents } from 'electron';
import type { BrowserAppearance } from '../../shared/browser';

/** What main's hold on a page's debugger needs of the page; a `WebContents` is one. */
export type DebuggedPage = Pick<WebContents, 'debugger' | 'isDestroyed' | 'on' | 'removeListener'>;

/** The protocol version main attaches at, as the relay always has. */
const PROTOCOL_VERSION = '1.3';

/**
 * How often Chromium may end main's attachment within `REATTACH_WINDOW_MS`
 * before main stops attaching again: a page whose attachment keeps ending is
 * left to its own colour scheme rather than attached to in a loop.
 */
export const MAX_REATTACHES = 5;
export const REATTACH_WINDOW_MS = 60_000;

/**
 * The command that tells a page which colour scheme to prefer. `system` sends
 * an empty value, which lifts the emulation: the page follows the computer.
 */
export function colorSchemeCommand(appearance: BrowserAppearance) {
  return {
    method: 'Emulation.setEmulatedMedia',
    params: {
      features: [
        { name: 'prefers-color-scheme', value: appearance === 'system' ? '' : appearance },
      ],
    },
  } as const;
}

interface Hold {
  page: DebuggedPage;
  /** Read once, as the hold starts: a destroyed page throws on `.debugger`. */
  pageDebugger: Debugger;
  appearance: BrowserAppearance;
  /** The page was destroyed: nothing more is read off it. */
  gone: boolean;
  /** When Chromium ended the attachment lately, for `MAX_REATTACHES`. */
  detaches: number[];
  stop(): void;
}

export interface PageDebuggersOptions {
  /** Runs `fn` once the event being handled is over. `setImmediate` unless given. */
  later?(fn: () => void): void;
  /** Where a failure is reported; `console.warn` unless given. */
  warn?(message: string): void;
  now?(): number;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Main's own attachment to each page's debugger, held from the moment the
 * page attaches until it is destroyed, and what main keeps on the page
 * through it: the colour scheme its tab prefers (`BrowserTab.appearance`).
 *
 * Electron has no per-page colour scheme (`nativeTheme` would restyle the
 * whole app), so the page is told one over the Chrome DevTools Protocol, as
 * t3code does: `Emulation.setEmulatedMedia`. That emulation lasts only while
 * the session that set it does, so main's session lasts as long as the page,
 * and the agent's relay (`CdpRelay`) shares this attachment instead of
 * attaching and detaching its own: it opens a session of its own on the page
 * through it, which ends with the agent's connection, taking what Playwright
 * set up with it and leaving main's.
 *
 * The page keeps one colour scheme, whichever session set it last, so main
 * sets it again whenever someone else may have lifted it: after Chromium
 * ends main's attachment (it attaches again, while the page lives), and after
 * the person's DevTools close (DevTools sets its own as it opens, from its
 * Rendering panel, and lifts it as it closes; while it is open, DevTools'
 * choice stands, as the person's tool).
 *
 * Nothing else is sent through it: an agent's commands go through its own
 * session, held to the relay's allow-list (`cdpRelayProtocol`), which still
 * answers an agent's media emulation itself and never passes it on.
 */
export class PageDebuggers {
  /** By the guest's id, read once as it attached. */
  private readonly holds = new Map<number, Hold>();
  private readonly later: (fn: () => void) => void;
  private readonly warn: (message: string) => void;
  private readonly now: () => number;

  constructor(options: PageDebuggersOptions = {}) {
    this.later = options.later ?? ((fn) => void setImmediate(fn));
    this.warn = options.warn ?? ((message) => console.warn(message));
    this.now = options.now ?? Date.now;
  }

  /**
   * Attaches to a page's debugger and tells the page to prefer `appearance`.
   * Called as the page attaches, before its first document has drawn, so the
   * page reads the scheme from its first script. Its tab's own comes as the
   * page binds (`setAppearance`). A page already held keeps its hold.
   */
  public hold(page: DebuggedPage, guestId: number, appearance: BrowserAppearance): void {
    const held = this.holds.get(guestId);
    if (held) {
      this.setAppearance(guestId, appearance);
      return;
    }
    let pageDebugger: Debugger;
    try {
      if (page.isDestroyed()) return;
      pageDebugger = page.debugger;
    } catch {
      // The page went away as it attached.
      return;
    }
    const hold: Hold = {
      page,
      pageDebugger,
      appearance,
      gone: false,
      detaches: [],
      stop: () => {},
    };
    const onDetach = (_event: unknown, reason: string) => {
      const at = this.now();
      hold.detaches = [...hold.detaches.filter((t) => at - t < REATTACH_WINDOW_MS), at];
      if (hold.detaches.length > MAX_REATTACHES) {
        if (hold.detaches.length === MAX_REATTACHES + 1) {
          this.warn(`A page's debugger keeps detaching (${reason}); main stops attaching again.`);
        }
        return;
      }
      // Once Chromium's own handling is over, main attaches again, which sets
      // the scheme again.
      this.later(() => this.attach(hold));
    };
    const onDevToolsClosed = () => this.apply(hold, false);
    const onDestroyed = () => {
      hold.gone = true;
      hold.stop();
      if (this.holds.get(guestId) === hold) this.holds.delete(guestId);
    };
    pageDebugger.on('detach', onDetach);
    page.on('devtools-closed', onDevToolsClosed);
    page.on('destroyed', onDestroyed);
    hold.stop = () => {
      pageDebugger.removeListener('detach', onDetach);
      // A destroyed page throws on everything but `isDestroyed`.
      if (hold.gone) return;
      page.removeListener('devtools-closed', onDevToolsClosed);
      page.removeListener('destroyed', onDestroyed);
    };
    this.holds.set(guestId, hold);
    this.attach(hold);
  }

  /** The colour scheme a held page prefers from now on, and after every attach. */
  public setAppearance(guestId: number, appearance: BrowserAppearance): void {
    const hold = this.holds.get(guestId);
    if (!hold || hold.appearance === appearance) return;
    hold.appearance = appearance;
    this.apply(hold, false);
  }

  /**
   * Makes sure main holds a page's debugger, attaching again if Chromium let
   * go of it, for the agent's relay to share. False when the page is not held
   * or cannot be attached to.
   */
  public attachAgain(guestId: number): boolean {
    const hold = this.holds.get(guestId);
    return !!hold && this.attach(hold);
  }

  /** Whether main holds this page's debugger now. */
  public isHeld(guestId: number): boolean {
    const hold = this.holds.get(guestId);
    return !!hold && !hold.gone && hold.pageDebugger.isAttached();
  }

  /** App quit: every hold ends, its attachment with it. */
  public releaseAll(): void {
    for (const hold of [...this.holds.values()]) {
      hold.stop();
      if (hold.gone) continue;
      try {
        if (!hold.page.isDestroyed() && hold.pageDebugger.isAttached()) hold.pageDebugger.detach();
      } catch {
        // The page went away meanwhile: its attachment went with it.
      }
    }
    this.holds.clear();
  }

  /** Attaches if main does not hold the attachment, then sets the scheme on it. */
  private attach(hold: Hold): boolean {
    if (hold.gone || hold.page.isDestroyed()) return false;
    let fresh = false;
    try {
      if (!hold.pageDebugger.isAttached()) {
        hold.pageDebugger.attach(PROTOCOL_VERSION);
        fresh = true;
      }
    } catch (error) {
      this.warn(`Could not attach to a page's debugger: ${messageOf(error)}`);
      return false;
    }
    if (fresh) this.apply(hold, true);
    return true;
  }

  /**
   * Tells the page its tab's colour scheme. On a fresh attachment nothing is
   * set yet, so the computer's own needs no command.
   */
  private apply(hold: Hold, fresh: boolean): void {
    if (hold.gone || (fresh && hold.appearance === 'system')) return;
    const { method, params } = colorSchemeCommand(hold.appearance);
    try {
      if (hold.page.isDestroyed() || !hold.pageDebugger.isAttached()) return;
      hold.pageDebugger.sendCommand(method, params).catch((error: unknown) => {
        if (!hold.gone) this.warn(`Could not set a page's colour scheme: ${messageOf(error)}`);
      });
    } catch (error) {
      this.warn(`Could not set a page's colour scheme: ${messageOf(error)}`);
    }
  }
}
