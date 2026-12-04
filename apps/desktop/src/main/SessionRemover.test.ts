import { describe, expect, it, vi } from 'vitest';
import { releaseRemovedWorktreeWith, SessionRemover } from './SessionRemover';

function harness(
  deleteRecord: (workspaceId: string, sessionId: string) => void = () => {},
  removeHandoffs: (sessionId: string) => Promise<void> = async () => {},
  removeCaptures: (sessionId: string) => Promise<void> = async () => {},
  destroyBrowser: (sessionId: string) => void = () => {},
) {
  const calls: string[] = [];
  const remover = new SessionRemover({
    deleteRecord: vi.fn((workspaceId, sessionId) => {
      calls.push(`record ${workspaceId}/${sessionId}`);
      deleteRecord(workspaceId, sessionId);
    }),
    destroyTerminal: (id) => calls.push(`terminal ${id}`),
    destroyShell: (id) => calls.push(`shell ${id}`),
    destroyBrowser: (id) => {
      calls.push(`browser ${id}`);
      destroyBrowser(id);
    },
    removeCaptures: (id) => {
      calls.push(`captures ${id}`);
      return removeCaptures(id);
    },
    releaseMcp: (id) => calls.push(`mcp ${id}`),
    removeHandoffs: (id) => {
      calls.push(`handoffs ${id}`);
      return removeHandoffs(id);
    },
  });
  return { remover, calls };
}

const session = { id: 's-1', instanceId: 'workspace-w-session-1' };

