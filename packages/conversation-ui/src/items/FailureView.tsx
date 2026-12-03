/**
 * A failure, as the timeline says it: what happened in plain words, one sentence of what to do,
 * and the moves the person has, with the provider's own words and code folded away. Only the icon
 * carries a colour.
 *
 * - **Current or history.** The failure that ended the thread's latest run is the one that stands
 *   in the way (`currentFailure`): it is drawn in full, and offers the way on. Any other is
 *   history, one muted line.
 * - **Signed out.** With the app's sign-in (`ConversationSignIn`), the row signs in and sends the
 *   message again in place, each on the person's press and never by itself. Where the sign-in
 *   stands is the app's, so the row can be drawn again (the list is virtualized) and lose nothing.
 *   Its padlock opens as the person comes back in: the one thing here that moves, and only on a
 *   change the row saw.
 * - **The keyboard** stays on the row's main button as its words change from one step to the next.
 *   A press that lands just as they change counts for neither step (`PRESS_GUARD_MS`). A button
 *   that goes with the keyboard on it hands it to the next one, or to the list, never to the page.
 * - **A screen reader** is told a failure that stands in the way once, as it first comes, and each
 *   step of a sign-in, politely.
 */
import type { RunId } from '@consola/conversation';
import { isProviderSignedOut } from '@consola/conversation';
import { Button } from '@radix-ui/themes';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import { GaugeFullIcon } from '../composer/icons.tsx';
import { refusalText } from '../composer/runner.ts';
import { unavailable } from '../composer/unavailable.ts';
import { resetClockWords } from '../composer/usageLimit.ts';
import { useConversationView } from '../context.ts';
import { failureText, mayTryAgain, UNNAMED_AGENT } from './failure.ts';
import { FailureIcon, PadlockIcon } from './icons.tsx';
import type { ItemOf } from './messages.tsx';
import { Disclosure, ItemRow, Preformatted } from './parts.tsx';
import type { ConversationSignIn, ConversationSignInState } from './signIn.ts';

type Failure = ItemOf<'error'>['failure'];

/** How long after a step changes a press still counts as meant for the step before. */
export const PRESS_GUARD_MS = 400;

const TITLES: Record<Failure['class'], string> = {
  usage_limit: 'Usage limit reached',
  provider_error: 'The agent failed',
  transport_error: 'The connection to the agent failed',
  permission_error: 'Not allowed',
  validation_error: 'Refused',
  unknown: 'Something went wrong',
};

/** What the icon's colour says: a real failure, something the person can fix, or that it is fixed. */
type Tone = 'danger' | 'warning' | 'success';

function FailureMessage({ message }: { readonly message: string }) {
  return (
    <>
      {failureText(message).map((piece, index) =>
        piece.code ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text, in its order
          <code key={index}>{piece.text}</code>
        ) : (
          piece.text
        ),
      )}
    </>
  );
}

/** The provider's own words, kept whole for whoever has to look further. */
function FailureDetails({
  message,
  code,
  children,
}: {
  readonly message: string | null;
  readonly code: string | null;
  readonly children?: ReactNode;
}) {
  if (message === null && code === null) return null;
  return (
    <Disclosure summary="Details">
      {message === null ? null : (
        <p className="cui-failure-message">
          <FailureMessage message={message} />
        </p>
      )}
      {code === null ? null : <Preformatted text={code} />}
      {children}
    </Disclosure>
  );
}

function FailureRow({
  item,
  tone,
  icon,
  title,
  line,
  children,
  actions,
  role,
  unlocked,
}: {
  readonly item: ItemOf<'error'>;
  readonly tone: Tone;
  readonly icon: ReactNode;
  readonly title: string;
  readonly line?: ReactNode;
  readonly children?: ReactNode;
  readonly actions?: ReactNode;
  readonly role?: 'alert' | undefined;
  /** Whether the padlock is open; undefined for a row that has none. */
  readonly unlocked?: boolean | undefined;
}) {
  return (
    <ItemRow kind={item.type} status={item.status} tone={tone === 'danger' ? 'danger' : 'warning'}>
      <div className="cui-failure" data-unlocked={unlocked} data-tone={tone} role={role}>
        <span className="cui-notice-icon">{icon}</span>
        <div className="cui-failure-body">
          <div className="cui-failure-columns">
            <div className="cui-failure-words">
              <div className="cui-failure-title">{title}</div>
              {line === undefined ? null : <div className="cui-failure-line">{line}</div>}
            </div>
            {actions}
          </div>
          {children}
        </div>
      </div>
    </ItemRow>
  );
}

