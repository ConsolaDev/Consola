import { describe, expect, it } from 'vite-plus/test';
import {
  fileBasename,
  isWslSharePath,
  workspaceRelativeFilePath,
  newProjectFolderName,
  normalizeProjectPathForComparison,
  normalizeProjectPathForDispatch,
  resolvePastedPath,
  resolveWorkspaceFilePath,
} from './path.ts';

describe('path helpers', () => {
  it('splits basenames on backslashes only outside absolute POSIX paths', () => {
    for (const [path, name] of [
      [String.raw`/repo/build\log.txt`, String.raw`build\log.txt`],
      [String.raw`/repo/build\/`, 'build\\'],
      ['C:\\repo\\build\\log.txt\\', 'log.txt'],
      [String.raw`/C:/repo/build\log.txt`, 'log.txt'],
      [String.raw`//server/share/build\log.txt`, 'log.txt'],
      [String.raw`build\log.txt`, 'log.txt'],
    ] as const) {
      expect(fileBasename(path)).toBe(name);
    }
  });

  it('recognizes WSL shares and nothing else', () => {
    expect(isWslSharePath(String.raw`\\wsl.localhost\Ubuntu\home`)).toBe(true);
    expect(isWslSharePath(String.raw`\\wsl$\Ubuntu`)).toBe(true);
    expect(isWslSharePath(' //WSL.LOCALHOST/Ubuntu/home')).toBe(true);
    expect(isWslSharePath(String.raw`\\?\UNC\wsl.localhost\Ubuntu\repo`)).toBe(true);
    expect(isWslSharePath(String.raw`\\.\UNC\wsl$\Ubuntu\repo`)).toBe(true);
    expect(isWslSharePath(String.raw`\\?\C:\work\repo`)).toBe(false);
    expect(isWslSharePath(String.raw`\\wslserver\share`)).toBe(false);
    expect(isWslSharePath(String.raw`\\fileserver\wsl.localhost`)).toBe(false);
    expect(isWslSharePath(String.raw`C:\work\repo`)).toBe(false);
  });

  // regression: #17923 literal colons in names are kept, not parsed as positions
  it.each([
    ['report:123', '/workspace', '/workspace/report:123'],
    ['src/file', 'C:\\Workspace\\', String.raw`C:\Workspace\src\file`],
    ['~/report:123', '/workspace', '~/report:123'],
    ['note.txt', '/tmp/photos\\', String.raw`/tmp/photos\/note.txt`],
  ])('resolves literal path %s within %s', (path, root, expected) => {
    expect(resolveWorkspaceFilePath(path, root)).toBe(expected);
  });

  it('normalizes a bare Windows drive root the same as one with a trailing separator', () => {
    expect(normalizeProjectPathForDispatch('C:')).toBe('C:\\');
    expect(normalizeProjectPathForComparison('C:')).toBe('c:\\');
    expect(normalizeProjectPathForComparison('C:')).toBe(normalizeProjectPathForComparison('C:\\'));
    expect(normalizeProjectPathForComparison('C:')).toBe(normalizeProjectPathForComparison('C:/'));
    expect(normalizeProjectPathForDispatch('C:\\repo\\')).toBe(String.raw`C:\repo`);
  });

  it("names a new project's folder from any typed name", () => {
    expect(newProjectFolderName('Pinball Stats')).toBe('pinball-stats');
    expect(newProjectFolderName('  Café & Crème!  ')).toBe('cafe-creme');
    expect(newProjectFolderName('Đặt tên dự án')).toBe('dat-ten-du-an');
    expect(newProjectFolderName('Straßenbahn GROẞ')).toBe('strassenbahn-gross');
    expect(newProjectFolderName('Łódź sklep')).toBe('lodz-sklep');
    expect(newProjectFolderName('Øl på Þingvellir ı')).toBe('ol-pa-thingvellir-i');
    expect(newProjectFolderName('Aŉa')).toBe('ana');
    expect(newProjectFolderName('../../etc')).toBe('etc');
    expect(newProjectFolderName('🎱🎱')).toBe('project');
    expect(newProjectFolderName(`${'a'.repeat(63)} b`)).toBe('a'.repeat(63));
    expect(newProjectFolderName('Con')).toBe('con-project');
    expect(newProjectFolderName('LPT1')).toBe('lpt1-project');
    expect(newProjectFolderName('console')).toBe('console');
  });
});

