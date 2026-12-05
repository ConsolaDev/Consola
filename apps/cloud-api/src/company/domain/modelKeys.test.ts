import { describe, expect, it } from 'vitest';
import { MODEL_KEY_MAX, MODEL_KEY_MIN, checkModelKey, modelKeyBinding } from './modelKeys.js';

describe('modelKeyBinding', () => {
  it('names the workspace, the kind and the harness', () => {
    expect(modelKeyBinding('ws1', 'claude')).toBe('ws1|model-key|claude');
    expect(modelKeyBinding('ws1', 'codex')).toBe('ws1|model-key|codex');
  });
});

describe('checkModelKey', () => {
  it('takes a key trimmed', () => {
    expect(checkModelKey('  sk-ant-0123456789  ')).toEqual({ ok: true, key: 'sk-ant-0123456789' });
  });

  it('refuses an empty key', () => {
    expect(checkModelKey('')).toEqual({ ok: false, problem: 'empty' });
    expect(checkModelKey('   ')).toEqual({ ok: false, problem: 'empty' });
  });

  it('refuses a key that is too short or too long', () => {
    expect(checkModelKey('short')).toEqual({ ok: false, problem: 'too_short' });
    expect(checkModelKey('a'.repeat(MODEL_KEY_MIN - 1))).toEqual({
      ok: false,
      problem: 'too_short',
    });
    expect(checkModelKey('a'.repeat(MODEL_KEY_MIN))).toEqual({ ok: true, key: 'a'.repeat(8) });
    expect(checkModelKey('a'.repeat(MODEL_KEY_MAX))).toMatchObject({ ok: true });
    expect(checkModelKey('a'.repeat(MODEL_KEY_MAX + 1))).toEqual({
      ok: false,
      problem: 'too_long',
    });
    expect(checkModelKey('a'.repeat(513))).toEqual({ ok: false, problem: 'too_long' });
  });

  it('refuses anything but visible ASCII', () => {
    expect(checkModelKey('a b c d e f g h')).toEqual({ ok: false, problem: 'not_text' });
    expect(checkModelKey('sk-ant-0123456é')).toEqual({ ok: false, problem: 'not_text' });
    expect(checkModelKey('sk-ant-01234\n56789')).toEqual({ ok: false, problem: 'not_text' });
    expect(checkModelKey(12_345_678)).toEqual({ ok: false, problem: 'not_text' });
    expect(checkModelKey(null)).toEqual({ ok: false, problem: 'not_text' });
  });
});