/** Rows drawn already in this page: a row drawn again as the list scrolls is no new alert. */
const alerted = new Set<string>();

/** `alert` for the first time this failure stands in the way, so it is read once. */
function useAlertOnce(item: ItemOf<'error'>, current: boolean): 'alert' | undefined {
  const key = `${item.threadId}:${item.id}`;
  const [first] = useState(() => !alerted.has(key));
  useEffect(() => {
    if (current) alerted.add(key);
  }, [current, key]);
  return current && first ? 'alert' : undefined;
}

/** Hands the keyboard on when what holds it goes: to `to` if it is still drawn, else to the list. */
function useKeyboardHandover(
  node: RefObject<HTMLElement | null>,
  to?: RefObject<HTMLElement | null>,
): void {
  useLayoutEffect(() => {
    const element = node.current;
    const timeline = element?.closest<HTMLElement>('.cui-timeline');
    return () => {
      // Run before React takes the element off the page.
      if (element?.contains(element.ownerDocument.activeElement) !== true) return;
      const next = to?.current;
      if (next?.isConnected === true) next.focus();
      else timeline?.focus({ preventScroll: true });
    };
  }, [node, to]);
}

interface TryAgain {
  readonly busy: boolean;
  readonly refusal: string | null;
  readonly run: () => void;
}

/** Sends the failed run's message again, once: the words of a refusal, until the next try. */
function useTryAgain(runId: RunId, onTryAgain: ((runId: RunId) => Promise<void>) | undefined) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  // A second press before the first has re-rendered must not send twice.
  const inFlight = useRef(false);
  if (onTryAgain === undefined) return null;
  const run = () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setRefusal(null);
    // Once taken it stays busy: the run it started makes this row history.
    onTryAgain(runId).catch((failure: unknown) => {
      inFlight.current = false;
      setBusy(false);
      setRefusal(refusalText(failure));
    });
  };
  return { busy, refusal, run } satisfies TryAgain;
}

/** Names what it sends: beside a sign-in, "try again" reads as signing in again. */
const RESEND = 'Resend message';
const SENDING = 'Sending…';

function Refusal({ tryAgain }: { readonly tryAgain: TryAgain | null }) {
  if (tryAgain === null || tryAgain.refusal === null) return null;
  return (
    <div className="cui-failure-refusal" role="alert">
      {tryAgain.refusal}
    </div>
  );
}

/**
 * For a person who signed in somewhere else, beside the command that does it. Folded away, so Sign
 * in is the one move in sight.
 */
function ResendAside({
  tryAgain,
  main,
}: {
  readonly tryAgain: TryAgain;
  readonly main: RefObject<HTMLButtonElement | null>;
}) {
  const node = useRef<HTMLButtonElement>(null);
  useKeyboardHandover(node, main);
  return (
    <div className="cui-failure-aside">
      <span>Already signed in?</span>
      <Button
        {...unavailable(tryAgain.busy)}
        color="gray"
        onClick={tryAgain.run}
        ref={node}
        size="1"
        type="button"
        variant="soft"
      >
        {tryAgain.busy ? SENDING : RESEND}
      </Button>
    </div>
  );
}

interface SignInWords {
  readonly title: string;
  readonly line: string;
}

function signInWords(signIn: ConversationSignIn, state: ConversationSignInState): SignInWords {
  switch (state.phase) {
    case 'waiting':
      return {
        title: 'Finish signing in',
        line: 'Your browser has the sign-in page. This updates when you’re done.',
      };
    case 'signed_in':
      return {
        title: 'You’re signed in',
        line:
          state.account === undefined ? 'Your message is ready to resend.' : `as ${state.account}`,
      };
    case 'failed':
      return { title: `${signIn.agent} is signed out`, line: state.words };
    case 'signed_out':
      return {
        title: `${signIn.agent} is signed out`,
        line:
          signIn.profile === undefined || signIn.profile === signIn.agent
            ? 'Sign in, then resend your message.'
            : `Sign in to the ${signIn.profile} profile, then resend your message.`,
      };
  }
}