describe('SessionRemover', () => {
  it('deletes the record first, then stops terminal, shell and MCP endpoint, then its handoffs', () => {
    const { remover, calls } = harness();
    remover.remove('w', session);
    expect(calls).toEqual([
      'record w/s-1',
      'terminal workspace-w-session-1',
      'shell workspace-w-session-1',
      'mcp s-1',
      'browser s-1',
      'captures s-1',
      'handoffs s-1',
    ]);
  });

  it('leaves a running session untouched when the record cannot be deleted', () => {
    const { remover, calls } = harness(() => {
      throw new Error('disk full');
    });
    expect(() => remover.remove('w', session)).toThrow('disk full');
    expect(calls).toEqual(['record w/s-1']);
  });

  it('stop() tears down the runtime and keeps the record and its handoffs', () => {
    const { remover, calls } = harness();
    remover.stop(session);
    expect(calls).toEqual([
      'terminal workspace-w-session-1',
      'shell workspace-w-session-1',
      'mcp s-1',
    ]);
  });

  it('discard() stops a session whose record is already gone and deletes its handoffs', () => {
    const { remover, calls } = harness();
    remover.discard(session);
    expect(calls).toEqual([
      'terminal workspace-w-session-1',
      'shell workspace-w-session-1',
      'mcp s-1',
      'browser s-1',
      'captures s-1',
      'handoffs s-1',
    ]);
  });

  it('a handoff folder that cannot be deleted is logged, never thrown', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { remover } = harness(undefined, () => Promise.reject(new Error('busy')));
    expect(() => remover.remove('w', session)).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('a captures folder that cannot be deleted is logged and the later steps still run', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { remover, calls } = harness(undefined, undefined, () =>
      Promise.reject(new Error('busy')),
    );
    expect(() => remover.discard(session)).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
    expect(error).toHaveBeenCalled();
    expect(calls).toContain('handoffs s-1');
    error.mockRestore();
  });

  it('a captures removal that throws at once does not skip the handoffs', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { remover, calls } = harness(undefined, undefined, () => {
      throw new Error('sync');
    });
    expect(() => remover.discard(session)).not.toThrow();
    expect(calls).toContain('handoffs s-1');
    error.mockRestore();
  });

  it('a browser teardown that throws is logged, and the later steps still run', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { remover, calls } = harness(undefined, undefined, undefined, () => {
      throw new Error('Object has been destroyed');
    });
    expect(() => remover.discard(session)).not.toThrow();
    expect(calls).toEqual(expect.arrayContaining(['captures s-1', 'handoffs s-1']));
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('SessionRemover and a conversation on the machine host', () => {
  it('closes the conversation on the host as it stops the session, so no CLI is left in its folder', async () => {
    const calls: string[] = [];
    const remover = new SessionRemover({
      deleteRecord: (workspaceId, sessionId) => calls.push(`record ${workspaceId}/${sessionId}`),
      destroyTerminal: (id) => calls.push(`terminal ${id}`),
      destroyShell: (id) => calls.push(`shell ${id}`),
      destroyBrowser: () => undefined,
      removeCaptures: async () => undefined,
      releaseMcp: (id) => calls.push(`mcp ${id}`),
      removeHandoffs: async () => undefined,
      closeConversation: async (id) => {
        calls.push(`conversation ${id}`);
      },
    });
    remover.stop(session);
    expect(calls).toEqual([
      'terminal workspace-w-session-1',
      'shell workspace-w-session-1',
      'mcp s-1',
      'conversation s-1',
    ]);
    calls.length = 0;
    remover.remove('w', session);
    expect(calls).toEqual([
      'record w/s-1',
      'terminal workspace-w-session-1',
      'shell workspace-w-session-1',
      'mcp s-1',
      'conversation s-1',
    ]);
  });

  it('logs a conversation that could not be closed, and stops the rest', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stopped: string[] = [];
    const remover = new SessionRemover({
      deleteRecord: () => undefined,
      destroyTerminal: () => undefined,
      destroyShell: () => undefined,
      destroyBrowser: () => undefined,
      removeCaptures: async () => undefined,
      releaseMcp: (id) => stopped.push(id),
      removeHandoffs: async () => undefined,
      closeConversation: () => Promise.reject(new Error('The machine host is starting.')),
    });
    remover.stop(session);
    expect(stopped).toEqual(['s-1']);
    await vi.waitFor(() => expect(errors).toHaveBeenCalled());
    errors.mockRestore();
  });
});

describe('releaseRemovedWorktree (what main hands SessionRemover)', () => {
  const removed = (kind?: 'run-owned') => ({
    removedWorktree: {
      path: '/wt/catalog-portal-run-3f2a91c0',
      mainRepo: '/src/catalog-portal',
      commit: 'a'.repeat(40),
      branch: 'fix/SHOP-42',
      keepRef: 'refs/consola/worktrees/catalog-portal-run-3f2a91c0',
      trigger: 'run-finished' as const,
      removedAt: 0,
      ...(kind ? { kind, runId: '3f2a91c0aabbccdd' } : {}),
    },
  });
  function release(facts: { stillNamed?: boolean; runNames?: boolean; exists?: boolean }) {
    const deleteKeepRef = vi.fn(async () => {});
    const run = releaseRemovedWorktreeWith({
      stillNamed: () => facts.stillNamed ?? false,
      runNames: () => facts.runNames ?? false,
      exists: () => facts.exists ?? false,
      deleteKeepRef,
    });
    return { run, deleteKeepRef };
  }

  it('lets a linked worktree’s keep-ref go once no other session names it', () => {
    const named = release({ stillNamed: true });
    named.run(removed());
    expect(named.deleteKeepRef).not.toHaveBeenCalled();
    const alone = release({ runNames: true, exists: true });
    alone.run(removed());
    expect(alone.deleteKeepRef).toHaveBeenCalledWith(
      '/src/catalog-portal',
      'refs/consola/worktrees/catalog-portal-run-3f2a91c0',
    );
  });

  it("keeps a run's own checkout's keep-ref while anything can still rebuild it, or the folder is there (review NB2)", () => {
    for (const facts of [{ stillNamed: true }, { runNames: true }, { exists: true }]) {
      const kept = release(facts);
      kept.run(removed('run-owned'));
      expect(kept.deleteKeepRef).not.toHaveBeenCalled();
    }
    const gone = release({});
    gone.run(removed('run-owned'));
    expect(gone.deleteKeepRef).toHaveBeenCalledTimes(1);
    expect(gone.deleteKeepRef).toHaveBeenCalledWith(
      '/src/catalog-portal',
      'refs/consola/worktrees/catalog-portal-run-3f2a91c0',
    );
  });

  it('does nothing for a session whose worktree was never removed', () => {
    const none = release({});
    none.run({});
    expect(none.deleteKeepRef).not.toHaveBeenCalled();
  });
});
