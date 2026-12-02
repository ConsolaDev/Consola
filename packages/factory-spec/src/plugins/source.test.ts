import { describe, expect, it } from 'vitest';
import { repositoryOf, repositoryOfAddress, sourceOf } from './source';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const REPOSITORY = 'sprocket/review-kit';

describe('a path in the marketplace', () => {
  it.each([
    ['./plugins/review-kit', 'plugins/review-kit'],
    ['./plugins//review-kit/', 'plugins/review-kit'],
    ['./', ''],
    ['.', ''],
  ])('reads %s', (source, path) => {
    expect(sourceOf(source, undefined)).toEqual({ kind: 'path', path });
  });

  it('finds a bare name under the plugin root, and nothing else there', () => {
    expect(sourceOf('review-kit', 'plugins')).toEqual({ kind: 'path', path: 'plugins/review-kit' });
    expect(sourceOf('review-kit', '')).toEqual({ kind: 'path', path: 'review-kit' });
    expect(sourceOf('./review-kit', 'plugins')).toEqual({ kind: 'path', path: 'review-kit' });
  });

  it.each([
    [
      './../x',
      'Its source is `./../x`, which is not a path inside this folder: no `..`, no `\\`, and not absolute.',
    ],
    [
      './a/../../x',
      'Its source is `./a/../../x`, which is not a path inside this folder: no `..`, no `\\`, and not absolute.',
    ],
    [
      String.raw`./a\b`,
      'Its source is `./a\\b`, which is not a path inside this folder: no `..`, no `\\`, and not absolute.',
    ],
    [
      '/etc',
      "Its source is `/etc`, not a path from the marketplace's root, which starts with `./`.",
    ],
    ['..', "Its source is `..`, not a path from the marketplace's root, which starts with `./`."],
    [
      '../x',
      "Its source is `../x`, not a path from the marketplace's root, which starts with `./`.",
    ],
    [
      'plugins/x',
      "Its source is `plugins/x`, not a path from the marketplace's root, which starts with `./`.",
    ],
    [
      'review-kit',
      "Its source is `review-kit`, not a path from the marketplace's root, which starts with `./`.",
    ],
    ['', "Its source is ``, not a path from the marketplace's root, which starts with `./`."],
  ])('refuses %j', (source, message) => {
    expect(sourceOf(source, undefined)).toEqual({ kind: 'unsupported', message });
  });

  it('refuses a bare name that is no path', () => {
    expect(sourceOf(String.raw`a\b`, 'plugins')).toMatchObject({ kind: 'unsupported' });
  });
});

describe('a GitHub repository', () => {
  it.each([
    [{ source: 'github', repo: REPOSITORY }, {}],
    [
      { source: 'github', repo: `${REPOSITORY}.git`, ref: 'v2.0', sha: SHA },
      { ref: 'v2.0', sha: SHA },
    ],
    [{ source: 'github', repo: REPOSITORY, path: './kit/', ref: null, sha: null }, { path: 'kit' }],
    [{ source: 'github', repo: REPOSITORY, path: './', ref: 'HEAD' }, { ref: 'HEAD' }],
    [{ source: 'url', url: `https://github.com/${REPOSITORY}.git`, path: 'kit' }, { path: 'kit' }],
    [
      { source: 'git-subdir', url: REPOSITORY, path: 'kit', ref: 'main' },
      { path: 'kit', ref: 'main' },
    ],
  ])('reads %j', (source, more) => {
    expect(sourceOf(source, undefined)).toEqual({
      kind: 'github',
      repository: REPOSITORY,
      ...more,
    });
  });

  it.each([
    `https://github.com/${REPOSITORY}`,
    `https://github.com/${REPOSITORY}/`,
    `https://www.github.com/${REPOSITORY}.git`,
    `HTTPS://GitHub.com/${REPOSITORY}`,
    `git@github.com:${REPOSITORY}.git`,
    `ssh://git@github.com/${REPOSITORY}.git`,
  ])('reads the address %s', (address) => {
    expect(repositoryOfAddress(address)).toBe(REPOSITORY);
  });

  it.each([
    `https://amy:hunter2@github.com/${REPOSITORY}`,
    `https://github.com.sprocket.example/${REPOSITORY}`,
    `https://sprocket.example/github.com/${REPOSITORY}`,
    `https://github.com/${REPOSITORY}/tree/main/kit`,
    `https://github.com/${REPOSITORY}?x`,
    'https://github.com/sprocket',
    'https://github.com/sprocket/..',
    `https://github.com/${'a'.repeat(600)}/x`,
    `file:///${REPOSITORY}`,
  ])('is not at %s', (address) => {
    expect(repositoryOfAddress(address)).toBeUndefined();
  });

  it.each(['sprocket', 'a/b/c', '-a/b', 'a/.git', 'a/..', 'a/b c', '/b', `${'a'.repeat(40)}/b`])(
    'is not %s',
    (text) => {
      expect(repositoryOf(text)).toBeUndefined();
    },
  );
});

