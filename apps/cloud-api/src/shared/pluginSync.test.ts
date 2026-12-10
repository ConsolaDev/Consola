import { describe, expect, it } from 'vitest';
import { NO_SUCH_REF, placeOf } from './pluginPlace.js';
import {
  cutWords,
  folderKey,
  isSilenceOver,
  resetOf,
  stopWords,
  syncEntries,
} from './pluginSync.js';
import type {
  AskedPlace,
  EntryToSync,
  FolderSource,
  FolderState,
  ReadStop,
  RowFacts,
  SyncFolder,
  SyncLimits,
} from './pluginSync.js';

const COMMIT = 'a'.repeat(40);
const AT = Date.UTC(2026, 11, 2, 9) / 1000;

/** A home's folders: what is stored, what GitHub answers, and how many files were held at once. */
function fakeSource(home: SyncFolder['home'], refuses: (folder: SyncFolder) => ReadStop | null) {
  const stored = new Map<string, FolderState>();
  const reads: string[][] = [];
  const opened: string[] = [];
  /** Until when each check of what is public might go on. */
  const asked: number[] = [];
  /** Stored folders there is no asking of. */
  const unasked = new Set<string>();
  const source: FolderSource<string> = {
    known: async (folders, until) => {
      asked.push(until);
      return {
        states: new Map(
          folders.flatMap((folder) => {
            const state = stored.get(folderKey(folder));
            return state ? [[folderKey(folder), state] as const] : [];
          }),
        ),
        unasked: new Set(folders.map(folderKey).filter((key) => unasked.has(key))),
        stop: null,
      };
    },
    async read(folders) {
      reads.push(folders.map(({ path }) => path));
      const [first] = folders;
      const stop = first ? refuses(first) : null;
      if (stop) return stop;
      const states = new Map(
        folders.map((folder) => [
          folderKey(folder),
          { state: 'read', digest: `digest of ${folder.path}`, bytes: 100 } as const,
        ]),
      );
      for (const [key, state] of states) stored.set(key, state);
      return { kind: 'stored', states };
    },
    async files(folder) {
      opened.push(folder.path);
      return `files of ${folder.path}`;
    },
  };
  return { home, source, stored, reads, opened, asked, unasked };
}

const folder = (path: string, home: SyncFolder['home'] = 'public'): SyncFolder => ({
  home,
  repository: home === 'public' ? 'sprocket/tools' : 'sprocket/secrets',
  commit: COMMIT,
  path,
});

const at = (name: string, row: RowFacts | null = null): EntryToSync => ({
  name,
  row,
  place: { kind: 'folder', folder: folder(name) },
});

const rowOf = (name: string, checkedAt = '2026-12-01T09:00:00.000Z'): RowFacts => ({
  state: 'ready',
  folder: { home: 'public', key: folderKey(folder(name)) },
  digest: `digest of ${name}`,
  checkedAt,
});

function running(
  given: {
    limits?: Partial<SyncLimits>;
    refuses?: (folder: SyncFolder) => ReadStop | null;
    now?: () => number;
  } = {},
) {
  const refuses = given.refuses ?? (() => null);
  const open = fakeSource('public', refuses);
  const own = fakeSource('private', refuses);
  return {
    open,
    own,
    sync: (entries: EntryToSync[], roundAt: string | null = null) =>
      syncEntries<string, string>({
        entries,
        roundAt,
        sources: { public: open.source, private: own.source },
        read: (name, files) =>
          name === 'broken'
            ? { ok: false, problem: 'It is no plugin.' }
            : { ok: true, summary: `${name} from ${files ?? 'nothing'}` },
        nowSeconds: given.now ?? (() => AT),
        full: 'There is no room for it.',
        ...(given.limits ? { limits: given.limits } : {}),
      }),
  };
}

const names = (count: number) => Array.from({ length: count }, (_, index) => `p${index}`);

