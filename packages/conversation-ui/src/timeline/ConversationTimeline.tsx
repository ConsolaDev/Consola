/**
 * A conversation's timeline: what was said and done in the thread's projection (`entries.ts`: each
 * message and card by its kind, the steps between them as a work log, a finished turn folded), in a
 * list that draws only the rows near the view (`@tanstack/react-virtual`, each row measured as it
 * draws), so a long conversation scrolls without drawing every row.
 *
 * It follows the end while the person is at the end: a new item, or an answer that grows as it
 * streams, keeps the last line in view. Once the person scrolls up it stays where they are, and
 * offers a way back to the latest. It opens at the end.
 *
 * It holds no connection. The app follows the thread with `conversation-client` (live, or folded
 * from a stored record) and hands the projection in, with the thread's status.
 */
import type {
  ChatAttachment,
  OrchestrationV2ThreadProjection,
  RunId,
  ThreadId,
} from '@consola/conversation';
import type { ConversationThreadStatus } from '@consola/conversation-client/state/thread';
import type { ToolCallVisibility } from '@consola/conversation-client/work-log/presentation';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode, UIEvent } from 'react';

import { ConversationViewContext } from '../context.ts';
import type { ConversationViewSettings } from '../context.ts';
import type { ConversationAppHost } from '../apps/appHost.ts';
import type { LinkClick } from '../links/linkClick.ts';
import type { ConversationLinkMenu } from '../links/linkMenu.tsx';
import type { ConversationSandboxLinks } from '../links/sandboxLinks.ts';
import type { InlineSkill } from '@consola/conversation-client/shared/inline-skills';
import { currentFailure as currentFailureOf } from '../items/failure.ts';
import type { HostMessagePresenter } from '../items/hostMessages.ts';
import type { ConversationItemSource, OpenFileChange } from '../items/itemSource.ts';
import type { ConversationSignIn } from '../items/signIn.ts';
import { logStateOf } from '../log/logState.ts';
import { makeImagePolicy } from '../markdown/imagePolicy.ts';
import type { ModelPickerProvider } from '../modelPicker/models.ts';
import { afterFrames } from '../subagents/frames.ts';
import { RowContexts } from '../subagents/RowContexts.tsx';
import { useDrawnThread } from '../subagents/useDrawnThread.ts';
import { useReturnPlace, useSubagentsOf } from '../subagents/useSubagentsOf.ts';
import { announcementFor } from './announce.ts';
import { ACTIVE_RUN, entryItems, makeTimelineEntries } from './entries.ts';
import type { TimelineEntry } from './entries.ts';
import { PositionRail } from './PositionRail.tsx';
import { positionInView, positionMarks } from './positions.ts';
import type { PositionMark } from './positions.ts';
import { revealOpened } from './reveal.ts';
import { timelineRows } from './rows.ts';
import type { TimelineRow } from './rows.ts';
import { movedBy } from './stay.ts';
import type { LaidEntry } from './stay.ts';
import { TimelineEntryView } from './TimelineEntryView.tsx';

/** How near the end, in pixels, still counts as at the end. */
export const FOLLOW_SLACK_PX = 48;
/** The height of a message or a card before it is measured, and of a line of the work log. */
const ESTIMATED_ROW_PX = 88;
const ESTIMATED_LINE_PX = 34;
/** Rows drawn beyond each edge of the view. */
const OVERSCAN_ROWS = 6;
/** How tall `lead` is, above the rows. */
const LEAD_PX = 44;
/** The room a jump to a message leaves above it. */
const JUMP_OFFSET_PX = 24;

