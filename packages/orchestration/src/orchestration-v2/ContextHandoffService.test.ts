import { describe, expect, it } from '@effect/vitest';

import { makeSideChatContext } from './ContextHandoffService.ts';

// A side chat is a conversation: its MCP server serves Consola's app tools alone, never t3's
// thread tools, so its context never sends the agent to one (CON-262).
const T3_THREAD_TOOL = /t3_thread_/u;

describe('makeSideChatContext', () => {
  it('tells the agent the note is all it has of the main thread, and names no tool to read it', () => {
    const context = makeSideChatContext({
      digest: ['- User: run the tests', '- Assistant: two failures in parser.test.ts'],
    });
    expect(context).toContain("Main thread activity since this side chat's starting point:");
    expect(context).toContain('- Assistant: two failures in parser.test.ts');
    expect(context).toContain('You cannot read the main thread from here');
    expect(context).not.toMatch(T3_THREAD_TOOL);
  });

  it('says the same with no activity since the side chat started', () => {
    const context = makeSideChatContext({ digest: [] });
    expect(context).not.toContain("Main thread activity since this side chat's starting point:");
    expect(context).toContain('You cannot read the main thread from here');
    expect(context).not.toMatch(T3_THREAD_TOOL);
  });

  it('keeps the closing line when the digest is cut to the cap', () => {
    const context = makeSideChatContext({
      digest: Array.from({ length: 400 }, (_, index) => `- User: ${index} ${'x'.repeat(40)}`),
    });
    expect(context.length).toBeLessThanOrEqual(8000);
    expect(context).toContain('- Earlier items truncated.');
    expect(context.endsWith('or say you cannot tell.')).toBe(true);
  });
});
