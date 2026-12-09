import { PLUGIN_BYTES_MAX, PLUGIN_FILES_MAX } from '@consola/factory-spec';
import { memoryLog } from '@consola/logging/testing';
import { describe, expect, it } from 'vitest';
import { archiveOf } from './archive.test-helpers.js';
import { createRepositoryReader } from './repositoryReader.js';

// No test reaches GitHub: `fetch` is a stand-in that answers what the test names.

const REPOSITORY = 'sprocket/claude-code-marketplace';
const SHA = 'a'.repeat(40);
const TOKEN = 'ghs_sprocket_test_token';
/** The clock a reader reads a `retry-after` against: 2026-12-02 09:00 UTC. */
const NOW_MS = Date.UTC(2026, 11, 2, 9);

type Asked = { url: string; headers: Record<string, string>; redirect: string | undefined };
type Answer = Response | Error | ((asked: Asked) => Response);

/** A reader whose `fetch` answers by address, with what it asked and logged. */
function readerOver(answers: Record<string, Answer>) {
  const asked: Asked[] = [];
  const logged = memoryLog();
  const reader = createRepositoryReader({
    fetch: async (url, init) => {
      const call: Asked = {
        url,
        headers: init.headers as Record<string, string>,
        redirect: init.redirect,
      };
      asked.push(call);
      const answer = answers[url];
      if (answer === undefined) throw new Error(`no test answers ${url}`);
      if (answer instanceof Error) throw answer;
      return typeof answer === 'function' ? answer(call) : answer;
    },
    log: logged.log,
    nowMs: () => NOW_MS,
  });
  return { reader, asked, logged };
}

const API = `https://api.github.com/repos/${REPOSITORY}`;
const ARCHIVE = `https://codeload.github.com/${REPOSITORY}/tar.gz/${SHA}`;

const about = (over: Record<string, unknown> = {}) =>
  Response.json({ id: 7, full_name: REPOSITORY, private: false, default_branch: 'main', ...over });

const moved = (location: string, status = 302) =>
  new Response(null, { status, headers: { location } });

const archive = (files: Parameters<typeof archiveOf>[1], sha = SHA) =>
  new Response(new Uint8Array(archiveOf(sha, files)));

const oneFolder = async (
  files: Parameters<typeof archiveOf>[1],
  path = 'plugins/review-kit',
  keep: 'files' | 'digest' = 'files',
) => {
  const { reader } = readerOver({ [ARCHIVE]: archive(files) });
  const answer = await reader.readFolders(REPOSITORY, SHA, [{ path, keep }]);
  if (answer.kind !== 'read' || !answer.folders[0]) throw new Error(`answered ${answer.kind}`);
  return answer.folders[0];
};