export interface ConversationTimelineProps {
  /** The thread as `conversation-client` holds it (`ConversationThreadState.stream.projection`). */
  readonly projection: OrchestrationV2ThreadProjection | null;
  /** Where the followed thread stands (`ConversationThreadState.status`); a stored record omits it. */
  readonly status?: ConversationThreadStatus | undefined;
  /** What the host said when it refused the thread (`ConversationThreadState.error`). */
  readonly error?: string | null | undefined;
  /**
   * The origins images may load from (`https://assets.sprocket.test`). By default none: an image
   * on any other origin is not fetched, and is drawn as a link naming its host.
   */
  readonly imageOrigins?: readonly string[] | undefined;
  /** A `data:` or `blob:` URL the app made for an attachment's preview (`ConversationViewSettings`). */
  readonly attachmentPreviewUrl?: ((attachment: ChatAttachment) => string | undefined) | undefined;
  /** Reads a picture an answer embeds by its absolute path (`ConversationViewSettings`). */
  readonly loadLocalImage?: ((path: string) => Promise<Blob | undefined>) | undefined;
  /** Loads an image a message carries, as its bytes (`ConversationViewSettings`). */
  readonly loadAttachmentImage?:
    | ((attachment: ChatAttachment) => Promise<Blob | undefined>)
    | undefined;
  /**
   * Draws MCP apps: where their saved documents are served and how their requests run
   * (`ConversationAppHost`). Without it, a tool with an app is a plain row.
   */
  readonly appHost?: ConversationAppHost | undefined;
  /**
   * Draws Consola's sandbox link card for its tool's rows, from the session's links as the app
   * read them (`ConversationSandboxLinks`, 42.49, CON-217). Without it, that tool is a plain row.
   */
  readonly sandboxLinks?: ConversationSandboxLinks | undefined;
  /**
   * The skills the thread's harness lists for the session's folder (the composer's catalog): a
   * `$skill` of a person's message that names one is drawn as a chip (CON-262).
   */
  readonly skills?: readonly InlineSkill[] | undefined;
  /**
   * How the messages the host dispatched itself are drawn (`HostMessagePresenter`): an agent run's
   * prompt introduced by what started it, its own text folded. Without it, each says "Sent by
   * Consola" over its text.
   */
  readonly hostMessages?: HostMessagePresenter | undefined;
  /**
   * Leave out the latest run's usage-limit rows (its limit error, pause notices and the provider's
   * own limit message) while the composer's usage-limit strip shows the same stop.
   */
  readonly hideUsageLimitNotice?: boolean | undefined;
  /**
   * Leave out the line of a worktree being prepared for a run that has not started, and that run's
   * "Working for" and "Thinking", while the composer's worktree setup card shows it
   * (`worktreeSetupShown`).
   */
  readonly hideWorktreeSetup?: boolean | undefined;
  /**
   * How a run that failed because its agent is signed out is fixed (`items/signIn.ts`): the app's
   * sign-in, and where it stands. Left out (a cloud session, whose machine the person cannot sign
   * in), the row says what happened and offers no sign-in.
   */
  readonly signIn?: ConversationSignIn | undefined;
  /**
   * Sends a failed run's message again (`resendCommand`), on the person's press. It settles once
   * the host took the message and fails with what refused it, whose words the row says. Left out,
   * no row offers to.
   */
  readonly onTryAgain?: ((runId: RunId) => Promise<void>) | undefined;
  /**
   * Reads what the projection leaves out of a step, for a row the person opens
   * (`ConversationItemSource`). Without it, an opened row says its output was not kept.
   */
  readonly itemSource?: ConversationItemSource | undefined;
  /** Shows a file an edit changed in the app's own view. Without it, no row offers to. */
  readonly onOpenFileChange?: ((change: OpenFileChange) => void) | undefined;
  /** The folder the session works in, which the paths in a row's label are shortened against. */
  readonly workspaceRoot?: string | undefined;
  /**
   * Is asked on a click of a web link the view draws, with the keys held and the button pressed
   * (`LinkClick`), so the app can open it where its own setting says. True: the app opened it, and
   * the page's own opening is stopped. False, or left out: the link opens apart from the page.
   */
  readonly onOpenLink?: ((url: string, click: LinkClick) => boolean) | undefined;
  /**
   * How the app opens a web link from its menu (a right-click, or the menu key or Shift+F10 on it):
   * "Open in integrated browser" where it has `openInApp`, "Open in system browser", and "Copy
   * Link". Without it, a link has no menu.
   */
  readonly linkMenu?: ConversationLinkMenu | undefined;
  /** Which steps are drawn (t3's setting): every one by default. */
  readonly toolCallVisibility?: ToolCallVisibility | undefined;
  /**
   * Opens a subagent's own thread (`SubagentView`). Without it, a subagent's row opens its task and
   * answer in place.
   */
  readonly onOpenSubagent?: ((threadId: ThreadId) => void) | undefined;
  /** The host's providers, which name a subagent's model in its hover card. */
  readonly providers?: readonly ModelPickerProvider[] | undefined;
  /**
   * The subagent the person comes back from: the timeline opens where it was left, and that
   * subagent's row is lit for a moment and takes the keyboard. `onReturned` is called once it has
   * (or once it has no row any more), and the app then leaves this out.
   */
  readonly returnToSubagent?: ThreadId | undefined;
  readonly onReturned?: (() => void) | undefined;
  /** One line at the top, inside the scroll: whose subagent this is (`SubagentView`). */
  readonly lead?: ReactNode;
  /** The thread's first message is a task of this name, folded to one line (`SubagentView`). */
  readonly taskTitle?: string | undefined;
  /** The task itself, for a thread that holds no message of it (`SubagentView`). */
  readonly task?: string | undefined;
  /** Its list takes the keyboard as it mounts, once: it scrolls by its keys. */
  readonly autoFocus?: boolean | undefined;
  readonly 'aria-label'?: string | undefined;
}

