import { describe, expect, it } from 'vitest';
import { howManyFit, leftOutWords, noRoomWords, withoutRoom } from './pluginRoom.js';

/** Folders are lists of the texts they hold, each text's name its length. */
type Folder = string[];
const bytesOf = async (base: readonly Folder[], added: readonly Folder[]) => {
  const seen = new Set<string>();
  const newIn = (folder: Folder) =>
    folder.reduce((total, text) => {
      if (seen.has(text)) return total;
      seen.add(text);
      return total + text.length;
    }, 0);
  return {
    base: base.reduce((total, folder) => total + newIn(folder), 0),
    added: added.map(newIn),
  };
};

describe('howManyFit', () => {
  it('counts up to the first that does not fit, of the marketplace or its workspace', () => {
    expect(howManyFit({ most: 10 }, 2, [3, 4, 1])).toEqual({ fit: 3, reason: 'marketplace' });
    expect(howManyFit({ most: 10 }, 2, [3, 6, 1])).toEqual({ fit: 1, reason: 'marketplace' });
    const workspace = { others: 5, most: 12 };
    expect(howManyFit({ most: 10, workspace }, 2, [3, 4])).toEqual({ fit: 1, reason: 'workspace' });
  });

  it('keeps what adds nothing, however full it is', () => {
    expect(howManyFit({ most: 1 }, 5, [0, 0, 1])).toEqual({ fit: 2, reason: 'marketplace' });
  });
});

describe('withoutRoom', () => {
  const plugin = (name: string, folder: Folder, old: Folder | null = null) => ({
    name,
    folder,
    old,
  });

  it('counts a text once, whichever folders hold it', async () => {
    const read = [plugin('a', ['shared', 'x']), plugin('b', ['shared', 'y'])];
    expect(await withoutRoom({ room: { most: 8 }, staying: [], read, bytesOf })).toEqual(new Map());
    expect(await withoutRoom({ room: { most: 7 }, staying: [], read, bytesOf })).toEqual(
      new Map([['b', 'marketplace']]),
    );
  });

  it('counts what stays whatever it is of: an install whose entry is gone', async () => {
    const read = [plugin('a', ['new'])];
    const staying = [['pinned']];
    expect(await withoutRoom({ room: { most: 8 }, staying, read, bytesOf })).toEqual(
      new Map([['a', 'marketplace']]),
    );
  });

  it('puts all in the place of their stored versions when they fit, and else keeps those', async () => {
    const read = [plugin('a', ['aaaa'], ['AAAA']), plugin('b', ['bbbb'], ['BBBB'])];
    // Both new ones fit: neither stored version has to stay.
    expect(await withoutRoom({ room: { most: 8 }, staying: [], read, bytesOf })).toEqual(new Map());
    // One byte less: both stored versions count, so neither new one has room.
    expect(await withoutRoom({ room: { most: 7 }, staying: [], read, bytesOf })).toEqual(
      new Map([
        ['a', 'marketplace'],
        ['b', 'marketplace'],
      ]),
    );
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
