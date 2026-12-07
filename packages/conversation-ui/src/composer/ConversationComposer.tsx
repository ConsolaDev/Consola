/**
 * Where the person writes, below the timeline: it sends a message, queues one while a turn runs,
 * stops a running turn, lets the queue a stop held run now, sends a queued message into the
 * running turn or removes one, and answers what a turn waits on (an approval, an agent's questions), each as one of
 * `conversation-client`'s commands through the runner the app hands in (`runner.ts`). It
 * opens no connection, and the host checks every command again: one it does not offer is refused,
 * and the composer shows the host's words.
 *
 * - **The box.** One card: the files attached, the text, and a row under it with Attach on the
 *   left and, on the right, the app's own controls, then the round Send (Queue while a turn runs,
 *   Send again for a message the host did not confirm) and Stop. While a turn runs, Stop shows
 *   alone until something is typed or attached, then Queue joins it. Each button is an icon whose
 *   name is text a screen reader reads, and a tooltip.
 * - **Now.** While a turn runs, a message queues. Send now on a queued one, or ⌘Enter (Ctrl+Enter
 *   off a Mac) in the box, sends it into the turn under way instead; ⌘⇧Enter, or ⌘Enter in an
 *   empty box, sends the first queued one. Where it cannot join (`facts.canSteer`, such as a turn
 *   that waits on the person, or a slash command), ⌘Enter queues like Enter.
 * - **Keys.** Enter sends (a press of its own, never one held down since before the box had the
 *   keyboard), Shift+Enter breaks the line, and Enter while an input method composes a character is
 *   the method's, as the desktop's prompt composer reads them. The box's
 *   description says so (`KEYS_HINT`), for a screen reader; nothing draws it.
 * - **The keyboard.** It never takes the keyboard as it mounts unless the app says the person asked
 *   (`autoFocus`). When something the keyboard is on goes away (Stop once the turn ends, Queue once
 *   there is nothing to queue, a request once it is answered, Run now once the queue runs, a queued
 *   message once it is removed or its turn starts), the keyboard moves to the message box rather
 *   than to the page. A button
 *   whose command is on its way, or that has nothing to send, is `aria-disabled`, never
 *   `disabled`, which would drop the keyboard to the page.
 * - **Text.** The person's message is sent as the text they typed, in a `<textarea>`: it is never
 *   read or drawn as HTML. One over t3's length limit is refused before it is sent (`tooLong`).
 * - **Ids.** Each message and command id is the composer's own (`ids.ts`). A message that was not
 *   confirmed (the host refused it, or did not answer within 60 seconds) stays in the box with the
 *   reason, and sending it again unchanged sends the same command and message ids, so a message
 *   the host did take runs once; an edit makes it a new message. The app may hold the draft
 *   (`draft.ts`), so both survive the view unmounting.
 * - **Ended.** A conversation whose session has ended, or one read from its stored record, shows
 *   no composer, only a line saying so.
 * - **Attachments**, where the app offers them (`allowAttachments`): a file picked, pasted or
 *   dropped joins the message, checked as it is attached (`attachments.tsx`), and goes up to the
 *   host before the message that names it (`conversation-client`'s upload), never inside the
 *   message's frame. An image shows as a thumbnail from a `blob:` URL of its own file, which opens
 *   the lightbox. A drop counts anywhere in the `ConversationDropArea` around the composer
 *   (`dropArea.tsx`), else on its card; while files are dragged over, the card says it takes them.
 * - **Menus** (CON-262, `menus.tsx`), where the app hands them in (`menus`): `/` lists t3's own
 *   commands and the harness's for the session's folder, `$` its skills and `@` its files, as
 *   t3's chat did; a pick writes `/name `, `$name ` or a file link, shown as a chip behind the
 *   text (`chips.tsx`). `/model` opens the model picker in the box's row, and `/clear` (chosen, or
 *   sent alone) arms a fresh context: a banner says the next message starts one, with an undo,
 *   and that message carries `freshContext: true`. `/side` and `/btw` (where the app starts side
 *   chats, `menus.sideChat`) start a side chat with the text after them, before anything else the
 *   text could be: the draft clears as it starts and comes back, with the reason, if it does not.
 * - **A usage limit** (`usageLimit`, the app's facts): a strip attached to the top of the box says
 *   the harness stopped on its limit, when it resets and how long until then, with the app's
 *   choices (`UsageLimitBanner.tsx`), announced politely through a status region of its own.
 * - **A worktree being set up** (`worktreeSetup`, the app's): a card just above the box shows the
 *   stages of the worktree a first message waits on, with Cancel and Work in the current
 *   checkout, and a preparation that failed or was cancelled, read from the thread, with Retry and
 *   Work in the current checkout (`WorktreeSetupCard.tsx`).
 * - **Where it works** (`checkout`, where the app's host makes worktrees): a quiet row under the
 *   box offers the empty conversation the current checkout, a new worktree from a base, or the
 *   previous worktree (`CheckoutStrip.tsx`); the first message carries the choice, and once the
 *   thread has a run the row is gone. A worktree the app could not describe (no
 *   base), or a first message sent before the app has read where it may work (`pending`), is
 *   refused before it is sent, in words, never sent as the current checkout.
 * - **Not offered here:** `@` mentions of models or threads (a session's host serves its one
 *   thread, and a model picker is the app's), attachments in an answer to a question, and editing
 *   a queued message (the host does not offer it: remove it and write it again).
 */