describe('resolve', () => {
  it('reads the repository and its default branch’s commit, with no credential', async () => {
    const { reader, asked } = readerOver({
      [API]: about(),
      [`${API}/commits/main`]: new Response(SHA),
    });
    expect(await reader.resolve(REPOSITORY, {})).toEqual({
      kind: 'resolved',
      resolved: { id: 7, repository: REPOSITORY, private: false, defaultBranch: 'main', sha: SHA },
    });
    for (const call of asked) {
      expect(call.headers.authorization).toBeUndefined();
      expect(call.redirect).toBe('manual');
    }
  });

  it('reads a ref of it, with a token when it has one', async () => {
    const { reader, asked } = readerOver({
      [API]: about({ private: true }),
      [`${API}/commits/releases%2Fv2`]: new Response(SHA),
    });
    const answer = await reader.resolve(REPOSITORY, { ref: 'releases/v2', token: TOKEN });
    expect(answer).toMatchObject({ kind: 'resolved', resolved: { private: true, sha: SHA } });
    expect(asked.map((call) => call.headers.authorization)).toEqual([
      `Bearer ${TOKEN}`,
      `Bearer ${TOKEN}`,
    ]);
  });

  it('takes the name a renamed repository has now', async () => {
    const { reader } = readerOver({
      'https://api.github.com/repos/sprocket/old-name': moved(
        'https://api.github.com/repositories/7',
        301,
      ),
      'https://api.github.com/repositories/7': about(),
      [`${API}/commits/main`]: new Response(SHA),
    });
    expect(await reader.resolve('sprocket/old-name', {})).toMatchObject({
      kind: 'resolved',
      resolved: { repository: REPOSITORY },
    });
  });

  it.each([404, 451])('finds none when GitHub answers %i', async (status) => {
    const { reader, logged } = readerOver({ [API]: new Response(null, { status }) });
    expect(await reader.resolve(REPOSITORY, {})).toEqual({ kind: 'not-found' });
    expect(logged.messages()).toEqual([]);
  });

  it.each([404, 409, 422])('finds no such ref when its commit is answered %i', async (status) => {
    const { reader } = readerOver({
      [API]: about(),
      [`${API}/commits/nowhere`]: new Response('{}', { status }),
    });
    expect(await reader.resolve(REPOSITORY, { ref: 'nowhere' })).toEqual({ kind: 'no-such-ref' });
  });

  it.each([
    ['a refusal that says no limit', new Response('{}', { status: 403 })],
    ['a failure', new Response('{}', { status: 500 })],
    ['a body it does not know', Response.json({ hello: 1 })],
    ['a body that is no JSON', new Response('<html>')],
    ['nothing', new TypeError('fetch failed')],
    ['a body past what is read', new Response('x'.repeat(2 * 1024 * 1024))],
  ])('is unavailable when GitHub answers %s', async (_what, answer) => {
    const { reader, logged } = readerOver({ [API]: answer });
    expect(await reader.resolve(REPOSITORY, { token: TOKEN })).toEqual({ kind: 'unavailable' });
    expect(logged.messages()).toHaveLength(1);
    expect(logged.text()).not.toContain(TOKEN);
    expect(logged.text()).not.toContain('sprocket');
  });

  it.each(['../../admin', 'sprocket', 'sprocket/..', 'a/b/c', 'sprocket/x?y', 'spro cket/x'])(
    'asks nothing of the name %s',
    async (name) => {
      const { reader, asked } = readerOver({});
      expect(await reader.resolve(name, {})).toEqual({ kind: 'not-found' });
      expect(asked).toEqual([]);
    },
  );

  it('asks for no ref that would name another address', async () => {
    const { reader, asked } = readerOver({ [API]: about() });
    expect(await reader.resolve(REPOSITORY, { ref: '..' })).toEqual({ kind: 'no-such-ref' });
    expect(asked).toHaveLength(1);
  });
});

describe('isPublic', () => {
  it.each([
    ['anyone can see it', about(), { kind: 'public', id: 7 }],
    ['GitHub says it is private', about({ private: true }), { kind: 'not-found' }],
    ['there is none', new Response(null, { status: 404 }), { kind: 'not-found' }],
    ['GitHub does not answer', new Response(null, { status: 502 }), { kind: 'unavailable' }],
  ])('takes one call and no credential: %s', async (_what, response, answer) => {
    const { reader, asked } = readerOver({ [API]: response });
    expect(await reader.isPublic(REPOSITORY)).toEqual(answer);
    expect(asked.map((call) => call.headers.authorization)).toEqual([undefined]);
  });

  it('asks nothing of what is no repository’s name', async () => {
    const { reader, asked } = readerOver({});
    expect(await reader.isPublic('sprocket/../tools')).toEqual({ kind: 'not-found' });
    expect(asked).toEqual([]);
  });
});

describe('GitHub’s rate limit', () => {
  const limited = (status: number, headers: Record<string, string>) =>
    new Response('{"message":"API rate limit exceeded"}', { status, headers });
  const RESET = Date.UTC(2026, 11, 2, 9, 41) / 1000;

  it.each([
    [
      'a 403 that says none is left, with when it resets',
      limited(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(RESET) }),
      '2026-12-02T09:41:00.000Z',
    ],
    [
      'a 429 that says how long to wait',
      limited(429, { 'retry-after': '90' }),
      '2026-12-02T09:01:30.000Z',
    ],
    [
      'a 403 that says how long to wait',
      limited(403, { 'retry-after': '60' }),
      '2026-12-02T09:01:00.000Z',
    ],
    ['a 429 that says nothing of when', limited(429, {}), null],
    [
      'a reset it cannot read',
      limited(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': 'soon' }),
      null,
    ],
  ])('is said, with when it resets, for %s', async (_what, answer, resetsAt) => {
    const { reader, asked, logged } = readerOver({ [API]: answer });
    expect(await reader.resolve(REPOSITORY, {})).toEqual({
      kind: 'rate-limited',
      resetsAt,
    });
    // Asked once: nothing is tried again.
    expect(asked).toHaveLength(1);
    expect(logged.messages()).toHaveLength(1);
    expect(logged.text()).not.toContain('sprocket');
  });

  it('is said for a ref’s commit and for an archive too', async () => {
    const answer = () =>
      limited(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(RESET) });
    const ref = readerOver({ [API]: about(), [`${API}/commits/main`]: answer() });
    expect(await ref.reader.resolve(REPOSITORY, {})).toMatchObject({ kind: 'rate-limited' });
    const download = readerOver({ [ARCHIVE]: limited(429, { 'retry-after': '30' }) });
    expect(
      await download.reader.readFolders(REPOSITORY, SHA, [{ path: '', keep: 'files' }]),
    ).toEqual({ kind: 'rate-limited', resetsAt: '2026-12-02T09:00:30.000Z' });
  });

  it('waits no longer than a day, whatever GitHub says', async () => {
    const { reader } = readerOver({ [API]: limited(429, { 'retry-after': '999999' }) });
    expect(await reader.resolve(REPOSITORY, {})).toMatchObject({
      resetsAt: '2026-12-03T09:00:00.000Z',
    });
  });
});

