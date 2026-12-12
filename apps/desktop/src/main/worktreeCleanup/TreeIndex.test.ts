import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Session, Workspace } from '../../shared/workspace';
import { sessionsNaming } from './TreeIndex';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'consola-tree-index-')));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

const session = (id: string, overrides: Partial<Session>): Session =>
  ({ id, name: id, workspaceId: 'ws-1', claudeSessionId: id, ...overrides }) as Session;

describe('sessionsNaming', () => {
  it('names a session by its own folder, its thread’s, or a removal recorded there, as the disk names them', () => {
    const root = path.join(base, 'worktrees');
    fs.mkdirSync(root);
    const tree = path.join(root, 'catalog-portal-1a2b3c4d');
    const linked = path.join(base, 'linked-root');
    fs.symlinkSync(root, linked);
    const workspace = {
      id: 'ws-1',
      sessions: [
        session('own', { cwd: tree }),
        // The conversation's thread moved it there; named through a link to the root.
        session('thread', {
          onMachineHost: true,
          agentCwd: path.join(linked, 'catalog-portal-1a2b3c4d'),
        }),
        session('removed', { removedWorktree: { path: tree } as Session['removedWorktree'] }),
        session('elsewhere', { cwd: path.join(root, 'catalog-portal-other') }),
      ],
    } as Workspace;
    // The folder itself is gone (removed): its name is still read through its root.
    expect(sessionsNaming([workspace], tree).map(({ session: named }) => named.id)).toEqual([
      'own',
      'thread',
      'removed',
    ]);
  });
});
