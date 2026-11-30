/**
 * The whole conversation as the drop area, in a real page: files dragged over the timeline draw a
 * dashed outline around the conversation and a pill in the composer's card, across the elements
 * inside without flicker, and a drop there attaches them to the composer's draft with its own
 * checks. A text drag is left alone. The state ends when the drag leaves (to an element outside,
 * or out of the window), on a drop or a drag's end anywhere in the page, and when no `dragover`
 * comes for a while. Every drag of files is cancelled, so the page never opens a file, and where
 * the composer takes none (attachments not allowed, an ended conversation) nothing shows. A
 * composer with no area takes a drop on its own card. Both appearances read.
 */
import { describe, expect, it } from 'vite-plus/test';

import { recordingRunner, threadWith } from '../testing/composer.ts';
import { FIXTURE_THREAD, projectionOf, userMessage } from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import type { Appearance } from '../testing/render.tsx';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import { ConversationComposer } from './ConversationComposer.tsx';
import type { ConversationComposerProps } from './ConversationComposer.tsx';
import { ConversationDropArea, DRAG_GONE_MS, DROP_FILES_WORDS } from './dropArea.tsx';

const ITEMS = [
  userMessage('first', 1, 'Fix the flaky search test'),
  userMessage('second', 2, 'And open a pull request'),
];

function conversation(composer: Partial<ConversationComposerProps> = {}) {
  const runner = recordingRunner();
  return {
    runner,
    ui: (
      <ConversationDropArea className="app-pane" data-app-pane="">
        <div style={{ flex: 1, minHeight: 0 }}>
          <ConversationTimeline projection={projectionOf(ITEMS)} />
        </div>
        <ConversationComposer
          allowAttachments
          projection={threadWith([])}
          runCommand={runner.run}
          threadId={FIXTURE_THREAD}
          {...composer}
        />
      </ConversationDropArea>
    ),
  };
}

/** Files as the page hands them over in a drag. */
const filesOf = (...files: File[]) => {
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(file);
  // Outside a real drag, Chromium keeps `dropEffect` at `none` whatever is set: the effect the
  // view chose is kept here instead, as the browser would read it.
  let effect: DataTransfer['dropEffect'] = 'none';
  Object.defineProperty(transfer, 'dropEffect', {
    get: () => effect,
    set: (value: DataTransfer['dropEffect']) => {
      effect = value;
    },
  });
  return transfer;
};

const textOf = (text: string) => {
  const transfer = new DataTransfer();
  transfer.setData('text/plain', text);
  return transfer;
};

/** Sends `type` to `target` as the browser would during a drag, and says whether it was cancelled. */
function drag(
  target: EventTarget,
  type: 'dragenter' | 'dragover' | 'dragleave' | 'drop' | 'dragend',
  dataTransfer: DataTransfer,
  relatedTarget: EventTarget | null = null,
) {
  const event = new DragEvent(type, {
    bubbles: true,
    cancelable: true,
    dataTransfer,
    relatedTarget,
  });
  target.dispatchEvent(event);
  return { cancelled: event.defaultPrevented, dropEffect: dataTransfer.dropEffect };
}

const outline = (container: HTMLElement) => container.querySelector('.cui-drop-outline');
const pill = (container: HTMLElement) => container.querySelector('.cui-composer-drop');
const rows = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>('.cui-user-message'),
];
const attachedNames = (container: HTMLElement) =>
  [...container.querySelectorAll('.cui-composer-attachments .cui-attachment-name')].map(
    (name) => name.textContent,
  );

const logFile = () => new File(['ok'], 'build.log', { type: 'text/plain' });

