import { describe, expect, it } from 'vitest';
import { tarOf } from './archive.test-helpers.js';
import type { ArchiveEntry } from './archive.test-helpers.js';
import { createTarReader, TarRefused, TarTooLarge } from './tar.js';
import type { TarEntry, TarLimits } from './tar.js';

const LIMITS: TarLimits = { bytes: 1024 * 1024, entries: 100, path: 1000 };

/** What a reader makes of an archive handed to it in pieces of `piece` bytes. */
function read(archive: Buffer, limits: Partial<TarLimits> = {}, piece = archive.length) {
  const entries: TarEntry[] = [];
  const files: Record<string, string> = {};
  const comments: string[] = [];
  const reader = createTarReader(
    { ...LIMITS, ...limits },
    (entry) => {
      entries.push(entry);
      if (entry.kind !== 'file') return null;
      const chunks: Buffer[] = [];
      return {
        write: (chunk) => chunks.push(Buffer.from(chunk)),
        end: () => {
          files[entry.path] = Buffer.concat(chunks).toString();
        },
      };
    },
    (comment) => comments.push(comment),
  );
  for (let at = 0; at < archive.length; at += piece) reader.push(archive.subarray(at, at + piece));
  reader.end();
  return { entries, files, comments };
}

const ENTRIES: ArchiveEntry[] = [
  { path: 'review-kit/', type: '5' },
  { path: 'review-kit/README.md', content: 'Reviews, kindly.' },
  { path: 'review-kit/empty.txt', content: '' },
  { path: `review-kit/${'deep/'.repeat(30)}SKILL.md`, content: 'x'.repeat(1300) },
];

describe('createTarReader', () => {
  it.each([1, 7, 511, 512, 513, 100_000])('reads an archive in pieces of %i bytes', (piece) => {
    const { files, entries, comments } = read(tarOf(ENTRIES, 'a'.repeat(40)), {}, piece);
    expect(files).toEqual({
      'review-kit/README.md': 'Reviews, kindly.',
      'review-kit/empty.txt': '',
      [`review-kit/${'deep/'.repeat(30)}SKILL.md`]: 'x'.repeat(1300),
    });
    expect(entries[0]).toEqual({ path: 'review-kit', kind: 'folder', size: 0 });
    expect(comments).toEqual(['a'.repeat(40)]);
  });

  it.each(['1', '2', '3', '6'])(
    'offers a link or device (%s) as neither file nor folder',
    (type) => {
      const { entries, files } = read(
        tarOf([
          { path: 'review-kit/secrets', type, linkTo: '/etc/passwd' },
          { path: 'review-kit/after.md', content: 'after' },
        ]),
      );
      expect(entries[0]).toEqual({ path: 'review-kit/secrets', kind: 'other', size: 0 });
      expect(files).toEqual({ 'review-kit/after.md': 'after' });
    },
  );

  it.each([
    '/etc/passwd',
    '../outside.md',
    'review-kit/../../outside.md',
    'review-kit/..',
    `${'long/'.repeat(30)}../../x`,
  ])('refuses an archive with the path %s', (path) => {
    expect(() => read(tarOf([{ path, content: 'x' }]))).toThrow(TarRefused);
  });

  it('refuses a path a pax header makes absolute or ends with a NUL', () => {
    const path = `/${'a'.repeat(120)}`;
    expect(() => read(tarOf([{ path, content: 'x' }]))).toThrow(TarRefused);
    const nul = `${'a'.repeat(120)}\0`;
    expect(() => read(tarOf([{ path: nul, content: 'x' }]))).toThrow(TarRefused);
  });

  it('refuses a path past the longest', () => {
    const path = 'a'.repeat(200);
    expect(() => read(tarOf([{ path, content: 'x' }]), { path: 199 })).toThrow(TarRefused);
  });

  it('refuses more entries, or more bytes, than its limits', () => {
    expect(() => read(tarOf(ENTRIES), { entries: 3 })).toThrow(TarTooLarge);
    expect(() => read(tarOf(ENTRIES), { bytes: 2048 })).toThrow(TarTooLarge);
  });

  it('refuses an archive that ends early, or whose header was changed', () => {
    const archive = tarOf([{ path: 'a.md', content: 'x'.repeat(2000) }]);
    expect(() => read(archive.subarray(0, 1000))).toThrow(TarRefused);
    const changed = Buffer.from(archive);
    changed.write('b', 0);
    expect(() => read(changed)).toThrow(TarRefused);
  });

  it('refuses an extended header past its own limit before keeping it', () => {
    const path = 'a'.repeat(100 * 1024);
    expect(() => read(tarOf([{ path, content: 'x' }]), { path: 1_000_000 })).toThrow(TarRefused);
  });

  it('never reads what is no tar', () => {
    expect(() => read(Buffer.from('not a tar'.repeat(200)))).toThrow(TarRefused);
  });
});
