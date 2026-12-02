import { describe, expect, it } from 'vitest';
import { PLUGIN_BYTES_MAX, PLUGIN_FILES_MAX, PLUGIN_MANIFEST_PATH } from './limits';
import { filesOf, pluginOf, problemsOf, reviewKit } from './testing';

const paths = (contents: Record<string, string | null>) =>
  pluginOf(reviewKit({ 'SKILL.md': 'Review.', ...contents })).skills[0].files;

describe('a plugin’s folder', () => {
  it.each([
    '../a.md',
    '/a.md',
    'a//b.md',
    './a.md',
    'a/../b.md',
    String.raw`a\b.md`,
    'a\0b.md',
    'a\u202Eb.md',
    '\uD800.md',
    `${'a'.repeat(401)}.md`,
    '',
  ])('leaves out %j, which is no path inside it', (path) => {
    expect(paths({ [path]: 'x' })).toEqual(['SKILL.md']);
    const [problem, ...more] = problemsOf(reviewKit({ [path]: 'x' }));
    expect(problem.path).toBe('');
    expect(problem.message).toMatch(/ is not a path inside the plugin, so it was left out\.$/);
    expect(more).toEqual([]);
  });

  it('takes one spelling of a path', () => {
    expect(paths({ 'refs/A.md': 'x', 'refs/a.md': 'y' })).toEqual(['SKILL.md', 'refs/A.md']);
    expect(problemsOf(reviewKit({ 'refs/A.md': 'x', 'refs/a.md': 'y' }))).toEqual([
      {
        path: 'refs/a.md',
        message: 'It is `refs/A.md` where case or accents are ignored, so it was left out.',
      },
    ]);
    expect(problemsOf(reviewKit({ 'e\u0301.md': 'x', '\u00E9.md': 'y' }))).toHaveLength(1);
  });

  it('takes one file at a path', () => {
    const files = reviewKit();
    expect(problemsOf({ ...files, binaries: [PLUGIN_MANIFEST_PATH, 'a.png', 'a.png'] })).toEqual([
      { path: PLUGIN_MANIFEST_PATH, message: 'It is there twice; the first is read.' },
      { path: 'a.png', message: 'It is there twice; the first is read.' },
    ]);
  });

  it('takes no file where it needs a folder', () => {
    expect(problemsOf(reviewKit({ Docs: 'x', 'docs/a.md': 'y' }))).toEqual([
      {
        path: 'docs/a.md',
        message: '`Docs` is a file where this needs a folder, so it was left out.',
      },
    ]);
  });

  it('reads a key’s path as a person writes it', () => {
    const files = { 'x/a.md': '---\ndescription: A\n---\n' };
    for (const agents of ['./x', 'x/', './x//a.md', './x/./a.md', '${CLAUDE_PLUGIN_ROOT}/x']) {
      expect(pluginOf(reviewKit(files, { agents }))).toMatchObject({
        agents: [{ name: 'a' }],
        problems: [],
      });
    }
    for (const agents of ['/x', '~/x', 'C:/x', String.raw`x\a.md`, '../x', 'x/../x', '']) {
      expect(problemsOf(reviewKit(files, { agents }))[0].message).toMatch(
        /is not a path inside this folder/,
      );
    }
  });

  it('refuses one that holds too many files, or too much', () => {
    const many = Object.fromEntries(
      Array.from({ length: PLUGIN_FILES_MAX }, (_, i) => [`${i}.md`, 'x']),
    );
    expect(problemsOf(reviewKit(many))).toEqual([
      {
        path: '',
        message: `The plugin holds ${PLUGIN_FILES_MAX + 1} files; Consola takes at most ${PLUGIN_FILES_MAX}.`,
      },
    ]);
    const heavy = {
      path: '',
      message: 'The plugin’s files weigh more than the 4 MB Consola takes.'.replace('’', "'"),
    };
    expect(problemsOf(reviewKit({ a: 'x'.repeat(PLUGIN_BYTES_MAX + 1) }))).toEqual([heavy]);
    // Two bytes a character.
    expect(problemsOf(reviewKit({ a: 'é'.repeat(PLUGIN_BYTES_MAX / 2) }))).toEqual([heavy]);
    expect(problemsOf(reviewKit({ a: 'x'.repeat(PLUGIN_BYTES_MAX - 100) }))).toEqual([]);
    expect(problemsOf(filesOf({ a: null }))).toHaveLength(1);
  });
});