describe('syncEntries', () => {
  it('reads each entry from its folder’s stored files, and says why one cannot be had', async () => {
    const { sync } = running();
    const read = await sync([
      at('review-kit'),
      at('broken'),
      { name: 'npm', row: null, place: { kind: 'refused', problem: 'It is on npm.' } },
    ]);
    expect(read.written).toEqual(
      new Map([
        ['npm', { state: 'refused', problem: 'It is on npm.', folder: null }],
        [
          'review-kit',
          {
            state: 'ready',
            folder: folder('review-kit'),
            digest: 'digest of review-kit',
            bytes: 100,
            summary: 'review-kit from files of review-kit',
          },
        ],
        [
          'broken',
          { state: 'refused', problem: 'It is no plugin.', folder: folder('broken'), bytes: 100 },
        ],
      ]),
    );
    expect(read.left).toEqual([]);
    expect(read.stop).toBeNull();
  });

  it('downloads only what is not stored, and opens no plugin whose row is right', async () => {
    const { sync, open } = running();
    open.stored.set(folderKey(folder('notes')), {
      state: 'read',
      digest: 'digest of notes',
      bytes: 100,
    });
    open.stored.set(folderKey(folder('moved')), {
      state: 'read',
      digest: 'another digest',
      bytes: 100,
    });
    const read = await sync([
      at('notes', rowOf('notes')),
      at('moved', rowOf('moved')),
      at('review-kit'),
    ]);
    expect(open.reads).toEqual([['review-kit']]);
    expect(read.unchanged).toEqual(['notes']);
    expect([...read.written.keys()].sort()).toEqual(['moved', 'review-kit']);
    expect(open.opened.sort()).toEqual(['moved', 'review-kit']);
  });

  // One archive download per (home, repository, commit) group, passing batchSize for bounded flushes.
  it('downloads each repository at a commit once, passing batchSize for bounded flushing', async () => {
    const { sync, open } = running({ limits: { foldersPerDownload: 2 } });
    await sync(names(5).map((name) => at(name)));
    expect(open.reads).toEqual([names(5)]);
    expect(open.opened).toEqual(names(5));
  });

  it.each([
    ['plugins', { plugins: 4, foldersPerDownload: 2 }, 4],
    ['bytes', { bytes: 250, foldersPerDownload: 2 }, 4],
    ['what is held of them', { summaries: 1 }, 1],
  ] as const)('leaves the rest for the next sync past its %s', async (_what, limits, whole) => {
    const { sync, open } = running({ limits });
    const entries = names(7);
    const first = await sync(entries.map((name) => at(name)));
    expect([...first.written.keys()]).toEqual(entries.slice(0, whole));
    expect(first.left).toEqual(entries.slice(whole));
    expect(first.leftStay).toEqual([]);
    expect(first.stop).toBeNull();

    // The next goes on where it stopped.
    const read = open.opened.length;
    const second = await sync(
      entries.map((name) => at(name, first.written.has(name) ? rowOf(name) : null)),
    );
    expect(second.written.keys().next().value).toBe(entries[whole]);
    expect(open.opened.slice(read)).not.toContain(entries[0]);
  });

  it('stops at its time, and leaves what it did not reach', async () => {
    let now = AT;
    const { sync } = running({ now: () => (now += 100), limits: { foldersPerDownload: 1 } });
    const read = await sync(names(20).map((name) => at(name)));
    expect(read.left.length).toBeGreaterThan(0);
    expect(read.written.size + read.left.length).toBe(20);
  });

  it('keeps the row of an entry it left only while the entry is still what the row holds', async () => {
    const { sync } = running({ limits: { plugins: 0 } });
    const read = await sync([at('changed', null), at('same', rowOf('another folder'))]);
    expect(read.left.sort()).toEqual(['changed', 'same']);
    expect(read.leftStay).toEqual(['same']);
  });

  it('takes the entries no sync has reached for longest first', async () => {
    const { sync } = running({ limits: { plugins: 2, foldersPerDownload: 1 } });
    const read = await sync([
      at('lately', { ...rowOf('lately', '2026-12-02T08:00:00.000Z'), digest: 'old' }),
      at('long-ago', { ...rowOf('long-ago', '2026-11-01T08:00:00.000Z'), digest: 'old' }),
      at('never'),
    ]);
    expect([...read.written.keys()]).toEqual(['never', 'long-ago']);
  });

  it('downloads no more than one list may hold, and says so of the rest, for good', async () => {
    const { sync, open } = running({ limits: { stored: 250, foldersPerDownload: 1 } });
    const kept = { ...rowOf('kept'), folder: { home: 'public' as const, key: 'an older one' } };
    open.stored.set(folderKey(folder('stored')), { state: 'read', digest: 'd', bytes: 100 });
    const read = await sync([
      at('stored'),
      at('one'),
      at('two'),
      at('three'),
      at('kept', { ...kept, checkedAt: '2026-12-02T08:00:00.000Z' }),
    ]);
    expect(open.reads).toEqual([['one', 'two', 'three', 'kept']]);
    expect(read.written.get('three')).toEqual({
      state: 'refused',
      problem: 'There is no room for it.',
      folder: null,
    });
    // One stored before stays as it is, and none of them is left for a next sync.
    expect(read.unchanged).toEqual(['kept']);
    expect(read.noRoom).toEqual(['three', 'kept']);
    expect(read.left).toEqual([]);
  });

  describe('asking', () => {
    const asks = (count: number, ask: (name: string) => void): EntryToSync[] =>
      names(count).map((name) => ({
        name,
        row: null,
        place: {
          kind: 'ask',
          home: 'public',
          ask: async () => {
            ask(name);
            return { kind: 'folder', folder: folder(name) };
          },
        },
      }));

    it('always leaves time to download, however long GitHub takes to answer', async () => {
      let now = AT;
      const { open, sync } = running({ now: () => now, limits: { seconds: 100 } });
      let asked = 0;
      const read = await sync(
        asks(50, () => {
          asked += 1;
          now += 10;
        }),
      );
      // 40 of its 100 seconds, then what it reached is downloaded.
      expect(asked).toBe(4);
      expect(open.reads.flat()).toHaveLength(4);
      expect([read.written.size, read.left.length]).toEqual([4, 46]);
    });

    it('what is still public ends before the downloads too', async () => {
      const { open, sync } = running({ limits: { seconds: 100 } });
      await sync([at('one')]);
      expect(open.asked).toEqual([AT + 60]);
    });

    it('leaves as it was an entry whose stored folder there was no asking of', async () => {
      const { open, sync } = running();
      open.stored.set(folderKey(folder('one')), { state: 'read', digest: 'new', bytes: 100 });
      open.unasked.add(folderKey(folder('one')));
      const read = await sync([at('one', rowOf('one')), at('two')]);
      expect([read.left, read.leftStay, [...read.written.keys()]]).toEqual([
        ['one'],
        ['one'],
        ['two'],
      ]);
    });
  });

  describe('a ref that has to be asked', () => {
    const asking = (
      name: string,
      ask: () => Promise<AskedPlace>,
      row: RowFacts | null = null,
      home: SyncFolder['home'] = 'public',
    ): EntryToSync => ({ name, row, place: { kind: 'ask', home, ask } });

    it('is where it leads, or refused in words', async () => {
      const { sync } = running();
      const read = await sync([
        asking('found', async () => ({ kind: 'folder', folder: folder('found') })),
        asking('lost', async () => ({ kind: 'refused', problem: NO_SUCH_REF })),
      ]);
      expect(read.written.get('found')).toMatchObject({ state: 'ready' });
      expect(read.written.get('lost')).toEqual({
        state: 'refused',
        problem: NO_SUCH_REF,
        folder: null,
      });
    });

    it('is not asked again in the same round of syncs, so the next ones reach the rest', async () => {
      const { sync } = running();
      const asked: string[] = [];
      const ask = (name: string) => async (): Promise<AskedPlace> => {
        asked.push(name);
        return { kind: 'folder', folder: folder(name) };
      };
      const roundAt = '2026-12-02T08:30:00.000Z';
      const read = await sync(
        [
          asking('done', ask('done'), rowOf('done', '2026-12-02T08:45:00.000Z')),
          asking('not yet', ask('not yet'), rowOf('not yet', '2026-12-01T08:45:00.000Z')),
        ],
        roundAt,
      );
      expect(asked).toEqual(['not yet']);
      expect(read.reachedBefore).toEqual(['done']);
    });

    it('that one credential’s limit stops leaves what is read with another alone', async () => {
      const { sync, own, open } = running();
      const limited: ReadStop = { kind: 'rate-limited', resetsAt: null };
      let asked = 0;
      const ask = async (): Promise<AskedPlace> => {
        asked += 1;
        return limited;
      };
      const read = await sync([
        asking('public one', ask),
        asking('public two', ask),
        { name: 'own', row: null, place: { kind: 'folder', folder: folder('own', 'private') } },
      ]);
      expect(asked).toBe(1);
      expect(read.left).toEqual(['public one', 'public two']);
      expect(read.written.get('own')).toMatchObject({ state: 'ready' });
      expect(read.stop).toEqual(limited);
      expect([own.reads, open.reads]).toEqual([[['own']], []]);
    });

    it('that a limit stops still leaves what was asked before it to be read', async () => {
      const { sync, open } = running();
      const read = await sync([
        asking('first', async () => ({ kind: 'folder', folder: folder('first') })),
        asking('second', async () => ({ kind: 'spent', until: AT + 60 })),
      ]);
      expect(open.reads).toEqual([['first']]);
      expect([...read.written.keys()]).toEqual(['first']);
      expect(read.left).toEqual(['second']);
    });
  });

  describe('that GitHub does not answer', () => {
    const atRepo = (name: string, row: RowFacts | null = null): EntryToSync => ({
      name,
      row,
      place: {
        kind: 'folder',
        folder: { home: 'public', repository: `sprocket/${name}`, commit: COMMIT, path: name },
      },
    });

    it('for one entry goes on with the rest, and leaves that one unread', async () => {
      const { sync } = running({
        refuses: ({ path }) => (path === 'p0' || path === 'p1' ? { kind: 'unavailable' } : null),
      });
      const row = { ...rowOf('p1'), digest: 'old' };
      const read = await sync([atRepo('p0'), atRepo('p1', row), atRepo('p2')]);
      expect(read.written.get('p0')).toEqual({ state: 'unread', folder: null });
      expect(read.unchanged).toEqual(['p1']);
      expect(read.written.get('p2')).toMatchObject({ state: 'ready' });
      // It is still to read, and the sync says why and goes on in an hour.
      expect(read.left).toEqual(['p0']);
      expect(cutWords(read, AT)).toEqual({
        state: 'failed',
        problem: 'GitHub did not answer. One plugin is still to read: p0.',
        nextAt: AT + 3600,
      });
    });

    it('says nothing of an entry refused before either, and asks of it behind the others', async () => {
      const asked: string[] = [];
      const ask = (name: string, answer: AskedPlace) => ({
        ...at(name, { ...rowOf(name, '2026-12-02T09:00:00.000Z'), state: 'refused' as const }),
        place: {
          kind: 'ask' as const,
          home: 'public' as const,
          ask: async () => {
            asked.push(name);
            return answer;
          },
        },
      });
      const { sync } = running();
      const silent = ask('silent', { kind: 'unavailable' });
      expect((await sync([silent])).written.get('silent')).toEqual({
        state: 'unread',
        folder: null,
      });
      const row = { state: 'unread' as const, folder: null, digest: null };
      const again = { ...silent, row: { ...row, checkedAt: '2026-12-02T09:30:00.000Z' } };
      asked.length = 0;
      // In the same round of syncs too: it was asked, and not answered.
      const roundAt = '2026-12-02T09:15:00.000Z';
      await sync([again, ask('other', { kind: 'folder', folder: folder('other') })], roundAt);
      expect(asked).toEqual(['other', 'silent']);
    });

    it('stops asking after a few, and leaves the rest', async () => {
      const { sync, open } = running({
        limits: { unanswered: 3 },
        refuses: () => ({ kind: 'unavailable' }),
      });
      const read = await sync(names(9).map((name) => atRepo(name)));
      expect(open.reads).toHaveLength(3);
      expect(read.left).toEqual(names(9));
      expect([...read.written.keys()]).toEqual(names(3));
      expect(read.stop).toEqual({ kind: 'unavailable' });
      // All of it for GitHub's silence, the plugins it was not asked of any more included.
      expect([read.silent, read.limit]).toEqual([names(9), null]);
    });

    it('is told apart from a limit, which left others', async () => {
      const limited = { kind: 'rate-limited', resetsAt: null } as const;
      const { sync } = running({
        refuses: ({ path }) => (path === 'p0' ? { kind: 'unavailable' } : limited),
      });
      const read = await sync(names(3).map((name) => atRepo(name)));
      expect([read.left, read.silent, read.limit]).toEqual([names(3), ['p0'], limited]);
    });

    it('is asked of again for three hours, then not in that round of syncs', () => {
      const roundAt = new Date(AT * 1000).toISOString();
      const all = { left: ['notes'], silent: ['notes'] };
      expect(isSilenceOver(all, null, AT)).toBe(false);
      expect(isSilenceOver(all, roundAt, AT + 3 * 3600 - 1)).toBe(false);
      expect(isSilenceOver(all, roundAt, AT + 3 * 3600)).toBe(true);
      // While a limit left others, the round goes on to them.
      const some = { left: ['notes', 'review-kit'], silent: ['notes'] };
      expect(isSilenceOver(some, roundAt, AT + 9 * 3600)).toBe(false);
      expect(isSilenceOver({ left: [], silent: [] }, roundAt, AT + 9 * 3600)).toBe(false);
    });
  });

  describe('single-pass downloads and in-memory parsing', () => {
    it('downloads more than foldersPerDownload folders from one repository commit in a single read call', async () => {
      const budgets: Array<{ batchSize: number; maxBytes: number }> = [];
      const readCalls: string[][] = [];
      const base = fakeSource('public', () => null);
      const source: FolderSource<string> = {
        ...base.source,
        async read(folders, budget) {
          readCalls.push(folders.map(({ path }) => path));
          if (budget) budgets.push({ batchSize: budget.batchSize, maxBytes: budget.maxBytes });
          return base.source.read(folders, budget);
        },
      };
      const read = await syncEntries<string, string>({
        entries: names(25).map((name) => at(name)),
        roundAt: null,
        sources: { public: source, private: fakeSource('private', () => null).source },
        read: (name, files) => ({ ok: true, summary: `${name} from ${files ?? 'nothing'}` }),
        nowSeconds: () => AT,
        full: 'There is no room for it.',
        limits: { foldersPerDownload: 10 },
      });
      expect(readCalls).toHaveLength(1);
      expect(readCalls[0]).toEqual(names(25));
      expect(budgets).toEqual([{ batchSize: 10, maxBytes: expect.any(Number) as number }]);
      expect(read.written.size).toBe(25);
      expect(read.left).toEqual([]);
    });

    it('parses newly downloaded folders from in-memory files and only queries source.files for cached folders', async () => {
      const base = fakeSource('public', () => null);
      base.stored.set(folderKey(folder('cached')), {
        state: 'read',
        digest: 'digest of cached',
        bytes: 100,
      });
      const source: FolderSource<string> = {
        ...base.source,
        async read(folders) {
          const answer = await base.source.read(folders);
          if (answer.kind !== 'stored') return answer;
          const files = new Map(
            folders.map((each) => [
              folderKey(each),
              { digest: `digest of ${each.path}`, files: `in-memory ${each.path}` },
            ]),
          );
          return { ...answer, files };
        },
      };
      const read = await syncEntries<string, string>({
        entries: [at('cached'), at('fresh-one'), at('fresh-two')],
        roundAt: null,
        sources: { public: source, private: fakeSource('private', () => null).source },
        read: (name, files) => ({ ok: true, summary: `${name} from ${files ?? 'nothing'}` }),
        nowSeconds: () => AT,
        full: 'There is no room for it.',
      });
      expect(base.opened).toEqual(['cached']);
      expect(read.written.get('cached')).toMatchObject({
        state: 'ready',
        summary: 'cached from files of cached',
      });
      expect(read.written.get('fresh-one')).toMatchObject({
        state: 'ready',
        summary: 'fresh-one from in-memory fresh-one',
      });
      expect(read.written.get('fresh-two')).toMatchObject({
        state: 'ready',
        summary: 'fresh-two from in-memory fresh-two',
      });
    });
  });
});