import type {
  ModelSelection,
  OrchestrationV2ThreadProjection,
  RunId,
  ThreadId,
} from '@consola/conversation';
import {
  isClearComposerCommand,
  isSkillReloadCommand,
  isSlashCommand,
  parseSideChatCommand,
  replaceTextRange,
} from '@consola/conversation-client/composer-menu';
import type { StartThreadTurnInput } from '@consola/conversation-client/operations';
import { resolveComposerDispatchMode } from '@consola/conversation-client/state/composer-dispatch';
import type { ConversationPhase } from '@consola/conversation-client/state/conversation';
import type { ConversationThreadStatus } from '@consola/conversation-client/state/thread';
import { Button, IconButton, Tooltip } from '@radix-ui/themes';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  ClipboardEvent,
  ComponentProps,
  FormEvent,
  KeyboardEvent,
  ReactNode,
  RefObject,
} from 'react';

import { attachFiles, ComposerAttachments } from './attachments.tsx';
import {
  checkoutProblem,
  firstMessageWorkspace,
  sameWorkspace,
  shownCheckout,
} from './checkout.ts';
import type { ComposerCheckout } from './checkout.ts';
import { CheckoutStrip } from './CheckoutStrip.tsx';
import { ComposerChips } from './chips.tsx';
import {
  armedFresh,
  attached,
  carriesAttachments,
  confirmed,
  detached,
  disarmedFresh,
  EMPTY_DRAFT,
  refused,
  sent,
  toUpload,
  tooLong,
  typed,
} from './draft.ts';
import type { ComposerDraft, DraftUpdate, UnconfirmedMessage } from './draft.ts';
import { DROP_FILES_WORDS, useDropArea, useFileDrag } from './dropArea.tsx';
import type { DropReceiver } from './dropArea.tsx';
import { composerFacts, TURN_TAKES_NO_MESSAGE } from './facts.ts';
import type { PendingRequest, QueuedMessage } from './facts.ts';
import { ArrowUpIcon, CrossIcon, PaperclipIcon, QueueIcon, StopIcon } from './icons.tsx';
import { newCommandId, newMessageId } from './ids.ts';
import { isNowModifier, sendNowKeys } from './keys.ts';
import type { ComposerKeys } from './keys.ts';
import { ComposerMenu, ComposerModelPickerContext, useComposerMenus } from './menus.tsx';
import type { ComposerMenusSource, ComposerModelPickerOpener } from './menus.tsx';
import { composerPlaceholder } from './placeholder.ts';
import { UsageLimitBanner } from './UsageLimitBanner.tsx';
import { usageLimitAnnouncement } from './usageLimit.ts';
import type { ComposerUsageLimit } from './usageLimit.ts';
import { WorktreeSetupCard } from './WorktreeSetupCard.tsx';
import { worktreeSetupAnnouncement, worktreeSetupShown } from './worktreeSetup.ts';
import type { ComposerWorktreeSetup } from './worktreeSetup.ts';
import { ApprovalCard, QuestionsCard } from './RequestCards.tsx';
import { keptQuestionDrafts } from './questionDrafts.ts';
import type { QuestionDrafts, QuestionDraftsUpdate } from './questionDrafts.ts';
import type { ComposerCommandRunner } from './runner.ts';
import { useCommand } from './runner.ts';
import { unavailable } from './unavailable.ts';

/** What the line says where a conversation that has ended would have its composer. */
export const ENDED_LINE =
  'This conversation has ended: it can be read, but it takes no more messages.';

/** Which keys send: the message box's description, read by a screen reader and never drawn. */
export const KEYS_HINT = 'Enter sends, Shift+Enter starts a new line.';

/** The same, while a turn runs that a message can join. */
export const SEND_NOW_HINT = 'Command or Control with Enter sends into the current turn.';

/** What the composer says when `/side` or `/btw` started no side chat, before t3's reason. */
export const SIDE_CHAT_NOT_STARTED = 'Side chat not started';

/** t3's banner while `/clear` is armed, and its undo, which keeps the current session. */
export const FRESH_SESSION_TITLE = 'Your next message starts a fresh session';
export const FRESH_SESSION_DESCRIPTION = "The agent won't see earlier messages in this thread.";
export const KEEP_SESSION_WORDS = 'Keep the current session';

