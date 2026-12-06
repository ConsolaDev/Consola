import { describe, expect, it } from 'vitest';
import { bucketize } from './bucketize';
import { applyFilter } from './filter';
import { buildForest } from './forest';
import { RUN_FACET_DOMAIN } from './entry';
import type { Entry } from './entry';
import { entry, ids, keyOf } from './entryFixtures';

const keys = (list: Array<{ key: string }>) => list.map((e) => e.key.replace('session:', ''));

describe('applyFilter', () => {
  const entries = [
    entry('a', 'working', { facets: { harness: 'h1', scope: 's1', model: 'opus' } }),
    entry('b', 'ready', { facets: { harness: 'h2', scope: 's1', model: 'sonnet' } }),
    entry('c', 'ready', { facets: { harness: 'h1' } }),
  ];

  it('keeps everything for an empty selection', () => {
    const result = applyFilter(entries, {});
    expect(keys(result.entries)).toEqual(['a', 'b', 'c']);
    expect(result.hiddenNeedingYou).toBe(0);
  });

  it('treats empty value lists as no filter', () => {
    expect(keys(applyFilter(entries, { facets: { harness: [] } }).entries)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('ORs values within a facet', () => {
    expect(keys(applyFilter(entries, { facets: { harness: ['h1', 'h2'] } }).entries)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('ANDs across facets', () => {
    expect(
      keys(
        applyFilter(entries, { facets: { model: ['opus', 'sonnet'], harness: ['h1'] } }).entries,
      ),
    ).toEqual(['a']);
    expect(
      keys(applyFilter(entries, { facets: { harness: ['h1'], scope: ['s1'] } }).entries),
    ).toEqual(['a']);
  });

  it('hides an entry that lacks a facet its own kind answers for', () => {
    // 'c' is a session with no scope recorded: a session has one, so the
    // filter is entitled to hide it. Contrast a run, below.
    expect(keys(applyFilter(entries, { facets: { scope: ['s1'] } }).entries)).toEqual(['a', 'b']);
  });

  describe('a facet an entry\u2019s kind cannot have', () => {
    const run = (id: string, rest: Partial<Entry> = {}): Entry => ({
      key: `run:${id}`,
      kind: 'run',
      attention: 'needs-attention',
      createdAt: 0,
      activityAt: 0,
      facets: { automation: 'nightly' },
      facetDomain: RUN_FACET_DOMAIN,
      ...rest,
    });

    it('lets a run past a scope filter: a run has no scope and can never have one', () => {
      const result = applyFilter([...entries, run('1')], { facets: { scope: ['s1'] } });
      expect(result.entries.map((e) => e.key)).toEqual(['session:a', 'session:b', 'run:1']);
      expect(result.hiddenNeedingYou).toBe(0);
    });

    it('still narrows runs by a facet they do have', () => {
      const all = [run('1'), run('2', { facets: { automation: 'weekly' } })];
      const result = applyFilter(all, { facets: { scope: ['s1'], automation: ['nightly'] } });
      expect(result.entries.map((e) => e.key)).toEqual(['run:1']);
      expect(result.hiddenNeedingYou).toBe(1);
    });

    it('does not let a session past a facet it answers for but has no value in', () => {
      // The whole point of declaring a domain rather than reading the keys
      // present: a session with no automation is still hidden by one.
      expect(keys(applyFilter(entries, { facets: { automation: ['nightly'] } }).entries)).toEqual(
        [],
      );
    });

    it('leaves a run that a scope filter would have hidden in its bucket', () => {
      const result = applyFilter([entry('a', 'working', { facets: { scope: 's1' } }), run('1')], {
        facets: { scope: ['s1'] },
      });
      expect(bucketize(buildForest(result.entries)).waiting.map((n) => n.entry.key)).toEqual([
        'run:1',
      ]);
    });
  });

  it('does not mutate its input', () => {
    const copy = [...entries];
    applyFilter(entries, { facets: { model: ['sonnet'] } });
    expect(entries).toEqual(copy);
  });

  describe('hidden-but-needs-you count', () => {
    const mixed = [
      entry('n', 'needs-attention', { facets: { model: 'x' } }),
      entry('d', 'done', { facets: { model: 'x' } }),
      entry('w', 'working', { facets: { model: 'x' } }),
      entry('shown', 'needs-attention', { facets: { model: 'y' } }),
    ];

    it('counts hidden needs-attention and done entries only', () => {
      const result = applyFilter(mixed, { facets: { model: ['y'] } });
      expect(keys(result.entries)).toEqual(['shown']);
      expect(result.hiddenNeedingYou).toBe(2);
    });

    it('does not count entries that the filter keeps', () => {
      // Only 'shown' is hidden here; n and d match and are kept.
      expect(applyFilter(mixed, { facets: { model: ['x'] } }).hiddenNeedingYou).toBe(1);
    });

    it('counts runs and gates the same way', () => {
      const run = {
        ...entry('r', 'needs-attention'),
        key: 'run:1' as const,
        kind: 'run',
        facetDomain: RUN_FACET_DOMAIN,
      };
      expect(applyFilter([run], { facets: { automation: ['x'] } }).hiddenNeedingYou).toBe(1);
    });
  });

  describe('against bucketing', () => {
    const bucketsOf = (
      list: Array<ReturnType<typeof entry>>,
      selection: Parameters<typeof applyFilter>[1],
    ) => {
      const result = applyFilter(list, selection);
      return { result, buckets: bucketize(buildForest(result.entries)) };
    };

    it('leaves a row that is not part of a tree in its bucket', () => {
      const all = [
        entry('w', 'working', { facets: { model: 'x' } }),
        entry('asks', 'needs-attention', { facets: { model: 'y' } }),
      ];
      const { buckets } = bucketsOf(all, { facets: { model: ['x'] } });
      expect(ids(buckets.working)).toEqual(['w']);
    });

    it('makes a child a root in its own bucket when its conductor is hidden', () => {
      const all = [
        entry('p', 'working', { facets: { model: 'y' } }),
        entry('c', 'needs-attention', { parent: keyOf('p'), facets: { model: 'x' } }),
      ];
      const { result, buckets } = bucketsOf(all, { facets: { model: ['x'] } });
      expect(ids(buckets.waiting)).toEqual(['c']);
      expect(buckets.waiting[0].children).toEqual([]);
      expect(buckets.working).toEqual([]);
      expect(result.hiddenNeedingYou).toBe(0);
    });

    it.each(['needs-attention', 'done'] as const)(
      'rebuckets a working conductor out of its tree bucket when its %s child is hidden, and reports it',
      (attention) => {
        const all = [
          entry('p', 'working', { facets: { model: 'x' } }),
          entry('c', attention, { parent: keyOf('p'), facets: { model: 'y' } }),
        ];
        expect(ids(bucketize(buildForest(all)).waiting)).toEqual(['p']);
        const { result, buckets } = bucketsOf(all, { facets: { model: ['x'] } });
        expect(ids(buckets.working)).toEqual(['p']);
        expect(buckets.waiting).toEqual([]);
        expect(buckets.settled).toEqual([]);
        expect(result.hiddenNeedingYou).toBe(1);
      },
    );
  });
});
