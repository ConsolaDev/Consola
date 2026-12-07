import { randomUUID } from 'node:crypto';
import type { BrowserWindow, WebContents } from 'electron';
import { isAllowedPageUrl, isBlankPageUrl, MAX_TABS_PER_SESSION } from '../../shared/browser';
import type {
  BrowserAppearance,
  BrowserHistoryEntry,
  BrowserSessionSnapshot,
  BrowserSnapshotMessage,
  BrowserTab,
  BrowserTabError,
  BrowserTabLive,
  SessionBrowser,
} from '../../shared/browser';
import {
  browserProfileIds,
  browserProfilePartition,
  DEFAULT_BROWSER_PROFILE_ID,
  defaultBrowserProfileId,
  INCOGNITO_BROWSER_PROFILE_ID,
  tabProfileId,
} from '../../shared/browserProfiles';
import type { BrowserProfileSettings } from '../../shared/browserProfiles';
import { DEFAULT_BROWSER_ZOOM, stepZoom } from '../../shared/browserTools';
import type { ZoomStep } from '../../shared/browserTools';
import { isSizedViewport, readBrowserViewport } from '../../shared/browserViewport';
import type { BrowserViewport } from '../../shared/browserViewport';
import { IPC_CHANNELS } from '../../shared/constants';
import type { BrowserStateStore } from './BrowserStateStore';
import { CertificateTrust, offersContinue } from './CertificateTrust';
import { AuthPrompts } from './HttpAuth';
import { LivePages } from './LivePages';
import { isolated } from './isolated';
import { findListeners, PageTools, sendFound } from './PageTools';
import { PopupRegistry } from './popupWindows';

/** A guest whose renderer dies is reloaded at most this often before the person decides. */
export const CRASH_RETRY_LIMIT = 3;
export const CRASH_RETRY_WINDOW_MS = 30_000;

export type { BrowserSnapshotMessage };

export interface BrowserServiceDeps {
  store: BrowserStateStore;
  /** The workspace a session belongs to, or undefined when it no longer exists. */
  workspaceIdForSession(sessionId: string): string | undefined;
  /** The window currently holding a workspace; at most one does. */
  findWindowForWorkspace(workspaceId: string): BrowserWindow | undefined;
  send(window: BrowserWindow, channel: string, payload: BrowserSnapshotMessage): void;
  /** Wipes a workspace's cookies, storage and cache (its partition of every profile). */
  clearPartition(workspaceId: string): Promise<void> | void;
  /** The size a new tab's page starts at (the person's default). Defaults to the panel, for tests. */
  defaultViewport?(): BrowserViewport;
  /**
   * The person's browser profiles and the one new tabs open in, read at each
   * use. Defaults to the built-in two with Default the default, for tests.
   */
  browserProfiles?(): BrowserProfileSettings;
  /** Where certificate approvals live. Defaults to a fresh set, for tests. */
  certificates?: CertificateTrust;
  now?(): number;
  newId?(): string;
  /** Calls `fn` every `ms` until the returned function is called. Defaults to an unref'd interval. */
  every?(ms: number, fn: () => void): () => void;
  /**
   * What a new tab starts with: the person's default zoom and appearance
   * (`Preferences`). 100% and the computer's own scheme unless given.
   */
  tabDefaults?(): TabLook;
  /**
   * Runs `fn` once the event being handled is over. Electron sets a page's
   * zoom for a new document after its navigation's listeners have run, so the
   * tab's own zoom goes on after that. `setImmediate` unless given.
   */
  later?(fn: () => void): void;
}

/** A tab's own look: its zoom factor and the colour scheme its pages prefer. */
export interface TabLook {
  zoom: number;
  appearance: BrowserAppearance;
}

const DEFAULT_LOOK: TabLook = { zoom: DEFAULT_BROWSER_ZOOM, appearance: 'system' };

/** A tab's look, reading one from before tabs kept it as 100% and the computer's own scheme. */
export function lookOf(tab: BrowserTab): TabLook {
  return { zoom: tab.zoom ?? DEFAULT_BROWSER_ZOOM, appearance: tab.appearance ?? 'system' };
}

/** How often the live-page rule is applied when nothing else prompts it. */
export const LIVE_CHECK_MS = 60_000;

