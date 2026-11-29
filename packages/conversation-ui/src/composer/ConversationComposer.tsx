/**
 * Where the person writes, below the timeline: it sends a message, queues one while a turn runs,
 * stops a running turn, and answers what a turn waits on (an approval, an agent's questions), each
 * as one of `conversation-client`'s commands through the runner the app hands in (`runner.ts`). It
 * opens no connection, and the host checks every command again: one it does not offer is refused,
 * and the composer shows the host's words.
 *
 * - **Keys.** Enter sends, Shift+Enter breaks the line, and Enter while an input method composes
 *   a character is the method's, as the desktop's prompt composer reads them.
 * - **The keyboard.** It never takes the keyboard as it mounts unless the app says the person asked
 *   (`autoFocus`). When something the keyboard is on goes away (Stop once the turn ends, a request
 *   once it is answered), the keyboard moves to the message box rather than to the page.
 * - **Text.** The person's message is sent as the text they typed, in a `<textarea>`: it is never
 *   read or drawn as HTML.
 * - **Ids.** Each message and command id is the composer's own (`ids.ts`). A message that was not
 *   confirmed (the host refused it, or did not answer within 60 seconds) stays in the box with the
 *   reason, and sending it again unchanged sends the same command and message ids, so a message
 *   the host did take runs once; an edit makes it a new message.
 * - **Ended.** A conversation whose session has ended, or one read from its stored record, shows
 *   no composer, only a line saying so.
 * - **Not offered here:** attachments (the host stores none, and a message's images inside one
 *   socket frame would pass the frame's limit: they need an upload path of their own), `@`
 *   mentions of models or threads (a session's host serves its one thread, and a model picker is
 *   the app's), and steering a running turn.
 */
import type {
  ModelSelection,
  OrchestrationV2ThreadProjection,
  ThreadId,
} from '@consola/conversation';
import type { StartThreadTurnInput } from '@consola/conversation-client/operations';
import type { ConversationPhase } from '@consola/conversation-client/state/conversation';
import type { ConversationThreadStatus } from '@consola/conversation-client/state/thread';
import { resolveComposerDispatchMode } from '@consola/conversation-client/state/composer-dispatch';
import { Button } from '@radix-ui/themes';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, ReactNode, RefObject } from 'react';

import { composerFacts } from './facts.ts';
import type { PendingRequest } from './facts.ts';
import { newCommandId, newMessageId } from './ids.ts';
import { ApprovalCard, QuestionsCard } from './RequestCards.tsx';
import type { ComposerCommandRunner } from './runner.ts';
import { useCommand } from './runner.ts';

/** What the line says where a conversation that has ended would have its composer. */
export const ENDED_LINE =
  'This conversation has ended: it can be read, but it takes no more messages.';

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
  /** Takes the keyboard as it mounts. Only when the person asked for it (a new conversation). */
  readonly autoFocus?: boolean | undefined;
  /** The message box's name for a screen reader. */
  readonly 'aria-label'?: string | undefined;
}

