import { describe, expect, it } from 'vite-plus/test';
import {
  handoffItemIds,
  handoffSettled,
  BRANCH_NAME_TIMEOUT,
  BRANCH_NAMING,
  consolaBranch,
  decideWorkspaceStart,
  folderHash,
  handoffAnswer,
  isTemporaryBranch,
  listAnswer,
  readHandoffArgs,
  readListArgs,
  repositoryFolderName,
  statusAnswer,
  temporaryBranch,
  WORKTREE_HANDOFF_TOOL,
  WORKTREE_LIST_TOOL,
  WORKTREE_STATUS_TOOL,
  WORKTREE_TOOLS,
  worktreeFolderName,
  withCollisionSuffix,
} from './worktrees.ts';
import type { WorkspaceStartFacts } from './worktrees.ts';
import * as Duration from 'effect/Duration';

describe('a conversation’s worktree branch', () => {
  it('starts on a temporary branch of eight hex digits under consola/', () => {
    expect(temporaryBranch('1a2b3c4d')).toBe('consola/1a2b3c4d');
    expect(isTemporaryBranch('consola/1a2b3c4d')).toBe(true);
    expect(() => temporaryBranch('xyz')).toThrow();
  });

  it.each([
    'consola/fix-the-sprocket',
    'consola/1A2B3C4D',
    'consola/1a2b3c4',
    'feature/1a2b3c4d',
    '1a2b3c4d',
  ])('reads %s as no temporary branch', (branch) => {
    expect(isTemporaryBranch(branch)).toBe(false);
  });

  it('is always named under consola/, never a settings prefix', () => {
    expect(BRANCH_NAMING).toEqual({ mode: 'static', prefix: 'consola', instructions: '' });
    expect(consolaBranch('Fix the sprocket')).toBe('consola/fix-the-sprocket');
    expect(consolaBranch('consola/fix-the-sprocket')).toBe('consola/fix-the-sprocket');
    expect(consolaBranch('consola/consola/fix')).toBe('consola/fix');
    expect(consolaBranch('feature/login')).toBe('consola/feature/login');
    expect(consolaBranch('../../etc')).toBe('consola/etc');
    expect(consolaBranch('')).toBe('consola/update');
  });

  it('waits twenty seconds at most for a generated name', () => {
    expect(Duration.toMillis(BRANCH_NAME_TIMEOUT)).toBe(20_000);
  });
});

describe('a worktree’s folder name', () => {
  it('is the repository and the temporary branch’s digits, for a temporary branch', () => {
    expect(
      worktreeFolderName({
        repository: 'catalog-portal',
        branch: 'consola/1a2b3c4d',
        commonDir: '/src/catalog-portal/.git',
      }),
    ).toBe('catalog-portal-1a2b3c4d');
  });

  it('is the repository, the branch and eight digits of the repository and branch, for a named one', () => {
    const name = worktreeFolderName({
      repository: 'catalog-portal',
      branch: 'consola/fix-the-sprocket',
      commonDir: '/src/catalog-portal/.git',
    });
    expect(name).toBe(
      `catalog-portal-fix-the-sprocket-${folderHash('/src/catalog-portal/.git\0consola/fix-the-sprocket')}`,
    );
    expect(name).toMatch(/^catalog-portal-fix-the-sprocket-[0-9a-f]{8}$/);
    // Another repository, or another branch, is another name.
    expect(
      worktreeFolderName({
        repository: 'catalog-portal',
        branch: 'consola/fix-the-sprocket',
        commonDir: '/elsewhere/catalog-portal/.git',
      }),
    ).not.toBe(name);
  });

  it('is one folder name: no slash, nothing hidden, nothing long', () => {
    const name = worktreeFolderName({
      repository: repositoryFolderName('..'),
      branch: `consola/${'a/'.repeat(80)}b`,
      commonDir: '/x/.git',
    });
    expect(name).not.toContain('/');
    expect(name.startsWith('.')).toBe(false);
    expect(name.length).toBeLessThanOrEqual(100);
  });

  it('reads a repository folder’s name as one folder name', () => {
    expect(repositoryFolderName('catalog-portal')).toBe('catalog-portal');
    expect(repositoryFolderName('catalog portal')).toBe('catalog-portal');
    expect(repositoryFolderName('..')).toBe('repository');
    expect(repositoryFolderName('')).toBe('repository');
  });

  it('takes -2, -3… on a collision', () => {
    expect(withCollisionSuffix('catalog-portal-1a2b3c4d', 1)).toBe('catalog-portal-1a2b3c4d');
    expect(withCollisionSuffix('catalog-portal-1a2b3c4d', 2)).toBe('catalog-portal-1a2b3c4d-2');
    expect(withCollisionSuffix('catalog-portal-1a2b3c4d', 3)).toBe('catalog-portal-1a2b3c4d-3');
  });

  it('hashes to eight hex digits, the same each time', () => {
    expect(folderHash('sprocket')).toMatch(/^[0-9a-f]{8}$/);
    expect(folderHash('sprocket')).toBe(folderHash('sprocket'));
    expect(folderHash('sprocket')).not.toBe(folderHash('sprockets'));
  });
});