/** A signed-out agent the person can sign in from here: each step of it, in one row. */
function SignInFailureView({
  item,
  runId,
  signIn,
  role,
}: {
  readonly item: ItemOf<'error'>;
  readonly runId: RunId;
  readonly signIn: ConversationSignIn;
  readonly role: 'alert' | undefined;
}) {
  const { onTryAgain } = useConversationView();
  const tryAgain = useTryAgain(runId, onTryAgain);
  const main = useRef<HTMLButtonElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  useKeyboardHandover(actions);
  const { state } = signIn;
  const { phase } = state;

  const changedAt = useRef(0);
  const drawn = useRef(phase);
  useLayoutEffect(() => {
    if (drawn.current === phase) return;
    drawn.current = phase;
    changedAt.current = Date.now();
  }, [phase]);

  const { title, line } = signInWords(signIn, state);
  const signedIn = phase === 'signed_in';
  const sending = signedIn && tryAgain?.busy === true;
  const press = () => {
    if (Date.now() - changedAt.current < PRESS_GUARD_MS) return;
    if (phase === 'waiting') signIn.cancel();
    else if (phase === 'signed_in') tryAgain?.run();
    else signIn.start();
  };
  const label =
    phase === 'waiting' ? 'Cancel' : signedIn ? (sending ? SENDING : RESEND) : 'Sign in';
  // Signed in with no way to send from here, there is nothing left to press.
  const hasMain = !signedIn || tryAgain !== null;

  return (
    <FailureRow
      actions={
        hasMain ? (
          <div className="cui-failure-actions" ref={actions}>
            <Button
              {...unavailable(sending)}
              {...(phase === 'waiting' ? { color: 'gray' } : {})}
              onClick={press}
              ref={main}
              size="1"
              type="button"
              variant={signedIn ? 'solid' : 'soft'}
            >
              {label}
            </Button>
          </div>
        ) : null
      }
      icon={
        <span className="cui-lock" data-phase={phase}>
          <PadlockIcon />
        </span>
      }
      item={item}
      line={line}
      unlocked={signedIn}
      role={role}
      title={title}
      tone={signedIn ? 'success' : 'warning'}
    >
      <Refusal tryAgain={tryAgain} />
      {phase === 'signed_out' || phase === 'failed' ? (
        <FailureDetails code={item.failure.code} message={item.failure.message}>
          {tryAgain === null ? null : <ResendAside main={main} tryAgain={tryAgain} />}
        </FailureDetails>
      ) : null}
      <SignInStatus words={`${title}. ${line}`} />
    </FailureRow>
  );
}

/** Tells a screen reader each step after the first, which the row's alert already said. */
function SignInStatus({ words }: { readonly words: string }) {
  const [first] = useState(words);
  return (
    <div aria-live="polite" className="cui-visually-hidden">
      {words === first ? '' : words}
    </div>
  );
}

/** Any other failure that stands in the way. */
function CurrentFailureView({
  item,
  runId,
  agent,
  role,
}: {
  readonly item: ItemOf<'error'>;
  readonly runId: RunId | null;
  readonly agent: string;
  readonly role: 'alert' | undefined;
}) {
  const { onTryAgain } = useConversationView();
  const { failure } = item;
  const offered = runId !== null && mayTryAgain(failure);
  const signedOut = isProviderSignedOut(failure);
  const limit = failure.class === 'usage_limit';
  return (
    <FailureRow
      actions={offered && onTryAgain !== undefined ? <TryAgainAction runId={runId} /> : null}
      icon={signedOut ? <PadlockIcon /> : limit ? <GaugeFullIcon /> : <FailureIcon />}
      item={item}
      line={
        <FailureMessage
          message={signedOut ? withoutTitle(failure.message, agent) : failure.message}
        />
      }
      unlocked={signedOut ? false : undefined}
      role={limit ? undefined : role}
      title={signedOut ? `${agent} is signed out` : TITLES[failure.class]}
      tone={signedOut || limit ? 'warning' : 'danger'}
    >
      <FailureFacts item={item} />
      <FailureDetails
        code={limit || signedOut || failure.code === 'unknown' ? null : failure.code}
        message={null}
      />
    </FailureRow>
  );
}

/** A host's message that opens with what the title already says, less that sentence. */
function withoutTitle(message: string, agent: string): string {
  const title = `${agent} is signed out. `;
  return message.startsWith(title) ? message.slice(title.length) : message;
}