describe('the conversation as the drop area', () => {
  it('shows the outline and the pill while files are over the timeline, and attaches a drop there', async () => {
    const { ui, runner } = conversation();
    const { container } = await render(ui);
    await frames();
    const [row] = rows(container);
    if (row === undefined) throw new Error('No row');
    const files = filesOf(logFile());

    expect(drag(row, 'dragenter', files).cancelled).toBe(true);
    const over = drag(row, 'dragover', files);
    expect(over).toEqual({ cancelled: true, dropEffect: 'copy' });
    await frames(1);
    expect(outline(container)).not.toBeNull();
    // The app's element is the area: its class and attributes are kept.
    const area = container.querySelector('.cui-drop-area') as HTMLElement;
    expect(area.classList.contains('app-pane')).toBe(true);
    expect(area.hasAttribute('data-app-pane')).toBe(true);
    expect(area.contains(outline(container))).toBe(true);
    // The pill sits in the composer's card.
    const card = container.querySelector('.cui-composer-card') as HTMLElement;
    expect(card.contains(pill(container))).toBe(true);
    expect(pill(container)?.textContent).toBe(DROP_FILES_WORDS);
    expect(pill(container)?.querySelector('svg')).not.toBeNull();

    expect(drag(row, 'drop', files).cancelled).toBe(true);
    await expect.poll(() => attachedNames(container)).toEqual(['build.log']);
    expect(outline(container)).toBeNull();
    expect(pill(container)).toBeNull();
    expect(runner.commands).toEqual([]);
  });

  it('does not flicker across the elements inside, and ends when the drag leaves for outside', async () => {
    const { ui } = conversation();
    const { container } = await render(ui);
    await frames();
    const [first, second] = rows(container);
    if (first === undefined || second === undefined) throw new Error('No rows');
    const files = filesOf(logFile());
    drag(first, 'dragenter', files);
    drag(first, 'dragover', files);
    await frames(1);
    // Into the next row: it is entered before the first is left, and the leave names it.
    drag(second, 'dragenter', files, first);
    drag(first, 'dragleave', files, second);
    drag(second, 'dragover', files);
    await frames(1);
    expect(outline(container)).not.toBeNull();
    // A leave that names nothing, while an element inside is still entered, keeps it too.
    const box = container.querySelector('textarea') as HTMLTextAreaElement;
    drag(box, 'dragenter', files, second);
    drag(second, 'dragleave', files, null);
    await frames(1);
    expect(outline(container)).not.toBeNull();
    // Out to an element outside the conversation: over at once.
    drag(box, 'dragleave', files, document.body);
    await frames(1);
    expect(outline(container)).toBeNull();
    expect(pill(container)).toBeNull();
  });

  it('ends when the drag leaves the window, ends anywhere, or goes quiet', async () => {
    const { ui } = conversation();
    const { container } = await render(ui);
    await frames();
    const [row] = rows(container);
    if (row === undefined) throw new Error('No row');
    const files = filesOf(logFile());

    // Out of the window: the last element is left for nothing.
    drag(row, 'dragenter', files);
    await frames(1);
    expect(outline(container)).not.toBeNull();
    drag(row, 'dragleave', files, null);
    await frames(1);
    expect(outline(container)).toBeNull();

    // A drag's end, or a drop, anywhere in the page.
    drag(row, 'dragenter', files);
    await frames(1);
    expect(outline(container)).not.toBeNull();
    drag(document.body, 'dragend', files);
    await frames(1);
    expect(outline(container)).toBeNull();

    // No dragover for a while (an element under the drag was removed and never said it was left).
    drag(row, 'dragenter', files);
    drag(row, 'dragenter', files);
    drag(row, 'dragover', files);
    await frames(1);
    expect(outline(container)).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, DRAG_GONE_MS + 200));
    await frames(1);
    expect(outline(container)).toBeNull();
    expect(attachedNames(container)).toEqual([]);
  });

  it('leaves a text drag alone', async () => {
    const { ui } = conversation();
    const { container } = await render(ui);
    await frames();
    const [row] = rows(container);
    if (row === undefined) throw new Error('No row');
    const text = textOf('Fix the flaky search test');
    expect(drag(row, 'dragenter', text).cancelled).toBe(false);
    expect(drag(row, 'dragover', text).cancelled).toBe(false);
    await frames(1);
    expect(outline(container)).toBeNull();
    expect(pill(container)).toBeNull();
    expect(drag(row, 'drop', text).cancelled).toBe(false);
  });

  it('checks a dropped file as a picked one is, and says what it refused under the box', async () => {
    const { ui } = conversation();
    const { container } = await render(ui);
    await frames();
    const [row] = rows(container);
    if (row === undefined) throw new Error('No row');
    const huge = new File([new Uint8Array(11 * 1024 * 1024)], 'scan.png', { type: 'image/png' });
    const files = filesOf(huge);
    drag(row, 'dragenter', files);
    drag(row, 'drop', files);
    await expect
      .poll(() => container.querySelector('.cui-composer-card [role="alert"]')?.textContent)
      .toBe('"scan.png" is too large to attach: it is 11 MiB, and an image can be at most 10 MiB.');
    expect(container.querySelectorAll('.cui-composer-attachments .cui-attachment')).toHaveLength(0);
  });

  it('shows nothing where the composer takes no files, yet never lets the page open one', async () => {
    for (const composer of [{ allowAttachments: false }, { phase: 'ended' as const }]) {
      const { ui } = conversation(composer);
      const { container } = await render(ui);
      await frames();
      const [row] = rows(container);
      if (row === undefined) throw new Error('No row');
      const files = filesOf(logFile());
      drag(row, 'dragenter', files);
      expect(drag(row, 'dragover', files)).toEqual({ cancelled: true, dropEffect: 'none' });
      await frames(1);
      expect(outline(container)).toBeNull();
      expect(pill(container)).toBeNull();
      expect(drag(row, 'drop', files).cancelled).toBe(true);
      await frames(1);
      expect(container.querySelector('.cui-composer-attachments')).toBeNull();
    }
  });

  it('takes a drop on the composer alone when no area is around it, with the pill', async () => {
    const runner = recordingRunner();
    const { container } = await render(
      <ConversationComposer
        allowAttachments
        projection={threadWith([])}
        runCommand={runner.run}
        threadId={FIXTURE_THREAD}
      />,
    );
    const form = container.querySelector('form') as HTMLFormElement;
    const files = filesOf(logFile());
    drag(form, 'dragenter', files);
    expect(drag(form, 'dragover', files).dropEffect).toBe('copy');
    await frames(1);
    expect(pill(container)?.textContent).toBe(DROP_FILES_WORDS);
    expect(outline(container)).toBeNull();
    drag(form, 'drop', files);
    await expect.poll(() => attachedNames(container)).toEqual(['build.log']);
    expect(pill(container)).toBeNull();
  });
});