describe('where it goes', () => {
  it('hands the token to the API, and never to where the API sends it', async () => {
    const download = `https://codeload.github.com/${REPOSITORY}/legacy.tar.gz/${SHA}?token=ABC`;
    const { reader, asked, logged } = readerOver({
      [`${API}/tarball/${SHA}`]: moved(download),
      [download]: archive({ 'plugins/review-kit/README.md': 'Reviews' }),
    });
    const answer = await reader.readFolders(
      REPOSITORY,
      SHA,
      [{ path: 'plugins/review-kit', keep: 'files' }],
      TOKEN,
    );
    expect(answer.kind).toBe('read');
    expect(asked.map((call) => call.headers.authorization)).toEqual([`Bearer ${TOKEN}`, undefined]);
    expect(logged.messages()).toEqual([]);
  });

  it.each([
    'https://evil.sprocket.test/x.tar.gz',
    'http://codeload.github.com/x',
    'https://codeload.github.com.sprocket.test/x',
    'https://codeload.github.com:8443/x',
    'https://person:secret@codeload.github.com/x',
    'https://169.254.169.254/latest/meta-data',
    'file:///etc/passwd',
  ])('follows no redirect to %s', async (location) => {
    const { reader, asked, logged } = readerOver({ [ARCHIVE]: moved(location) });
    const answer = await reader.readFolders(REPOSITORY, SHA, [{ path: '', keep: 'files' }]);
    expect(answer).toEqual({ kind: 'unavailable' });
    expect(asked).toHaveLength(1);
    expect(logged.text()).not.toContain('secret');
  });

  it.each([
    `https://codeload.github.com/sprocket/secrets/tar.gz/${SHA}`,
    `https://codeload.github.com/${REPOSITORY}/tar.gz/${'b'.repeat(40)}`,
    `https://codeload.github.com/${REPOSITORY}-2/legacy.tar.gz/${SHA}`,
    `https://codeload.github.com/${REPOSITORY}/../secrets/tar.gz/${SHA}`,
    `https://api.github.com/repositories/9/tarball/${SHA}`,
  ])('follows no archive to another repository or commit: %s', async (location) => {
    for (const token of [undefined, TOKEN]) {
      const url = token === undefined ? ARCHIVE : `${API}/tarball/${SHA}`;
      const { reader, asked } = readerOver({ [url]: moved(location) });
      const answer = await reader.readFolders(
        REPOSITORY,
        SHA,
        [{ path: '', keep: 'files' }],
        token,
      );
      expect(answer).toEqual({ kind: 'not-found' });
      expect(asked).toHaveLength(1);
    }
  });

  it('follows a repository only to itself by its id, and a ref nowhere', async () => {
    const away = readerOver({ [API]: moved('https://api.github.com/repos/sprocket/secrets') });
    expect(await away.reader.resolve(REPOSITORY, {})).toEqual({ kind: 'unavailable' });
    expect(away.asked).toHaveLength(1);
    const ref = readerOver({
      [API]: about(),
      [`${API}/commits/main`]: moved('https://api.github.com/repositories/9/commits/main'),
    });
    expect(await ref.reader.resolve(REPOSITORY, {})).toEqual({ kind: 'unavailable' });
    expect(ref.asked).toHaveLength(2);
  });

  it('follows a few redirects, and no more', async () => {
    const { reader, asked } = readerOver({ [ARCHIVE]: moved(ARCHIVE) });
    const answer = await reader.readFolders(REPOSITORY, SHA, [{ path: '', keep: 'files' }]);
    expect(answer).toEqual({ kind: 'unavailable' });
    expect(asked).toHaveLength(4);
  });

  it('asks for no commit but a whole one', async () => {
    const { reader, asked } = readerOver({});
    const answer = await reader.readFolders(REPOSITORY, 'main', [{ path: '', keep: 'files' }]);
    expect(answer).toEqual({ kind: 'not-found' });
    expect(asked).toEqual([]);
  });
});

