import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Session } from '../../../shared/workspace';
import type { SessionRunning } from '../../hooks/useHeldRunning';
import RunningRows from './RunningRows';

// The clock is conversation-ui's, with tests of its own.
vi.mock('@consola/conversation-ui', async (load) => ({
  ...(await load<typeof import('@consola/conversation-ui')>()),
  Elapsed: () => '5s',
}));

// Every row as a person who opened it sees it: nothing here can press one.
vi.mock('react', async (load) => {
  const react = await load<typeof import('react')>();
  return {
    ...react,
    useState: (initial: unknown) => react.useState(initial === false ? open.now : initial),
  };
});
const open = { now: false };
/** Whether what the command prints can be read. */
const prints = { now: true };

const session = { id: 's-1', name: 'Dev server' } as Session;

/** The section's rows for one command, as a page. */
function drawn(command: Record<string, unknown>) {
  const stopCommand = vi.fn(async () => {});
  const followOutput = vi.fn(() => undefined);
  const running = {
    commands: [
      {
        key: 'item-1',
        kind: 'command',
        taskId: 'call-1',
        output: { threadId: 'thread', itemId: 'item-1' },
        description: null,
        background: true,
        canStop: true,
        startedAt: null,
        ...command,
      },
    ],
    servers: [],
    actions: { stopCommand, followOutput, hasOutput: () => prints.now },
  } as unknown as SessionRunning;
  return renderToStaticMarkup(createElement(RunningRows, { session, running }));
}

describe('a command that Codex ran through a shell', () => {
  const codex = { command: "/bin/zsh -lc 'node server.mjs'" };

  it('reads as the command alone, in its row, its Stop and what the row says in full', () => {
    const page = drawn(codex);
    expect(page).toContain('>node server.mjs</span>');
    expect(page).toContain('aria-label="Stop node server.mjs"');
    expect(page).toContain('title="node server.mjs"');
    expect(page).not.toContain('/bin/zsh');
  });

  it('reads as the command alone once opened', () => {
    open.now = true;
    try {
      const page = drawn({ command: "/bin/zsh -lc 'node a.mjs\nnode b.mjs'" });
      expect(page).toContain('<pre class="info-running-command">node a.mjs\nnode b.mjs</pre>');
      expect(page).not.toContain('/bin/zsh');
    } finally {
      open.now = false;
    }
  });

  it('says nothing of what it prints where that cannot be read', () => {
    open.now = true;
    try {
      expect(drawn(codex)).toContain('No output yet.');
      prints.now = false;
      const page = drawn(codex);
      expect(page).toContain('Its output is not shown.');
      expect(page).not.toContain('No output yet.');
    } finally {
      open.now = false;
      prints.now = true;
    }
  });

  it('is still called what the agent says it does', () => {
    const page = drawn({ ...codex, description: 'Start the server' });
    expect(page).toContain('aria-label="Stop Start the server"');
    expect(page).toContain('title="node server.mjs"');
  });
});

it('a command run through no shell reads as it is', () => {
  expect(drawn({ command: 'pnpm dev --filter catalog-portal' })).toContain(
    'aria-label="Stop pnpm dev --filter catalog-portal"',
  );
});
