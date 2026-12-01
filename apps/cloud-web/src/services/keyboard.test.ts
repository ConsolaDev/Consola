import { describe, expect, it } from 'vitest';
import { panelShortcutAria, panelShortcutWords, shortcutModifier } from './keyboard';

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