function everyMinute(ms: number, fn: () => void): () => void {
  const timer = setInterval(fn, ms);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** How long an attached guest is remembered while nothing claims it. */
export const PENDING_GUEST_MS = 30_000;

/** What a guest did between attaching and being bound to its tab. */
interface PendingGuest {
  loading: boolean;
  error: BrowserTabError | null;
  /** The last committed address seen. */
  url: string | undefined;
  stop(): void;
}

/** What one live guest needs remembered beside the tab. */
interface LiveGuest {
  guest: WebContents;
  /** Read once up front: `webContents.id` throws once the contents is destroyed. */
  guestId: number;
  /**
   * Remembered so the guest can be ended when the store no longer has the
   * tab: a workspace delete prunes the store before the browser is told.
   */
  sessionId: string;
  workspaceId: string | undefined;
  host: BrowserWindow;
  /** When this guest's renderer died recently, for the retry budget. */
  crashes: number[];
  unsubscribe(): void;
}

function isIncognito(tab: BrowserTab): boolean {
  return tabProfileId(tab) === INCOGNITO_BROWSER_PROFILE_ID;
}

type LiveFields = Pick<
  BrowserTabLive,
  'loading' | 'canGoBack' | 'canGoForward' | 'error' | 'favicon'
>;

/**
 * Whether an agent can have a tab's page: `missing` (no such tab), `blank`
 * (no address, so no page to have), `no-window` (no window holds the
 * workspace, and a page needs one to live in), or `ready`.
 */
export type PageAvailability = 'ready' | 'missing' | 'blank' | 'no-window';

const IDLE: LiveFields = { loading: false, canGoBack: false, canGoForward: false };

const NO_PROFILES: BrowserProfileSettings = {
  browserProfiles: [],
  browserDefaultProfileId: DEFAULT_BROWSER_PROFILE_ID,
};

/**
 * The in-app browser's tabs and the guests behind them.
 *
 * Main owns the tab list: a window only ever sees snapshots, and a tab
 * survives its guest, since hidden pages unload and a window can close while
 * the session lives on. The persisted record (`BrowserTab`) holds only what
 * must outlive a launch; everything else (`LiveFields`, whether a guest
 * exists) is rebuilt from the guest's own events and never written.
 *
 * Free of `ipcMain` on purpose: handlers check the sender and ownership
 * (`tabBelongsToWorkspace`), then call in. Every change pushes a fresh
 * snapshot of that one session to the one window holding its workspace.
 *
 * Which tabs have a page is main's decision (`LivePages`, `decideLive`): a
 * window mounts a page for each tab a snapshot calls `live`, and removes the
 * element of one that no longer is. An agent's call holds its tab
 * (`holdForToolCall`), which makes it live and `agentActive`; `AgentPages`
 * builds the call itself on that, and `PageDriver` follows the guests through
 * `onGuestBound` and `onGuestGone`.
 */
export class BrowserService {
  private readonly guests = new Map<string, LiveGuest>();
  private readonly live = new Map<string, LiveFields>();
  private readonly boundWatchers = new Set<(tabId: string, guest: WebContents) => void>();
  private readonly goneWatchers = new Set<(tabId: string, guest: WebContents) => void>();
  /** Guests attached but not yet bound, by guest id. */
  private readonly pending = new Map<number, PendingGuest>();
  /** The popup windows pages opened, closed with whatever owns them. */
  public readonly popups = new PopupRegistry();
  /** Certificates the person approved, and the guard that applies them to a page. */
  public readonly certificates: CertificateTrust;
  /** Sign-in requests waiting for the person. */
  public readonly auth = new AuthPrompts({
    send: (window, channel, payload) => {
      // A window can be gone between a request and its message.
      if (window.isDestroyed?.() || window.webContents?.isDestroyed?.()) return;
      window.webContents.send(channel, payload);
    },
  });
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly tabDefaults: () => TabLook;
  private readonly later: (fn: () => void) => void;
  private readonly pages: LivePages;
  private readonly tools = new PageTools((tabId) => this.liveGuest(tabId));
  private readonly stopTimer: () => void;

  constructor(private readonly deps: BrowserServiceDeps) {
    this.certificates = deps.certificates ?? new CertificateTrust();
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? randomUUID;
    this.tabDefaults = deps.tabDefaults ?? (() => DEFAULT_LOOK);
    this.later = deps.later ?? ((fn) => void setImmediate(fn));
    this.pages = new LivePages(this.now);
    this.stopTimer = (deps.every ?? everyMinute)(LIVE_CHECK_MS, () => this.applyLiveRule());
  }

  // --- Tabs ---

  public listFor(sessionId: string): BrowserTab[] {
    return this.deps.store.getSession(sessionId)?.tabs ?? [];
  }

  /**
   * A session's stored tabs, for a decision about the session: null while
   * this run's load of the state file had failed, since the list is then
   * known to be wrong (`BrowserStateStore.loadFailed`).
   */
  public storedTabsFor(sessionId: string): BrowserTab[] | null {
    return this.deps.store.loadFailed ? null : this.listFor(sessionId);
  }

  /**
   * Opens a tab and makes it the one showing. An empty address is a tab for
   * the address bar to fill. Null when the session is unknown, the address is
   * not a web page, or the session is at its cap.
   *
   * `keepActiveTab` opens it behind the tab showing, which it replaces only
   * when there is none: an agent's tab must not take the page the person is
   * looking at. `reveal` asks the window to bring it forward all the same
   * (`BrowserSnapshotMessage.reveal`, on the push that adds it): the window
   * does so only while the person's setting allows, so an agent's tab is
   * shown by the window's choice, never by main's.
   *
   * `profileId` is the browser profile it opens in, fixed for its life: one
   * that exists, else it is refused. Without one it opens in the person's
   * default profile, as every agent's tab does.
   *
   * It starts with the person's default size, zoom and appearance, and keeps
   * them: a later change of the defaults reaches only tabs opened after it.
   */
  public openTab(
    sessionId: string,
    url: string,
    openedBy: BrowserTab['openedBy'],
    options: { keepActiveTab?: boolean; profileId?: string; reveal?: boolean } = {},
  ): BrowserTab | null {
    if (!this.deps.workspaceIdForSession(sessionId)) return null;
    if (url !== '' && !isAllowedPageUrl(url)) return null;
    const profileId = options.profileId ?? defaultBrowserProfileId(this.profiles());
    if (!this.isProfile(profileId)) return null;
    const session = this.deps.store.getSession(sessionId) ?? { tabs: [], activeTabId: null };
    if (session.tabs.length >= MAX_TABS_PER_SESSION) return null;

    const { zoom, appearance } = this.tabDefaults();
    const tab: BrowserTab = { id: this.newId(), url, title: '', openedBy, zoom, appearance };
    // Whoever opens it, a tab starts at the person's default size, as t3's do.
    const viewport = this.deps.defaultViewport?.();
    if (isSizedViewport(viewport)) tab.viewport = { ...viewport };
    // Default is a tab with no profile named, as every tab was before profiles.
    if (profileId !== DEFAULT_BROWSER_PROFILE_ID) tab.profileId = profileId;
    const activeTabId = options.keepActiveTab && session.activeTabId ? session.activeTabId : tab.id;
    this.deps.store.setSession(sessionId, { tabs: [...session.tabs, tab], activeTabId });
    this.pushSnapshot(sessionId, options.reveal ? tab.id : undefined);
    return tab;
  }

  public closeTab(tabId: string): void {
    const found = this.find(tabId);
    if (!found) return;
    const { sessionId, session } = found;
    const index = session.tabs.findIndex((t) => t.id === tabId);
    const tabs = session.tabs.filter((t) => t.id !== tabId);
    // Closing the visible tab shows its neighbour, as a browser does.
    const activeTabId =
      session.activeTabId === tabId
        ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? null)
        : session.activeTabId;
    this.destroyGuest(tabId);
    this.live.delete(tabId);
    this.pages.drop(tabId);
    this.deps.store.setSession(sessionId, { tabs, activeTabId });
    this.pushSnapshot(sessionId);
  }

  public activateTab(tabId: string): void {
    const found = this.find(tabId);
    if (!found || found.session.activeTabId === tabId) return;
    this.deps.store.setSession(found.sessionId, { ...found.session, activeTabId: tabId });
    this.pushSnapshot(found.sessionId);
  }

  /**
   * Sizes a tab's page: the device toolbar's choice, kept with the tab. Only
   * the record changes: the window draws its page at the new size where it
   * is, with no reload. False when there is no such tab or the value is no
   * viewport within the limits.
   */
  public setViewport(tabId: string, viewport: unknown): boolean {
    const next = readBrowserViewport(viewport);
    const found = this.find(tabId);
    if (!next || !found) return false;
    const tabs = found.session.tabs.map((t) => {
      if (t.id !== tabId) return t;
      if (isSizedViewport(next)) return { ...t, viewport: next };
      // Filling the panel is the tab with no viewport of its own, as it was before there were any.
      const filling = { ...t };
      delete filling.viewport;
      return filling;
    });
    this.deps.store.setSession(found.sessionId, { ...found.session, tabs });
    this.pushSnapshot(found.sessionId);
    return true;
  }

  /**
   * Sends a tab to an address. False when the address is not a web page.
   * A tab with no guest only records the address: the guest that mounts for
   * it starts there.
   */
  public navigate(tabId: string, url: string): boolean {
    if (!isAllowedPageUrl(url)) return false;
    const found = this.find(tabId);
    if (!found) return false;
    const guest = this.liveGuest(tabId);
    if (guest) {
      // A failed load arrives as `did-fail-load`; the rejection adds nothing.
      void guest.loadURL(url).catch(() => {});
    } else {
      // A blank tab has no page, so it is not live. Giving it an address is
      // what makes it live, if someone is looking at it; otherwise it becomes
      // live when it is next shown.
      const window = this.pages.windowShowing(tabId);
      if (window && !this.pages.has(tabId)) this.pages.add(tabId, window);
      this.updateTab(tabId, { url });
      this.applyLiveRule();
    }
    return true;
  }

  /** The page committed an address: remember it, and the visit, unless the tab is Incognito. */
  public recordCommit(tabId: string, url: string, title: string): void {
    const found = this.find(tabId);
    if (!found) return;
    // A failed load commits Chromium's error page, and Electron reports it as a
    // navigation. It is neither the page's address nor a visit, and it must not
    // wipe the error that explains it; `did-start-loading` clears errors.
    const shown = this.live.get(tabId)?.error?.kind;
    if (shown === 'unreachable' || shown === 'certificate') return;
    if (!isAllowedPageUrl(url)) return;
    this.updateTab(tabId, { url, title });
    // An Incognito tab's visits are kept out of the history, as its data is kept off the disk.
    if (isIncognito(found.tab)) return;
    const workspaceId = this.deps.workspaceIdForSession(found.sessionId);
    if (workspaceId && isAllowedPageUrl(url)) {
      this.deps.store.addHistory(workspaceId, { url, title, at: this.now() });
    }
  }

  /**
   * A page's title usually arrives after its commit, so the visit was written
   * untitled. The title belongs to the latest visit only while that visit is
   * still this tab's address: a later one is another page's.
   */
  private titleLatestVisit(tabId: string, title: string): void {
    const found = this.find(tabId);
    const workspaceId = found && this.deps.workspaceIdForSession(found.sessionId);
    if (!found || !workspaceId || isIncognito(found.tab)) return;
    const latest = this.deps.store.getHistory(workspaceId)[0];
    if (latest && latest.url === found.tab.url && latest.title !== title) {
      this.deps.store.addHistory(workspaceId, { ...latest, title });
    }
  }

  public tabBelongsToWorkspace(tabId: string, workspaceId: string): boolean {
    const found = this.find(tabId);
    return !!found && this.deps.workspaceIdForSession(found.sessionId) === workspaceId;
  }

  // --- Profiles ---

  /**
   * The partition a tab's page must live in: its profile's, in its workspace.
   * Undefined for a tab of another workspace, or one whose profile is gone.
   */
  public partitionForTab(tabId: string, workspaceId: string): string | undefined {
    const tab = this.find(tabId)?.tab;
    if (!tab || !this.tabBelongsToWorkspace(tabId, workspaceId)) return undefined;
    const profileId = tabProfileId(tab);
    return this.isProfile(profileId) ? browserProfilePartition(workspaceId, profileId) : undefined;
  }

  /**
   * Closes every tab, of every session, whose profile `gone` names, its page
   * first: a profile removed (whose data is cleared next, and a live page
   * would write it again), or tabs from a file whose profile no longer exists,
   * whose page no partition would take.
   */
  public closeProfileTabs(gone: (profileId: string) => boolean): void {
    for (const sessionId of this.deps.store.sessionIds()) {
      for (const tab of this.deps.store.getSession(sessionId)?.tabs ?? []) {
        if (gone(tabProfileId(tab))) this.closeTab(tab.id);
      }
    }
  }

  private profiles(): BrowserProfileSettings {
    return this.deps.browserProfiles?.() ?? NO_PROFILES;
  }

  private isProfile(profileId: string): boolean {
    return browserProfileIds(this.profiles()).includes(profileId);
  }

  // --- Guest actions ---

  public goBack(tabId: string): void {
    const guest = this.liveGuest(tabId);
    if (guest?.navigationHistory.canGoBack()) guest.navigationHistory.goBack();
  }

  public goForward(tabId: string): void {
    const guest = this.liveGuest(tabId);
    if (guest?.navigationHistory.canGoForward()) guest.navigationHistory.goForward();
  }

  public reload(tabId: string): void {
    this.liveGuest(tabId)?.reload();
  }

  public stop(tabId: string): void {
    this.liveGuest(tabId)?.stop();
  }

  public hardReload(tabId: string): void {
    this.tools.hardReload(tabId);
  }

  public findText(tabId: string, text: string, options: { forward: boolean; next: boolean }): void {
    this.tools.findText(tabId, text, options);
  }

  public stopFind(tabId: string): void {
    this.tools.stopFind(tabId);
  }

  /**
   * Steps or resets a tab's own zoom (`stepZoom`), or reads it (`get`), and
   * answers the factor it is at. Only this tab changes, whatever site it is
   * on: each tab keeps its zoom across navigations and relaunches, unlike
   * Chrome, which zooms per site. A tab with no page keeps it for the page
   * that mounts. An unknown tab answers 100%.
   */
  public zoom(tabId: string, step: ZoomStep | 'get'): number {
    const tab = this.find(tabId)?.tab;
    if (!tab) return DEFAULT_BROWSER_ZOOM;
    const { zoom } = lookOf(tab);
    if (step === 'get') return zoom;
    const next = stepZoom(zoom, step);
    if (next !== tab.zoom) this.updateTab(tabId, { zoom: next });
    this.applyZoom(tabId);
    return next;
  }

  /**
   * Puts every live tab's own zoom back on its page. The window's zoom
   * (View › Zoom In) reaches every page it holds, so it is called after one.
   */
  public reapplyZoom(): void {
    for (const tabId of this.guests.keys()) this.applyZoom(tabId);
  }

  /**
   * What a page not yet bound to its tab should start with: the look every tab
   * it may be wants (`tabsForPage`), or null when they differ or there are
   * none. The window binds a page a moment after it attaches, by when it may
   * have drawn already; its tab's own look goes on as it binds.
   */
  public startingLookFor(guestId: number, host: BrowserWindow | undefined): TabLook | null {
    const looks = this.tabsForPage(guestId, host).map(lookOf);
    const [first] = looks;
    if (!first) return null;
    const same = looks.every(
      (look) => look.zoom === first.zoom && look.appearance === first.appearance,
    );
    return same ? first : null;
  }

  public openDevTools(tabId: string): void {
    this.tools.openDevTools(tabId);
  }

  /** The page a tab shows as a PNG, with the session that owns it; null when it has no live page. */
  public async capturePage(tabId: string): Promise<{ sessionId: string; png: Buffer } | null> {
    const sessionId = this.find(tabId)?.sessionId;
    const png = sessionId ? await this.tools.capturePage(tabId) : null;
    return sessionId && png ? { sessionId, png } : null;
  }

  /** Pages a workspace visited, newest first. */
  public historyFor(workspaceId: string): BrowserHistoryEntry[] {
    return this.deps.store.getHistory(workspaceId);
  }

  // --- Live guests ---

  /** The bound guest, for callers that act on the page itself. */
  public guestFor(tabId: string): WebContents | undefined {
    return this.liveGuest(tabId);
  }

  /** Calls `watcher` each time a page binds to its tab. Returns the unsubscribe. */
  public onGuestBound(watcher: (tabId: string, guest: WebContents) => void): () => void {
    this.boundWatchers.add(watcher);
    return () => this.boundWatchers.delete(watcher);
  }

  /**
   * Calls `watcher` each time a tab's bound page is let go of, for whatever
   * reason: closed, unloaded, destroyed, replaced, or its window gone. It is
   * told which page went, so it can tell that from one the tab has now.
   * Returns the unsubscribe.
   */
  public onGuestGone(watcher: (tabId: string, guest: WebContents) => void): () => void {
    this.goneWatchers.add(watcher);
    return () => this.goneWatchers.delete(watcher);
  }

  /**
   * Binds a mounted guest to its tab and follows its events. The caller has
   * already checked what the guest is and whom it belongs to; here only the
   * tab must exist. A guest already bound to the tab is let go, not closed:
   * the renderer owns its element.
   */
  public bindGuest(tabId: string, guest: WebContents, host: BrowserWindow): boolean {
    const found = this.find(tabId);
    if (!found) return false;
    this.unbindGuest(tabId);

    const entry: LiveGuest = {
      guest,
      guestId: guest.id,
      sessionId: found.sessionId,
      workspaceId: this.deps.workspaceIdForSession(found.sessionId),
      host,
      crashes: [],
      unsubscribe: () => {},
    };
    const listeners = this.listenersFor(tabId, entry);
    for (const [event, listener] of listeners) guest.on(event as 'destroyed', listener);
    entry.unsubscribe = () => {
      for (const [event, listener] of listeners) {
        guest.removeListener(event as 'destroyed', listener);
      }
    };
    this.guests.set(tabId, entry);
    // A sign-in this page raised while it was still unbound now has a tab.
    this.auth.bindTab(entry.guestId, tabId);

    // What happened before this bind: the first load may be under way, have
    // redirected, or have failed already.
    const claimed = this.pending.get(guest.id);
    this.dropPending(guest.id);
    const loading = guest.isLoading();
    const error = loading ? null : (claimed?.error ?? null);
    if (!error) {
      const url = [guest.getURL(), claimed?.url].find((u) => u && isAllowedPageUrl(u));
      if (url) this.recordCommit(tabId, url, guest.getTitle());
    }
    this.setLive(tabId, { ...this.readNavigationState(guest), loading, error }, false);
    // The tab's zoom, on the document the page has now; each one after gets it
    // as it commits (`listenersFor`).
    this.applyZoom(tabId);
    // A page that was mounted is wanted, even if the rule let go of it while
    // its element was attaching: the element exists, so the set must say so.
    this.pages.add(tabId, host);
    this.applyLiveRule([found.sessionId]);
    for (const watcher of this.boundWatchers) {
      isolated('A watcher of a page binding', () => watcher(tabId, guest));
    }
    return true;
  }

  /** Stops following a guest without closing it. */
  public unbindGuest(tabId: string, push = true): void {
    const entry = this.guests.get(tabId);
    if (!entry) return;
    sendFound(entry.host, tabId, null);
    this.auth.cancelGuest(entry.guestId);
    entry.unsubscribe();
    this.guests.delete(tabId);
    this.tellGone(tabId, entry.guest);
    // The guest is gone (destroyed, or its window let go): no page to keep.
    this.pages.drop(tabId);
    const found = this.find(tabId);
    // A late event for a tab already removed must not bring its entry back.
    if (found) this.live.set(tabId, { ...IDLE });
    else this.live.delete(tabId);
    if (found && push) this.pushSnapshot(found.sessionId);
  }

  // --- Which pages are live ---

  /**
   * A window says which tab the person is looking at, or none: the panel
   * closed, an overlay covers it, the window moved to another workspace.
   * The tab becomes live if it was not (its page mounts at the stored
   * address), and the one it replaces starts counting toward its unload.
   * An unknown tab, or one of another session, is taken as none.
   */
  public setVisible(window: BrowserWindow, sessionId: string | null, tabId: string | null): void {
    const shown = tabId && sessionId && this.find(tabId)?.sessionId === sessionId ? tabId : null;
    this.pages.setVisible(window, shown);
    // A blank tab is shown (the window's report is kept) but has no page, so
    // it is not live and holds none of the cap.
    const added = shown !== null && !this.isBlank(shown) && this.pages.add(shown, window);
    this.applyLiveRule(added && sessionId ? [sessionId] : []);
  }

  /**
   * An agent's tool call is running on this tab: its page is kept live
   * (made live if it was not) and never unloaded until `release` is called,
   * which counts as use. Overlapping calls on a tab each need their release.
   *
   * While any call holds it the tab is `agentActive`, which is what tells the
   * window to keep the page painting though nobody sees it (an agent reading
   * a page that renders nothing reads nothing) and to mark the tab. Both
   * edges are pushed.
   *
   * `mount: false` marks the tab for a call that needs no page (an agent
   * moving it), blank tabs included, and mounts nothing.
   */
  public holdForToolCall(
    tabId: string,
    { mount = true }: { mount?: boolean } = {},
  ): (() => void) | null {
    const found = this.find(tabId);
    if (!found) return null;
    // Nothing to keep alive on a tab with no page.
    if (mount && this.isBlank(tabId)) return () => {};
    const window = this.pageWindowFor(found.sessionId);
    const { release } = this.pages.hold(tabId, window, { mount });
    this.applyLiveRule([found.sessionId]);
    return () => {
      const wasActive = this.pages.inCall(tabId);
      release();
      const sessionId = this.find(tabId)?.sessionId;
      if (wasActive && !this.pages.inCall(tabId) && sessionId) this.pushSnapshot(sessionId);
    };
  }

  /** Whether an agent can have this tab's page now (see `PageAvailability`). */
  public pageAvailability(tabId: string): PageAvailability {
    const found = this.find(tabId);
    if (!found) return 'missing';
    if (isBlankPageUrl(found.tab.url)) return 'blank';
    const window = this.pageWindowFor(found.sessionId);
    return window && !window.isDestroyed?.() ? 'ready' : 'no-window';
  }

  /**
   * Applies the live-page rule and pushes every session it changed, plus
   * `changed` (sessions the caller already altered). An unloaded tab's page
   * is blanked here so it stops running before its element is removed; its
   * address stays, and the blanking is never a commit or a visit, because the
   * guest is let go of before it is navigated.
   */
  private applyLiveRule(changed: readonly string[] = []): void {
    const sessions = new Set(changed);
    // oxlint-disable-next-line unicorn/prefer-array-some -- this.find is the service's tab lookup, not Array#find
    for (const tabId of this.pages.evaluate((id) => this.find(id) !== undefined)) {
      const found = this.find(tabId);
      this.destroyGuest(tabId);
      this.live.set(tabId, { ...IDLE });
      if (found) sessions.add(found.sessionId);
    }
    for (const sessionId of sessions) this.pushSnapshot(sessionId);
  }

  private isBlank(tabId: string): boolean {
    const tab = this.find(tabId)?.tab;
    return !!tab && isBlankPageUrl(tab.url);
  }

  private pageWindowFor(sessionId: string): BrowserWindow | undefined {
    const workspaceId = this.deps.workspaceIdForSession(sessionId);
    return workspaceId ? this.deps.findWindowForWorkspace(workspaceId) : undefined;
  }

  // --- Snapshots ---

  public snapshotFor(sessionId: string): BrowserSessionSnapshot {
    const session = this.deps.store.getSession(sessionId);
    if (!session) return { tabs: [], activeTabId: null };
    return {
      tabs: session.tabs.map((tab) => ({
        ...tab,
        ...IDLE,
        ...this.live.get(tab.id),
        live: this.pages.has(tab.id),
        loadId: this.pages.loadId(tab.id),
        agentActive: this.pages.inCall(tab.id),
      })),
      activeTabId: session.activeTabId,
    };
  }

  // --- Lifecycle ---

  /** The session is gone: its tabs and pages go with it. */
  public destroySession(sessionId: string): void {
    // By the guests' own memory as well as the store's tabs: the store may
    // already have dropped the session (see `prune`).
    this.destroyGuestsWhere((entry) => entry.sessionId === sessionId);
    this.popups.closeWhere((owner) => owner.sessionId === sessionId);
    const session = this.deps.store.getSession(sessionId);
    if (!session) return;
    for (const tab of session.tabs) {
      this.live.delete(tab.id);
      this.pages.drop(tab.id);
    }
    this.deps.store.deleteSession(sessionId);
  }

  /**
   * Housekeeping after sessions or workspaces were deleted: their pages are
   * closed and their live state dropped before the store forgets them, since
   * the store alone cannot reach a guest.
   */
  public prune(liveSessionIds: Set<string>, liveWorkspaceIds: Set<string>): void {
    for (const sessionId of this.deps.store.sessionIds()) {
      if (!liveSessionIds.has(sessionId)) this.destroySession(sessionId);
    }
    this.destroyGuestsWhere((entry) => !liveSessionIds.has(entry.sessionId));
    this.popups.closeWhere((owner) => !liveSessionIds.has(owner.sessionId));
    this.deps.store.prune(liveSessionIds, liveWorkspaceIds);
  }

  /**
   * The workspace is gone: every tab of its sessions, its history and its
   * logins. The caller names the sessions it read before deleting the record,
   * so this runs only once the delete has succeeded.
   */
  public destroyWorkspace(workspaceId: string, sessionIds: readonly string[]): void {
    try {
      for (const sessionId of sessionIds) this.destroySession(sessionId);
      // Every page of the workspace is closed before its storage is cleared:
      // a live page could otherwise write it again afterwards.
      this.destroyGuestsWhere((entry) => entry.workspaceId === workspaceId);
      this.popups.closeWhere((owner) => owner.workspaceId === workspaceId);
      this.deps.store.deleteHistory(workspaceId);
      this.certificates.clearWorkspace(workspaceId);
    } finally {
      // Whatever failed above, the logins go: a deleted workspace must not
      // leave them on disk. (The wiring logs a failure to clear.)
      try {
        void Promise.resolve(this.deps.clearPartition(workspaceId)).catch(() => {});
      } catch {
        // A clear that throws at once was logged where it failed.
      }
    }
  }

  /**
   * "Clear browsing data": the workspace's cookies, storage and cache, the
   * pages it visited, and the certificates the person approved. Its pages stay
   * open, each at its own zoom: a tab's zoom is the tab's, not the site's.
   * Rejects when the partition could not be cleared, so the person is told
   * rather than left believing it worked.
   */
  public async clearBrowsingData(workspaceId: string): Promise<void> {
    this.deps.store.deleteHistory(workspaceId);
    this.certificates.clearWorkspace(workspaceId);
    await this.deps.clearPartition(workspaceId);
  }

  /** The window stopped holding its workspace or closed: its pages go, the tabs stay. */
  public detachWindow(window: BrowserWindow): void {
    for (const [tabId, entry] of [...this.guests]) {
      if (entry.host === window) this.unbindGuest(tabId, false);
    }
    // A guest that never bound still has a dialog waiting on this window.
    this.auth.cancelWindow(window);
    // Tabs whose element had not bound yet have no guest to let go of.
    this.pages.dropWindow(window);
    this.popups.closeWhere((owner) => owner.host === window);
  }

  /** App quit: the guests die with their windows, so only the state needs saving. */
  public destroyAll(): void {
    this.stopTimer();
    this.auth.cancelAll();
    for (const tabId of [...this.guests.keys()]) this.destroyGuest(tabId);
    this.pages.clear();
    this.popups.closeAll();
    this.live.clear();
    this.deps.store.flush();
  }

  // --- Internals ---

  private find(
    tabId: string,
  ): { sessionId: string; session: SessionBrowser; tab: BrowserTab } | undefined {
    for (const sessionId of this.deps.store.sessionIds()) {
      const session = this.deps.store.getSession(sessionId);
      const tab = session?.tabs.find((t) => t.id === tabId);
      if (session && tab) return { sessionId, session, tab };
    }
    return undefined;
  }

  /**
   * The tab a guest is bound to, or null while it is not (a page's first keys
   * can arrive before the renderer binds it). Asked by guest id, never by the
   * contents: a destroyed one throws on `.id`.
   */
  public tabIdForGuest(guestId: number): string | null {
    for (const [tabId, entry] of this.guests) if (entry.guestId === guestId) return tabId;
    return null;
  }

  /**
   * The tabs a page may be, to decide what it did (a download): the one it
   * is bound to, or, while it is not bound yet, each tab its window has a
   * page coming for. A page's first load can get there first: the window
   * binds a page only once it has attached, and it is already loading by then.
   */
  public tabsForPage(guestId: number, host: BrowserWindow | undefined): BrowserTab[] {
    const bound = this.tabIdForGuest(guestId);
    const tabIds = bound
      ? [bound]
      : host
        ? this.pages.tabsIn(host).filter((tabId) => !this.guests.has(tabId))
        : [];
    return tabIds.flatMap((tabId) => this.find(tabId)?.tab ?? []);
  }

  /** A tab's record, of whichever session holds it. */
  public tabFor(tabId: string): BrowserTab | undefined {
    return this.find(tabId)?.tab;
  }

  /** The session a tab belongs to, or undefined when no session has it. */
  public sessionIdForTab(tabId: string): string | undefined {
    return this.find(tabId)?.sessionId;
  }

  /**
   * The address a tab shows as unreachable now, the one its window retries
   * by itself; null when it shows no such failure. Not the tab's own address,
   * which stays the page it was on before the load failed.
   */
  public retryAddress(tabId: string): string | null {
    const error = this.live.get(tabId)?.error;
    return error?.kind === 'unreachable' ? error.url : null;
  }

  /** Whether the tab has a page now, or one is coming for it (it is in the live set). */
  public isLive(tabId: string): boolean {
    return this.pages.has(tabId);
  }

  /** Whether a window shows this tab's page to the person now (its panel open on it, uncovered). */
  public isShown(tabId: string): boolean {
    return this.pages.windowShowing(tabId) !== undefined;
  }

  /** The session whose tab a guest is bound to, or undefined while it is not. */
  public sessionIdForGuest(guestId: number): string | undefined {
    for (const entry of this.guests.values()) if (entry.guestId === guestId) return entry.sessionId;
    return undefined;
  }

  /** Whether a session may not open another tab. */
  public atTabCap(sessionId: string): boolean {
    return this.listFor(sessionId).length >= MAX_TABS_PER_SESSION;
  }

  private liveGuest(tabId: string): WebContents | undefined {
    const guest = this.guests.get(tabId)?.guest;
    return guest && !guest.isDestroyed() ? guest : undefined;
  }

  /**
   * Tells each gone watcher, each on its own: one that throws (one that reads
   * the destroyed page, say) must not leave the page half let go of, nor keep
   * the others from hearing.
   */
  private tellGone(tabId: string, guest: WebContents): void {
    for (const watcher of this.goneWatchers) {
      isolated('A watcher of a page going', () => watcher(tabId, guest));
    }
  }

  private destroyGuestsWhere(match: (entry: LiveGuest) => boolean): void {
    for (const [tabId, entry] of [...this.guests]) {
      if (!match(entry)) continue;
      this.destroyGuest(tabId);
      this.live.delete(tabId);
      this.pages.drop(tabId);
    }
  }

  /**
   * Lets go of a guest and silences its page. Never `close()`: on a loaded
   * `<webview>` guest that only destroys main's handle while the page keeps
   * running (and a `window.open` from it then crashes main). Removing the
   * element in the renderer is what tears it down cleanly, driven by the
   * snapshots; until it does, the page is blanked so nothing keeps loading or
   * writing storage.
   */
  private destroyGuest(tabId: string): void {
    const entry = this.guests.get(tabId);
    if (!entry) return;
    sendFound(entry.host, tabId, null);
    this.auth.cancelGuest(entry.guestId);
    entry.unsubscribe();
    this.guests.delete(tabId);
    // Before the page is blanked, so whoever drives it lets go of it first.
    this.tellGone(tabId, entry.guest);
    const { guest } = entry;
    if (guest.isDestroyed()) return;
    try {
      guest.stop();
      guest.loadURL('about:blank').catch(() => undefined);
    } catch {
      // The guest died between the check and the call: nothing left to stop.
    }
  }

  // --- Certificates and sign-in ---

  /**
   * Applies the safety rules that must hold from a guest's first request,
   * before it is bound to any tab: its certificate errors (`CertificateTrust`)
   * and its sign-in requests (`AuthPrompts`).
   */
  public guardGuest(
    guest: WebContents,
    host: BrowserWindow,
    workspaceId: string,
    guestId: number,
  ): void {
    this.certificates.guard(guest, workspaceId, guestId);
    this.auth.guard(guest, host, guestId, () => this.tabIdForGuest(guestId));
  }

  /**
   * The person chose "Continue anyway" on a tab whose certificate was refused:
   * pin that certificate for its host, then load the address again. False when
   * the tab shows no such offer, or the guest is gone.
   */
  public continueCertificate(tabId: string): boolean {
    const entry = this.guests.get(tabId);
    const shown = this.live.get(tabId)?.error;
    if (!entry || !entry.workspaceId || shown?.kind !== 'certificate' || !shown.canContinue) {
      return false;
    }
    if (entry.guest.isDestroyed()) return false;
    const denied = this.certificates.approveDenied(entry.workspaceId, entry.guestId);
    if (!denied || denied.url !== shown.url) return false;
    void entry.guest.loadURL(denied.url).catch(() => {});
    return true;
  }

  /**
   * The error a failed main-frame load is, when it is a certificate this guest
   * was refused. Both must agree: Chromium's certificate failures are the
   * -200s, so a later load that fails for another reason (a server that went
   * away) never inherits an old refusal.
   */
  private certificateErrorFor(
    guestId: number,
    code: number,
    failedUrl: string,
  ): BrowserTabError | null {
    const denied = this.certificates.deniedFor(guestId);
    if (!denied || code > -200 || code <= -300) return null;
    try {
      if (new URL(denied.url).origin !== new URL(failedUrl).origin) return null;
    } catch {
      return null;
    }
    return {
      kind: 'certificate',
      url: denied.url,
      host: denied.host,
      error: denied.error,
      canContinue: offersContinue(denied.error, denied.host),
    };
  }

  // --- A page's first load ---

  /**
   * Starts remembering what a just-attached guest does. The renderer binds a
   * guest once its element has attached, by which time its first load may
   * already have started, redirected or failed; `bindGuest` claims this
   * record so the tab shows that rather than a quiet page.
   *
   * A document it commits meanwhile gets the zoom its tab will want, when the
   * tabs it may be agree (`startingLookFor`), so it is not drawn at 100% first.
   */
  public noteAttached(guest: WebContents, guestId: number, host?: BrowserWindow): void {
    this.dropPending(guestId);
    const pending: PendingGuest = { loading: false, error: null, url: undefined, stop: () => {} };
    const onFail = (
      _event: unknown,
      code: number,
      description: string,
      url: string,
      isMainFrame: boolean,
    ) => {
      if (!isMainFrame || code === -3) return;
      pending.error = this.certificateErrorFor(guestId, code, url) ?? {
        kind: 'unreachable',
        code,
        description,
        url,
      };
      pending.loading = false;
    };
    const listeners: Array<[string, (...args: never[]) => void]> = [
      [
        'did-start-loading',
        () => {
          pending.loading = true;
          pending.error = null;
        },
      ],
      ['did-stop-loading', () => (pending.loading = false)],
      ['did-fail-load', onFail],
      [
        'did-navigate',
        (_e: unknown, url: string) => {
          pending.url = url;
          this.later(() => {
            const look =
              this.pending.get(guestId) === pending && this.startingLookFor(guestId, host);
            if (!look || guest.isDestroyed()) return;
            try {
              guest.setZoomFactor(look.zoom);
            } catch {
              // The page went away between the check and the call.
            }
          });
        },
      ],
      ['destroyed', () => this.dropPending(guestId)],
    ] as Array<[string, (...args: never[]) => void]>;
    for (const [event, listener] of listeners) guest.on(event as 'destroyed', listener);
    const timer = setTimeout(() => this.dropPending(guestId), PENDING_GUEST_MS);
    timer.unref?.();
    pending.stop = () => {
      clearTimeout(timer);
      for (const [event, listener] of listeners) {
        guest.removeListener(event as 'destroyed', listener);
      }
    };
    this.pending.set(guestId, pending);
  }

  private dropPending(guestId: number): void {
    this.pending.get(guestId)?.stop();
    this.pending.delete(guestId);
  }

  private updateTab(
    tabId: string,
    fields: Partial<Pick<BrowserTab, 'url' | 'title' | 'zoom'>>,
  ): void {
    const found = this.find(tabId);
    if (!found) return;
    const tabs = found.session.tabs.map((t) => (t.id === tabId ? { ...t, ...fields } : t));
    this.deps.store.setSession(found.sessionId, { ...found.session, tabs });
    this.pushSnapshot(found.sessionId);
  }

  /**
   * Puts a tab's own zoom on its page, if it has one. Electron 43 keys a
   * page's zoom by its site unless the page's document has a zoom of its own,
   * which each document of a guest gets as it commits (the window keeps a zoom
   * of its own: the preload; and the guest has a `zoomFactor`: `decideAttach`).
   * So it is set on the document the page has now, and again on each one it
   * commits, never on a site: two tabs on one site keep two zooms.
   */
  private applyZoom(tabId: string): void {
    const guest = this.liveGuest(tabId);
    const tab = this.find(tabId)?.tab;
    if (!guest || !tab) return;
    try {
      guest.setZoomFactor(lookOf(tab).zoom);
    } catch (error) {
      // The page went away between the check and the call.
      console.warn(`Could not zoom tab ${tabId}:`, error instanceof Error ? error.message : error);
    }
  }

  private setLive(tabId: string, fields: Partial<LiveFields>, push = true): void {
    this.live.set(tabId, { ...IDLE, ...this.live.get(tabId), ...fields });
    if (!push) return;
    const found = this.find(tabId);
    if (found) this.pushSnapshot(found.sessionId);
  }

  private readNavigationState(guest: WebContents): Pick<LiveFields, 'canGoBack' | 'canGoForward'> {
    return {
      canGoBack: guest.navigationHistory.canGoBack(),
      canGoForward: guest.navigationHistory.canGoForward(),
    };
  }

  /** One session's snapshot, to the one window holding its workspace; with a tab to `reveal`, if any. */
  private pushSnapshot(sessionId: string, reveal?: string): void {
    const workspaceId = this.deps.workspaceIdForSession(sessionId);
    const window = workspaceId ? this.deps.findWindowForWorkspace(workspaceId) : undefined;
    // A window that is closing may still be reported by its `closed` handler;
    // sending to a destroyed one throws.
    if (!window || window.isDestroyed?.() || window.webContents?.isDestroyed?.()) return;
    const message: BrowserSnapshotMessage = { sessionId, snapshot: this.snapshotFor(sessionId) };
    if (reveal) message.reveal = reveal;
    this.deps.send(window, IPC_CHANNELS.BROWSER_SNAPSHOT, message);
  }

  private listenersFor(
    tabId: string,
    entry: LiveGuest,
  ): Array<[string, (...args: never[]) => void]> {
    const { guest } = entry;
    const commit = (url: string) => {
      this.recordCommit(tabId, url, guest.getTitle());
      this.setLive(tabId, this.readNavigationState(guest));
    };
    const onFailLoad = (
      _event: unknown,
      code: number,
      description: string,
      url: string,
      isMainFrame: boolean,
    ) => {
      // -3 is a load another navigation superseded, not a failure.
      if (!isMainFrame || code === -3) return;
      const error: BrowserTabError = this.certificateErrorFor(entry.guestId, code, url) ?? {
        kind: 'unreachable',
        code,
        description,
        url,
      };
      this.setLive(tabId, { error, loading: false });
    };
    const onCrash = (_event: unknown, details: { reason?: string }) => {
      if (details?.reason === 'clean-exit') return;
      this.setLive(tabId, { error: { kind: 'crashed' }, loading: false });
      const at = this.now();
      entry.crashes = entry.crashes.filter((t) => at - t < CRASH_RETRY_WINDOW_MS);
      // Past the budget the crash stays on screen: a page that dies every
      // time is not helped by another reload.
      if (entry.crashes.length >= CRASH_RETRY_LIMIT) return;
      entry.crashes.push(at);
      if (!guest.isDestroyed()) guest.reload();
    };

    const find = findListeners(guest, (result) => sendFound(entry.host, tabId, result));
    const onNavigated = (url: string) => {
      find.endFind();
      commit(url);
      // A new document starts at the window's zoom, set by Electron once this
      // event is over; the tab's own goes on after it, while the tab still has
      // this page.
      this.later(() => {
        if (this.guests.get(tabId)?.guest === guest) this.applyZoom(tabId);
      });
    };

    return [
      ['found-in-page', find.onFound],
      ['did-navigate', (_e: unknown, url: string) => onNavigated(url)],
      [
        'did-navigate-in-page',
        (_e: unknown, url: string, isMainFrame: boolean) => {
          if (isMainFrame) commit(url);
        },
      ],
      [
        'page-title-updated',
        (_e: unknown, title: string) => {
          this.updateTab(tabId, { title });
          this.titleLatestVisit(tabId, title);
        },
      ],
      ['did-start-loading', () => this.setLive(tabId, { loading: true, error: null })],
      ['did-stop-loading', () => this.setLive(tabId, { loading: false })],
      ['did-fail-load', onFailLoad],
      ['render-process-gone', onCrash],
      ['destroyed', () => this.unbindGuest(tabId)],
    ] as Array<[string, (...args: never[]) => void]>;
  }
}
