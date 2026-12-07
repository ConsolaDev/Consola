/**
 * The in-app browser's shared vocabulary: what is persisted, what is live,
 * and the pure rules for addresses and links. No IO and no Node or DOM
 * imports, because main, the renderer and tests all read it.
 */

import type { FindResult, ZoomStep } from './browserTools';
import type { BrowserViewport } from './browserViewport';
import type { ForwardedShortcut } from './shortcuts';

/** A session can hold this many pages; more would keep too many guests alive. */
export const MAX_TABS_PER_SESSION = 12;

/** Recently visited pages remembered per workspace, for address suggestions. */
export const MAX_HISTORY_PER_WORKSPACE = 50;

export const BROWSER_PARTITION_PREFIX = 'persist:consola-browser-';

/**
 * One persistent partition per workspace: cookies and logins are shared by
 * its sessions, and never by another workspace. It is the Default profile's;
 * every other profile has one of its own beside it (`browserProfilePartition`).
 * The renderer needs the same string for the `<webview partition>` attribute
 * that main's guest policy checks, so both build it here.
 */
export function browserPartitionFor(workspaceId: string): string {
  return `${BROWSER_PARTITION_PREFIX}${workspaceId}`;
}

// --- Persisted state (browser-state.json) ---

export interface BrowserTab {
  id: string;
  /** The last committed address. */
  url: string;
  title: string;
  /** Who opened the page: an agent's page is flagged until the person looks. */
  openedBy: 'person' | 'agent';
  /**
   * The size the page is laid out at, for the person and agents alike
   * (`shared/browserViewport.ts`). Absent while it fills the panel.
   */
  viewport?: BrowserViewport;
  /**
   * The browser profile the tab opened in, fixed for its life (`browserProfiles.ts`). Absent for
   * Default, as every tab was before profiles: read it with `tabProfileId`.
   */
  profileId?: string;
  /**
   * The tab's own zoom factor, one of `BROWSER_ZOOM_LEVELS`: the person's
   * default when it opened, then whatever its zoom controls set. Absent on a
   * tab from before tabs kept one, which is at 100%.
   */
  zoom?: number;
  /**
   * The colour scheme the tab's pages are told to prefer, the person's default
   * when it opened. Absent on a tab from before tabs kept one: `system`.
   */
  appearance?: BrowserAppearance;
}

/**
 * The colour scheme a tab's pages are told to prefer (`prefers-color-scheme`):
 * the computer's own (`system`), or `light` or `dark` whatever it is set to.
 */
export type BrowserAppearance = 'system' | 'light' | 'dark';

/** Every appearance, for validating what main reads or is sent. */
export const BROWSER_APPEARANCES: readonly BrowserAppearance[] = ['system', 'light', 'dark'];

export function isBrowserAppearance(value: unknown): value is BrowserAppearance {
  return BROWSER_APPEARANCES.some((appearance) => appearance === value);
}

export interface SessionBrowser {
  /** At most `MAX_TABS_PER_SESSION`. */
  tabs: BrowserTab[];
  activeTabId: string | null;
}

export interface BrowserHistoryEntry {
  url: string;
  title: string;
  /** Epoch milliseconds of the visit. */
  at: number;
}

export interface BrowserStateFile {
  /** By session id. */
  sessions: Record<string, SessionBrowser>;
  /** By workspace id, at most `MAX_HISTORY_PER_WORKSPACE` each. */
  history: Record<string, BrowserHistoryEntry[]>;
}

// --- Live state (never persisted) ---

export type BrowserTabError =
  /** The page could not be reached (DNS, refused connection, timeout). */
  | { kind: 'unreachable'; code: number; description: string; url: string }
  /** The server's certificate was refused; the person decides what to do. */
  | {
      kind: 'certificate';
      url: string;
      host: string;
      error: string;
      /** Whether "Continue anyway" is on offer: only an unknown authority on this machine. */
      canContinue: boolean;
    }
  /** The guest's renderer process died. */
  | { kind: 'crashed' };

export interface BrowserTabLive {
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Absent while the page is fine. */
  error?: BrowserTabError | null;
  favicon?: string;
  /**
   * Whether the window should have a page for this tab. Main decides: a tab
   * is live once shown, and unloaded after a while hidden or past the cap.
   */
  live: boolean;
  /**
   * Which load of the page this is: main gives a tab a new one each time it
   * becomes live. A window keys the page's element by it, so a tab that was
   * unloaded and shown again is a new element even if the window never saw
   * the tab as not live in between.
   */
  loadId: number;
  /** An agent is driving this tab right now. */
  agentActive: boolean;
}

/** A tab as a window sees it: the persisted record merged with its live state. */
export type BrowserTabSnapshot = BrowserTab & BrowserTabLive;

