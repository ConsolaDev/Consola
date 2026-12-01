/**
 * The strip a conversation's composer wears while its harness is stopped on its usage limit, as
 * t3's chat drew it: attached to the top of the message box like a tab, a little narrower than
 * the box, in a dim amber over a dark page and a warm grey over a light one, its gauge amber. A
 * gauge read to the full, "Usage limit reached", when the limit resets and how long until then,
 * counted down by the minute; on the right, the app's choices ("Resume at reset", "Snooze until
 * reset"), each a quiet text button.
 *
 * - **The app's facts.** Whether the limit holds, when it resets and which choices there are come
 *   from the app (`ComposerUsageLimit`): the desktop asks the harness's own CLI. With no reset
 *   time it says so and offers no choice that waits for one; once the reset has come, it offers
 *   none either, and waits for the app to take the strip away.
 * - **Calm.** It comes in once, rising a few pixels from behind the box as it fades in, and the
 *   needle settles against the end of its dial; with reduced motion asked for, it is simply there.
 *   The countdown changes once a minute, never by the second.
 * - **The keyboard.** It takes none as it comes. Its buttons come before the box in the keyboard's
 *   order, as they are drawn. A press keeps the keyboard on its button, whose words change once
 *   the app has it; while the app has it, the button is `aria-disabled` (never `disabled`, which
 *   drops the keyboard). When the strip goes with the keyboard in it, the keyboard goes to the box.
 * - **A screen reader** is told what it says once, politely, by the composer's own status region
 *   (`usageLimitAnnouncement`), never the countdown.
 */
import { Button } from '@radix-ui/themes';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { GaugeFullIcon } from './icons.tsx';
import { unavailable } from './unavailable.ts';
import type { ComposerUsageLimit, ComposerUsageLimitChoice } from './usageLimit.ts';
import {
  CANCEL_AUTO_RESUME,
  nextTick,
  RESUME_AT_RESET,
  SNOOZE_UNTIL_RESET,
  USAGE_LIMIT_TITLE,
  usageLimitLine,
  WAKE_NOW,
} from './usageLimit.ts';

/** The time now, read again whenever the countdown would read differently. */
function useNowFor(resetsAt: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const at = nextTick(resetsAt, now);
    if (at === null) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, at - Date.now()));
    return () => clearTimeout(timer);
  }, [resetsAt, now]);
  return now;
}

/** What a refusal says, in the app's words, else a sentence of the view's own. */
function refusalWords(error: unknown): string {
  const message = error instanceof Error ? error.message.trim() : '';
  return message === '' ? 'That did not change, and no reason was given.' : message;
}

export function UsageLimitBanner({
  limit,
  onGoneWithFocus,
}: {
  readonly limit: ComposerUsageLimit;
  /** Moves the keyboard to the box when the strip goes with the keyboard in it. Keep it stable. */
  readonly onGoneWithFocus: () => void;
}) {
  const now = useNowFor(limit.resetsAt);
  const [pending, setPending] = useState<'resume' | 'snooze' | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const node = useRef<HTMLElement>(null);
  // Run as the strip's layout effect is cleaned up, before React takes it off the page.
  useLayoutEffect(() => {
    const element = node.current;
    return () => {
      if (element?.contains(element.ownerDocument.activeElement) === true) onGoneWithFocus();
    };
  }, [onGoneWithFocus]);

  const { lead, clock, until } = usageLimitLine(limit, now);
  // Choices wait for the reset, so with none known, or once it has come, there are none.
  const ahead = limit.resetsAt !== null && limit.resetsAt > now;

  const choose = (which: 'resume' | 'snooze', choice: ComposerUsageLimitChoice) => {
    if (pending !== null) return;
    setPending(which);
    setRefusal(null);
    choice.change(!choice.on).then(
      () => setPending(null),
      (error: unknown) => {
        setPending(null);
        setRefusal(refusalWords(error));
      },
    );
  };

  const choiceButton = (
    which: 'resume' | 'snooze',
    choice: ComposerUsageLimitChoice | undefined,
    words: { readonly off: string; readonly on: string },
  ) =>
    choice === undefined || !ahead ? null : (
      <Button
        {...unavailable(pending !== null)}
        className="cui-usage-limit-choice"
        color="gray"
        data-choice={which}
        onClick={() => choose(which, choice)}
        size="1"
        type="button"
        variant="ghost"
      >
        {choice.on ? words.on : words.off}
      </Button>
    );

  const resume = choiceButton('resume', limit.resume, {
    off: RESUME_AT_RESET,
    on: CANCEL_AUTO_RESUME,
  });
  const snooze = choiceButton('snooze', limit.snooze, { off: SNOOZE_UNTIL_RESET, on: WAKE_NOW });

  return (
    <section aria-label="Usage limit" className="cui-usage-limit" ref={node}>
      <div className="cui-usage-limit-row">
        <span className="cui-usage-limit-gauge">
          <GaugeFullIcon />
        </span>
        <p className="cui-usage-limit-text">
          <strong className="cui-usage-limit-title">{USAGE_LIMIT_TITLE}</strong>
          <span className="cui-usage-limit-line">
            {lead}
            {clock === null ? null : (
              <>
                {' '}
                <time dateTime={new Date(limit.resetsAt ?? now).toISOString()}>{clock}</time>
              </>
            )}
            {until === null ? null : (
              <span aria-hidden="true" className="cui-usage-limit-until">
                {' · '}
                {until}
              </span>
            )}
          </span>
        </p>
        {resume === null && snooze === null ? null : (
          <div className="cui-usage-limit-choices">
            {resume}
            {snooze}
          </div>
        )}
      </div>
      {refusal === null ? null : (
        <div className="cui-usage-limit-refusal" role="alert">
          {refusal}
        </div>
      )}
    </section>
  );
}