/** A message the composer sent, kept with its ids until the host confirms it. */
interface Outgoing {
  readonly text: string;
  readonly input: StartThreadTurnInput;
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

function RequestCard({
  request,
  threadId,
  runCommand,
}: {
  readonly request: PendingRequest;
  readonly threadId: ThreadId;
  readonly runCommand: ComposerCommandRunner;
}) {
  return request.kind === 'approval' ? (
    <ApprovalCard request={request} runCommand={runCommand} threadId={threadId} />
  ) : (
    <QuestionsCard request={request} runCommand={runCommand} threadId={threadId} />
  );
}

export function ConversationComposer({
  threadId,
  projection,
  phase = 'live',
  status,
  runCommand,
  modelSelection,
  autoFocus = false,
  'aria-label': ariaLabel = 'Message',
}: ConversationComposerProps) {
  const facts = useMemo(() => composerFacts(projection), [projection]);
  const [draft, setDraft] = useState('');
  const [outgoing, setOutgoing] = useState<Outgoing | null>(null);
  const message = useCommand(runCommand);
  const stop = useCommand(runCommand);
  const box = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();
  const focusBox = useCallback(() => box.current?.focus(), []);
  // Read as it mounts only: a later change of `autoFocus` takes nothing.
  const focusOnMount = useRef(autoFocus);

  useEffect(() => {
    // The person asked for the composer: it takes the keyboard once, as it mounts.
    if (focusOnMount.current) box.current?.focus();
  }, []);

  if (phase !== 'live') {
    return (
      <div className="consola-conversation cui-composer" data-composer="ended">
        <p className="cui-composer-ended">{ENDED_LINE}</p>
      </div>
    );
  }

  const ready = projection !== null && status !== 'failed';
  const text = draft.trim();
  const canSend = ready && text.length > 0 && !message.busy;

  /** The message for `text`, as the host will be sent it: new ids, and how it runs now. */
  const messageFor = (body: string): Outgoing => {
    let input: StartThreadTurnInput = {
      threadId,
      commandId: newCommandId(),
      message: { messageId: newMessageId(), role: 'user', text: body, attachments: [] },
      dispatchMode: resolveComposerDispatchMode({
        running: facts.running,
        alternateModifier: false,
        activeTurnDefault: 'queue',
      }),
    };
    if (facts.firstMessage) input = { ...input, titleSeed: body };
    if (modelSelection !== undefined) input = { ...input, modelSelection };
    return { text: body, input };
  };

  const submit = async () => {
    if (!canSend) return;
    // The same text again, unconfirmed, is the same message: the very command, its ids included.
    const sending = outgoing?.text === text ? outgoing : messageFor(text);
    setOutgoing(sending);
    const sent = await message.send({ type: 'send-message', input: sending.input });
    if (!sent) return;
    setOutgoing(null);
    setDraft((current) => (current.trim() === sending.text ? '' : current));
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit();
    focusBox();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // The input method's Enter picks a character; it sends nothing.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  };

  const interrupt = () => {
    if (projection === null) return;
    void stop.send({
      type: 'interrupt',
      input: { threadId, projection, commandId: newCommandId() },
    });
  };

  return (
    <div className="consola-conversation cui-composer" data-composer="live">
      {facts.requests.map((request) => (
        <Removable
          className="cui-composer-removable"
          key={request.item.requestId}
          onRemovedWithFocus={focusBox}
        >
          <RequestCard request={request} runCommand={runCommand} threadId={threadId} />
        </Removable>
      ))}
      {facts.queued.length === 0 ? null : (
        <section aria-label="Queued messages" className="cui-composer-queue">
          <div className="cui-item-detail">
            {facts.queueHeld
              ? 'Held since the turn was stopped'
              : facts.queued.length === 1
                ? 'Queued for after this turn'
                : `${facts.queued.length} queued for after this turn`}
          </div>
          <ol className="cui-composer-queued">
            {facts.queued.map((item) => (
              <li className="cui-composer-queued-message" key={item.id}>
                {item.text}
              </li>
            ))}
          </ol>
        </section>
      )}
      <form aria-busy={message.busy} className="cui-composer-form" onSubmit={onSubmit}>
        <textarea
          aria-describedby={hintId}
          aria-label={ariaLabel}
          className="cui-composer-input"
          onChange={(event) => {
            setDraft(event.currentTarget.value);
            message.clearError();
          }}
          onKeyDown={onKeyDown}
          placeholder={facts.running ? 'Queue a message for after this turn' : 'Write a message'}
          readOnly={message.busy}
          ref={box}
          rows={2}
          value={draft}
        />
        {message.error === null ? null : (
          <div className="cui-composer-error" role="alert">
            {message.error}
          </div>
        )}
        {stop.error === null ? null : (
          <div className="cui-composer-error" role="alert">
            {stop.error}
          </div>
        )}
        <div className="cui-composer-actions">
          <span className="cui-composer-hint" id={hintId}>
            Enter sends, Shift+Enter starts a new line.
          </span>
          {facts.running ? (
            <Removable className="cui-composer-stop" onRemovedWithFocus={focusBox}>
              <Button
                aria-disabled={stop.busy}
                color="gray"
                onClick={interrupt}
                size="2"
                type="button"
                variant="soft"
              >
                Stop
              </Button>
            </Removable>
          ) : null}
          <Button disabled={!canSend} size="2" type="submit">
            {message.error !== null && outgoing?.text === text
              ? 'Send again'
              : facts.running
                ? 'Queue'
                : 'Send'}
          </Button>
        </div>
      </form>
    </div>
  );
}