const STATUS_LINES: Partial<Record<ConversationThreadStatus, string>> = {
  loading: 'Loading the conversation…',
  reconnecting: 'Reconnecting…',
};

/** The thread's first message, as the rows hold it: what a host's prompt is told it is. */
function firstMessageIdOf(rows: readonly TimelineRow[]): string | undefined {
  for (const row of rows) {
    if (row.item.type === 'user_message') return row.item.messageId;
  }
  return undefined;
}

const isItemEntry = (entry: TimelineEntry | undefined): boolean =>
  entry === undefined || entry.kind === 'item' || entry.kind === 'mcp_sign_in_group';

const NO_FOLDS: ReadonlySet<string> = new Set();
/** The state of a thread not loaded yet: nothing is open in it. */
const NO_THREAD = '';

/** Whether the view is at the end. Where a jump left it (`jumpedTo`), only its very end is. */
function atEnd(element: HTMLElement, jumpedTo: number): boolean {
  const slack = Math.abs(element.scrollTop - jumpedTo) <= 1 ? 1 : FOLLOW_SLACK_PX;
  return element.scrollHeight - element.scrollTop - element.clientHeight <= slack;
}

/** Scrolls to the end, and keeps where that left the view (`scrollTop`, as the view clamped it). */
function scrollToEnd(element: HTMLElement, lastTop: { current: number }): void {
  element.scrollTop = element.scrollHeight;
  lastTop.current = element.scrollTop;
}

/**
 * The shape of a first message and its answer while the conversation loads, drawn as their rows
 * will be: the person's bubble at the right with two lines in it, then the answer's first step and
 * a paragraph, each line as thin as a line of text. It comes in only once the load has taken a
 * moment, so a quick one never flashes it, and a light passes down its lines until the items come.
 * The loading line says it all, so a screen reader is told nothing of it.
 */
function MessagesPlaceholder() {
  return (
    <div aria-hidden="true" className="cui-timeline-placeholder">
      <div className="cui-placeholder-ask">
        <span className="cui-placeholder-bone" />
        <span className="cui-placeholder-bone" />
      </div>
      <div className="cui-placeholder-answer">
        <div className="cui-placeholder-step">
          <span className="cui-placeholder-mark" />
          <span className="cui-placeholder-bone" />
        </div>
        <span className="cui-placeholder-bone" />
        <span className="cui-placeholder-bone" />
        <span className="cui-placeholder-bone" />
      </div>
    </div>
  );
}

