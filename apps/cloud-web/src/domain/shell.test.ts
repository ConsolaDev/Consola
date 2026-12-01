import { describe, expect, it } from 'vitest';
import {
  isPanelShortcut,
  pagesOf,
  panelText,
  panelToggleWords,
  railSectionOf,
  readPanelText,
} from './shell';
import type { KeyPress } from './shell';

type Rail = { id: 'agents' | 'customize'; factories?: boolean };
const agents: Rail = { id: 'agents', factories: true };
const customize: Rail = { id: 'customize' };

describe('railSectionOf', () => {
  it('finds the section a page names, and the one that lists the factories', () => {
    expect(railSectionOf([agents], { kind: 'page', rail: 'agents' })).toBe(agents);
    expect(railSectionOf([agents], { kind: 'factory' })).toBe(agents);
  });

  it('finds Customize for the pages it lists, and never for a factory', () => {
    expect(railSectionOf([agents, customize], { kind: 'page', rail: 'customize' })).toBe(customize);
    expect(railSectionOf([agents, customize], { kind: 'page', rail: 'agents' })).toBe(agents);
    expect(railSectionOf([agents, customize], { kind: 'factory' })).toBe(agents);
  });

  it('falls back to the first section when none holds the place', () => {
    const plain = { id: 'agents' as const };
    expect(railSectionOf([plain], { kind: 'factory' })).toBe(plain);
  });
});

describe('pagesOf', () => {
  it('keeps a section’s pages in their order', () => {
    const pages = [
      { id: 'overview', rail: 'agents' as const },
      { id: 'runs', rail: 'agents' as const },
    ];
    expect(pagesOf(pages, 'agents').map((page) => page.id)).toEqual(['overview', 'runs']);
  });

  it('keeps each section to its own pages', () => {
    const pages = [
      { id: 'overview', rail: 'agents' as const },
      { id: 'mcp-servers', rail: 'customize' as const },
    ];
    expect(pagesOf(pages, 'customize').map((page) => page.id)).toEqual(['mcp-servers']);
    expect(pagesOf(pages, 'agents').map((page) => page.id)).toEqual(['overview']);
  });
});

describe('the panel', () => {
  it('is shown unless storage says it was hidden', () => {
    expect(readPanelText(null)).toBe(true);
    expect(readPanelText('')).toBe(true);
    expect(readPanelText('{nope')).toBe(true);
    expect(readPanelText(panelText(true))).toBe(true);
    expect(readPanelText(panelText(false))).toBe(false);
  });

  it('offers to do what it does not show now', () => {
    expect(panelToggleWords(true)).toBe('Hide panel');
    expect(panelToggleWords(false)).toBe('Show panel');
  });
});

describe('isPanelShortcut', () => {
  const press = (over: Partial<KeyPress>): KeyPress => ({
    key: '\\',
    code: 'Backslash',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...over,
  });

  it('takes ⌘\\ and Ctrl+\\', () => {
    expect(isPanelShortcut(press({ metaKey: true }))).toBe(true);
    expect(isPanelShortcut(press({ ctrlKey: true }))).toBe(true);
  });

  it('reads the key where it sits, or by what it types', () => {
    expect(isPanelShortcut(press({ metaKey: true, key: '#' }))).toBe(true);
    expect(isPanelShortcut(press({ metaKey: true, code: 'IntlBackslash' }))).toBe(true);
    expect(isPanelShortcut(press({ metaKey: true, code: 'KeyB', key: 'b' }))).toBe(false);
  });

  it('leaves the editor’s and the composer’s chords alone', () => {
    expect(isPanelShortcut(press({}))).toBe(false);
    expect(isPanelShortcut(press({ metaKey: true, shiftKey: true }))).toBe(false);
    expect(isPanelShortcut(press({ metaKey: true, altKey: true }))).toBe(false);
    expect(isPanelShortcut(press({ ctrlKey: true, key: '1', code: 'Digit1' }))).toBe(false);
  });

  it('ignores a held key’s repeats', () => {
    expect(isPanelShortcut(press({ metaKey: true, repeat: true }))).toBe(false);
  });
});
