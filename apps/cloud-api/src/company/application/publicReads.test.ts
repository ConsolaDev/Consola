import { describe, expect, it } from 'vitest';
import type { FolderRead, RepositoryReader } from './pluginPorts.js';
import { createPublicReads, NOT_FOUND_KEPT_SECONDS, UNSAID_RESET_SECONDS } from './publicReads.js';

// What credential-free reads keep and allow, over a stand-in reader that counts what reaches it.

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const REPOSITORY = 'sprocket/claude-code-marketplace';

const folder = (text: string): FolderRead => ({
  ok: true,
  files: { texts: [{ path: 'SKILL.md', content: text }], binaries: [] },
  digest: `digest of ${text}`,
  leftOut: [],
});

type Answer = Awaited<ReturnType<RepositoryReader['readFolders']>>;

function setUp(options: { keptBytes?: number; memberReadsPerMinute?: number } = {}) {
  let now = 1000;
  const asked: string[] = [];
  let next: Answer | null = null;
  const base: RepositoryReader = {
    async resolve(repository, { token }) {
      asked.push(`resolve ${repository}${token ? ' with token' : ''}`);
      return { kind: 'not-found' };
    },
    async readFolders(repository, sha, folders, token) {
      asked.push(
        `read ${repository} ${sha} ${folders.map((each) => each.path).join(',')}${token ? ' with token' : ''}`,
      );
      return (
        next ?? { kind: 'read', folders: folders.map((each) => folder(`${each.path} at ${sha}`)) }
      );
    },
  };
  const reads = createPublicReads({ nowSeconds: () => now }, options);
  const owner = reads.readerFor(base, { workspaceId: 'acme', limited: false });
  const member = reads.readerFor(base, { workspaceId: 'acme', limited: true });
  return {
    reads,
    owner,
    member,
    asked,
    answerNext: (answer: Answer | null) => {
      next = answer;
    },
    pass: (seconds: number) => {
      now += seconds;
    },
    now: () => now,
  };
}

describe('what a read with no credential returned', () => {
  it('is kept by repository in any case, commit and folder, and served again', async () => {
    const { owner, member, asked } = setUp();
    const first = await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }]);
    const again = await member.readFolders(REPOSITORY.toUpperCase(), SHA, [
      { path: 'a', keep: 'files' },
    ]);
    expect(again).toEqual(first);
    await owner.readFolders(REPOSITORY, OTHER, [{ path: 'a', keep: 'files' }]);
    expect(asked).toEqual([`read ${REPOSITORY} ${SHA} a`, `read ${REPOSITORY} ${OTHER} a`]);
  });

  it('reads only the folders it does not hold, and answers in the order asked', async () => {
    const { owner, asked } = setUp();
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'b', keep: 'files' }]);
    const both = await owner.readFolders(REPOSITORY, SHA, [
      { path: 'a', keep: 'files' },
      { path: 'b', keep: 'files' },
    ]);
    expect(asked).toEqual([`read ${REPOSITORY} ${SHA} b`, `read ${REPOSITORY} ${SHA} a`]);
    expect(both.kind === 'read' && both.folders.map((each) => each.ok && each.digest)).toEqual([
      `digest of a at ${SHA}`,
      `digest of b at ${SHA}`,
    ]);
  });

  it('answers a digest from a folder’s files, and no ask for files from its digest alone', async () => {
    const { owner, asked } = setUp();
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'digest' }]);
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }]);
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'digest' }]);
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }]);
    expect(asked).toHaveLength(2);
  });

  it('lets the least recently used go once past its bytes', async () => {
    // Each folder here weighs a little over 300 bytes: room for two.
    const { reads, owner, asked } = setUp({ keptBytes: 700 });
    for (const path of ['a', 'b']) {
      await owner.readFolders(REPOSITORY, SHA, [{ path, keep: 'files' }]);
    }
    // `a` is used again, so `b` is the least recently used when `c` comes.
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }]);
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'c', keep: 'files' }]);
    expect(reads.keptBytes()).toBeLessThanOrEqual(700);
    asked.length = 0;
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }]);
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'b', keep: 'files' }]);
    expect(asked).toEqual([`read ${REPOSITORY} ${SHA} b`]);
  });

  it('keeps nothing larger than all it may keep', async () => {
    const { reads, owner, asked } = setUp({ keptBytes: 100 });
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }]);
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }]);
    expect(reads.keptBytes()).toBe(0);
    expect(asked).toHaveLength(2);
  });

  it('is never what a read with a token gets, nor kept from one', async () => {
    const { owner, asked } = setUp();
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }]);
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }], 'ghs_sprocket');
    await owner.readFolders(REPOSITORY, OTHER, [{ path: 'a', keep: 'files' }], 'ghs_sprocket');
    await owner.readFolders(REPOSITORY, OTHER, [{ path: 'a', keep: 'files' }]);
    expect(asked).toEqual([
      `read ${REPOSITORY} ${SHA} a`,
      `read ${REPOSITORY} ${SHA} a with token`,
      `read ${REPOSITORY} ${OTHER} a with token`,
      `read ${REPOSITORY} ${OTHER} a`,
    ]);
  });
});