export interface ConversationComposerProps {
  /** The thread the session's host serves (`ConversationState.threadId`). */
  readonly threadId: ThreadId;
  /** The thread as `conversation-client` holds it (`ConversationState.stream.projection`). */
  readonly projection: OrchestrationV2ThreadProjection | null;
  /**
   * Where the conversation stands (`ConversationState.phase`): `live` by default; `ended` or
   * `stored` shows no composer.
   */
  readonly phase?: ConversationPhase | undefined;
  /** How following the host stands, while live (`ConversationState.thread`). */
  readonly status?: ConversationThreadStatus | null | undefined;
  /** Runs each command on the conversation's host (`ComposerCommandRunner`). */
  readonly runCommand: ComposerCommandRunner;
  /** The model the next message runs on, when the app lets the person pick one; else the thread's. */
  readonly modelSelection?: ModelSelection | undefined;
  /**
   * The draft, when the app holds it (per session, so it outlives the view): the box's text and
   * the message not yet confirmed. Left out, the composer holds its own, lost as it unmounts.
   */
  readonly draft?: ComposerDraft | undefined;
  /**
   * Each change to the draft, as an updater of the draft the app holds when it is called: a send
   * that settles after the view unmounted calls it too. With `draft`, the app applies it.
   */
  readonly onDraftChange?: ((update: DraftUpdate) => void) | undefined;
  /**
   * The half-filled answers to what the agent asked, when the app holds them, so they outlive the
   * view; left out, each card holds its own. Each change is an updater, as the draft's are. A
   * request's is dropped once the thread says it waits for no answer.
   */
  readonly questionDrafts?: QuestionDrafts | undefined;
  readonly onQuestionDraftsChange?: ((update: QuestionDraftsUpdate) => void) | undefined;
  /** Takes the keyboard as it mounts. Only when the person asked for it (a new conversation). */
  readonly autoFocus?: boolean | undefined;
  /** Whose keys the tooltips write the shortcuts with; both, where the app does not say. */
  readonly keys?: ComposerKeys | undefined;
  /**
   * Lets the person attach files to a message (pick, paste or drop): only where the host stores
   * uploads (`@consola/host` does). Off by default.
   */
  readonly allowAttachments?: boolean | undefined;
  /**
   * The app's own controls for the next message (its model picker, or a line saying which model
   * runs), drawn in the box's bottom row just before Stop and Send. The composer reads nothing of
   * them: what they choose reaches it as `modelSelection`.
   */
  readonly controls?: ReactNode | undefined;
  /**
   * The `/`, `$` and `@` menus (CON-262): what the session's folder offers and the `@` search,
   * which the app reads through `conversation-client`. Without it, no menu opens.
   */
  readonly menus?: ComposerMenusSource | undefined;
  /**
   * The conversation's harness stopped on its usage limit, as the app knows it (when it resets,
   * and the choices it offers): a strip attached to the top of the box says so
   * (`UsageLimitBanner.tsx`). Null or left out, none.
   */
  readonly usageLimit?: ComposerUsageLimit | null | undefined;
  /**
   * Where the conversation works, where the app offers a choice (its host makes worktrees): a
   * quiet row under the box offers the empty conversation the current checkout, a new worktree or
   * the previous one (`CheckoutStrip.tsx`), and its first message carries the choice
   * (`checkout.start`); once the thread has a run, no row is drawn. Null or left
   * out, none (cloud-web passes none).
   */
  readonly checkout?: ComposerCheckout | null | undefined;
  /**
   * The worktree a first message waits on, as the app follows it: a card just above the box shows
   * its stages while the host sets it up, with Cancel and Work in the current
   * checkout, and a preparation that failed or was cancelled, with Retry and Work in the current
   * checkout (`WorktreeSetupCard.tsx`). Null or left out, none.
   */
  readonly worktreeSetup?: ComposerWorktreeSetup | null | undefined;
  /** The message box's name for a screen reader. */
  readonly 'aria-label'?: string | undefined;
}

/**
 * Moves the keyboard to `target` when the element `node` holds goes away while the keyboard is in
 * it: run as the element's layout effect is cleaned up, before React removes it from the page.
 */
function useReturnsFocus(node: RefObject<HTMLElement | null>, target: () => void): void {
  useLayoutEffect(() => {
    const element = node.current;
    return () => {
      if (element?.contains(element.ownerDocument.activeElement) === true) target();
    };
  }, [node, target]);
}

/** Something that goes away on its own (a request once answered, Stop once the turn ends). */
function Removable({
  children,
  className,
  onRemovedWithFocus,
}: {
  readonly children: ReactNode;
  readonly className: string;
  readonly onRemovedWithFocus: () => void;
}) {
  const node = useRef<HTMLDivElement>(null);
  useReturnsFocus(node, onRemovedWithFocus);
  return (
    <div className={className} ref={node}>
      {children}
    </div>
  );
}

/**
 * One of the box's round buttons: an icon, its name for a screen reader (text, so the name is the
 * button's own content), and the same name as a tooltip for the pointer.
 */
function ActionButton({
  label,
  tip = label,
  children,
  type = 'button',
  ...props
}: Omit<ComponentProps<typeof IconButton>, 'children' | 'size'> & {
  readonly label: string;
  /** The tooltip, where it says more than the name. */
  readonly tip?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip content={tip}>
      <IconButton {...props} size="2" type={type}>
        {children}
        <span className="cui-visually-hidden">{label}</span>
      </IconButton>
    </Tooltip>
  );
}

function RequestCard({
  request,
  threadId,
  runCommand,
  questionDrafts,
  onQuestionDraftsChange,
}: {
  readonly request: PendingRequest;
  readonly threadId: ThreadId;
  readonly runCommand: ComposerCommandRunner;
} & Pick<ConversationComposerProps, 'questionDrafts' | 'onQuestionDraftsChange'>) {
  return request.kind === 'approval' ? (
    <ApprovalCard request={request} runCommand={runCommand} threadId={threadId} />
  ) : (
    <QuestionsCard
      drafts={questionDrafts}
      onDraftsChange={onQuestionDraftsChange}
      request={request}
      runCommand={runCommand}
      threadId={threadId}
    />
  );
}

/** What the queue's heading says. */
function queueHeading(count: number, held: boolean): string {
  if (held) {
    return count === 1
      ? 'Held since the turn was stopped: run it now, or it runs with the next message you send'
      : `${count} held since the turn was stopped: run them now, or they run with the next message you send`;
  }
  return count === 1 ? 'Queued for after this turn' : `${count} queued for after this turn`;
}

/** What a queued message says from its Send now until the turn takes it. */
export const SENDING_NOW_NOTE = 'Sending…';

/** What Send now does, as its tooltip says it (t3's words). */
const SEND_NOW_WORDS = {
  'join-turn': 'Send into the current turn',
  'skip-compaction': 'Skip compaction and send this message',
  'run-next': 'Move this command to the front of the queue',
} as const;

/** What a queued message the host sent itself says in place of Remove. */
export const NOT_REMOVABLE_NOTE = 'Sent by the agent run';

/** Send now for the queue's messages, one command at a time. */
interface SendNow {
  readonly busy: boolean;
  /** The message on its way to the host: its row says so from the press on. */
  readonly onItsWay: RunId | null;
  /** The message last sent, and the turn it was sent into: its row sends it there no more. */
  readonly taken: { readonly runId: RunId; readonly activeRunId: RunId | null } | null;
  /** The message last refused, with why. */
  readonly refused: { readonly runId: RunId; readonly reason: string } | null;
  readonly send: (queued: QueuedMessage) => void;
}