/** What main pushes to a window for one session. */
export interface BrowserSessionSnapshot {
  tabs: BrowserTabSnapshot[];
  activeTabId: string | null;
}

/** A server listening on this machine, started from a session's folder. */
export interface LocalServer {
  port: number;
  /** The process's command name, as `lsof` reports it (it may be truncated). */
  command: string;
  /** Where to open it. */
  url: string;
}

/** What a window receives on `BROWSER_SNAPSHOT`: one session's tabs, merged with live state. */
export interface BrowserSnapshotMessage {
  sessionId: string;
  snapshot: BrowserSessionSnapshot;
  /**
   * The tab an agent just opened with `consola_browser_open` and did not ask to keep behind
   * (`open: false`), on the push that adds it and no other. The window brings the session's
   * Browser tab forward on it while the person's setting allows (`Preferences.autoShowBrowser`).
   */
  reveal?: string;
}

/**
 * What a window receives on `BROWSER_SHORTCUT`: a chord main took from a page
 * that had focus. `tabId` is the tab whose page it came from, or null when
 * main had not bound that page to a tab yet.
 */
export interface BrowserShortcutMessage {
  tabId: string | null;
  action: ForwardedShortcut;
}

/**
 * What a window receives on `BROWSER_FOUND`: a tab's current find result, or
 * null when its search ended (the page navigated or went away).
 */
export interface BrowserFoundMessage {
  tabId: string;
  result: FindResult | null;
}

/** What a window receives on `BROWSER_AUTH_REQUEST`: a page asks the person to sign in. */
export interface BrowserAuthRequestMessage {
  /** Names the request when the window answers; main checks the answer came from this window. */
  id: string;
  /**
   * The tab asking; null while its page is not bound to one yet. The window
   * draws the prompt over that tab's page, and only while the tab is shown.
   */
  tabId: string | null;
  /** The page's own origin: the dialog says who is asking. */
  origin: string;
  /** The server's name for what is protected; page-controlled text, shown as such. */
  realm: string;
}

/** What a window receives on `BROWSER_AUTH_CANCELLED`: the request ended without an answer. */
export interface BrowserAuthCancelledMessage {
  id: string;
}

export interface BrowserCredentials {
  username: string;
  password: string;
}

/**
 * What the preload exposes as `window.browserAPI`. Reach it through
 * `browserBridge`, never directly.
 *
 * Every call names a session or tab; main refuses one outside the window's
 * workspace. Navigation goes only through `navigate`: a renderer never sets a
 * `<webview>`'s `src` after attach.
 */
export interface BrowserAPI {
  get(sessionId: string): Promise<BrowserSessionSnapshot>;
  /**
   * Opens a tab (empty `url` for a blank one) and makes it active, in the profile named, else the
   * person's default one. Null when refused.
   */
  open(sessionId: string, url: string, profileId?: string): Promise<BrowserTab | null>;
  close(tabId: string): Promise<void>;
  activate(tabId: string): Promise<void>;
  /** False when the address is not a web address or the tab is not the window's. */
  navigate(tabId: string, url: string): Promise<boolean>;
  /**
   * The window's own automatic retry of an unreachable page on this machine
   * (a dev server still starting). Moves the tab like `navigate`, but is
   * nobody's input: a timer is not the person. Only the loopback address the
   * tab shows as unreachable now is retried; false for any other.
   */
  retry(tabId: string, url: string): Promise<boolean>;
  back(tabId: string): Promise<void>;
  forward(tabId: string): Promise<void>;
  reload(tabId: string): Promise<void>;
  stop(tabId: string): Promise<void>;
  hardReload(tabId: string): Promise<void>;
  /** Starts or continues a search of the page. `forward` false steps back; `next` continues the same text. */
  find(tabId: string, text: string, options: { forward: boolean; next: boolean }): Promise<void>;
  stopFind(tabId: string): Promise<void>;
  /** Steps, resets or reads (`get`) the tab's own zoom, resolving its factor (1 is 100%). */
  zoom(tabId: string, step: ZoomStep | 'get'): Promise<number>;
  /**
   * This window's own zoom factor (View › Zoom In; 1 is 100%), read at once: a sized page's
   * element is drawn at its tab's zoom over this one, so the page lays out at its viewport.
   */
  windowZoomFactor(): number;
  /** Sizes the tab's page (the device toolbar). False when the viewport or the tab is refused. */
  setViewport(tabId: string, viewport: BrowserViewport): Promise<boolean>;
  openDevTools(tabId: string): Promise<void>;
  /** Pages the sender's workspace visited, newest first. */
  history(): Promise<BrowserHistoryEntry[]>;
  /** Servers listening on this machine that were started from the session's folder. Null when the scan could not answer. */
  localServers(sessionId: string): Promise<LocalServer[] | null>;
  /** Saves what the tab's page shows as a PNG and resolves its path; null when the tab has no live page. */
  capture(tabId: string): Promise<string | null>;
  /** Trusts the certificate a tab refused (loopback only) and reloads it. False when nothing was offered. */
  continueCertificate(tabId: string): Promise<boolean>;
  /** Answers a sign-in request with credentials, or null to cancel it. */
  answerAuth(id: string, credentials: BrowserCredentials | null): Promise<void>;
  /** Wipes the sender's workspace's cookies, storage and cache in every profile, its history and certificate approvals. */
  clearData(): Promise<void>;
  /** Binds a mounted, attached `<webview>` (by its `getWebContentsId()`) to its tab. */
  attach(tabId: string, webContentsId: number): Promise<boolean>;
  /** Tells main which tab this window shows, or none (null both). Main decides which pages stay live. */
  setVisible(sessionId: string | null, tabId: string | null): Promise<void>;
  onSnapshot(callback: (message: BrowserSnapshotMessage) => void): () => void;
  onShortcut(callback: (message: BrowserShortcutMessage) => void): () => void;
  onFound(callback: (message: BrowserFoundMessage) => void): () => void;
  onAuthRequest(callback: (message: BrowserAuthRequestMessage) => void): () => void;
  onAuthCancelled(callback: (message: BrowserAuthCancelledMessage) => void): () => void;
}