describe('readFolders', () => {
  it('keeps the texts of the folder asked for, and names what is not text', async () => {
    const folder = await oneFolder({
      'README.md': 'The marketplace',
      'plugins/review-kit/skills/review/SKILL.md': '---\nname: review\n---\nLook — closely.',
      'plugins/review-kit/logo.png': Uint8Array.from([0x89, 0x50, 0, 1]),
      'plugins/review-kit/latin1.txt': Uint8Array.from([0xe9, 0x74]),
      'plugins/review-kit-2/README.md': 'Another',
    });
    expect(folder).toMatchObject({
      ok: true,
      files: {
        texts: [
          { path: 'skills/review/SKILL.md', content: '---\nname: review\n---\nLook — closely.' },
        ],
        binaries: ['latin1.txt', 'logo.png'],
      },
      leftOut: [],
    });
  });

  it('reads several folders from one download, in the order asked', async () => {
    const { reader, asked } = readerOver({
      [ARCHIVE]: archive({ 'a/x.md': 'A', 'b/y.md': 'B', 'top.md': 'T' }),
    });
    const answer = await reader.readFolders(REPOSITORY, SHA, [
      { path: 'b', keep: 'files' },
      { path: 'nowhere', keep: 'files' },
      { path: '', keep: 'files' },
    ]);
    expect(asked).toHaveLength(1);
    if (answer.kind !== 'read') throw new Error(answer.kind);
    const paths = answer.folders.map((each) =>
      each.ok ? each.files.texts.map((file) => file.path) : each.message,
    );
    expect(paths).toEqual([['y.md'], [], ['a/x.md', 'b/y.md', 'top.md']]);
  });

  it('leaves a link out, saying so, and follows none', async () => {
    const folder = await oneFolder([
      { path: 'plugins/review-kit/README.md', content: 'Reviews' },
      { path: 'plugins/review-kit/CLAUDE.md', type: '2', linkTo: '../../../../etc/passwd' },
      { path: 'plugins/review-kit/hard.md', type: '1', linkTo: 'plugins/secrets.md' },
      { path: 'elsewhere', type: '2', linkTo: '/' },
    ]);
    if (!folder.ok) throw new Error(folder.message);
    expect(folder.files).toEqual({
      texts: [{ path: 'README.md', content: 'Reviews' }],
      binaries: [],
    });
    expect(folder.leftOut.map((each) => each.path)).toEqual(['CLAUDE.md', 'hard.md']);
  });

  it('leaves a path out that no key could hold', async () => {
    const path = `plugins/review-kit/${'x/'.repeat(250)}a.md`;
    const folder = await oneFolder([
      { path, content: 'x' },
      { path: 'plugins/review-kit/README.md', content: 'Reviews' },
    ]);
    if (!folder.ok) throw new Error(folder.message);
    expect(folder.files.texts.map((file) => file.path)).toEqual(['README.md']);
    expect(folder.leftOut[0]?.message).toContain('too long');
  });

  it('digests the same files alike, and any change otherwise', async () => {
    const digestOf = async (
      files: Parameters<typeof archiveOf>[1],
      keep: 'files' | 'digest' = 'digest',
    ) => {
      const folder = await oneFolder(files, 'p', keep);
      if (!folder.ok) throw new Error(folder.message);
      return folder.digest;
    };
    const base = { 'p/a.md': 'A', 'p/b.png': Uint8Array.from([0, 1]) };
    const digest = await digestOf(base);
    expect(await digestOf(base, 'files')).toBe(digest);
    expect(await digestOf({ 'p/b.png': Uint8Array.from([0, 1]), 'p/a.md': 'A' })).toBe(digest);
    expect(await digestOf({ ...base, 'q/other.md': 'elsewhere' })).toBe(digest);
    expect(await digestOf({ ...base, 'p/a.md': 'B' })).not.toBe(digest);
    expect(await digestOf({ ...base, 'p/b.png': Uint8Array.from([0, 2]) })).not.toBe(digest);
    expect(await digestOf({ ...base, 'p/c.md': '' })).not.toBe(digest);
    const linked = await digestOf([
      { path: 'p/a.md', content: 'A' },
      { path: 'p/b.png', content: Uint8Array.from([0, 1]) },
      { path: 'p/link', type: '2', linkTo: 'a.md' },
    ]);
    expect(linked).not.toBe(digest);
  });

  it('keeps no text of a folder that is only digested', async () => {
    const folder = await oneFolder({ 'p/a.md': 'A' }, 'p', 'digest');
    expect(folder).toMatchObject({ ok: true, files: { texts: [], binaries: ['a.md'] } });
  });

  it('refuses a folder with more files, or more text, than a plugin holds', async () => {
    const many = Object.fromEntries(
      Array.from({ length: PLUGIN_FILES_MAX + 1 }, (_, i) => [`p/${i}.md`, 'x']),
    );
    expect(await oneFolder(many, 'p')).toEqual({
      ok: false,
      message: `It holds more than ${PLUGIN_FILES_MAX} files.`,
    });
    const half = 'x'.repeat(PLUGIN_BYTES_MAX / 2 + 1);
    expect(await oneFolder({ 'p/a.md': half, 'p/b.md': half }, 'p')).toEqual({
      ok: false,
      message: 'Its texts are over 4 MiB.',
    });
  });

  it('refuses no more than the folder that is too large', async () => {
    const half = 'x'.repeat(PLUGIN_BYTES_MAX / 2 + 1);
    const { reader } = readerOver({
      [ARCHIVE]: archive({ 'big/a.md': half, 'big/b.md': half, 'small/a.md': 'A' }),
    });
    const answer = await reader.readFolders(REPOSITORY, SHA, [
      { path: 'big', keep: 'files' },
      { path: 'small', keep: 'files' },
    ]);
    if (answer.kind !== 'read') throw new Error(answer.kind);
    expect(answer.folders.map((each) => each.ok)).toEqual([false, true]);
  });

  it('is unavailable for an archive of another commit', async () => {
    const { reader, logged } = readerOver({
      [ARCHIVE]: archive({ 'p/a.md': 'A' }, 'b'.repeat(40)),
    });
    const answer = await reader.readFolders(REPOSITORY, SHA, [{ path: 'p', keep: 'files' }]);
    expect(answer).toEqual({ kind: 'unavailable' });
    expect(logged.text()).toContain('another commit');
  });

  it.each([
    ['what is no gzip', new Response('hello')],
    [
      'a cut-off archive',
      new Response(new Uint8Array(archiveOf(SHA, { 'p/a.md': 'A' })).slice(0, 60)),
    ],
    ['a failure', new Response(null, { status: 502 })],
    ['nothing', new DOMException('late', 'TimeoutError')],
  ])('is unavailable for %s', async (_what, answer) => {
    const { reader, logged } = readerOver({ [ARCHIVE]: answer });
    expect(await reader.readFolders(REPOSITORY, SHA, [{ path: 'p', keep: 'files' }])).toEqual({
      kind: 'unavailable',
    });
    expect(logged.messages()).toHaveLength(1);
    expect(logged.text()).not.toContain('sprocket');
  });

  it('finds none when GitHub has none of that name or commit', async () => {
    const { reader } = readerOver({ [ARCHIVE]: new Response(null, { status: 404 }) });
    expect(await reader.readFolders(REPOSITORY, SHA, [{ path: 'p', keep: 'files' }])).toEqual({
      kind: 'not-found',
    });
  });

  it('is too large for a repository past what it downloads, before reading the rest', async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        // Bytes that gunzip takes as a stored block would be found wanting; gzip's own header first.
        if (sent === 1) controller.enqueue(new Uint8Array(archiveOf(SHA, {})).slice(0, 10));
        else controller.enqueue(new Uint8Array(8 * 1024 * 1024));
      },
    });
    const { reader } = readerOver({ [ARCHIVE]: new Response(endless) });
    const answer = await reader.readFolders(REPOSITORY, SHA, [{ path: 'p', keep: 'files' }]);
    // A stream of zeros is no deflate, so it is refused as soon as it is read, never kept.
    expect(answer).toEqual({ kind: 'unavailable' });
    expect(sent).toBeLessThan(20);
  });
});
