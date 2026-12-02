import { describe, expect, it } from 'vitest';
import { keptOf, leftOutWords, noRoomWords, withoutRoom } from './pluginRoom.js';
import type { Held, Naming } from './pluginRoom.js';

const keeps = (key: string, bytes: number): Naming => ({ key, bytes, keeps: true });
const refuses = (key: string, bytes: number): Naming => ({ key, bytes, keeps: false });

describe('keptOf', () => {
  it('keeps what an install or a ready entry names, each folder once', () => {
    const { kept, pending, bytes } = keptOf([
      keeps('a', 10),
      keeps('a', 10),
      refuses('a', 10),
      refuses('b', 5),
      refuses('b', 5),
      refuses('gone', 0),
    ]);
    expect([...kept.keys()]).toEqual(['a']);
    expect([...pending.keys()]).toEqual(['b']);
    expect(bytes).toBe(15);
  });

  it('says the same whatever order they come in', () => {
    expect(keptOf([refuses('a', 5), keeps('a', 5)])).toEqual(
      keptOf([keeps('a', 5), refuses('a', 5)]),
    );
  });
});

describe('withoutRoom', () => {
  const at = (most: number, staying: Naming[] = []) => [
    { reason: 'marketplace' as const, most, staying },
  ];
  const read = (name: string, bytes: number, old: Held | null = null) => ({
    name,
    folder: { key: `new ${name}`, bytes },
    old,
  });

  it('leaves out what makes a limit’s whole grow past it, and keeps what still fits after', () => {
    expect(withoutRoom(at(10), [read('a', 6), read('b', 6), read('c', 4)])).toEqual(
      new Map([['b', 'marketplace']]),
    );
  });

  it('counts a folder that stays, or that another one read leads to, once', () => {
    const two = [read('a', 6), { ...read('b', 6), folder: { key: 'new a', bytes: 6 } }];
    expect(withoutRoom(at(6), two)).toEqual(new Map());
    expect(withoutRoom(at(6, [keeps('new a', 6)]), two)).toEqual(new Map());
  });

  it('counts refused folders until their files go, and installs whose entries are gone', () => {
    expect(withoutRoom(at(10, [refuses('r', 6)]), [read('a', 6)])).toEqual(
      new Map([['a', 'marketplace']]),
    );
    expect(withoutRoom(at(10, [refuses('r', 0)]), [read('a', 6)])).toEqual(new Map());
    expect(withoutRoom(at(10, [keeps('pinned', 6)]), [read('a', 6)]).size).toBe(1);
  });

  it('puts all in the place of their stored versions when they fit, and else keeps those', () => {
    const old = (key: string) => ({ key, bytes: 4 });
    const both = [read('a', 4, old('old a')), read('b', 4, old('old b'))];
    expect(withoutRoom(at(8), both)).toEqual(new Map());
    expect(withoutRoom(at(8), [read('a', 5, old('old a')), read('b', 4, old('old b'))])).toEqual(
      new Map([['a', 'marketplace']]),
    );
  });

  it('holds every limit, and says which was full', () => {
    const rooms = [
      ...at(10),
      { reason: 'workspace' as const, most: 12, staying: [keeps('other', 8)] },
    ];
    expect(withoutRoom(rooms, [read('a', 4), read('b', 4), read('c', 9)])).toEqual(
      new Map([
        ['b', 'workspace'],
        ['c', 'marketplace'],
      ]),
    );
  });

  it('never grows past a limit, whatever is read', () => {
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % below;
    };
    for (let round = 0; round < 500; round++) {
      const key = () => `f${random(12)}`;
      const bytesOf = (name: string) => (Number(name.slice(1)) * 7) % 23;
      const held = (name: string): Held => ({ key: name, bytes: bytesOf(name) });
      const staying = Array.from(
        { length: random(6) },
        (): Naming => ({
          ...held(key()),
          keeps: random(2) === 0,
        }),
      );
      const reads = Array.from({ length: random(8) }, (_, index) => ({
        name: `p${index}`,
        folder: held(key()),
        old: random(2) === 0 ? held(key()) : null,
      }));
      const before = keptOf([
        ...staying,
        ...reads.flatMap(({ old }) => (old ? [keeps(old.key, old.bytes)] : [])),
      ]).bytes;
      const most = random(90);
      const none = withoutRoom(at(most, staying), reads);
      const after = keptOf([
        ...staying,
        ...reads.flatMap(({ name, folder, old }) => {
          const kept = none.has(name) ? old : folder;
          return kept ? [keeps(kept.key, kept.bytes)] : [];
        }),
      ]).bytes;
      expect(after).toBeLessThanOrEqual(Math.max(most, before));
    }
  });
});

describe('what is said', () => {
  const most = { stored: 512 * 1024 * 1024, workspaceStored: 2 * 1024 * 1024 * 1024 };

  it('names the limit, and the plugins it left out', () => {
    expect(noRoomWords('marketplace', most)).toContain('more than the 512 MB Consola keeps of one');
    expect(noRoomWords('workspace', most)).toContain('more than the 2 GB Consola keeps');
    expect(leftOutWords([])).toBeNull();
    expect(leftOutWords(['a', 'b', 'c', 'd', 'e', 'f'])).toContain('6 plugins were left out');
    expect(leftOutWords(['a', 'b', 'c', 'd', 'e', 'f'])).toContain('a, b, c, d, e and 1 more');
  });
});