describe('a refusal of a read with no credential', () => {
  it('of a repository not there is kept for a while', async () => {
    const { owner, asked, pass } = setUp();
    expect(await owner.resolve(REPOSITORY, {})).toEqual({ kind: 'not-found' });
    expect(await owner.resolve(REPOSITORY, {})).toEqual({ kind: 'not-found' });
    expect(await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }])).toEqual({
      kind: 'not-found',
    });
    expect(asked).toEqual([`resolve ${REPOSITORY}`]);
    // A read with a token is never answered by it.
    await owner.resolve(REPOSITORY, { token: 'ghs_sprocket' });
    pass(NOT_FOUND_KEPT_SECONDS);
    await owner.resolve(REPOSITORY, {});
    expect(asked).toHaveLength(3);
  });

  it('of a repository too large is kept; one GitHub did not answer is not', async () => {
    const { owner, asked, answerNext } = setUp();
    answerNext({ kind: 'too-large', message: 'The repository is over 100 MB to download.' });
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }]);
    expect(await owner.readFolders(REPOSITORY, SHA, [{ path: 'b', keep: 'files' }])).toEqual({
      kind: 'too-large',
      message: 'The repository is over 100 MB to download.',
    });
    answerNext({ kind: 'unavailable' });
    await owner.readFolders(REPOSITORY, OTHER, [{ path: 'a', keep: 'files' }]);
    await owner.readFolders(REPOSITORY, OTHER, [{ path: 'a', keep: 'files' }]);
    expect(asked).toHaveLength(3);
  });
});

describe('a limit', () => {
  it('GitHub said is kept until it resets, for every workspace, and stops no read with a token', async () => {
    const { reads, owner, asked, answerNext, pass, now } = setUp();
    const resetsAt = new Date((now() + 120) * 1000).toISOString();
    answerNext({ kind: 'rate-limited', resetsAt, by: 'github' });
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }]);
    answerNext(null);
    const theirs = reads.readerFor(
      {
        resolve: async () => ({ kind: 'not-found' }),
        readFolders: async () => ({ kind: 'unavailable' }),
      },
      { workspaceId: 'umbrella', limited: false },
    );
    expect(await theirs.resolve(REPOSITORY, {})).toEqual({
      kind: 'rate-limited',
      resetsAt,
      by: 'github',
    });
    expect(
      await owner.readFolders(REPOSITORY, OTHER, [{ path: 'a', keep: 'files' }]),
    ).toMatchObject({
      kind: 'rate-limited',
    });
    await owner.readFolders(REPOSITORY, OTHER, [{ path: 'a', keep: 'files' }], 'ghs_sprocket');
    expect(asked).toEqual([
      `read ${REPOSITORY} ${SHA} a`,
      `read ${REPOSITORY} ${OTHER} a with token`,
    ]);
    pass(120);
    expect(
      await owner.readFolders(REPOSITORY, OTHER, [{ path: 'a', keep: 'files' }]),
    ).toMatchObject({
      kind: 'read',
    });
  });

  it('GitHub did not say the reset of holds for a minute', async () => {
    const { owner, answerNext, pass, now } = setUp();
    const at = now();
    answerNext({ kind: 'rate-limited', resetsAt: null, by: 'github' });
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }]);
    answerNext(null);
    expect(await owner.resolve(REPOSITORY, {})).toEqual({
      kind: 'rate-limited',
      resetsAt: new Date((at + UNSAID_RESET_SECONDS) * 1000).toISOString(),
      by: 'github',
    });
    pass(UNSAID_RESET_SECONDS);
    expect(await owner.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }])).toMatchObject({
      kind: 'read',
    });
  });

  it('of a workspace’s members counts the reads that reach GitHub, a minute at a time', async () => {
    const { reads, owner, member, asked, pass, now } = setUp({ memberReadsPerMinute: 2 });
    const from = now();
    await member.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }]);
    await member.readFolders(REPOSITORY, SHA, [{ path: 'a', keep: 'files' }]);
    await member.readFolders(REPOSITORY, OTHER, [{ path: 'a', keep: 'files' }]);
    expect(await member.readFolders(REPOSITORY, SHA, [{ path: 'b', keep: 'files' }])).toEqual({
      kind: 'rate-limited',
      resetsAt: new Date((from + 60) * 1000).toISOString(),
      by: 'workspace',
    });
    // The second read of `a` was kept, so it was not counted.
    expect(asked).toHaveLength(2);
    // Owners and admins, and another workspace's members, are not counted against it.
    await owner.readFolders(REPOSITORY, SHA, [{ path: 'b', keep: 'files' }]);
    const theirs = reads.readerFor(
      {
        resolve: async () => ({ kind: 'not-found' }),
        readFolders: async () => ({ kind: 'unavailable' }),
      },
      { workspaceId: 'umbrella', limited: true },
    );
    expect(await theirs.readFolders(REPOSITORY, OTHER, [{ path: 'c', keep: 'files' }])).toEqual({
      kind: 'unavailable',
    });
    pass(60);
    expect(await member.readFolders(REPOSITORY, SHA, [{ path: 'c', keep: 'files' }])).toMatchObject(
      {
        kind: 'read',
      },
    );
  });
});
