import { describe, expect, it } from '@effect/vitest';

import { mFallback, msg } from './i18n.ts';

describe('msg', () => {
  it('fills in simple arguments, and leaves a sentence without any as written', () => {
    expect(msg('{host} disconnected.', { host: 'catalog-portal' })).toBe(
      'catalog-portal disconnected.',
    );
    expect(msg('The environment credential is invalid.')).toBe(
      'The environment credential is invalid.',
    );
    expect(msg('{missing} stays empty.', {})).toBe(' stays empty.');
  });

  it('keeps a sentence marked with no values as a template, which a resolver fills in', () => {
    const template = msg(
      '{status, select, failed {Failed to link {label} #{number}} other {Linking {label} #{number}}}',
    );
    expect(template).toContain('{status, select,');
    expect(mFallback(template, { status: 'failed', label: 'PR', number: 7 })).toBe(
      'Failed to link PR #7',
    );
    expect(mFallback(template, { status: 'inProgress', label: 'MR', number: 3 })).toBe(
      'Linking MR #3',
    );
  });

  it("picks a plural's exact form first, then English's one and other, with # as the number", () => {
    const tasks = '{count, plural, =0 {No tasks} one {Delegated # task} other {Delegated # tasks}}';
    expect(msg(tasks, { count: 0 })).toBe('No tasks');
    expect(msg(tasks, { count: 1 })).toBe('Delegated 1 task');
    expect(msg(tasks, { count: 3 })).toBe('Delegated 3 tasks');
    expect(
      msg('{count, plural, one {Delegated {count} task} other {Delegated {count} tasks}}', {
        count: 2,
      }),
    ).toBe('Delegated 2 tasks');
  });

  it("groups a plural's # and a number argument's digits, as ICU does, and not a simple one", () => {
    const files = '{count, plural, one {# file} other {# files}}';
    expect(msg(files, { count: 1234 })).toBe('1,234 files');
    expect(msg(files, { count: 1 })).toBe('1 file');
    expect(msg('{tokens, number} tokens', { tokens: 1_234_567 })).toBe('1,234,567 tokens');
    expect(msg('{tokens, number} tokens', { tokens: 'many' })).toBe('many tokens');
    expect(msg('Port {port}', { port: 3100 })).toBe('Port 3100');
  });

  it("picks a select's case, or other, and nests plurals inside it", () => {
    const sentence =
      '{tool, select, read {Read {count, plural, one {# file} other {# files}}} other {Used {tool}}}';
    expect(msg(sentence, { tool: 'read', count: 1 })).toBe('Read 1 file');
    expect(msg(sentence, { tool: 'read', count: 4 })).toBe('Read 4 files');
    expect(msg(sentence, { tool: 'grep', count: 4 })).toBe('Used grep');
  });

  it('reads a quoted brace as text', () => {
    expect(msg("Type '{'name'}' to {verb}.", { verb: 'mention' })).toBe('Type {name} to mention.');
    expect(msg("It''s {host}.", { host: 'Sprocket' })).toBe("It's Sprocket.");
  });
});

describe('mFallback', () => {
  it('hands a formatted sentence back unchanged, braces and all', () => {
    const formatted = msg('{value} came back.', { value: '{"ok":true}' });
    expect(mFallback(formatted)).toBe('{"ok":true} came back.');
  });
});