function useSendNow(
  runCommand: ComposerCommandRunner,
  threadId: ThreadId,
  activeRunId: RunId | null,
): SendNow {
  const command = useCommand(runCommand);
  const [taken, setTaken] = useState<SendNow['taken']>(null);
  const [refused, setRefused] = useState<SendNow['refused']>(null);
  const [onItsWay, setOnItsWay] = useState<RunId | null>(null);
  const send = (queued: QueuedMessage) => {
    if (activeRunId === null || queued.sendNow === null || queued.sendNow === 'on-its-way') return;
    // A press again before the row went would send it twice.
    if (taken?.runId === queued.runId && taken.activeRunId === activeRunId) return;
    const { runId, sendNow: does } = queued;
    if (command.busy) return;
    if (does !== 'run-next') setOnItsWay(runId);
    setRefused(null);
    void command
      .send({
        type: 'send-queued-now',
        input: {
          threadId,
          queuedRunId: runId,
          targetRunId: activeRunId,
          commandId: newCommandId(),
        },
      })
      .then((outcome) => {
        // A command that only moved first stays in the queue, so its row stays as it was.
        setOnItsWay(null);
        if (outcome.sent) {
          if (does !== 'run-next') setTaken({ runId, activeRunId });
        } else if (outcome.reason !== null) setRefused({ runId, reason: outcome.reason });
      });
  };
  return { busy: command.busy, onItsWay, taken, refused, send };
}

/**
 * A message waiting in the queue, with Remove (`queued-run.cancel`, by the queued run that carries
 * it) when it is the person's own; one the host sent itself (an agent run's report or follow-up)
 * says so instead, since the host refuses to remove it. While a turn it can join runs, Send now
 * sends it there (`queued-message.promote-to-steer`). Once the host took its Remove, the row
 * sends nothing more; once the host removed it, or its turn started, it goes, and the keyboard on
 * its Remove goes to the message box.
 */
function QueuedRow({
  queued,
  position,
  alone,
  keys,
  activeRunId,
  sendNow,
  threadId,
  runCommand,
  onRemovedWithFocus,
}: {
  readonly queued: QueuedMessage;
  /** Its place in the queue, from 0: the first is the next to run, and ⌘⇧Enter sends it. */
  readonly position: number;
  /** The queue holds nothing else. */
  readonly alone: boolean;
  readonly keys: ComposerKeys | undefined;
  readonly activeRunId: RunId | null;
  /** Sends one queued message now: the queue's one at a time, so a press and a key never race. */
  readonly sendNow: SendNow;
  readonly threadId: ThreadId;
  readonly runCommand: ComposerCommandRunner;
  readonly onRemovedWithFocus: () => void;
}) {
  const node = useRef<HTMLLIElement>(null);
  useReturnsFocus(node, onRemovedWithFocus);
  const remove = useCommand(runCommand);
  // From the press on; once it is taken for this turn, the row goes with the next update.
  const sending =
    queued.sendNow === 'on-its-way' ||
    sendNow.onItsWay === queued.runId ||
    (sendNow.taken?.runId === queued.runId && sendNow.taken.activeRunId === activeRunId);
  const does = queued.sendNow === 'on-its-way' ? null : queued.sendNow;
  // Taken: the row goes with the projection's next update, and a press meanwhile sends nothing.
  const [removed, setRemoved] = useState(false);
  const textId = useId();
  const onRemove = async () => {
    if (removed) return;
    const outcome = await remove.send({
      type: 'remove-queued-message',
      input: { threadId, runId: queued.runId, commandId: newCommandId() },
    });
    if (outcome.sent) setRemoved(true);
  };
  return (
    <li className="cui-composer-queued-message" ref={node}>
      <div className="cui-composer-queued-row">
        {/* The list says the order to a screen reader; here the eye reads it. */}
        {queued.held && alone ? null : (
          <span aria-hidden="true" className="cui-composer-queued-place">
            {position === 0 && !queued.held ? 'Next' : position + 1}
          </span>
        )}
        <span className="cui-composer-queued-text" id={textId}>
          {queued.text}
        </span>
        {sending ? (
          <span className="cui-composer-queued-sending" role="status">
            <span aria-hidden="true" className="cui-composer-queued-rise">
              <ArrowUpIcon />
            </span>
            {SENDING_NOW_NOTE}
          </span>
        ) : does === null ? null : (
          <Removable className="cui-composer-send-now" onRemovedWithFocus={onRemovedWithFocus}>
            <Tooltip
              content={`${SEND_NOW_WORDS[does]}${position === 0 ? ` (${sendNowKeys(keys).first})` : ''}`}
            >
              <Button
                {...unavailable(sendNow.busy || removed)}
                aria-describedby={textId}
                className="cui-composer-queued-send"
                {...(position === 0 ? {} : { color: 'gray' as const })}
                onClick={() => {
                  if (!removed) sendNow.send(queued);
                }}
                size="1"
                type="button"
                variant="soft"
              >
                <ArrowUpIcon />
                {does === 'run-next' ? 'Run next' : 'Send now'}
              </Button>
            </Tooltip>
          </Removable>
        )}
        {queued.own ? (
          <Tooltip content="Remove">
            <IconButton
              {...unavailable(remove.busy || removed)}
              aria-describedby={textId}
              className="cui-composer-queued-remove"
              color="gray"
              onClick={() => {
                void onRemove();
              }}
              size="1"
              type="button"
              variant="ghost"
            >
              <CrossIcon />
              <span className="cui-visually-hidden">Remove</span>
            </IconButton>
          </Tooltip>
        ) : (
          <span className="cui-composer-hint">{NOT_REMOVABLE_NOTE}</span>
        )}
      </div>
      {remove.error === null ? null : (
        <div className="cui-composer-error" role="alert">
          {remove.error}
        </div>
      )}
      {sendNow.refused?.runId === queued.runId ? (
        <div className="cui-composer-error" role="alert">
          {sendNow.refused.reason}
        </div>
      ) : null}
    </li>
  );
}