describe('decideWorkspaceStart', () => {
  const facts: WorkspaceStartFacts = {
    offersWorktrees: true,
    ownThread: true,
    strategy: { type: 'worktree', baseRef: 'main', startFromOrigin: true },
    hasMessages: false,
    hasRuns: false,
    worktreePath: null,
    folder: 'top-level',
  };

  it('runs a new conversation’s first message that asks for a new worktree or an existing one', () => {
    expect(decideWorkspaceStart(facts)).toBe('run');
    expect(
      decideWorkspaceStart({
        ...facts,
        strategy: { type: 'existing_worktree', worktreePath: '/w/catalog-portal-1a2b3c4d' },
      }),
    ).toBe('run');
  });

  it.each<[string, Partial<WorkspaceStartFacts>, RegExp]>([
    ['a host with no worktrees folder', { offersWorktrees: false }, /makes no worktrees/],
    ['a side chat', { ownThread: false }, /session’s own thread/],
    ['the project root', { strategy: { type: 'root' } }, /new worktree from a base/],
    [
      'a branch it names',
      { strategy: { type: 'worktree', baseRef: 'main', startFromOrigin: true, branch: 'x' } },
      /new worktree from a base/,
    ],
    [
      'tracked repositories',
      {
        strategy: {
          type: 'worktree',
          baseRef: 'main',
          startFromOrigin: true,
          repositories: [{ path: '/a' }],
        },
      },
      /new worktree from a base/,
    ],
    ['no strategy at all', { strategy: undefined }, /new worktree from a base/],
    ['a thread with a message', { hasMessages: true }, /first message/],
    ['a thread with a run', { hasRuns: true }, /first message/],
    ['a thread in a worktree already', { worktreePath: '/w/x' }, /already works in a worktree/],
    ['a folder that is a linked worktree', { folder: 'linked-worktree' }, /is itself a worktree/],
    ['a folder below its repository’s top', { folder: 'below-top-level' }, /top folder/],
    ['a folder that is no repository', { folder: 'not-a-repository' }, /not a git repository/],
    [
      'a base that reads as an option',
      {
        strategy: {
          type: 'worktree',
          baseRef: '--upload-pack=touch /tmp/x',
          startFromOrigin: true,
        },
      },
      /base/,
    ],
    [
      'a base that climbs out with ..',
      { strategy: { type: 'worktree', baseRef: 'main..other', startFromOrigin: true } },
      /base/,
    ],
    [
      'a base with a reflog selector',
      { strategy: { type: 'worktree', baseRef: 'main@{1}', startFromOrigin: true } },
      /base/,
    ],
  ])('refuses %s, in words', (_name, change, words) => {
    const decision = decideWorkspaceStart({ ...facts, ...change });
    expect(decision).not.toBe('run');
    expect(decision).toMatch(words);
  });
});

