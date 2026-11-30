import { describe, expect, it } from 'vitest';
import { shortcutModifier } from './keyboard';

describe("a shortcut's modifier", () => {
  it('is ⌘ on Apple’s platforms and Ctrl+ elsewhere', () => {
    expect(shortcutModifier('MacIntel')).toBe('⌘');
    expect(shortcutModifier('iPad')).toBe('⌘');
    expect(shortcutModifier('Win32')).toBe('Ctrl+');
    expect(shortcutModifier('Linux x86_64')).toBe('Ctrl+');
    expect(shortcutModifier('')).toBe('Ctrl+');
  });
});