export function ConversationComposer({
  threadId,
  projection,
  phase = 'live',
  status,
  runCommand,
  modelSelection,
  draft: heldDraft,
  onDraftChange,
  questionDrafts,
  onQuestionDraftsChange,
  autoFocus = false,
  keys,
  allowAttachments = false,
  controls,
  menus: menusSource,
  usageLimit = null,
  checkout = null,
  worktreeSetup = null,
  'aria-label': ariaLabel = 'Message',
}: ConversationComposerProps) {
  const facts = useMemo(() => composerFacts(projection), [projection]);
  const [ownDraft, setOwnDraft] = useState<ComposerDraft>(EMPTY_DRAFT);
  const draft = heldDraft ?? ownDraft;
  const holdsOwnDraft = heldDraft === undefined;
  const changeDraft = useCallback(
    (update: DraftUpdate) => {
      if (holdsOwnDraft) setOwnDraft(update);
      onDraftChange?.(update);
    },
    [holdsOwnDraft, onDraftChange],
  );
  // An answered request's draft goes, and one that is gone; only a thread that is caught up says so.
  const caughtUp = projection !== null && phase === 'live' && (status ?? 'live') === 'live';
  useEffect(() => {
    if (!caughtUp || questionDrafts === undefined || onQuestionDraftsChange === undefined) return;
    const waiting = new Set<string>(facts.requests.map((request) => request.item.requestId));
    if (keptQuestionDrafts(questionDrafts, waiting) === questionDrafts) return;
    onQuestionDraftsChange((current) => keptQuestionDrafts(current, waiting));
  }, [caughtUp, facts.requests, questionDrafts, onQuestionDraftsChange]);
  // Said once a send is refused for its length, until the person types again.
  const [lengthRefused, setLengthRefused] = useState(false);
  // Said once a first message is refused for its checkout's choice, while that choice stands.
  const [checkoutRefused, setCheckoutRefused] = useState(false);
  // What refused the last files attached, until the person attaches or removes one again.
  const [attachRefusal, setAttachRefusal] = useState<string | null>(null);
  // A side chat starting (`/side`), and why the last did not, until the person types again.
  const [sideChatBusy, setSideChatBusy] = useState(false);
  const [sideChatRefusal, setSideChatRefusal] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const message = useCommand(runCommand);
  const stop = useCommand(runCommand);
  const resume = useCommand(runCommand);
  const sendNow = useSendNow(runCommand, threadId, facts.activeRunId);
  const box = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();
  const focusBox = useCallback(() => box.current?.focus(), []);
  // Read as it mounts only: a later change of `autoFocus` takes nothing.
  const focusOnMount = useRef(autoFocus);
  // What a usage limit's announcement reads "today" from: an older time only names a reset's day
  // where today's clock would do, never a wrong one (the reset is always ahead of it).
  const [mountedAt] = useState(() => Date.now());
  const chipsScroller = useRef<HTMLDivElement>(null);
  // Where the caret goes once a pick's text is drawn.
  const caretAfter = useRef<number | null>(null);
  useLayoutEffect(() => {
    const caret = caretAfter.current;
    if (caret === null || box.current === null) return;
    caretAfter.current = null;
    box.current.setSelectionRange(caret, caret);
  });
  // `/model` opens the model picker the app put in the box's row, which registers here.
  const openModelPicker = useRef<((returnFocus: () => void) => void) | null>(null);
  // The picker `/model` opened hands the keyboard back here as it closes. A box keeps its
  // selection while blurred, so the caret goes back where the pick left it.
  const focusBoxAgain = () => {
    const element = box.current;
    if (element === null) return;
    const { selectionStart, selectionEnd } = element;
    element.focus();
    element.setSelectionRange(selectionStart, selectionEnd);
  };
  const modelPickerOpener = useMemo<ComposerModelPickerOpener>(
    () => ({
      register(opensPicker) {
        openModelPicker.current = opensPicker;
        return () => {
          if (openModelPicker.current === opensPicker) openModelPicker.current = null;
        };
      },
    }),
    [],
  );
  const hasMessages = (projection?.messages.length ?? 0) > 0;
  // t3's fresh session: the host has it and the thread has messages (`/clear` typed alone arms
  // it), and its command is offered while no approval or question waits.
  const freshAvailable = menusSource?.freshContext === true && hasMessages;
  const menus = useComposerMenus({
    source: menusSource,
    text: draft.text,
    hasAttachments: draft.attachments.length > 0,
    freshSession: freshAvailable && facts.requests.length === 0,
    box,
    replace: (rangeStart, rangeEnd, replacement) => {
      const next = replaceTextRange(draft.text, rangeStart, rangeEnd, replacement);
      caretAfter.current = next.cursor;
      changeDraft(typed(next.text));
      box.current?.focus();
    },
    onCommand: (command) => {
      if (command === 'model') openModelPicker.current?.(focusBoxAgain);
      else changeDraft(armedFresh);
    },
  });

  useEffect(() => {
    // The person asked for the composer: it takes the keyboard once, as it mounts.
    if (focusOnMount.current) box.current?.focus();
  }, []);

  const { attachments } = draft;
  const attach = (files: readonly File[]) => {
    if (!allowAttachments || message.busy || files.length === 0) return;
    const { added, refusal: problem } = attachFiles(attachments, files);
    setAttachRefusal(problem);
    if (added.length > 0) changeDraft(attached(added));
  };
  // What a drop hands over, while the composer takes files at all.
  const receiver: DropReceiver | null =
    allowAttachments && phase === 'live' ? { busy: message.busy, receive: attach } : null;
  // Inside a drop area, the area takes a drop anywhere on the conversation and hands it here;
  // without one, the composer's own card takes it.
  const area = useDropArea();
  useLayoutEffect(() => {
    if (area === null || receiver === null) return undefined;
    return area.register(receiver);
  });
  const {
    dragging: ownDragging,
    handlers: ownDropHandlers,
    node: form,
  } = useFileDrag<HTMLFormElement>(() => (area === null ? receiver : null));
  const filesOver = area === null ? ownDragging : area.dragging;

  if (phase !== 'live') {
    return (
      <div className="consola-conversation cui-composer" data-composer="ended">
        <p className="cui-composer-ended">{ENDED_LINE}</p>
      </div>
    );
  }

  const text = draft.text.trim();
  const ready = projection !== null && status !== 'failed';
  // What the thread's first message carries for where it works; nothing for any other message.
  const workspace = firstMessageWorkspace(checkout, facts.firstMessage);
  // Once the thread has a message, where it works is the app's to say elsewhere.
  const strip = shownCheckout(checkout, facts.firstMessage);
  const busy = message.busy || sideChatBusy;
  const canSend = ready && (text.length > 0 || attachments.length > 0) && !busy;
  // A first message asks for a place too, so another choice makes it a new message. Once the
  // thread has a run (the host may have taken it after all), only its text and files count.
  const resending =
    draft.unconfirmed !== null &&
    draft.unconfirmed.steerRefused !== true &&
    draft.unconfirmed.text === text &&
    carriesAttachments(draft.unconfirmed, attachments) &&
    (!facts.firstMessage || sameWorkspace(draft.unconfirmed.command.workspace, workspace));
  const lengthProblem = lengthRefused ? tooLong(text) : null;
  const placeProblem = checkoutRefused ? checkoutProblem(checkout, facts.firstMessage) : null;
  const hasContent = text.length > 0 || attachments.length > 0;
  const submitName = resending && !message.busy ? 'Send again' : facts.running ? 'Queue' : 'Send';

  /** The message for `body`, as the host will be sent it: new ids, and how it runs now. */
  const messageFor = (body: string, now: boolean): UnconfirmedMessage => {
    let command: StartThreadTurnInput = {
      threadId,
      commandId: newCommandId(),
      message: {
        messageId: newMessageId(),
        role: 'user',
        text: body,
        attachments: attachments.map(toUpload),
      },
      dispatchMode: resolveComposerDispatchMode({
        running: facts.running,
        alternateModifier: now,
        activeTurnDefault: 'queue',
        // A command runs as a turn of its own, and a fresh session is one: neither joins a turn.
        canSteer:
          facts.canSteer &&
          !isSlashCommand({ text: body, attachments }) &&
          !(freshAvailable && draft.freshContext === true),
      }),
    };
    // A message of attachments alone seeds the title with the first one's name: a seed is never
    // empty.
    const titleSeed = body === '' ? (attachments[0]?.name ?? '') : body;
    if (facts.firstMessage && titleSeed !== '') command = { ...command, titleSeed };
    if (modelSelection !== undefined) command = { ...command, modelSelection };
    // The first message asks for the worktree the person chose; the host prepares it before it.
    if (workspace !== undefined) command = { ...command, workspace };
    // `/clear` armed it: the harness starts a new context in the same thread.
    if (freshAvailable && draft.freshContext === true) command = { ...command, freshContext: true };
    return {
      text: body,
      attachmentIds: attachments.map((attachment) => attachment.uploadId),
      command,
      reason: null,
    };
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.files);
    if (!allowAttachments || files.length === 0) return;
    // A pasted file joins the message; text pasted with it goes into the box as usual.
    if (event.clipboardData.getData('text/plain') === '') event.preventDefault();
    attach(files);
  };

  /**
   * `/side` or `/btw` (t3's `useComposerSend`): the text after it starts a side chat, with what the
   * message carries, never a message to this thread. The draft is cleared as it starts, as a
   * message's is, and given back if it did not start; where side chats say why not, the draft is
   * kept and the reason said.
   */
  const startSideChat = async (prompt: string) => {
    const sideChat = menusSource?.sideChat;
    if (sideChat === undefined) return;
    if (sideChat.disabledReason !== null) {
      setSideChatRefusal(`${SIDE_CHAT_NOT_STARTED}. ${sideChat.disabledReason}`);
      return;
    }
    const kept = { text: draft.text, attachments };
    const sendsContent = prompt.length > 0 || attachments.length > 0;
    setSideChatBusy(true);
    setSideChatRefusal(null);
    const settle = changeDraft;
    settle((current) => ({ ...current, text: '', attachments: [], unconfirmed: null }));
    try {
      const outcome = await sideChat.start(
        sendsContent
          ? {
              text: prompt,
              attachments: kept.attachments.map(toUpload),
              titleSeed: prompt === '' ? (kept.attachments[0]?.name ?? '') : prompt,
            }
          : undefined,
      );
      if (!outcome.started) {
        settle((current) => ({ ...current, text: kept.text, attachments: kept.attachments }));
        if (outcome.reason !== null) {
          setSideChatRefusal(`${SIDE_CHAT_NOT_STARTED}. ${outcome.reason}`);
        }
      }
    } finally {
      setSideChatBusy(false);
    }
  };

  /** Sends what the box holds; `now`, into the turn under way where it can join. */
  const submit = async (now = false) => {
    if (!canSend) return;
    if (tooLong(text) !== null) {
      setLengthRefused(true);
      return;
    }
    // `/side` beats everything else: its text never goes to this thread by mistake.
    const sideChatCommand = menusSource?.sideChat === undefined ? null : parseSideChatCommand(text);
    if (sideChatCommand !== null) {
      await startSideChat(sideChatCommand.prompt);
      return;
    }
    // `/clear` sent alone arms a fresh context instead of being sent (t3's `useComposerSend`).
    if (freshAvailable && attachments.length === 0 && isClearComposerCommand(text)) {
      changeDraft((current) => armedFresh(typed('')(current)));
      return;
    }
    // A worktree chosen that the app could not describe is never sent as the current checkout.
    if (checkoutProblem(checkout, facts.firstMessage) !== null) {
      setCheckoutRefused(true);
      return;
    }
    // The same text and attachments again, unconfirmed, are the same message: the very command,
    // its ids included.
    const sending =
      resending && draft.unconfirmed !== null ? draft.unconfirmed : messageFor(text, now);
    // This view's own `changeDraft`: the draft the message was sent from, even once unmounted.
    const settle = changeDraft;
    settle(sent(sending));
    const outcome = await message.send({ type: 'send-message', input: sending.command });
    if (outcome.sent) {
      settle(confirmed(sending));
      // The agent reloads its skills on these; the menus' list of them is kept apart (t3).
      if (isSkillReloadCommand(sending.text)) menusSource?.reloadCatalog?.();
    } else if (outcome.reason !== null) {
      settle(
        refused(
          sending,
          outcome.reason,
          outcome.reason === TURN_TAKES_NO_MESSAGE && sending.command.dispatchMode === 'steer',
        ),
      );
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit();
    focusBox();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // The input method's Enter picks a character; it sends nothing.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    // An Enter held down sends once, and picks once. One held since before the box had the
    // keyboard, by the press that brought it here, neither sends nor picks.
    if (event.key === 'Enter' && !event.shiftKey && event.repeat) {
      event.preventDefault();
      return;
    }
    // An open menu's keys are the menu's: move, pick, or dismiss it.
    if (menus.onKeyDown(event)) {
      event.preventDefault();
      return;
    }
    if (event.key === 'Enter' && isNowModifier(event) && (event.shiftKey || !hasContent)) {
      const next = facts.queued[0];
      if (next !== undefined && next.sendNow !== null) {
        event.preventDefault();
        if (!event.repeat) sendNow.send(next);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit(isNowModifier(event));
    }
  };

  const interrupt = () => {
    if (projection === null) return;
    void stop.send({
      type: 'interrupt',
      input: { threadId, projection, commandId: newCommandId() },
    });
  };

  /** Lets the queue a stop held go now (`queue.resume`): its messages run in order. */
  const runQueueNow = () => {
    void resume.send({ type: 'resume-queue', input: { threadId, commandId: newCommandId() } });
  };

  const refusal = draft.unconfirmed?.reason ?? null;
  // An approval's answer goes to the approval; the armed session waits for the next message.
  const freshBanner =
    draft.freshContext === true &&
    freshAvailable &&
    !facts.requests.some((request) => request.kind === 'approval');

  return (
    <div className="consola-conversation cui-composer" data-composer="live">
      {facts.requests.map((request) => (
        <Removable
          className="cui-composer-removable"
          key={request.item.requestId}
          onRemovedWithFocus={focusBox}
        >
          <RequestCard
            onQuestionDraftsChange={onQuestionDraftsChange}
            questionDrafts={questionDrafts}
            request={request}
            runCommand={runCommand}
            threadId={threadId}
          />
        </Removable>
      ))}
      {freshBanner ? (
        <section aria-label="Fresh session" className="cui-composer-fresh" role="status">
          <div className="cui-composer-fresh-text">
            <strong>{FRESH_SESSION_TITLE}</strong>
            <span>{FRESH_SESSION_DESCRIPTION}</span>
          </div>
          <Button
            color="gray"
            onClick={() => {
              changeDraft(disarmedFresh);
              focusBox();
            }}
            size="1"
            type="button"
            variant="soft"
          >
            {KEEP_SESSION_WORDS}
          </Button>
        </section>
      ) : null}
      {facts.queued.length === 0 ? null : (
        <section aria-label="Queued messages" className="cui-composer-queue">
          {/* Each row says its place, so only a queue that waits on the person needs more words. */}
          <div className={facts.queueHeld ? 'cui-composer-queue-head' : 'cui-visually-hidden'}>
            <div className="cui-composer-queue-words">
              {queueHeading(facts.queued.length, facts.queueHeld)}
            </div>
            {facts.queueHeld ? (
              <Removable className="cui-composer-run-now" onRemovedWithFocus={focusBox}>
                <Button
                  {...unavailable(resume.busy)}
                  className="cui-composer-queue-run"
                  onClick={runQueueNow}
                  size="1"
                  type="button"
                  variant="soft"
                >
                  Run now
                </Button>
              </Removable>
            ) : null}
          </div>
          {resume.error === null ? null : (
            <div className="cui-composer-error" role="alert">
              {resume.error}
            </div>
          )}
          <ol className="cui-composer-queued">
            {facts.queued.map((queued, index) => (
              <QueuedRow
                activeRunId={facts.activeRunId}
                alone={facts.queued.length === 1}
                key={queued.runId}
                keys={keys}
                onRemovedWithFocus={focusBox}
                position={index}
                queued={queued}
                runCommand={runCommand}
                sendNow={sendNow}
                threadId={threadId}
              />
            ))}
          </ol>
        </section>
      )}
      <form
        {...(area === null ? ownDropHandlers : {})}
        aria-busy={busy}
        className="cui-composer-form"
        onSubmit={onSubmit}
        ref={form}
      >
        {worktreeSetup === null || worktreeSetupShown(worktreeSetup) === null ? null : (
          <WorktreeSetupCard onGoneWithFocus={focusBox} setup={worktreeSetup} />
        )}
        {usageLimit === null ? null : (
          <UsageLimitBanner limit={usageLimit} onGoneWithFocus={focusBox} />
        )}
        <div className="cui-composer-card" data-dragging-files={filesOver ? '' : undefined}>
          {filesOver ? (
            <div aria-hidden="true" className="cui-composer-drop">
              <span className="cui-composer-drop-pill">
                <PaperclipIcon />
                {DROP_FILES_WORDS}
              </span>
            </div>
          ) : null}
          <ComposerMenu menus={menus} />
          {allowAttachments ? (
            <ComposerAttachments
              attachments={attachments}
              busy={message.busy}
              onRemove={(attachment) => {
                changeDraft(detached(attachment.uploadId));
                setAttachRefusal(null);
                focusBox();
              }}
            />
          ) : null}
          <div className="cui-composer-field">
            <ComposerChips scroller={chipsScroller} text={draft.text} />
            <textarea
              aria-activedescendant={menus.optionId}
              aria-controls={menus.shown && menus.menu.items.length > 0 ? menus.listId : undefined}
              aria-describedby={hintId}
              aria-label={ariaLabel}
              className="cui-composer-input"
              onChange={(event) => {
                const { value, selectionStart } = event.currentTarget;
                changeDraft(typed(value));
                setLengthRefused(false);
                setCheckoutRefused(false);
                setSideChatRefusal(null);
                menus.edited(value, selectionStart);
              }}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              onScroll={(event) => {
                if (chipsScroller.current !== null) {
                  chipsScroller.current.scrollTop = event.currentTarget.scrollTop;
                }
              }}
              onSelect={(event) => {
                menus.caretMoved(event.currentTarget.value, event.currentTarget.selectionStart);
              }}
              placeholder={composerPlaceholder({
                running: facts.running,
                menus: menusSource !== undefined,
                files: menusSource?.searchPaths !== undefined,
              })}
              readOnly={busy}
              ref={box}
              rows={2}
              value={draft.text}
            />
          </div>
          <span className="cui-visually-hidden" id={hintId}>
            {facts.canSteer ? `${KEYS_HINT} ${SEND_NOW_HINT}` : KEYS_HINT}
          </span>
          {/* Always on the page while live, so what the usage-limit strip says is announced. */}
          <span className="cui-visually-hidden" role="status">
            {usageLimit === null ? '' : usageLimitAnnouncement(usageLimit, mountedAt)}
          </span>
          {/* Always on the page while live, so what the worktree setup card says is announced. */}
          <span className="cui-visually-hidden" role="status">
            {worktreeSetupAnnouncement(worktreeSetup)}
          </span>
          {refusal === null && lengthProblem === null && placeProblem === null ? null : (
            <div className="cui-composer-error" role="alert">
              {lengthProblem ?? placeProblem ?? refusal}
            </div>
          )}
          {attachRefusal === null ? null : (
            <div className="cui-composer-error" role="alert">
              {attachRefusal}
            </div>
          )}
          {sideChatRefusal === null ? null : (
            <div className="cui-composer-error" role="alert">
              {sideChatRefusal}
            </div>
          )}
          {stop.error === null ? null : (
            <div className="cui-composer-error" role="alert">
              {stop.error}
            </div>
          )}
          <div className="cui-composer-actions">
            {allowAttachments ? (
              <>
                <input
                  className="cui-composer-picker"
                  hidden
                  multiple
                  onChange={(event) => {
                    attach(Array.from(event.currentTarget.files ?? []));
                    // The same file picked again is a change too.
                    event.currentTarget.value = '';
                  }}
                  ref={picker}
                  tabIndex={-1}
                  type="file"
                />
                <ActionButton
                  {...unavailable(message.busy)}
                  className="cui-composer-attach"
                  color="gray"
                  label="Attach"
                  onClick={() => {
                    if (!message.busy) picker.current?.click();
                  }}
                  variant="ghost"
                >
                  <PaperclipIcon />
                </ActionButton>
              </>
            ) : null}
            {controls === undefined ? null : (
              <ComposerModelPickerContext.Provider value={modelPickerOpener}>
                <div className="cui-composer-controls">{controls}</div>
              </ComposerModelPickerContext.Provider>
            )}
            {/* While a turn runs, the box's Queue shows only once there is something to queue. */}
            {facts.running && !hasContent ? null : (
              <Removable className="cui-composer-submit" onRemovedWithFocus={focusBox}>
                <ActionButton
                  {...unavailable(!canSend)}
                  className="cui-composer-action"
                  label={submitName}
                  tip={
                    submitName === 'Queue' && facts.canSteer
                      ? `Queue (${sendNowKeys(keys).now} sends it now)`
                      : undefined
                  }
                  type="submit"
                >
                  {submitName === 'Queue' ? <QueueIcon /> : <ArrowUpIcon />}
                </ActionButton>
              </Removable>
            )}
            {facts.running ? (
              <Removable className="cui-composer-stop" onRemovedWithFocus={focusBox}>
                <ActionButton
                  {...unavailable(stop.busy)}
                  className="cui-composer-action"
                  color="red"
                  label="Stop"
                  onClick={interrupt}
                >
                  <StopIcon />
                </ActionButton>
              </Removable>
            ) : null}
          </div>
        </div>
        {strip === null ? null : <CheckoutStrip checkout={strip} />}
      </form>
    </div>
  );
}
