import { describe, expect, it } from 'vite-plus/test';

import { GRAMMARS } from './grammars.ts';
import { CODE_LANGUAGES, codeLanguage, languageOfPath } from './languages.ts';

describe('the names of languages', () => {
  it('reads the names people write for a language', () => {
    for (const [name, language] of [
      ['ts', 'typescript'],
      ['TSX', 'tsx'],
      ['jsx', 'tsx'],
      ['js', 'javascript'],
      ['bash', 'shellscript'],
      ['shellscript', 'shellscript'],
      ['pwsh', 'powershell'],
      ['py', 'python'],
      ['yml', 'yaml'],
      ['rs', 'rust'],
      [' json ', 'json'],
      ['dockerfile', 'docker'],
    ] as const) {
      expect(codeLanguage(name), name).toBe(language);
    }
  });

  it('knows no language for plain text, an unknown name or a name of an object’s own', () => {
    for (const name of ['text', 'plaintext', 'brainfuck', '', 'constructor', '__proto__']) {
      expect(codeLanguage(name), name).toBeNull();
    }
    expect(codeLanguage(undefined)).toBeNull();
    expect(codeLanguage(null)).toBeNull();
  });

  it('reads a file’s language from its name', () => {
    for (const [path, language] of [
      ['src/catalog/search.test.ts', 'typescript'],
      [String.raw`C:\sprocket\deploy.PS1`, 'powershell'],
      ['Dockerfile', 'docker'],
      ['Makefile', 'make'],
      ['.gitignore', 'ini'],
      ['.env', 'ini'],
      ['pnpm-lock.yaml', 'yaml'],
    ] as const) {
      expect(languageOfPath(path), path).toBe(language);
    }
    expect(languageOfPath('README')).toBeNull();
    expect(languageOfPath('photo.png')).toBeNull();
  });

  it('has a grammar for every language, and no other', () => {
    expect(Object.keys(GRAMMARS).sort()).toEqual([...CODE_LANGUAGES].sort());
  });
});