describe('the worktree tools', () => {
  it('are three, named consola_worktree_*', () => {
    expect(WORKTREE_TOOLS.map((tool) => tool.name)).toEqual([
      WORKTREE_HANDOFF_TOOL,
      WORKTREE_STATUS_TOOL,
      WORKTREE_LIST_TOOL,
    ]);
    expect(WORKTREE_TOOLS.map((tool) => tool.name)).toEqual([
      'consola_worktree_handoff',
      'consola_worktree_status',
      'consola_worktree_list',
    ]);
  });

  it('tell an agent to move with the handoff rather than make a worktree itself', () => {
    const handoff = WORKTREE_TOOLS.find((tool) => tool.name === WORKTREE_HANDOFF_TOOL);
    expect(handoff?.description).toMatch(/git worktree add/);
    expect(handoff?.description).toMatch(/instead/);
    // Its worktree checks out no submodule, which the agent may do itself.
    expect(handoff?.description).toMatch(/git submodule update --init/);
    expect(handoff?.annotations?.readOnlyHint).toBe(false);
    expect(Object.keys(handoff?.inputSchema.properties ?? {}).sort()).toEqual([
      'baseRef',
      'branch',
      'continuationPrompt',
      'startFromOrigin',
    ]);
    for (const tool of WORKTREE_TOOLS.filter((candidate) => candidate !== handoff)) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
    }
  });

  it('list well-formed schemas: every required field is a property', () => {
    for (const tool of WORKTREE_TOOLS) {
      expect(tool.inputSchema.type).toBe('object');
      for (const field of tool.inputSchema.required) {
        expect(tool.inputSchema.properties).toHaveProperty(field);
      }
    }
  });
});

describe('readHandoffArgs', () => {
  it('reads what the agent asked, each field optional', () => {
    expect(readHandoffArgs({})).toEqual({ ok: true });
    expect(readHandoffArgs(undefined)).toEqual({ ok: true });
    expect(
      readHandoffArgs({
        branch: 'fix the sprocket',
        baseRef: 'origin/main',
        startFromOrigin: false,
        continuationPrompt: 'Carry on with the fix.',
      }),
    ).toEqual({
      ok: true,
      branch: 'consola/fix-the-sprocket',
      baseRef: 'origin/main',
      startFromOrigin: false,
      continuationPrompt: 'Carry on with the fix.',
    });
  });

  it.each<[string, unknown, RegExp]>([
    ['a list', [], /object/],
    ['a branch that is not text', { branch: 3 }, /branch/],
    ['a base that is not text', { baseRef: 3 }, /baseRef/],
    ['a base that reads as an option', { baseRef: '--upload-pack=x' }, /baseRef/],
    ['a base with a space', { baseRef: 'main branch' }, /baseRef/],
    ['a base with ..', { baseRef: 'main..other' }, /baseRef/],
    ['a base with a reflog selector', { baseRef: 'main@{1}' }, /baseRef/],
    ['startFromOrigin that is not true or false', { startFromOrigin: 'yes' }, /startFromOrigin/],
    ['an empty continuation', { continuationPrompt: '  ' }, /continuationPrompt/],
    [
      'a continuation past its size',
      { continuationPrompt: 'a'.repeat(40_000) },
      /continuationPrompt/,
    ],
  ])('refuses %s, in words', (_name, args, words) => {
    const read = readHandoffArgs(args);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error).toMatch(words);
  });
});

describe('readListArgs', () => {
  it('reads a query and a limit, twenty by default', () => {
    expect(readListArgs({})).toEqual({ ok: true, limit: 20 });
    expect(readListArgs({ query: ' fix ', limit: 5 })).toEqual({
      ok: true,
      query: 'fix',
      limit: 5,
    });
  });

  it.each<[string, unknown]>([
    ['a limit of none', { limit: 0 }],
    ['a limit past a hundred', { limit: 101 }],
    ['a limit that is not whole', { limit: 1.5 }],
    ['a query that is not text', { query: 3 }],
  ])('refuses %s', (_name, args) => {
    expect(readListArgs(args).ok).toBe(false);
  });
});

