/**
 * The usage-limit strip in a real page: attached to the top of the message box like a tab, a
 * little narrower than it; the title, when the limit resets and how long until then; the app's
 * choices, each pressed once at a time, their words changing once the app has the change; a
 * refusal said in the app's words; nothing offered that waits for a reset with none known, or once
 * it has come; told to a screen reader politely, once, never the countdown; the keyboard never
 * taken, kept on a pressed choice, and handed to the box when the strip goes with it; both
 * appearances read; and no strip where the app hands no limit in, or the conversation ended.
 */
import { useState } from 'react';
import { describe, expect, it } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';

import { recordingRunner, threadWith } from '../testing/composer.ts';
import { FIXTURE_THREAD } from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import type { Appearance } from '../testing/render.tsx';
import { ConversationComposer } from './ConversationComposer.tsx';
import type { ConversationComposerProps } from './ConversationComposer.tsx';
import type { ComposerUsageLimit } from './usageLimit.ts';
import {
  CANCEL_AUTO_RESUME,
  NO_RESET_TIME_WORDS,
  RESUME_AT_RESET,
  SNOOZE_UNTIL_RESET,
  USAGE_LIMIT_TITLE,
  WAKE_NOW,
} from './usageLimit.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const composer = (
  props: Partial<ConversationComposerProps> & Pick<ConversationComposerProps, 'runCommand'>,
) => <ConversationComposer projection={threadWith([])} threadId={FIXTURE_THREAD} {...props} />;

const stripIn = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('section[aria-label="Usage limit"]');
const choicesIn = (container: HTMLElement) =>
  [...(stripIn(container)?.querySelectorAll('button') ?? [])].map((button) => button.textContent);
const choiceNamed = (container: HTMLElement, name: string) =>
  [...(stripIn(container)?.querySelectorAll('button') ?? [])].find(
    (button) => button.textContent === name,
  ) as HTMLButtonElement;
const statusIn = (container: HTMLElement) =>
  container.querySelector('.cui-composer-form [role="status"]')?.textContent ?? null;

/** A choice the app keeps, whose every change waits until the test settles it. */
function heldChoice(on = false) {
  const settles: Array<(failure?: Error) => void> = [];
  const asked: boolean[] = [];
  return {
    asked,
    settle: (index: number, failure?: Error) => settles[index]?.(failure),
    choice: (current: boolean) => ({
      on: current,
      change: (next: boolean) => {
        asked.push(next);
        return new Promise<void>((resolve, reject) => {
          settles.push((failure) => (failure === undefined ? resolve() : reject(failure)));
        });
      },
    }),
    on,
  };
}

/** An app that holds both choices and flips each once the change it asked for settles. */
function App({
  resetsAt,
  failResume = false,
}: {
  readonly resetsAt: number | null;
  readonly failResume?: boolean;
}) {
  const [resume, setResume] = useState(false);
  const [snooze, setSnooze] = useState(false);
  const limit: ComposerUsageLimit = {
    resetsAt,
    resume: {
      on: resume,
      change: async (next) => {
        if (failResume) throw new Error('The conversation is not open on the machine host.');
        setResume(next);
      },
    },
    snooze: { on: snooze, change: async (next) => setSnooze(next) },
  };
  return composer({ runCommand: recordingRunner().run, usageLimit: limit });
}