/** The relative luminance of a computed `rgb()`/`rgba()` colour. */
function luminance(color: string): number {
  const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map(Number);
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

async function draggedIn(appearance: Appearance) {
  const { ui } = conversation();
  const { container } = await render(ui, { appearance });
  await frames();
  const [row] = rows(container);
  if (row === undefined) throw new Error('No row');
  drag(row, 'dragenter', filesOf(logFile()));
  await frames(1);
  const line = getComputedStyle(outline(container) as HTMLElement);
  const words = container.querySelector('.cui-composer-drop-pill') as HTMLElement;
  return {
    line: { style: line.borderTopStyle, width: line.borderTopWidth, colour: line.borderTopColor },
    words: luminance(getComputedStyle(words).color),
    pill: luminance(getComputedStyle(words).backgroundColor),
  };
}

describe('light and dark', () => {
  it('draws a dashed accent outline and a pill that reads, in both appearances', async () => {
    const light = await draggedIn('light');
    const dark = await draggedIn('dark');
    for (const drawn of [light, dark]) {
      expect(drawn.line.style).toBe('dashed');
      expect(drawn.line.width).toBe('2px');
      expect(drawn.line.colour).not.toBe('rgba(0, 0, 0, 0)');
    }
    expect(light.pill).toBeGreaterThan(0.8);
    expect(light.words).toBeLessThan(light.pill);
    expect(dark.pill).toBeLessThan(0.1);
    expect(dark.words).toBeGreaterThan(dark.pill);
  });
});