describe('the worktree tools’ answers', () => {
  it('say where a handoff moved the conversation, and what happens next', () => {
    const moved = handoffAnswer({
      worktreePath: '/w/catalog-portal-1a2b3c4d',
      branch: 'consola/fix-the-sprocket',
      continues: true,
    });
    expect(moved.isError).toBe(false);
    expect(JSON.stringify(moved)).toMatch(/catalog-portal-1a2b3c4d/);
    expect(JSON.stringify(moved)).toMatch(/next turn/);
    const waits = handoffAnswer({
      worktreePath: '/w/catalog-portal-1a2b3c4d',
      branch: 'consola/fix-the-sprocket',
      continues: false,
    });
    expect(JSON.stringify(waits)).toMatch(/waits for the person/);
  });

  it('say where the conversation works', () => {
    const inRoot = statusAnswer({
      projectRoot: '/src/catalog-portal',
      worktreePath: null,
      branch: 'main',
    });
    expect(inRoot).toMatchObject({
      isError: false,
      structured: { folder: '/src/catalog-portal', inWorktree: false, branch: 'main' },
    });
    const inWorktree = statusAnswer({
      projectRoot: '/src/catalog-portal',
      worktreePath: '/w/catalog-portal-1a2b3c4d',
      branch: 'consola/fix',
    });
    expect(inWorktree).toMatchObject({
      structured: { folder: '/w/catalog-portal-1a2b3c4d', inWorktree: true },
    });
  });

  it('list branches and where each is checked out', () => {
    const listed = listAnswer({
      refs: [
        { name: 'main', current: true, worktreePath: '/src/catalog-portal' },
        { name: 'consola/fix', current: false, worktreePath: '/w/catalog-portal-1a2b3c4d' },
        { name: 'old', current: false, worktreePath: null },
      ],
      totalCount: 3,
    });
    expect(listed).toMatchObject({ isError: false });
    expect(JSON.stringify(listed)).toMatch(/consola\/fix/);
    expect(JSON.stringify(listed)).toMatch(/not checked out/);
  });
});

describe('when a handoff may move its conversation', () => {
  const item = (id: string, toolName: string | null, status: string) => ({
    id,
    type: 'dynamic_tool',
    toolName,
    status,
  });
  const run = (status: string) => ({ status });

  it('waits while a turn runs and the handoff’s own tool call has not finished', () => {
    const answeredWhile = {
      runs: [run('running')],
      turnItems: [item('handoff-1', 'mcp__t3-code__consola_worktree_handoff', 'running')],
    };
    const before = handoffItemIds(answeredWhile);
    expect(handoffSettled(answeredWhile, before)).toBe(false);
    // The CLI recorded the answer: the tool call is done, and the move may end the turn.
    expect(
      handoffSettled(
        {
          runs: [run('running')],
          turnItems: [item('handoff-1', 'mcp__t3-code__consola_worktree_handoff', 'completed')],
        },
        before,
      ),
    ).toBe(true);
    // Codex names an MCP tool by its server and tool alike.
    expect(
      handoffSettled(
        {
          runs: [run('running')],
          turnItems: [item('handoff-2', 't3-code.consola_worktree_handoff', 'completed')],
        },
        before,
      ),
    ).toBe(true);
  });

  it('never takes an earlier handoff’s finished call, or another tool, for this one', () => {
    const earlier = {
      runs: [run('running')],
      turnItems: [
        item('handoff-0', 'mcp__t3-code__consola_worktree_handoff', 'completed'),
        item('status-1', 'mcp__t3-code__consola_worktree_status', 'completed'),
      ],
    };
    expect(handoffSettled(earlier, handoffItemIds(earlier))).toBe(false);
  });

  it('moves at once where no turn runs', () => {
    expect(handoffSettled({ runs: [run('completed')], turnItems: [] }, new Set())).toBe(true);
    expect(handoffSettled({ runs: [], turnItems: [] }, new Set())).toBe(true);
  });
});
