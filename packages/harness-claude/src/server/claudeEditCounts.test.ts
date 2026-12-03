import { assert, describe, it } from '@effect/vitest';

import { claudeEditLineCounts } from './claudeEditCounts.ts';

const patched = (lines: readonly string[], extra: Record<string, unknown> = {}) => ({
  filePath: '/workspace/src/catalog.ts',
  structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines }],
  ...extra,
});
const unpatched = (extra: Record<string, unknown> = {}) => ({
  filePath: '/workspace/src/catalog.ts',
  structuredPatch: [],
  ...extra,
});
const edit = (old_string: string, new_string: string, extra: Record<string, unknown> = {}) => ({
  file_path: '/workspace/src/catalog.ts',
  old_string,
  new_string,
  ...extra,
});

describe('an edit counted from its patch', () => {
  it('counts the lines added and removed, in every part of it', () => {
    for (const tool of ['edit', 'multiedit', 'write']) {
      const result = {
        filePath: '/workspace/src/catalog.ts',
        structuredPatch: [
          {
            oldStart: 1,
            oldLines: 2,
            newStart: 1,
            newLines: 3,
            lines: [' const a = 1;', '-const b = 2;', '+const b = 3;', '+const c = 4;'],
          },
          {
            oldStart: 40,
            oldLines: 1,
            newStart: 41,
            newLines: 0,
            lines: ['--- a comment', String.raw`\ No newline at end of file`],
          },
        ],
      };
      assert.deepEqual(
        claudeEditLineCounts({ tool, input: {}, result }),
        { additions: 2, deletions: 2 },
        tool,
      );
    }
  });

  it('answers nothing for an edit held for review: the file is unchanged', () => {
    const result = patched(['+const a = 1;'], { staged: true });
    assert.isUndefined(claudeEditLineCounts({ tool: 'edit', input: edit('a', 'b'), result }));
  });

  it('counts a large patch by walking it once', () => {
    const lines = Array.from({ length: 200_000 }, (_, index) => (index % 2 === 0 ? '+a' : '-b'));
    assert.deepEqual(claudeEditLineCounts({ tool: 'write', input: {}, result: patched(lines) }), {
      additions: 100_000,
      deletions: 100_000,
    });
  });
});

describe('a file written', () => {
  const write = (result: unknown) =>
    claudeEditLineCounts({
      tool: 'write',
      input: { file_path: '/workspace/notes.md', content: '# Notes\n' },
      result,
    });

  it('adds the lines of a new file', () => {
    const created = (content: string) => write(unpatched({ type: 'create', content }));
    assert.deepEqual(created('# Notes\n\nShip it.\n'), { additions: 3, deletions: 0 });
    assert.deepEqual(created('# Notes'), { additions: 1, deletions: 0 });
    assert.deepEqual(created('\n'), { additions: 1, deletions: 0 });
    assert.deepEqual(created('a\n'.repeat(500_000)), { additions: 500_000, deletions: 0 });
  });

  it('answers nothing for an empty file, one written over with no patch, or no result', () => {
    assert.isUndefined(write(unpatched({ type: 'create', content: '' })));
    assert.isUndefined(write(unpatched({ type: 'update', content: '# Notes\n' })));
    assert.isUndefined(write(undefined));
    assert.isUndefined(write('The file was updated.'));
  });
});

describe('an edit with no patch, from its two texts', () => {
  const count = (input: unknown, result?: unknown) =>
    claudeEditLineCounts({ tool: 'edit', input, result });

  it('counts where nothing around the texts could change it', () => {
    assert.deepEqual(count(edit('  return a - b;', '  return a + b;')), {
      additions: 1,
      deletions: 1,
    });
    // The first and the last line stay, whatever else they hold.
    assert.deepEqual(count(edit('{\n  old();\n  kept();\n}', '{\n  kept();\n  more();\n}')), {
      additions: 1,
      deletions: 1,
    });
    assert.deepEqual(count(edit('a = 1;\nb = 2;\n', 'a = 1;\nc = 3;\nd = 4;\n')), {
      additions: 2,
      deletions: 1,
    });
    assert.deepEqual(count(edit('old', 'new'), unpatched()), { additions: 1, deletions: 1 });
  });

  it('answers nothing where a line around them could', () => {
    // `foo();` may be the whole line, kept under the new one, or the end of a longer line.
    assert.isUndefined(count(edit('foo();', 'bar();\n  foo();')));
    // The first old line and the last new one may be one line, with what stands around them.
    assert.isUndefined(count(edit('one();\ntwo();', 'three();\nfour();')));
    // The old line may end there, or go on.
    assert.isUndefined(count(edit('foo', 'foo\nbar')));
    assert.isUndefined(count(edit('foo\nbar', 'foo')));
  });

  it('answers nothing for every place replaced, no old text, no change, or a person’s own edit', () => {
    assert.isUndefined(count(edit('a', 'b', { replace_all: true })));
    assert.isUndefined(count(edit('', 'a\n')));
    assert.isUndefined(count(edit('a', 'a')));
    assert.isUndefined(count(edit('a', 'b'), unpatched({ userModified: true })));
    assert.isUndefined(count({ file_path: '/workspace/src/catalog.ts' }));
    assert.isUndefined(count(undefined));
  });

  it('answers nothing for several edits of one file: they may touch the same lines', () => {
    const input = { ...edit('a', 'b'), edits: [edit('a', 'b')] };
    assert.isUndefined(claudeEditLineCounts({ tool: 'multiedit', input, result: undefined }));
  });

  it('gives up on texts too long or too different', () => {
    const long = (word: string) =>
      Array.from({ length: 8000 }, (_, index) => `${word}${index}`).join('\n');
    assert.isUndefined(count(edit(long('a'), long('b'))));
    assert.isUndefined(count(edit('a\n'.repeat(120_000), 'b\n'.repeat(120_000))));
  });
});

describe('a notebook’s cell', () => {
  const count = (result: Record<string, unknown>) =>
    claudeEditLineCounts({ tool: 'notebookedit', input: {}, result });
  const cell = { cell_type: 'code', language: 'python', new_source: 'a\nb\nc' };

  it('counts the cell’s own lines', () => {
    assert.deepEqual(count({ ...cell, edit_mode: 'replace', old_source: 'a\nx\nc' }), {
      additions: 1,
      deletions: 1,
    });
    assert.deepEqual(count({ ...cell, edit_mode: 'replace', old_source: '' }), {
      additions: 3,
      deletions: 0,
    });
    assert.deepEqual(count({ ...cell, edit_mode: 'replace', old_source: 'a\nb\nc\n' }), {
      additions: 0,
      deletions: 0,
    });
    assert.deepEqual(count({ ...cell, edit_mode: 'insert' }), { additions: 3, deletions: 0 });
    assert.deepEqual(count({ ...cell, edit_mode: 'delete', new_source: '', old_source: 'a\nb' }), {
      additions: 0,
      deletions: 2,
    });
  });

  it('answers nothing without the cell’s old text, for a failure, or a mode it does not know', () => {
    assert.isUndefined(count({ ...cell, edit_mode: 'replace' }));
    assert.isUndefined(count({ ...cell, edit_mode: 'delete' }));
    assert.isUndefined(count({ ...cell, edit_mode: 'insert', error: 'No such cell' }));
    assert.isUndefined(count({ ...cell, edit_mode: 'merge', old_source: 'a' }));
    assert.isUndefined(count({ cell_id: 'c1' }));
  });
});
