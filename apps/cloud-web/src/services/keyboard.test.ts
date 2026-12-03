import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  holdEscape,
  onSlash,
  panelShortcutAria,
  panelShortcutWords,
  shortcutModifier,
} from './keyboard';

describe("a shortcut's modifier", () => {
  it('is ⌘ on Apple’s platforms and Ctrl+ elsewhere', () => {
    expect(shortcutModifier('MacIntel')).toBe('⌘');
    expect(shortcutModifier('iPad')).toBe('⌘');
    expect(shortcutModifier('Win32')).toBe('Ctrl+');
    expect(shortcutModifier('Linux x86_64')).toBe('Ctrl+');
    expect(shortcutModifier('')).toBe('Ctrl+');
  });
});

describe("the panel's shortcut", () => {
  it('is said as the platform writes it', () => {
    expect(panelShortcutWords('MacIntel')).toBe('⌘\\');
    expect(panelShortcutWords('Win32')).toBe('Ctrl+\\');
  });

  it('is named for assistive technology by the key the platform uses', () => {
    expect(panelShortcutAria('MacIntel')).toBe('Meta+\\');
    expect(panelShortcutAria('Linux x86_64')).toBe('Control+\\');
  });
});

describe('Escape, held', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is taken before anything else hears it, and from the browser, until it is let go', () => {
    const listeners = new Map<(event: unknown) => void, boolean>();
    vi.stubGlobal('window', {
      addEventListener: (_: string, listener: (event: unknown) => void, capture: boolean) =>
        listeners.set(listener, capture),
      removeEventListener: (_: string, listener: (event: unknown) => void) =>
        listeners.delete(listener),
    });
    const letGo = holdEscape();
    expect([...listeners.values()]).toEqual([true]);
    const press = (key: string) => {
      const event = { key, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
      for (const listener of listeners.keys()) listener(event);
      return [event.preventDefault, event.stopImmediatePropagation].map((f) => f.mock.calls.length);
    };
    expect(press('Escape')).toEqual([1, 1]);
    expect(press('Enter')).toEqual([0, 0]);
    letGo();
    expect(press('Escape')).toEqual([0, 0]);
  });
});

describe('/', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** An element as far as the shortcut looks at one: its tag, and whether its text is edited. */
  class PageElement {
    isContentEditable: boolean;
    tag: string;
    constructor(tag: string, isContentEditable = false) {
      this.tag = tag;
      this.isContentEditable = isContentEditable;
    }
    matches(selectors: string) {
      return selectors.split(', ').includes(this.tag);
    }
  }

  /** A page with the shortcut on it: what it heard, and a key pressed on it. */
  function page({ modal = false } = {}) {
    const listeners = new Set<(event: unknown) => void>();
    vi.stubGlobal('HTMLElement', PageElement);
    vi.stubGlobal('document', { querySelector: () => (modal ? {} : null) });
    vi.stubGlobal('window', {
      addEventListener: (_: string, listener: (event: unknown) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: unknown) => void) =>
        listeners.delete(listener),
    });
    const heard = vi.fn();
    const stop = onSlash(heard);
    /** Presses a key, and says whether the page took it from the browser. */
    function press(event: Record<string, unknown> = {}) {
      const preventDefault = vi.fn();
      for (const listener of listeners) {
        listener({ key: '/', target: new PageElement('body'), preventDefault, ...event });
      }
      return preventDefault.mock.calls.length > 0;
    }
    return { heard, press, stop };
  }

  it('is heard anywhere on the page, and kept from the browser', () => {
    const { heard, press } = page();
    expect(press()).toBe(true);
    expect(heard).toHaveBeenCalledOnce();
  });

  it('is left alone while the person types, or something else took it', () => {
    const { heard, press } = page();
    for (const tag of ['input', 'textarea', 'select', '[role="textbox"]']) {
      expect(press({ target: new PageElement(tag) }), tag).toBe(false);
    }
    expect(press({ target: new PageElement('div', true) })).toBe(false);
    expect(press({ defaultPrevented: true })).toBe(false);
    expect(heard).not.toHaveBeenCalled();
  });

  it('is only itself: no other key, and no modifier but the one a layout types it with', () => {
    const { heard, press } = page();
    expect(press({ key: 'k' })).toBe(false);
    for (const modifier of ['metaKey', 'ctrlKey', 'altKey']) {
      expect(press({ [modifier]: true }), modifier).toBe(false);
    }
    expect(heard).not.toHaveBeenCalled();
    expect(press({ shiftKey: true })).toBe(true);
  });

  it('waits under a modal dialog, and is no longer heard once stopped', () => {
    const under = page({ modal: true });
    expect(under.press()).toBe(false);
    expect(under.heard).not.toHaveBeenCalled();
    const { heard, press, stop } = page();
    stop();
    expect(press()).toBe(false);
    expect(heard).not.toHaveBeenCalled();
  });
});