describe('the usage-limit strip', () => {
  it('sits on the box like a tab, a little narrower, and says when the limit resets and how long until then', async () => {
    const resetsAt = Date.now() + 2 * HOUR + 14 * MINUTE + 30_000;
    const { container } = await render(<App resetsAt={resetsAt} />, { height: 400 });
    await frames();
    const strip = stripIn(container);
    expect(strip).not.toBeNull();
    expect(strip?.querySelector('.cui-usage-limit-title')?.textContent).toBe(USAGE_LIMIT_TITLE);
    const line = strip?.querySelector('.cui-usage-limit-line');
    expect(line?.textContent).toMatch(/^Resets at .+ · in 2h 14m$/);
    // The time is a `time` element; the countdown is hidden from a screen reader.
    expect(line?.querySelector('time')?.getAttribute('dateTime')).toBe(
      new Date(resetsAt).toISOString(),
    );
    expect(line?.querySelector('.cui-usage-limit-until')?.getAttribute('aria-hidden')).toBe('true');
    expect(choicesIn(container)).toEqual([RESUME_AT_RESET, SNOOZE_UNTIL_RESET]);

    // It comes in once, rising into place (with no reduced motion asked for), and the needle
    // settles against the end of its dial.
    const animations = (strip as HTMLElement).getAnimations({ subtree: true });
    expect(animations.map((animation) => (animation as CSSAnimation).animationName).sort()).toEqual(
      ['cui-gauge-settle', 'cui-limit-in'],
    );
    await Promise.all(animations.map((animation) => animation.finished));
    // Attached: its bottom on the box's top edge, inset on either side, its top corners round.
    const card = container.querySelector('.cui-composer-card') as HTMLElement;
    const stripBox = (strip as HTMLElement).getBoundingClientRect();
    const cardBox = card.getBoundingClientRect();
    expect(Math.abs(stripBox.bottom - (cardBox.top + 1))).toBeLessThanOrEqual(0.5);
    expect(stripBox.left).toBeGreaterThan(cardBox.left);
    expect(stripBox.right).toBeLessThan(cardBox.right);
    expect(cardBox.width - stripBox.width).toBeGreaterThan(16);
    const style = getComputedStyle(strip as HTMLElement);
    expect(style.borderBottomWidth).toBe('0px');
    expect(Number.parseFloat(style.borderTopLeftRadius)).toBeGreaterThan(0);
    expect(style.borderBottomLeftRadius).toBe('0px');
    // Drawn before the box, so its choices come before the box in the keyboard's order.
    expect(strip?.compareDocumentPosition(card) ?? 0).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('is told to a screen reader politely, once, and never takes the keyboard', async () => {
    const runCommand = recordingRunner().run;
    const resetsAt = Date.now() + 3 * HOUR;
    const { container, rerender } = await render(composer({ runCommand }));
    // The status region is there before the strip comes, so the strip's words are announced.
    expect(statusIn(container)).toBe('');
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    await rerender(composer({ runCommand, usageLimit: { resetsAt } }));
    expect(statusIn(container)).toMatch(/^Usage limit reached\. Resets at .+\.$/);
    expect(statusIn(container)).not.toContain('in 3h');
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('turns a choice on and off with the app, one press at a time, keeping the keyboard on it', async () => {
    const resume = heldChoice();
    const resetsAt = Date.now() + HOUR;
    const limitOf = (on: boolean): ComposerUsageLimit => ({ resetsAt, resume: resume.choice(on) });
    const runCommand = recordingRunner().run;
    const { container, rerender } = await render(
      composer({ runCommand, usageLimit: limitOf(false) }),
    );
    const button = choiceNamed(container, RESUME_AT_RESET);
    await userEvent.click(button);
    expect(resume.asked).toEqual([true]);
    // While the app has it, the choice says it is busy and takes no other press.
    expect(button.getAttribute('aria-disabled')).toBe('true');
    button.click();
    expect(resume.asked).toEqual([true]);
    resume.settle(0);
    await rerender(composer({ runCommand, usageLimit: limitOf(true) }));
    expect(choicesIn(container)).toEqual([CANCEL_AUTO_RESUME]);
    expect(stripIn(container)?.querySelector('.cui-usage-limit-line')?.textContent).toMatch(
      /^Picks up where it left off at .+ · in (59m|1h)$/,
    );
    // The same button, its words changed: the keyboard stayed on it.
    expect(document.activeElement).toBe(choiceNamed(container, CANCEL_AUTO_RESUME));
    expect(choiceNamed(container, CANCEL_AUTO_RESUME).getAttribute('aria-disabled')).toBe('false');
    await userEvent.keyboard('{Enter}');
    expect(resume.asked).toEqual([true, false]);
  });

  it('snoozes until the reset and wakes, through the app', async () => {
    const { container } = await render(<App resetsAt={Date.now() + HOUR} />);
    await userEvent.click(choiceNamed(container, SNOOZE_UNTIL_RESET));
    await expect.poll(() => choicesIn(container)).toEqual([RESUME_AT_RESET, WAKE_NOW]);
    expect(stripIn(container)?.querySelector('.cui-usage-limit-line')?.textContent).toMatch(
      /^Snoozed until it resets at /,
    );
    await userEvent.click(choiceNamed(container, WAKE_NOW));
    await expect.poll(() => choicesIn(container)).toEqual([RESUME_AT_RESET, SNOOZE_UNTIL_RESET]);
  });

  it("says a refusal in the app's words, and the choice is as it was", async () => {
    const { container } = await render(<App failResume resetsAt={Date.now() + HOUR} />);
    await userEvent.click(choiceNamed(container, RESUME_AT_RESET));
    await expect
      .poll(() => stripIn(container)?.querySelector('[role="alert"]')?.textContent)
      .toBe('The conversation is not open on the machine host.');
    expect(choicesIn(container)).toEqual([RESUME_AT_RESET, SNOOZE_UNTIL_RESET]);
  });

  it('offers nothing that waits for a reset with none known, or once it has come', async () => {
    const { container, rerender } = await render(<App resetsAt={null} />);
    expect(stripIn(container)?.querySelector('.cui-usage-limit-line')?.textContent).toBe(
      NO_RESET_TIME_WORDS,
    );
    expect(choicesIn(container)).toEqual([]);
    await rerender(<App resetsAt={Date.now() - 1000} />);
    expect(stripIn(container)?.querySelector('.cui-usage-limit-line')?.textContent).toMatch(
      / · any moment now$/,
    );
    expect(choicesIn(container)).toEqual([]);
  });

  it('counts down as each minute passes, and reads "any moment now" in the last one', async () => {
    // Five seconds of the last minute's margin, so a slow draw under load still reads "in 1m" first.
    const resetsAt = Date.now() + MINUTE + 5000;
    const { container } = await render(<App resetsAt={resetsAt} />);
    const until = () =>
      stripIn(container)?.querySelector('.cui-usage-limit-until')?.textContent ?? '';
    expect(until()).toBe(' · in 1m');
    await expect.poll(() => until(), { timeout: 15_000 }).toBe(' · any moment now');
  });

  it('hands the keyboard to the box when it goes with the keyboard in it', async () => {
    const runCommand = recordingRunner().run;
    const { container, rerender } = await render(
      composer({
        runCommand,
        usageLimit: { resetsAt: Date.now() + HOUR, snooze: heldChoice().choice(false) },
      }),
    );
    choiceNamed(container, SNOOZE_UNTIL_RESET).focus();
    await rerender(composer({ runCommand, usageLimit: null }));
    expect(stripIn(container)).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('textarea'));
    expect(statusIn(container)).toBe('');
  });

  it('draws none without a limit, or once the conversation has ended', async () => {
    const runCommand = recordingRunner().run;
    const { container, rerender } = await render(composer({ runCommand }));
    expect(stripIn(container)).toBeNull();
    await rerender(composer({ runCommand, phase: 'ended', usageLimit: { resetsAt: null } }));
    expect(stripIn(container)).toBeNull();
  });
});

describe('light and dark', () => {
  /** The relative luminance of a computed `rgb()`/`rgba()` colour. */
  const luminance = (color: string) => {
    const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map(Number);
    const channel = (value: number) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };

  const channels = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);

  /** What the eye sees of a colour laid over the page's opaque fill, as `[r, g, b]`. */
  const over = (color: string, page: string) => {
    const [r = 0, g = 0, b = 0, a = 1] = channels(color);
    const [pr = 255, pg = 255, pb = 255] = channels(page);
    return [r * a + pr * (1 - a), g * a + pg * (1 - a), b * a + pb * (1 - a)];
  };

  /**
   * The strip in one appearance, and what its theme names the dim ambers. One theme at a time: the
   * page's `color-scheme`, which the strip's tint follows, is its root theme's.
   */
  const drawnIn = async (appearance: Appearance) => {
    const { container } = await render(<App resetsAt={Date.now() + HOUR} />, { appearance });
    const strip = stripIn(container) as HTMLElement;
    const theme = container.querySelector('.radix-themes') as HTMLElement;
    const token = (name: string) => {
      const probe = document.createElement('div');
      probe.style.backgroundColor = `var(${name})`;
      theme.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    };
    return {
      title: getComputedStyle(strip.querySelector('.cui-usage-limit-title') as HTMLElement).color,
      gauge: getComputedStyle(strip.querySelector('.cui-usage-limit-gauge') as HTMLElement).color,
      fill: getComputedStyle(strip).backgroundColor,
      outline: getComputedStyle(strip).borderTopColor,
      page: getComputedStyle(theme).backgroundColor,
      amberFill: token('--amber-a2'),
      amberOutline: token('--amber-a4'),
    };
  };

  /** The gauge is amber in both appearances (more red than blue), and the fill a tint. */
  const expectAmberGaugeOnATint = ({ gauge, fill }: { gauge: string; fill: string }) => {
    const [r = 0, , b = 0] = channels(gauge);
    expect(r).toBeGreaterThan(b);
    // A tint, never a solid: the page shows through.
    expect(channels(fill)[3] ?? 1).toBeLessThan(0.2);
  };

  it("reads on a light page, from the page's theme, in a calm warm grey, the gauge amber", async () => {
    const light = await drawnIn('light');
    expect(luminance(light.title)).toBeLessThan(0.2);
    expectAmberGaugeOnATint(light);
    // As the eye sees them over the page, the fill and the outline are greys, a touch warm, never
    // the yellow the dark page's amber reads as here.
    for (const color of [light.fill, light.outline]) {
      const [r = 0, g = 0, b = 0] = over(color, light.page);
      expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(8);
      expect(r).toBeGreaterThanOrEqual(b);
    }
    for (const amber of [light.amberFill, light.amberOutline]) {
      const [r = 0, g = 0, b = 0] = over(amber, light.page);
      expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeGreaterThan(8);
    }
  });

  it("reads on a dark page, from the page's theme, in the dim amber", async () => {
    const dark = await drawnIn('dark');
    expect(luminance(dark.title)).toBeGreaterThan(0.6);
    expectAmberGaugeOnATint(dark);
    expect(dark.fill).toBe(dark.amberFill);
    expect(dark.outline).toBe(dark.amberOutline);
  });
});
