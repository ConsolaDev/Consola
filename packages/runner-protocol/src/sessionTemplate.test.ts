import { describe, expect, it } from 'vitest';
import {
  readSessionTemplate,
  SESSION_TEMPLATE,
  SESSION_TEMPLATE_VARIABLE,
} from './sessionTemplate.js';

describe('readSessionTemplate', () => {
  it('is consola-session when the variable is unset or empty', () => {
    expect(SESSION_TEMPLATE).toBe('consola-session');
    expect(readSessionTemplate(undefined)).toEqual({ ok: true, value: SESSION_TEMPLATE });
    expect(readSessionTemplate('')).toEqual({ ok: true, value: SESSION_TEMPLATE });
  });

  it.each(['consola-session-orchestrator', 'a', '0-sprocket', 'x'.repeat(63)])(
    'reads %s as a template',
    (name) => {
      expect(readSessionTemplate(name)).toEqual({ ok: true, value: name });
    },
  );

  it.each([
    ['capitals and a space', 'Consola Session'],
    ['a leading dash', '-consola'],
    ['an underscore', 'consola_session'],
    ['a dot', 'consola.session'],
    ['64 characters', 'x'.repeat(64)],
  ])('refuses %s, naming the variable and never the value', (_case, value) => {
    const read = readSessionTemplate(value);
    expect(read.ok).toBe(false);
    const reason = read.ok ? '' : read.reason;
    expect(reason).toContain(SESSION_TEMPLATE_VARIABLE);
    expect(reason).not.toContain(value);
  });
});
