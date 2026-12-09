/**
 * A pointer resizing the session pane's panels leaves the keyboard where it
 * was (`useKeyboardKeptThroughResize.ts`), in the whole window: dragging the
 * info panel's separator with the keyboard in the conversation hands it back
 * to the conversation, and the separator draws no focus ring. A separator
 * the keyboard reaches shows it by its lit hairline, not an outline box.
 */
import { describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { CONVERSATION_INPUT } from '../components/SidePanel/keyboardAfterClose';
import { renderApp } from '../testing/mount';
import { frames } from '../testing/render';

const SEPARATOR = '.info-panel-resize-handle';
const conversation = () => document.querySelector<HTMLElement>(CONVERSATION_INPUT);
const separator = () => document.querySelector<HTMLElement>(SEPARATOR);
const width = (selector: string) =>
  document.querySelector(selector)?.getBoundingClientRect().width ?? 0;

/** The window with its session's terminal and info panel drawn. */
async function sessionWindow() {
  await renderApp();
  await expect.poll(conversation).not.toBeNull();
  await expect.poll(separator).not.toBeNull();
  await frames();
}

/** What the app's accent paints, read from an element painted with it. */
function accent(): string {
  const probe = document.createElement('div');
  probe.style.background = 'var(--color-accent)';
  separator()?.parentElement?.append(probe);
  const color = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return color;
}

describe('a pointer resizing the session pane', () => {
  it('leaves the keyboard in the conversation, with no focus ring on the separator', async () => {
    await sessionWindow();
    conversation()?.focus();
    expect(document.activeElement).toBe(conversation());
    const before = width('.info-panel');

    const handle = separator();
    const terminal = document.querySelector('[data-conversation-terminal]');
    if (!handle || !terminal) throw new Error('No info panel separator or terminal.');
    // Toward the conversation: the info panel widens.
    await userEvent.dragAndDrop(page.elementLocator(handle), page.elementLocator(terminal));
    await frames();

    expect(width('.info-panel')).toBeGreaterThan(before);
    expect(document.activeElement).toBe(conversation());
    expect(handle.matches(':focus-visible')).toBe(false);
  });
});

describe('a separator the keyboard reaches', () => {
  it('lights its hairline instead of drawing an outline box', async () => {
    await sessionWindow();
    conversation()?.focus();
    const handle = separator();
    if (!handle) throw new Error('No info panel separator.');
    // Moved by script from a text field, as F6 moves it: keyboard focus.
    handle.focus();
    expect(handle.matches(':focus-visible')).toBe(true);

    expect(getComputedStyle(handle).outlineStyle).toBe('none');
    // Its colour eases in.
    await expect.poll(() => getComputedStyle(handle, '::after').backgroundColor).toBe(accent());
  });
});
