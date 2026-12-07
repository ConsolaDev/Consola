import { isAllowedPageUrl } from '../../shared/browser';
import { EventBudget } from './relayBudget';

/**
 * The Chrome DevTools Protocol that `CdpRelay` speaks to Playwright, with no IO.
 *
 * `webContents.debugger` is a channel to one page, while Playwright's
 * `connectOverCDP` expects a whole browser: it asks which pages exist,
 * attaches to them and only then talks to a page. So this answers the
 * browser-level questions itself, presenting a browser that has exactly one
 * page. Any other browser-level command is refused.
 *
 * The page's own session is no narrower by itself: Chromium answers it for
 * the whole app, listing every target (Consola's own windows included),
 * attaching to any of them, and placing downloads anywhere on disk. So
 * commands on the page's sessions pass a second wall. Only the commands the
 * browser tools need are passed on at all (`FORWARDED_COMMANDS`); anything
 * else is refused, and the refusal logged with its method. Within that, and
 * named first so a refusal says why (`refusalOnPage` and the checks beside
 * it): nothing that reaches another target or the whole app, the
 * partition's cookies, the disk (downloads, files handed to the page), focus
 * or the page's closing, no input that types or presses, no user gesture on
 * the agent's script (`withoutUserGesture`), and navigation only to web
 * pages. Commands go to an iframe or worker only under a session id
 * Chromium announced for this page; any other session id is refused.
 *
 * The page's alerts and confirms are main's to hold for the agent
 * (`PageDialogs`), so Playwright is never told of them: with no listener of
 * its own it would dismiss each one at once.
 *
 * Messages are plain objects handed across in the same process, never
 * serialized. Every answer is written asynchronously, after `receive` has
 * returned: Playwright registers its callback for a command only once its
 * transport's `send` returns, so an answer written inside `send` would be lost.
 *
 * The approach follows T3 Code's `apps/desktop/src/preview/CdpRelay.ts`
 * (MIT, copyright T3 Tools Inc.), which worked out which commands Playwright
 * sends; the code is written fresh for Consola.
 */

/** The session id Playwright uses for the one page. */
export const PAGE_SESSION_ID = 'consola-page';
/** Playwright requires every page to name a browser context; this one is made up. */
const BROWSER_CONTEXT_ID = 'consola-browser-context';
/**
 * How many commands may wait on the page at once. Events are never queued:
 * each goes to Playwright as it arrives, or stops here, within the
 * connection's budget (`relayBudget`). But each command holds a callback
 * here and in Playwright until the page answers, and a page stuck in a loop
 * answers nothing while Playwright may keep sending. Playwright has a few
 * dozen in flight when it attaches, so only a page that has stopped
 * answering reaches this, and the connection is ended rather than left to
 * grow.
 */
export const MAX_COMMANDS_IN_FLIGHT = 10_000;
/** JSON-RPC's "server error", the code Chromium itself uses for a refused command. */
const CDP_ERROR = -32_000;

/** The page as the debugger describes it. */
export interface PageTarget {
  targetId: string;
  url: string;
  title: string;
}