function TryAgainAction({ runId }: { readonly runId: RunId }) {
  const { onTryAgain } = useConversationView();
  const tryAgain = useTryAgain(runId, onTryAgain);
  const actions = useRef<HTMLDivElement>(null);
  useKeyboardHandover(actions);
  if (tryAgain === null) return null;
  return (
    <div className="cui-failure-actions" ref={actions}>
      <Button
        {...unavailable(tryAgain.busy)}
        onClick={tryAgain.run}
        size="1"
        type="button"
        variant="soft"
      >
        {tryAgain.busy ? SENDING : RESEND}
      </Button>
      <Refusal tryAgain={tryAgain} />
    </div>
  );
}

/** When a limit resets, and how a provider's own retries stand. */
function FailureFacts({ item }: { readonly item: ItemOf<'error'> }) {
  const { failure, retry } = item;
  const [mountedAt] = useState(() => Date.now());
  const reset =
    failure.resetAt === undefined || failure.resetAt === null
      ? null
      : resetWords(failure.resetAt, mountedAt);
  return (
    <>
      {retry === undefined ? null : (
        <div className="cui-item-detail">{retryWords(item.status, retry)}</div>
      )}
      {reset === null ? null : <div className="cui-item-detail">Resets at {reset}</div>}
    </>
  );
}

function resetWords(resetAt: string, now: number): string {
  const parsed = Date.parse(resetAt);
  if (!Number.isFinite(parsed)) return resetAt;
  const clock = resetClockWords(parsed, now);
  return clock === '' ? resetAt : clock;
}

function retryWords(
  status: ItemOf<'error'>['status'],
  retry: NonNullable<ItemOf<'error'>['retry']>,
): string {
  if (status === 'running') {
    return retry.maxAttempts === null
      ? `Retrying (attempt ${retry.attempt})`
      : `Retrying (attempt ${retry.attempt} of ${retry.maxAttempts})`;
  }
  const times = retry.attempt === 1 ? 'once' : `${retry.attempt} times`;
  return status === 'completed' ? `Recovered after retrying ${times}` : `Retried ${times}`;
}

/** A failure the thread has moved past: one line, with the rest behind it. */
function PastFailureView({
  item,
  agent,
}: {
  readonly item: ItemOf<'error'>;
  readonly agent: string;
}) {
  const { failure } = item;
  const signedOut = isProviderSignedOut(failure);
  const recovered = item.status === 'completed';
  const words = signedOut
    ? `${agent} was signed out`
    : recovered
      ? 'The agent had a problem and recovered'
      : TITLES[failure.class];
  return (
    <ItemRow kind={item.type} status={item.status}>
      <div className="cui-notice cui-failure-past" data-level="info">
        <span className="cui-notice-icon">
          {signedOut ? (
            <PadlockIcon />
          ) : failure.class === 'usage_limit' ? (
            <GaugeFullIcon />
          ) : (
            <FailureIcon />
          )}
        </span>
        <div className="cui-notice-text">
          {signedOut ? (
            words
          ) : (
            <Disclosure summary={words}>
              <p className="cui-failure-message">
                <FailureMessage message={failure.message} />
              </p>
              <FailureFacts item={item} />
              {failure.code === null || failure.class === 'usage_limit' ? null : (
                <Preformatted text={failure.code} />
              )}
            </Disclosure>
          )}
        </div>
      </div>
    </ItemRow>
  );
}

export function ErrorView({ item }: { readonly item: ItemOf<'error'> }) {
  const { currentFailure, signIn } = useConversationView();
  // Drawn alone (no timeline around it), a failure is taken as standing.
  const alone = currentFailure === undefined;
  const mine = currentFailure?.itemId === item.id ? currentFailure : null;
  const standing =
    item.status === 'running' || (item.status === 'failed' && (alone || mine !== null));
  const role = useAlertOnce(item, standing && item.status === 'failed');
  const agent = signIn?.agent ?? mine?.agent ?? UNNAMED_AGENT;
  if (!standing) return <PastFailureView agent={agent} item={item} />;
  if (mine !== null && signIn !== undefined && isProviderSignedOut(item.failure)) {
    return <SignInFailureView item={item} role={role} runId={mine.runId} signIn={signIn} />;
  }
  return <CurrentFailureView agent={agent} item={item} role={role} runId={mine?.runId ?? null} />;
}
