import { ThreadId } from '@consola/conversation';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SubagentTrail } from './SubagentTrail';

const open = (title: string) => ({ threadId: ThreadId.make(title), title, record: null });
const markup = (...titles: string[]) =>
  renderToStaticMarkup(
    createElement(SubagentTrail, {
      sessionName: 'Fix the flaky test',
      path: titles.map(open),
      onGoTo: () => {},
    }),
  );

describe("the header's trail", () => {
  it('names the subagent shown after the session, whose name goes back', () => {
    const drawn = markup('Find timers');
    expect(drawn).toMatch(
      /<button[^>]*title="Back to Fix the flaky test"[^>]*>Fix the flaky test</,
    );
    expect(drawn).toMatch(/<span[^>]*aria-current="page"[^>]*>Find timers</);
    expect(drawn.match(/<button/g)).toHaveLength(1);
  });

  it('has a way back to each subagent between', () => {
    const drawn = markup('Find timers', 'Read the worker', 'List its tests');
    expect(drawn).toMatch(/<button[^>]*>Find timers</);
    expect(drawn).toMatch(/<button[^>]*>Read the worker</);
    expect(drawn).toMatch(/<span[^>]*aria-current="page"[^>]*>List its tests</);
    expect(drawn.match(/aria-current/g)).toHaveLength(1);
  });

  it('draws a name as text', () => {
    expect(markup('<img src=x>')).not.toContain('<img');
  });
});