describe('what a sync says', () => {
  it('says what GitHub’s limit stopped, and when it goes on', () => {
    expect(
      cutWords(
        { stop: { kind: 'rate-limited', resetsAt: '2026-12-02T09:40:00.000Z' }, left: ['notes'] },
        AT,
      ),
    ).toEqual({
      state: 'waiting',
      problem:
        'GitHub’s limit for reading repositories was reached. ' +
        'One plugin is still to read: notes.',
      nextAt: Date.UTC(2026, 11, 2, 9, 40) / 1000,
    });
  });

  it('names only some of many it left', () => {
    const { problem, nextAt } = cutWords({ stop: null, left: names(8) }, AT);
    expect(problem).toBe(
      'It holds more than one sync reads, so it goes on in a few minutes. ' +
        '8 plugins are still to read: p0, p1, p2, p3, p4 and 3 more.',
    );
    expect(nextAt).toBe(AT);
  });

  it('names none of a list that workspaces share', () => {
    const one = cutWords({ stop: null, left: ['notes'] }, AT, true);
    expect(one.problem).toMatch(/One plugin is still to read\.$/);
    expect(cutWords({ stop: null, left: names(8) }, AT, true).problem).toMatch(
      /8 plugins are still to read\.$/,
    );
  });

  it('waits for a limit, and failed only when something went wrong', () => {
    const left = ['notes'];
    const limited = { kind: 'rate-limited', resetsAt: null } as const;
    const spent = { kind: 'spent', until: AT + 60 } as const;
    expect(stopWords(limited, AT).state).toBe('waiting');
    expect(stopWords(spent, AT)).toMatchObject({ state: 'waiting', nextAt: AT + 60 });
    expect(cutWords({ stop: spent, left }, AT).state).toBe('waiting');
    expect(cutWords({ stop: null, left }, AT).state).toBe('waiting');
    expect(stopWords({ kind: 'unavailable' }, AT).state).toBe('failed');
    expect(cutWords({ stop: { kind: 'unavailable' }, left }, AT).state).toBe('failed');
  });

  it('waits an hour when GitHub does not answer or does not say, and a day at most', () => {
    expect(stopWords({ kind: 'unavailable' }, AT).nextAt).toBe(AT + 3600);
    expect(resetOf(null, AT)).toBe(AT + 3600);
    expect(resetOf('not a time', AT)).toBe(AT + 3600);
    expect(resetOf('2030-01-01T00:00:00.000Z', AT)).toBe(AT + 24 * 3600);
    expect(resetOf('2020-01-01T00:00:00.000Z', AT)).toBe(AT + 1);
  });
});

describe('placeOf', () => {
  const list = { repository: 'Sprocket/Tools', commit: COMMIT, ref: 'stable' };

  it('is the list’s commit for its own folders, and for its own ref', () => {
    expect(placeOf(list, { kind: 'path', path: 'plugins/a' })).toEqual({
      kind: 'own',
      sha: COMMIT,
      ref: null,
      path: 'plugins/a',
    });
    const own = { kind: 'github' as const, repository: 'sprocket/tools' };
    expect(placeOf(list, { ...own, ref: 'stable' })).toMatchObject({ kind: 'own', sha: COMMIT });
    expect(placeOf(list, { ...own, ref: 'next' })).toMatchObject({
      kind: 'own',
      sha: null,
      ref: 'next',
    });
  });

  it('is another repository at its pin or its ref', () => {
    const source = { kind: 'github' as const, repository: 'sprocket/outside' };
    expect(placeOf(list, { ...source, sha: COMMIT, ref: 'main' })).toEqual({
      kind: 'elsewhere',
      repository: 'sprocket/outside',
      sha: COMMIT,
      ref: 'main',
      path: '',
    });
    expect(placeOf(list, source)).toMatchObject({ kind: 'elsewhere', sha: null, ref: null });
  });
});