describe('resolvePastedPath', () => {
  it.each([
    ['Finder, a space', '', "'/Users/me/Monarch Money'", '/Users/me/Monarch Money'],
    ['Finder, an apostrophe', '', String.raw`/Users/me/Bob\'s\ Stuff`, "/Users/me/Bob's Stuff"],
    ['Finder, a backslash', '', String.raw`/Users/me/a\\\ b`, String.raw`/Users/me/a\ b`],
    [
      'Finder, apostrophes around a name',
      '',
      String.raw`/Users/me/\'My\ Folder\'`,
      "/Users/me/'My Folder'",
    ],
    ['Explorer, a drive', '', String.raw`"C:\Users\me\My Code"`, String.raw`C:\Users\me\My Code`],
    ['Explorer, a share', '', String.raw`"\\host\share\My Code"`, String.raw`\\host\share\My Code`],
    ['an apostrophe in double quotes', '', '"/Users/me/Bob\'s Stuff"', "/Users/me/Bob's Stuff"],
    ['a shell, home-relative', '', String.raw`~/Bob\'s\ Stuff`, "~/Bob's Stuff"],
    ['surrounding whitespace', '', "  '/Users/me/My Code'\n", '/Users/me/My Code'],
    ['over a selection', '/Users/me/old', "'/Users/me/My Code'", '/Users/me/My Code'],
    ['after a prefilled folder', '~/', "~/'/Users/me/My Code'", '/Users/me/My Code'],
    ['plain, after a prefilled folder', '~/', '~//Users/me/code', '/Users/me/code'],
    [
      'backslash home, after a folder',
      '~/',
      String.raw`~/~\folder\ child`,
      String.raw`~/~\folder\ child`,
    ],
    [
      'after a Windows folder',
      'C:\\Users\\',
      String.raw`C:\Users\"D:\My Code"`,
      String.raw`D:\My Code`,
    ],
    [
      "a shell's quoted apostrophe",
      '',
      String.raw`'/Users/me/Bob'\''s Work'`,
      "/Users/me/Bob's Work",
    ],
    ['after a clone destination', '~/code/repo', "~/code/repo'/a b'", '/a b'],
    ['over part of the box', '~/code/old', "~/code/'/a b'", '/a b'],
  ])('reads the path copied from %s', (_source, previous, next, expected) => {
    expect(resolvePastedPath(previous, next)).toBe(expected);
  });

  it.each([
    ['typing a separator', '/Users/me', '/Users/me/'],
    ['typing a separator after a folder', '~/', '~//'],
    ['typing a trailing space', '/Users/My', '/Users/My '],
    ['deleting', '/Users/me/', '/Users/me'],
    ['pasting a relative folder', '~/', '~/Documents/code'],
    ['a longer path over a selection', '/Users/me', '/Users/me/code'],
    ['a longer path after a folder', '/Users/me/', '/Users/me/code'],
    ['quoted text that is no path', '', "'hello world'"],
    ['a quoted relative path', '', "'code/my app'"],
    ['a search ending in a quoted path', '', "find '/tmp/repo'"],
    ['a quote left open', '', "'/Users/me/My Code"],
    ['a quote inside the quotes', '', "'/Users/me/it's here'"],
    ['Windows separators', '', String.raw`C:\Users\me\code`],
    ['a Windows dot folder', '', String.raw`C:\Users\me\.config`],
    ['a Windows dot folder below home', '', String.raw`~/code\.vscode`],
    ['a share', '', String.raw`\\host\share\code`],
    ['a backslash before a letter', '', String.raw`/Users/me/a\b`],
  ])('keeps %s', (_case, previous, next) => {
    expect(resolvePastedPath(previous, next)).toBe(next);
  });

  it.each([String.raw`/Users/me/a\ b`, String.raw`~/code\.vscode`, "'/Users/me/My Code'"])(
    'leaves %s typed one character at a time',
    (typed) => {
      const box = [...typed].reduce((text, char) => resolvePastedPath(text, text + char), '');
      expect(box).toBe(typed);
    },
  );
});

describe('workspaceRelativeFilePath', () => {
  // regression: #9309 POSIX paths compare case-sensitively, Windows paths do not
  it.each([
    ['/Repo/Project/src/main.ts', '/repo/project', null],
    ['C:/USERS/mike/t3code/main.ts', 'c:/users/MIKE/t3code', 'main.ts'],
    ['/repo/project-two/a.ts', '/repo/project', null],
    // regression: #16354 a `..` that leaves the root is a host path, not a workspace path
    ['/repo/project/../other/notes.md', '/repo/project', null],
    [String.raw`C:\repo\project\src\..\..\notes.md`, String.raw`C:\repo\project`, null],
    ['/repo/project/docs/a/../b.md', '/repo/project', 'docs/a/../b.md'],
    [String.raw`/repo/a\b.txt`, '/repo', String.raw`a\b.txt`],
    ['/repo/a/b.txt', '/repo', 'a/b.txt'],
    ['/repo//src/app.ts', '/repo', 'src/app.ts'],
    [String.raw`C:\repo\\src\app.ts`, String.raw`C:\repo`, 'src/app.ts'],
    ['/repo/a\\', '/repo', 'a\\'],
    [String.raw`/repo/..\notes.md`, '/repo', String.raw`..\notes.md`],
    [String.raw`/repo/a\/../../notes.md`, '/repo', null],
    [String.raw`/repo\project/a.txt`, String.raw`/repo\project/`, 'a.txt'],
    ['/repo/project/a.txt', String.raw`/repo\project`, null],
    [String.raw`/repo\project/a.txt`, '/repo/project', null],
    [String.raw`C:\Repo\src\main.ts`, 'c:/repo/', 'src/main.ts'],
    ['/C:/Repo/src/main.ts', String.raw`c:\repo`, 'src/main.ts'],
    [String.raw`C:\Repo\src\main.ts`, '/c:/repo', 'src/main.ts'],
    [String.raw`\\SERVER\Share\Repo\src\main.ts`, String.raw`\\server\share\repo`, 'src/main.ts'],
    [String.raw`\\SERVER\Share\Repo\src\main.ts`, '//server/share/repo', 'src/main.ts'],
    [String.raw`//server/share/a\b.txt`, '//server/share', String.raw`a\b.txt`],
    [String.raw`\\server\share\repo\..\notes.md`, String.raw`\\server\share\repo`, null],
  ])('relates %s to %s', (path, workspaceRoot, relativePath) => {
    expect(workspaceRelativeFilePath(path, workspaceRoot)).toBe(relativePath);
  });
});
