import { describe, expect, it } from 'vitest';
import {
  clearFactorySessionDraft,
  factorySessionDraftOf,
  setFactorySessionDraft,
} from './factorySessionDrafts';

describe("a factory's New session draft", () => {
  it('is held per workspace and factory, and let go once cleared', () => {
    setFactorySessionDraft('w-1', 'f-1', 'Price the catalog');
    setFactorySessionDraft('w-2', 'f-1', 'Elsewhere');
    expect(factorySessionDraftOf('w-1', 'f-1')).toBe('Price the catalog');
    expect(factorySessionDraftOf('w-2', 'f-1')).toBe('Elsewhere');
    expect(factorySessionDraftOf('w-1', 'f-2')).toBe('');
    clearFactorySessionDraft('w-1', 'f-1');
    expect(factorySessionDraftOf('w-1', 'f-1')).toBe('');
    setFactorySessionDraft('w-2', 'f-1', '');
    expect(factorySessionDraftOf('w-2', 'f-1')).toBe('');
  });

  it('keeps ids apart that would run together', () => {
    setFactorySessionDraft('w', '1:f', 'One');
    setFactorySessionDraft('w:1', 'f', 'Two');
    expect(factorySessionDraftOf('w', '1:f')).toBe('One');
    expect(factorySessionDraftOf('w:1', 'f')).toBe('Two');
  });
});