/** What the relay needs of the one page it serves. */
export interface RelayPage {
  /** Sends to the page, or to one of its iframes or workers when `sessionId` names one. */
  send(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown>;
  targetInfo(): Promise<PageTarget>;
  /** `Browser.getVersion`'s product, e.g. `Chrome/150.0.0.0`; Playwright reads the major version from it. */
  readonly product: string;
  readonly userAgent: string;
}

export interface RelayOutput {
  write(message: Record<string, unknown>): void;
  /** The connection cannot carry on. Called once; nothing is written after it. */
  fail(reason: string): void;
}

/** One client's conversation with the page. */
export interface RelayConnection {
  /** A message from the client. Never answered before this returns. */
  receive(message: unknown): void;
  /** An event from the debugger: `sessionId` is empty for the page's own events. */
  event(method: string, params: unknown, sessionId: string | undefined): void;
  /** Stops writing; replies still in flight are dropped. */
  close(): void;
}

type Message = Record<string, unknown>;

interface Command {
  id: number;
  method: string;
  params?: Record<string, unknown>;
  sessionId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCommand(value: unknown): value is Command {
  return (
    isRecord(value) &&
    Number.isInteger(value.id) &&
    typeof value.method === 'string' &&
    (value.params === undefined || isRecord(value.params)) &&
    (value.sessionId === undefined || typeof value.sessionId === 'string')
  );
}

/** Domains that act on the whole browser, never on one page. */
const BROWSER_WIDE_DOMAINS = new Set(['Browser', 'Storage', 'SystemInfo', 'Tracing']);

/**
 * `Memory` methods that act on every process of the app or read the main
 * process's own allocations; the rest of the domain answers for the page.
 */
const APP_WIDE_MEMORY_COMMANDS = new Set([
  'Memory.simulatePressureNotification',
  'Memory.setPressureNotificationsSuppressed',
  'Memory.getBrowserSamplingProfile',
]);

/** Input that carries keys or text. */
const TYPING_COMMANDS = new Set([
  'Input.dispatchKeyEvent',
  'Input.insertText',
  'Input.imeSetComposition',
]);

/** The dialogs main holds for the agent; a `beforeunload` is Playwright's to accept, as ever. */
const HELD_DIALOG_TYPES = new Set(['alert', 'confirm', 'prompt']);

/**
 * What a page logs, throws and reports, which Playwright keeps and Consola
 * never reads from it: Playwright holds a page's last 200 console messages
 * and 200 errors with their values, and turns every log entry into a console
 * message. So a page logging one large string over and over would have main
 * keep hundreds of copies of it, each parsed afresh. Main reads these from
 * the debugger itself (`pageEvents`, in `PageDriver`), and they stop here.
 */
const UNFORWARDED_EVENTS = new Set([
  'Runtime.consoleAPICalled',
  'Runtime.exceptionThrown',
  'Log.entryAdded',
]);

/** Every site's cookies in the workspace's partition; a page's script reaches only its own. */
const COOKIE_COMMANDS = new Set([
  'Network.getAllCookies',
  'Network.getCookies',
  'Network.setCookie',
  'Network.setCookies',
  'Network.deleteCookies',
  'Network.clearBrowserCookies',
]);

/**
 * Bringing the page to the front would take the window's focus from the
 * person, and closing or crashing it is Consola's to do, never the agent's
 * through the page.
 */
const PERSON_PAGE_COMMANDS = new Set(['Page.bringToFront', 'Page.close', 'Page.crash']);

/** The Target commands a page's sessions keep, each checked further against what the relay knows. */
const PAGE_TARGET_COMMANDS = new Set([
  // Chromium attaches the page's own iframes and workers through it.
  'Target.setAutoAttach',
  'Target.detachFromTarget',
  'Target.getTargetInfo',
]);

function carriesFiles(params: Record<string, unknown>): boolean {
  const data = params.data;
  return isRecord(data) && Array.isArray(data.files) && data.files.length > 0;
}

/**
 * Agent input must never take the person's keyboard or the window's focus,
 * and on a `<webview>` guest both are at stake. Chromium hands a guest's CDP
 * keys and text to whatever the WINDOW has focused (the person's terminal,
 * when it has the keyboard: seen typed there on Electron 43), and a trusted
 * press (a mouse button, a touch, a tap) makes the page the window's focused
 * element, taking the keyboard from the person. Only moving the mouse and
 * turning the wheel, with no button held, leave both alone, so the agent's
 * acts press and type inside the page itself instead.
 */
function inputRefusal(method: string, params: Record<string, unknown>): string | undefined {
  if (TYPING_COMMANDS.has(method)) {
    return 'keys and text would land wherever the window’s keyboard is, the person’s terminal included';
  }
  const pointerOnly =
    method === 'Input.dispatchMouseEvent' &&
    (params.type === 'mouseMoved' || params.type === 'mouseWheel') &&
    !params.buttons &&
    (params.button === undefined || params.button === 'none');
  return pointerOnly
    ? undefined
    : 'it presses on the page, which takes the window’s keyboard from the person';
}

/**
 * Every command the relay passes on to the page, or to one of its iframes or
 * workers: what Playwright 1.62.1 sends on the browser tools' paths, recorded
 * across the agent end-to-end specs (snapshots and screenshots, every act,
 * evaluate, every wait, an iframe on another site and a worker), and nothing
 * more. Unknown is refused: a later Playwright call, or a Playwright bump,
 * that wants more is refused with its method logged, rather than reaching
 * past the page unseen. Each entry acts on this one page only. Left out
 * though Playwright can ask for them: other sites' storage in the partition
 * (`CacheStorage`, `IndexedDB`, `DOMStorage`, `FileSystem`), service workers
 * and the partition's cache, `Network.loadNetworkResource`, and interception
 * that would override the person's decisions (certificates, file choosers,
 * `Fetch`, the inspect overlay). Never add to it for Playwright's
 * convenience.
 */
const FORWARDED_COMMANDS: ReadonlySet<string> = new Set([
  // Finding an element and where it is: a ref, a hover, a frame's owner.
  'DOM.describeNode',
  'DOM.resolveNode',
  'DOM.getContentQuads',
  'DOM.scrollIntoViewIfNeeded',
  // A move of the mouse or a turn of the wheel, with no button (`inputRefusal`).
  'Input.dispatchMouseEvent',
  // The page's own events: its log, its requests (a wait on the network), its frames and loads.
  'Log.enable',
  'Network.enable',
  'Page.enable',
  'Page.getFrameTree',
  'Page.setLifecycleEventsEnabled',
  // Playwright's own scripts, in a world of their own in this page's documents.
  'Page.addScriptToEvaluateOnNewDocument',
  'Page.createIsolatedWorld',
  'Runtime.enable',
  'Runtime.evaluate',
  'Runtime.callFunctionOn',
  'Runtime.releaseObject',
  // An iframe or worker waiting to start (the page itself is answered here).
  'Runtime.runIfWaitingForDebugger',
  // A picture of the page as it paints.
  'Page.getLayoutMetrics',
  'Page.captureScreenshot',
  // The page's own iframes and workers, each checked against what the relay knows.
  'Target.setAutoAttach',
  'Target.detachFromTarget',
  'Target.getTargetInfo',
  // Answering the page's `beforeunload` (a dialog main holds is refused), and
  // sending the page to a web page (checked as an address the person types).
  'Page.handleJavaScriptDialog',
  'Page.navigate',
  'Page.navigateToHistoryEntry',
]);

/**
 * Commands answered with an empty success, never passed on: Playwright asks
 * for them on every page it attaches to and needs an answer to go on, and
 * passed on they would change the person's page for as long as the agent
 * stays connected. Focus emulation is main's own, on only while an act runs
 * (`CdpRelay.setFocusEmulation`); media emulation would restyle the page and
 * take the colour scheme main keeps on it for its tab (`PageDebuggers`).
 */
const ANSWERED_HERE: ReadonlySet<string> = new Set([
  'Emulation.setFocusEmulationEnabled',
  'Emulation.setEmulatedMedia',
  // Where downloads go is main's to decide, on the page as at the root.
  'Browser.setDownloadBehavior',
]);

/** Why a command the relay does not name is refused. */
const UNKNOWN_REASON = 'the browser tools never send it, so it is not passed on';

/** The commands that run the agent's script in the page, and could carry a user gesture. */
const SCRIPT_COMMANDS = new Set(['Runtime.evaluate', 'Runtime.callFunctionOn']);

/**
 * An agent's script never carries a user gesture. Playwright runs
 * every page function with `userGesture: true`, which hands it transient user
 * activation: a click it dispatches could then open a file or colour chooser
 * over the person's window, ask for fullscreen, or anything else a page
 * allows only on a real press. These are the only forwarded commands that
 * take the flag (the protocol's other `userGesture` is an event's), so the
 * relay sends each with it off, whatever was asked.
 */
export function withoutUserGesture(
  method: string,
  params: Record<string, unknown>,
): Record<string, unknown> {
  return SCRIPT_COMMANDS.has(method) ? { ...params, userGesture: false } : params;
}

/**
 * Why a command on the page's own sessions is refused, by what it is alone,
 * or undefined to go on. Rules that need to know the page are in
 * `createRelayConnection`.
 */
export function refusalOnPage(method: string, params: Record<string, unknown>): string | undefined {
  const domain = method.slice(0, method.indexOf('.'));
  if (domain === 'Target' && !PAGE_TARGET_COMMANDS.has(method)) {
    return 'it reaches beyond this tab';
  }
  if (BROWSER_WIDE_DOMAINS.has(domain)) return 'it acts on the whole browser, not this tab';
  if (APP_WIDE_MEMORY_COMMANDS.has(method)) return 'it acts on the whole app, not this tab';
  if (COOKIE_COMMANDS.has(method)) return 'it reaches every site’s cookies in the workspace';
  if (method === 'Page.setDownloadBehavior') return 'where downloads go is Consola’s to decide';
  // No files reach a page from an agent: a file it handed over could be any
  // the person's account can read.
  if (
    method === 'DOM.setFileInputFiles' ||
    (method === 'Input.dispatchDragEvent' && carriesFiles(params))
  ) {
    return 'the agent cannot hand files to a page';
  }
  if (PERSON_PAGE_COMMANDS.has(method)) return 'the page is the person’s to focus and close';
  if (domain === 'Input') return inputRefusal(method, params);
  // The same rule as an address the person types: web pages only. Main's own
  // navigation check stays as the other wall.
  if (
    method === 'Page.navigate' &&
    !(typeof params.url === 'string' && isAllowedPageUrl(params.url))
  ) {
    return 'pages are only ever web pages (http or https)';
  }
  return undefined;
}

/** A browser-level answer, and the event that must follow it, if any. */
interface Answer {
  result: unknown;
  followUp?: Message;
}

export interface RelayConnectionOptions {
  /** Tests lower it; the default is `MAX_COMMANDS_IN_FLIGHT`. */
  maxCommandsInFlight?: number;
  /** What the page may send the connection (`relayBudget`); tests give it a clock. */
  budget?: EventBudget;
  /** Where a refused unknown command is reported; `console.warn` unless given. */
  warn?: (message: string) => void;
}

export function createRelayConnection(
  page: RelayPage,
  output: RelayOutput,
  options: RelayConnectionOptions = {},
): RelayConnection {
  const maxCommandsInFlight = options.maxCommandsInFlight ?? MAX_COMMANDS_IN_FLIGHT;
  const budget = options.budget ?? new EventBudget();
  const warn = options.warn ?? ((message: string) => console.warn(message));
  let closed = false;
  // Page events wait until Playwright has been told the page exists: before
  // that it has no session to file them under.
  let announced = false;
  let announcing = false;
  let inFlight = 0;
  // The relay's own sessions.
  const sessions = new Map<string, 'browser' | 'page'>([[PAGE_SESSION_ID, 'page']]);
  // The page's iframes and workers, by the session id Chromium announced for
  // each on the page's own sessions, with the session it was announced on
  // ('' for the page). Only these are forwarded to. One that goes takes the
  // ones announced under it: Chromium reports their end only on its session.
  const children = new Map<string, string>();
  const forgetChild = (sessionId: string) => {
    if (!children.delete(sessionId)) return;
    for (const [child, parent] of [...children]) if (parent === sessionId) forgetChild(child);
  };
  // Sessions ('' for the page itself) showing a dialog main holds.
  const heldDialogs = new Set<string>();
  let sequence = 0;

  const newSession = (kind: 'browser' | 'page') => {
    sequence += 1;
    const sessionId = `consola-${kind}-${sequence}`;
    sessions.set(sessionId, kind);
    return sessionId;
  };

  const write = (message: Message) => {
    if (!closed) output.write(message);
  };

  const fail = (reason: string) => {
    if (closed) return;
    closed = true;
    output.fail(reason);
  };

  const pageInfo = async () => {
    const target = await page.targetInfo();
    return {
      targetId: target.targetId,
      // Chromium calls a <webview> guest a "webview"; Playwright drives only "page".
      type: 'page',
      title: target.title,
      url: target.url,
      attached: true,
      canAccessOpener: false,
      browserContextId: BROWSER_CONTEXT_ID,
    };
  };

  const browserCommand = async (command: Command): Promise<Answer> => {
    const params = command.params ?? {};
    switch (command.method) {
      case 'Browser.getVersion':
        return {
          result: {
            protocolVersion: '1.3',
            product: page.product,
            revision: '',
            userAgent: page.userAgent,
            jsVersion: '',
          },
        };
      // Both are acknowledged and ignored. Playwright asks to save downloads
      // into its own folder, and downloads are main's to allow or cancel.
      case 'Target.setDiscoverTargets':
      case 'Browser.setDownloadBehavior':
        return { result: {} };
      case 'Target.getTargetInfo': {
        if (params.targetId === undefined) {
          return {
            result: {
              targetInfo: {
                targetId: 'browser',
                type: 'browser',
                title: '',
                url: '',
                attached: true,
                canAccessOpener: false,
              },
            },
          };
        }
        const info = await pageInfo();
        if (params.targetId !== info.targetId) throw new Error('No such target.');
        return { result: { targetInfo: info } };
      }
      case 'Target.getTargets':
        return { result: { targetInfos: [await pageInfo()] } };
      case 'Target.getBrowserContexts':
        return { result: { browserContextIds: [] } };
      case 'Target.setAutoAttach': {
        if (announcing) return { result: {} };
        announcing = true;
        const targetInfo = await pageInfo();
        return {
          result: {},
          followUp: {
            method: 'Target.attachedToTarget',
            params: { sessionId: PAGE_SESSION_ID, targetInfo, waitingForDebugger: false },
          },
        };
      }
      case 'Target.attachToBrowserTarget':
        return { result: { sessionId: newSession('browser') } };
      case 'Target.attachToTarget': {
        const info = await pageInfo();
        if (params.targetId !== info.targetId) {
          throw new Error('Only this tab’s page can be attached.');
        }
        return { result: { sessionId: newSession('page') } };
      }
      case 'Target.detachFromTarget': {
        const sessionId = params.sessionId;
        // The relay's page session lasts as long as the connection.
        if (sessionId === PAGE_SESSION_ID) return { result: {} };
        if (typeof sessionId !== 'string' || !sessions.delete(sessionId)) {
          throw new Error('No such session.');
        }
        return { result: {} };
      }
      default:
        throw new Error(`${command.method} is not available: this connection serves one page.`);
    }
  };

  /** The page's answer, as a promise even when sending throws. */
  const forward = (
    method: string,
    params: Record<string, unknown>,
    child: string | undefined,
  ): Promise<Answer> => {
    try {
      return page.send(method, params, child).then((result) => ({ result }));
    } catch (error) {
      return Promise.reject(error);
    }
  };

  /** The checks that must ask the page first; anything else is decided at once. */
  const lookUpRefusal = async (
    method: string,
    params: Record<string, unknown>,
    child: string | undefined,
  ): Promise<string | undefined> => {
    if (method === 'Target.getTargetInfo') {
      return params.targetId === (await page.targetInfo()).targetId
        ? undefined
        : 'it names another target';
    }
    // An entry is only an id, so look up where it leads.
    const history = await page.send('Page.getNavigationHistory', {}, child);
    const entries: unknown[] =
      isRecord(history) && Array.isArray(history.entries) ? history.entries : [];
    const entry = entries.find((item) => isRecord(item) && item.id === params.entryId);
    return isRecord(entry) && typeof entry.url === 'string' && isAllowedPageUrl(entry.url)
      ? undefined
      : 'pages are only ever web pages (http or https)';
  };

  const pageCommand = (command: Command, child: string | undefined): Promise<Answer> => {
    const { method } = command;
    const params = withoutUserGesture(method, command.params ?? {});
    // The page was attached while running, so it is not waiting; an iframe or
    // worker attached by Chromium is, and needs the command to start.
    if (
      ANSWERED_HERE.has(method) ||
      (method === 'Runtime.runIfWaitingForDebugger' && child === undefined)
    ) {
      return Promise.resolve({ result: {} });
    }
    const refuse = (why: string) =>
      Promise.reject(new Error(`${method} is not available on this tab’s page: ${why}.`));
    // Named refusals first, so the reason says what the command would reach.
    const named = refusalOnPage(method, params);
    if (!named && !FORWARDED_COMMANDS.has(method)) {
      warn(`An agent's connection asked for ${method}, which the relay does not pass on; refused.`);
      return refuse(UNKNOWN_REASON);
    }
    const refusal =
      named ??
      (method === 'Target.detachFromTarget' &&
      !(typeof params.sessionId === 'string' && children.has(params.sessionId))
        ? 'it names no iframe or worker of this page'
        : undefined) ??
      (method === 'Page.handleJavaScriptDialog' && heldDialogs.has(child ?? '')
        ? 'the page’s dialog is answered with consola_browser_dialog'
        : undefined);
    if (refusal) return refuse(refusal);
    // With no target named, a session describes its own target.
    const needsLookUp =
      (method === 'Target.getTargetInfo' && params.targetId !== undefined) ||
      method === 'Page.navigateToHistoryEntry';
    if (!needsLookUp) return forward(method, params, child);
    return lookUpRefusal(method, params, child).then((why) =>
      why ? refuse(why) : forward(method, params, child),
    );
  };

  const answer = (command: Command, outcome: Promise<Answer>) => {
    const route = command.sessionId === undefined ? {} : { sessionId: command.sessionId };
    // `then` runs after `receive` has returned, never inside it, and replies
    // go out as each command finishes, so a slow one holds up nothing.
    outcome
      .then(
        ({ result, followUp }) => {
          write({ id: command.id, result: result ?? {}, ...route });
          if (followUp && !closed) {
            write(followUp);
            announced = true;
          }
        },
        (cause: unknown) =>
          write({
            id: command.id,
            error: {
              code: CDP_ERROR,
              message: cause instanceof Error ? cause.message : String(cause),
            },
            ...route,
          }),
      )
      .finally(() => {
        inFlight -= 1;
      });
  };

  return {
    receive(message) {
      if (closed || !isCommand(message)) return;
      inFlight += 1;
      if (inFlight > maxCommandsInFlight) {
        fail('The page stopped answering while commands kept arriving.');
        return;
      }
      const { sessionId } = message;
      const kind = sessionId === undefined ? 'browser' : sessions.get(sessionId);
      if (kind === 'browser') answer(message, browserCommand(message));
      else if (kind === 'page') answer(message, pageCommand(message, undefined));
      else if (sessionId !== undefined && children.has(sessionId)) {
        answer(message, pageCommand(message, sessionId));
      } else answer(message, Promise.reject(new Error('No such session.')));
    },

    event(method, params, sessionId) {
      if (closed) return;
      // Every event counts, passed on or not: main has parsed it either way.
      const overBudget = budget.spend(params);
      if (overBudget) {
        fail(overBudget);
        return;
      }
      // Only the page's own sessions are heard, and an iframe or worker
      // becomes one when Chromium announces it on one of them.
      if (sessionId && !children.has(sessionId)) return;
      if (isRecord(params) && typeof params.sessionId === 'string') {
        if (method === 'Target.attachedToTarget') children.set(params.sessionId, sessionId || '');
        if (method === 'Target.detachedFromTarget') forgetChild(params.sessionId);
      }
      const dialogSession = sessionId || '';
      if (method === 'Page.javascriptDialogOpening') {
        // Each opening says afresh what the session shows: a held dialog
        // Chromium cancelled (the page moved on) may never report closing.
        const held =
          isRecord(params) && typeof params.type === 'string' && HELD_DIALOG_TYPES.has(params.type);
        if (held) {
          heldDialogs.add(dialogSession);
          return;
        }
        heldDialogs.delete(dialogSession);
      }
      if (method === 'Page.javascriptDialogClosed' && heldDialogs.delete(dialogSession)) return;
      if (UNFORWARDED_EVENTS.has(method) || !announced) return;
      if (sessionId) {
        write({ method, params, sessionId });
        return;
      }
      for (const [id, kind] of sessions) {
        if (kind === 'page') write({ method, params, sessionId: id });
      }
    },

    close() {
      closed = true;
    },
  };
}