// --- Addresses ---

/**
 * Loopback means this machine: `localhost`, any `*.localhost`, 127.0.0.0/8,
 * `::1` and `0.0.0.0` (what a dev server prints when it binds everywhere).
 */
export function isLoopbackHost(host: string): boolean {
  let h = host.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1' || h === '0.0.0.0') return true;
  const octets = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!octets) return false;
  const parts = octets.slice(1).map(Number);
  return parts.every((n) => n <= 255) && parts[0] === 127;
}

/** A tab with nowhere to be yet: no address, or the placeholder one. It has no page. */
export function isBlankPageUrl(url: string): boolean {
  return url === '' || url === 'about:blank';
}

/** Pages are only ever web pages: `file:`, `data:`, `chrome:` and the rest never load. */
export function isAllowedPageUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

export type AddressResolution =
  | { kind: 'url'; url: string }
  | { kind: 'search'; url: string }
  | { kind: 'rejected'; reason: string };

// --- Search ---

/**
 * What the address bar, and an agent's `consola_browser_open`, search with
 * when the text is not an address, as t3code's setting has it. `custom` uses
 * the person's own template (`Preferences.browserCustomSearchUrl`).
 */
export type BrowserSearchEngine =
  | 'duckduckgo'
  | 'google'
  | 'bing'
  | 'brave'
  | 'kagi'
  | 'ecosia'
  | 'custom';

/** Every engine, in the order Settings lists them. */
export const BROWSER_SEARCH_ENGINES: readonly BrowserSearchEngine[] = [
  'duckduckgo',
  'google',
  'bing',
  'brave',
  'kagi',
  'ecosia',
  'custom',
];

export function isBrowserSearchEngine(value: unknown): value is BrowserSearchEngine {
  return BROWSER_SEARCH_ENGINES.some((engine) => engine === value);
}

export const DEFAULT_BROWSER_SEARCH_ENGINE: BrowserSearchEngine = 'duckduckgo';

/** A custom search URL holds at most this many characters. */
export const BROWSER_CUSTOM_SEARCH_URL_MAX_LENGTH = 2048;

/** Each engine's search URL, t3code's: `%s` is where the encoded terms go. */
export const BROWSER_SEARCH_URL_TEMPLATES: Readonly<
  Record<Exclude<BrowserSearchEngine, 'custom'>, string>
> = {
  duckduckgo: 'https://duckduckgo.com/?q=%s',
  google: 'https://www.google.com/search?q=%s',
  bing: 'https://www.bing.com/search?q=%s',
  brave: 'https://search.brave.com/search?q=%s',
  kagi: 'https://kagi.com/search?q=%s',
  ecosia: 'https://www.ecosia.org/search?q=%s',
};

/** The person's choice of engine, as `Preferences` holds it. */
export interface BrowserSearchSettings {
  browserSearchEngine: BrowserSearchEngine;
  browserCustomSearchUrl: string;
}

/** A search URL for `terms`: the terms, URI-encoded, in every `%s`. */
export function fillSearchUrlTemplate(template: string, terms: string): string {
  return template.split('%s').join(encodeURIComponent(terms));
}

/**
 * Whether a custom search URL can be searched with: an http or https URL with
 * `%s` where the terms go. `%s` in the host or the credentials is refused: the
 * terms would never reach a search page, and terms with spaces would make the
 * host unreachable.
 */