describe('what Consola does not fetch', () => {
  it.each<[unknown, string]>([
    [undefined, 'It does not say where the plugin is (`source`).'],
    [[], 'It does not say where the plugin is (`source`).'],
    [{}, 'Its source names no kind (`source`).'],
    [{ source: 'ftp' }, 'Its source is of a kind Consola does not know: `ftp`.'],
    [{ source: 'constructor' }, 'Its source is of a kind Consola does not know: `constructor`.'],
    [{ source: 7 }, 'Its source is of a kind Consola does not know: `number`.'],
    [
      { source: 'npm', package: '@sprocket/review-kit' },
      'It is an npm package, which Consola does not fetch.',
    ],
    [
      { source: 'archive', url: 'https://sprocket.example/x.zip' },
      'It is an archive to download, which Consola does not fetch.',
    ],
    [
      { source: 'command', command: 'x' },
      'It comes from a command run on a computer, which Consola does not run.',
    ],
    [{ source: 'github' }, 'Its `repo` is not a GitHub repository (`owner/name`).'],
    [
      { source: 'github', repo: 'sprocket' },
      'Its `repo` is not a GitHub repository (`owner/name`).',
    ],
    [{ source: 'url' }, 'Its source has no `url`.'],
    [
      { source: 'url', url: REPOSITORY },
      'Its address is not a GitHub repository, and Consola fetches plugins from GitHub only.',
    ],
    [
      { source: 'url', url: 'https://git.sprocket.example/review-kit.git' },
      'It is on `git.sprocket.example`, and Consola fetches plugins from GitHub only.',
    ],
    [
      { source: 'url', url: 'git@git.sprocket.example:review-kit.git' },
      'It is on `git.sprocket.example`, and Consola fetches plugins from GitHub only.',
    ],
    [
      { source: 'url', url: `https://github.com/${REPOSITORY}/tree/main` },
      'Its address is not one of a GitHub repository (`owner/name`).',
    ],
    [{ source: 'git-subdir', url: REPOSITORY }, 'Its source names no folder (`path`).'],
    [
      { source: 'github', repo: REPOSITORY, path: '../x' },
      'Its `path` `../x` is not a path inside this folder: no `..`, no `\\`, and not absolute.',
    ],
    [
      { source: 'github', repo: REPOSITORY, path: 7 },
      'Its `path` `number` is not a path inside this folder: no `..`, no `\\`, and not absolute.',
    ],
    ...['', '-x', 'a..b', 'a b', 'a\0', '/x', 7, 'a'.repeat(256)].map(
      (ref) =>
        [{ source: 'github', repo: REPOSITORY, ref }, 'Its `ref` is not a branch or a tag.'] as [
          unknown,
          string,
        ],
    ),
    ...['', 'main', SHA.slice(1), SHA.toUpperCase(), `${SHA}0`, 7].map(
      (sha) =>
        [
          { source: 'github', repo: REPOSITORY, ref: 'main', sha },
          'Its `sha` is not a whole commit: 40 digits and lowercase letters a to f.',
        ] as [unknown, string],
    ),
  ])('says why not: %j', (source, message) => {
    expect(sourceOf(source, undefined)).toEqual({ kind: 'unsupported', message });
  });

  it.each([
    'https://amy:hunter2@git.sprocket.example/review-kit',
    'https://amy:hun/ter2@git.sprocket.example/review-kit',
    'https://hunter2/x@git.sprocket.example',
    'https://amy:hunter2@github.com/sprocket/review-kit',
    './https://amy:hunter2@sprocket.example',
  ])('never repeats what an address holds: %s', (url) => {
    for (const source of [{ source: 'url', url }, { source: 'git-subdir', url, path: 'x' }, url]) {
      expect(JSON.stringify(sourceOf(source, undefined))).not.toMatch(/hunter2|ter2/);
    }
  });
});