export function ConversationTimeline({
  projection,
  status,
  error,
  imageOrigins,
  attachmentPreviewUrl,
  loadLocalImage,
  loadAttachmentImage,
  appHost,
  sandboxLinks,
  skills,
  hostMessages,
  hideUsageLimitNotice,
  hideWorktreeSetup,
  signIn,
  onTryAgain,
  itemSource,
  onOpenFileChange,
  workspaceRoot,
  onOpenLink,
  linkMenu,
  toolCallVisibility,
  onOpenSubagent,
  providers,
  returnToSubagent,
  onReturned,
  lead,
  taskTitle,
  task,
  autoFocus = false,
  'aria-label': ariaLabel = 'Conversation',
}: ConversationTimelineProps) {
  const ownRows = useMemo(
    () => timelineRows(projection, { hideUsageLimitNotice, hideWorktreeSetup }),
    [projection, hideUsageLimitNotice, hideWorktreeSetup],
  );
  const drawnThread = useDrawnThread(projection, ownRows, task);
  const { rows } = drawnThread;
  const logState = useMemo(
    () => logStateOf(projection?.thread.id ?? NO_THREAD),
    [projection?.thread.id],
  );
  const openFolds = useSyncExternalStore(logState.subscribe, () => logState.folds);
  const keptOpen = useSyncExternalStore(logState.subscribe, () => logState.keptOpen);
  // A stored record has no status, and a thread its host refused runs nothing here.
  const live = status !== undefined && status !== 'failed';
  const drawsApps = appHost !== undefined;
  const drawsSandboxLinks = sandboxLinks !== undefined;
  // Reads the thread again with what it drew last, so an entry nothing changed is the same object.
  const [readEntries] = useState(makeTimelineEntries);
  const entries = useMemo(
    () =>
      drawnThread.projection === null
        ? []
        : readEntries({
            projection: drawnThread.projection,
            rows,
            live,
            visibility: toolCallVisibility,
            openFolds: openFolds.size === 0 ? NO_FOLDS : openFolds,
            keptOpen: keptOpen.size === 0 ? NO_FOLDS : keptOpen,
            drawsApps,
            drawsSandboxLinks,
            hideWorktreeSetup,
          }),
    [
      readEntries,
      drawnThread.projection,
      rows,
      live,
      toolCallVisibility,
      openFolds,
      keptOpen,
      drawsApps,
      drawsSandboxLinks,
      hideWorktreeSetup,
    ],
  );
  // What the person opens in a turn that runs keeps the turn open around it once it ends.
  useEffect(() => {
    const running = new Set(
      live
        ? (drawnThread.projection?.runs ?? []).flatMap(({ id, status: run }) =>
            ACTIVE_RUN.has(run) ? [String(id)] : [],
          )
        : [],
    );
    logState.follow((row) => {
      const runId = rows.findLast(({ key }) => key === row)?.item.runId;
      return runId === null ? running.size > 0 : running.has(String(runId));
    });
  }, [logState, drawnThread.projection, rows, live]);
  const marks = useMemo(() => positionMarks(rows, entries), [rows, entries]);
  const firstMessageId = useMemo(() => firstMessageIdOf(rows), [rows]);
  const currentFailure = useMemo(() => currentFailureOf(projection), [projection]);
  // Keyed by the list's contents, so a list made again on every render keeps its policy.
  const originsKey = (imageOrigins ?? []).join('\n');
  const imagePolicy = useMemo(
    () => makeImagePolicy(originsKey === '' ? [] : originsKey.split('\n')),
    [originsKey],
  );
  const settings = useMemo<ConversationViewSettings>(
    () => ({
      imagePolicy,
      attachmentPreviewUrl,
      loadLocalImage,
      loadAttachmentImage,
      appHost,
      sandboxLinks,
      skills,
      hostMessages,
      firstMessageId,
      currentFailure,
      signIn,
      onTryAgain,
      taskTitle,
      itemSource,
      onOpenFileChange,
      workspaceRoot,
      onOpenLink,
      linkMenu,
    }),
    [
      imagePolicy,
      attachmentPreviewUrl,
      loadLocalImage,
      loadAttachmentImage,
      appHost,
      sandboxLinks,
      skills,
      hostMessages,
      firstMessageId,
      currentFailure,
      signIn,
      onTryAgain,
      taskTitle,
      itemSource,
      onOpenFileChange,
      workspaceRoot,
      onOpenLink,
      linkMenu,
    ],
  );
  const { context: subagents, opensAt } = useSubagentsOf({
    projection,
    live,
    onOpenSubagent,
    providers,
    returnToSubagent,
    onReturned,
  });

  const scroller = useRef<HTMLElement>(null);
  /** Whether the view keeps the end in sight as the conversation grows. */
  const following = useRef(!opensAt.returns);
  /**
   * The person comes back to a row, and the rows drawn for it are not all measured yet. The end may
   * look in sight until they are, which would take the list there, away from the row.
   */
  const settling = useRef(opensAt.returns);
  /** Where the view last was (`scrollTop`): as a scroll event found it, or as the end left it. */
  const lastTop = useRef(0);
  /** Where the rail last left the view: short of the end there, the view does not follow it. */
  const jumpedTo = useRef(Number.NaN);
  /** The row the rail last went to, marked for a moment as it comes into view. */
  const [landed, setLanded] = useState<string | null>(null);
  const [awayFromEnd, setAwayFromEnd] = useState(false);
  /** The entries whose rows the view was last kept put over. */
  const laidOut = useRef<readonly TimelineEntry[]>([]);

  const scrollMargin = lead === undefined ? 0 : LEAD_PX;

  // oxlint-disable-next-line react/incompatible-library -- the virtualizer's own functions change with every measure, which the React Compiler cannot memoize, so this component stays uncompiled
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => (isItemEntry(entries[index]) ? ESTIMATED_ROW_PX : ESTIMATED_LINE_PX),
    overscan: OVERSCAN_ROWS,
    scrollPaddingStart: JUMP_OFFSET_PX,
    getItemKey: (index) => entries[index]?.key ?? index,
    scrollMargin,
    initialOffset: opensAt.top,
    initialMeasurementsCache: opensAt.sizes,
  });
  // A row wholly above the view that grows keeps the person's place, scrolling up too, which the
  // virtualizer leaves out by itself: a picture an answer embeds is as tall as it is only once
  // read. A row measured first is the virtualizer's own rule.
  // While what shows is being kept put over entries that changed (below), neither applies: the
  // virtualizer would write its correction over the old position, which a list that got shorter
  // cuts off, and the place kept counts those rows as measured.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
    if (!following.current && laidOut.current !== entries) return false;
    const offset = instance.scrollOffset ?? 0;
    return instance.itemSizeCache.has(item.key) ? item.end <= offset : item.start < offset;
  };
  const totalSize = virtualizer.getTotalSize();
  const virtualItems = virtualizer.getVirtualItems();
  const viewTop = virtualizer.scrollOffset ?? 0;
  const viewBottom = viewTop + (virtualizer.scrollRect?.height ?? 0);
  // A pixel more than the jump's own room, for a scroll position rounded to the device's pixels.
  const inView = positionInView(marks, virtualItems, viewTop, viewBottom, JUMP_OFFSET_PX + 1);

  // Reaching the end follows it again; only a move towards the start, from where the view last
  // was, leaves it. A scroll event is dispatched before the frame's resize observations, and
  // reading the view lays out its new size: one queued before the view got shorter (the end kept
  // in sight as a row was measured) finds the view short of the end, unmoved, before the
  // ResizeObserver below has kept the end in sight. That is not the person leaving, and taking it
  // for one would stop following.
  const onScroll = useCallback((event: UIEvent<HTMLElement>) => {
    const element = event.currentTarget;
    const movedUp = element.scrollTop < lastTop.current;
    lastTop.current = element.scrollTop;
    if (settling.current) return;
    if (atEnd(element, jumpedTo.current)) {
      following.current = true;
      setAwayFromEnd(false);
    } else if (movedUp) {
      following.current = false;
      setAwayFromEnd(true);
    }
  }, []);

  const toEnd = useCallback(() => {
    const element = scroller.current;
    if (element === null) return;
    following.current = true;
    // The button goes once the end is in view, so the keyboard moves to the list first.
    element.focus({ preventScroll: true });
    setAwayFromEnd(false);
    scrollToEnd(element, lastTop);
  }, []);

  // What the person opens or closes stays where they pressed it, but for what would open out of
  // sight (`reveal.ts`): the list does not follow the end away from it. It follows again once the
  // end is in sight (below), or on the way back to it.
  const hold = useCallback(() => {
    following.current = false;
  }, []);
  const log = useMemo(() => ({ state: logState, hold }), [logState, hold]);
  useReturnPlace({
    threadId: projection?.thread.id,
    entries,
    context: subagents,
    virtualizer,
    scroller,
    hold,
  });

  // Read as it mounts only: a later change takes nothing.
  const focusOnMount = useRef(autoFocus);
  useEffect(() => {
    if (focusOnMount.current) scroller.current?.focus({ preventScroll: true });
    focusOnMount.current = false;
  }, []);

  // What opens below the view comes into sight, after the person's own press.
  useEffect(() => {
    const element = scroller.current;
    const frame = element?.parentElement;
    return element === null || frame == null ? undefined : revealOpened(element, frame);
  }, []);

  // How wide the room kept for a scrollbar is, which its rows take from their own gutter.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const room = (element.offsetWidth - element.clientWidth) / 2;
    element.style.setProperty('--cui-scrollbar', `${room}px`);
  }, []);

  // Going to a message leaves the end, unless the view already stands as near it as it can.
  const toMark = (mark: PositionMark) => {
    const element = scroller.current;
    if (element === null) return;
    setLanded(mark.key);
    const target = virtualizer.getOffsetForIndex(mark.entryIndex, 'start')?.[0];
    if (target !== undefined && Math.abs(target - element.scrollTop) <= 1) return;
    following.current = false;
    // At once: the virtualizer leaves rows unmeasured, with gaps after them, through a smooth one.
    virtualizer.scrollToIndex(mark.entryIndex, { align: 'start' });
    jumpedTo.current = element.scrollTop;
  };

  // The view itself getting shorter or taller (a window resized, a panel opened, a composer
  // growing) keeps the end in sight too, while following.
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const observer = new ResizeObserver(() => {
      if (following.current) scrollToEnd(element, lastTop);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // A screen reader hears a summary of each item that arrives, never the list read out again:
  // the rows the first projection holds are taken as read.
  const announced = useRef<Set<string> | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const announcesAll = toolCallVisibility === undefined || toolCallVisibility === 'showAll';
  useEffect(() => {
    if (projection === null) return;
    const seen = announced.current;
    if (seen === null) {
      announced.current = new Set(rows.map((row) => row.key));
      return;
    }
    const arrived = rows.filter((row) => !seen.has(row.key));
    if (arrived.length === 0) return;
    for (const row of arrived) seen.add(row.key);
    // A step the person's setting hides is not announced either.
    const drawn = announcesAll ? null : new Set(entries.flatMap(entryItems));
    const told = drawn === null ? arrived : arrived.filter((row) => drawn.has(row.item));
    if (told.length > 0) setAnnouncement(announcementFor(told.map((row) => row.item)));
  }, [projection, rows, entries, announcesAll]);

  // What the view shows stays put when entries above it come or go (a turn that ends folds its
  // steps), unless the view follows the end.
  const drawn = useRef<readonly LaidEntry[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the virtualizer is the same one on every render
  useLayoutEffect(() => {
    laidOut.current = entries;
    const element = scroller.current;
    if (element === null || following.current) return;
    // Rows drawn for the first time are measured by now, if the view stood still: asking for the
    // size lays the entries out again as measured.
    virtualizer.getTotalSize();
    const by = movedBy(
      drawn.current,
      virtualizer.measurementsCache,
      lastTop.current + JUMP_OFFSET_PX,
    );
    if (by === 0) return;
    // A list that got shorter than where the view stood has already moved it to its new end.
    const shortened = element.scrollTop >= element.scrollHeight - element.clientHeight - 1;
    const stoodAt = shortened ? Math.max(lastTop.current, element.scrollTop) : element.scrollTop;
    element.scrollTop = stoodAt + by;
    jumpedTo.current += by;
  }, [entries]);
  useLayoutEffect(() => {
    drawn.current = virtualItems;
  });

  // After every change of what is drawn (a row added, a row measured taller), keep the end in
  // sight if the view was following it; else see whether the end came into sight by itself.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the entries and their measured size are what it runs after, not what it reads
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    if (following.current) {
      scrollToEnd(element, lastTop);
      return;
    }
    lastTop.current = element.scrollTop;
    if (settling.current) return;
    const there = atEnd(element, jumpedTo.current);
    following.current = there;
    setAwayFromEnd(!there);
  }, [totalSize, entries]);

  // Two frames after the row has been found, every row around it has been measured.
  const settled = projection !== null && subagents.returning === null;
  useEffect(() => {
    if (!settled || !settling.current) return;
    return afterFrames(2, () => {
      const element = scroller.current;
      settling.current = false;
      if (element === null) return;
      const there = atEnd(element, jumpedTo.current);
      following.current = there;
      setAwayFromEnd(!there);
    });
  }, [settled]);

  const line =
    status === 'failed'
      ? (error ?? 'The conversation could not be loaded.')
      : status === undefined
        ? undefined
        : STATUS_LINES[status];
  const empty = entries.length === 0 && projection !== null && status !== 'loading';
  const loading = projection === null && status === 'loading';
  // While the shape of messages stands in for the items, it says they load: the line is a screen
  // reader's alone.
  const statusLine =
    line === undefined ? null : (
      <div
        className={loading ? 'cui-timeline-status cui-visually-hidden' : 'cui-timeline-status'}
        data-status={status}
        role="status"
      >
        {line}
      </div>
    );
  // Under the line at the top while there is nothing else, so that line stays where it is.
  const statusUnderLead = lead !== undefined && projection === null;

  return (
    <ConversationViewContext.Provider value={settings}>
      <RowContexts log={log} subagents={subagents}>
        <div className="consola-conversation cui-timeline-frame">
          {statusUnderLead ? null : statusLine}
          {/* Not a live region: the list redraws rows as it scrolls. New items are announced below. */}
          <section
            aria-label={ariaLabel}
            className="cui-timeline"
            onScroll={onScroll}
            ref={scroller}
            tabIndex={-1}
          >
            {lead === undefined ? null : (
              <div className="cui-timeline-lead" style={{ height: LEAD_PX }}>
                {lead}
              </div>
            )}
            {statusUnderLead ? statusLine : null}
            {loading ? <MessagesPlaceholder /> : null}
            {empty ? <div className="cui-timeline-empty">Nothing has been said yet.</div> : null}
            <ul className="cui-timeline-rows" style={{ height: totalSize }}>
              {virtualItems.map((virtualRow) => {
                const entry = entries[virtualRow.index];
                if (entry === undefined) return null;
                return (
                  <li
                    aria-posinset={virtualRow.index + 1}
                    aria-setsize={entries.length}
                    className="cui-timeline-row"
                    data-entry-kind={entry.kind}
                    data-index={virtualRow.index}
                    data-landed={landed === virtualRow.key ? '' : undefined}
                    key={virtualRow.key}
                    onAnimationEnd={(event) => {
                      if (event.animationName === 'cui-landed') setLanded(null);
                    }}
                    ref={virtualizer.measureElement}
                    style={{ transform: `translateY(${virtualRow.start - scrollMargin}px)` }}
                  >
                    <TimelineEntryView entry={entry} />
                  </li>
                );
              })}
            </ul>
          </section>
          {marks.length < 2 ? null : (
            <PositionRail
              atEnd={viewBottom >= scrollMargin + totalSize - 1}
              current={inView.current}
              from={inView.from}
              marks={marks}
              onJump={toMark}
              scroller={scroller}
              to={inView.to}
            />
          )}
          <div aria-atomic="true" aria-live="polite" className="cui-visually-hidden">
            {announcement}
          </div>
          {awayFromEnd ? (
            <button className="cui-to-end" onClick={toEnd} type="button">
              Jump to the latest
            </button>
          ) : null}
        </div>
      </RowContexts>
    </ConversationViewContext.Provider>
  );
}