export function isValidSearchUrlTemplate(template: string): boolean {
  if (!template.includes('%s')) return false;
  try {
    // Two searches land on different hosts or credentials only when `%s` sits before the path.
    const authority = (url: URL) => `${url.username}:${url.password}@${url.host}`;
    const one = new URL(fillSearchUrlTemplate(template, 'a'));
    const other = new URL(fillSearchUrlTemplate(template, 'b'));
    return (
      (one.protocol === 'http:' || one.protocol === 'https:') && authority(one) === authority(other)
    );
  } catch {
    return false;
  }
}

/**
 * The search URL template the person's choice comes to. A custom one that is
 * not valid yet falls back to DuckDuckGo, so typed words always search.
 */
export function searchUrlTemplateFor(settings: BrowserSearchSettings): string {
  if (settings.browserSearchEngine !== 'custom') {
    return BROWSER_SEARCH_URL_TEMPLATES[settings.browserSearchEngine];
  }
  const custom = settings.browserCustomSearchUrl.trim();
  return isValidSearchUrlTemplate(custom) ? custom : BROWSER_SEARCH_URL_TEMPLATES.duckduckgo;
}

/** `scheme://`, or `scheme:` not followed by a port (so `localhost:3000` is no scheme). */
const EXPLICIT_SCHEME = /^([a-z][a-z0-9+.-]*):(?:\/\/|(?!\d+(?:[/?#]|$)))/i;

/**
 * Turns what a person typed into a page to open or a search to run. A web
 * address opens as typed; anything else with a scheme is refused rather than
 * searched, so a pasted `javascript:` or `file:` link does nothing. A search
 * goes to `searchUrlTemplate` (`searchUrlTemplateFor` the person's choice),
 * read at each search.
 */
export function resolveAddressInput(input: string, searchUrlTemplate: string): AddressResolution {
  const text = input.trim();
  if (!text) return { kind: 'rejected', reason: 'Type an address or a search.' };

  const scheme = EXPLICIT_SCHEME.exec(text)?.[1]?.toLowerCase();
  if (scheme) {
    if (scheme !== 'http' && scheme !== 'https') {
      return {
        kind: 'rejected',
        reason: `Consola only opens web pages, not ${scheme}: addresses.`,
      };
    }
    return isAllowedPageUrl(text)
      ? { kind: 'url', url: new URL(text).href }
      : { kind: 'rejected', reason: 'That is not a valid web address.' };
  }

  const search = (): AddressResolution => ({
    kind: 'search',
    url: fillSearchUrlTemplate(searchUrlTemplate, text),
  });
  if (/\s/.test(text)) return search();

  // Parse as a host to see what it is; the scheme is chosen from the answer.
  let host: URL;
  try {
    host = new URL(`http://${text}`);
  } catch {
    return search();
  }
  const loopback = isLoopbackHost(host.hostname);
  const isAddress =
    loopback || host.port !== '' || host.hostname.includes('.') || host.hostname.includes(':');
  if (!isAddress) return search();

  return { kind: 'url', url: loopback ? host.href : new URL(`https://${text}`).href };
}

// --- Agent access ---

/**
 * A workspace's own answer to whether its agents may use its browser
 * (`Workspace.browserAgentAccess`). Absent, it follows the app's setting
 * (`Preferences.agentBrowserAccess`), as t3code's projects follow its own.
 */
export type BrowserAgentAccessOverride = 'on' | 'off';

/**
 * Whether a workspace's agents may use its browser: its own answer, or the
 * app's when it gives none. `browserRefusal`, the one access rule, reads it.
 */
export function agentBrowserAccessFor(
  appAllows: boolean,
  override: BrowserAgentAccessOverride | undefined,
): boolean {
  if (override === 'on') return true;
  if (override === 'off') return false;
  return appAllows;
}

// --- Where links open ---

/**
 * Where a link the person clicks opens: their default browser (`system`), or
 * the session's Browser tab (`consola`). One setting for every link, in a
 * conversation or a terminal, as t3code has it.
 */
export type LinkTarget = 'system' | 'consola';

/** The parts of a click that choose where its link opens, as a `MouseEvent` has them. */
export interface LinkClick {
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  button?: number;
}

/**
 * Chooses where a clicked link opens, by t3code's rule. ⌘, Ctrl, Shift or Alt
 * held, or a middle-click, sends it to the default browser whatever the
 * setting. Otherwise it follows the person's choice, except that a link that
 * is not a web page never goes into a page.
 */
export function linkTargetFor(url: string, preference: LinkTarget, click: LinkClick): LinkTarget {
  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey || click.button === 1) {
    return 'system';
  }
  if (preference !== 'consola') return 'system';
  if (!isAllowedPageUrl(url)) return 'system';
  return 'consola';
}
