import { describe, expect, it } from 'vite-plus/test';

import {
  classifyToolActivity,
  COMMAND_DESCRIPTION_MAX_LENGTH,
  commandDescription,
  deriveToolActivityPresentation,
  dynamicToolSurface,
  mergeToolActivityData,
} from './toolActivity.ts';
import { expectQuick, LONG } from '../testing/quick.ts';

describe('toolActivity', () => {
  it('classifies from kind and toolName without sniffing titles', () => {
    expect(classifyToolActivity({ data: { kind: 'read' } })).toBe('read');
    expect(classifyToolActivity({ data: { toolName: 'Grep' } })).toBe('search');
    expect(classifyToolActivity({ data: { toolName: 'Read' } })).toBe('read');
    for (const toolName of ['github.read_file', 'mongodb.find', 'mcp__github__read_file']) {
      expect(classifyToolActivity({ data: { toolName } })).toBe('other');
    }
    expect(classifyToolActivity({ title: 'Find', data: {} })).toBe('other');
  });

  it('classifies Claude search tools ahead of their broad file-read request kind', () => {
    for (const toolName of ['Glob', 'Grep', 'LS']) {
      expect(classifyToolActivity({ requestKind: 'file-read', data: { toolName } })).toBe('search');
    }
    expect(classifyToolActivity({ requestKind: 'file-read', data: { toolName: 'Read' } })).toBe(
      'read',
    );
  });

  it('keeps the previous rawInput when a later update is empty and replaces it otherwise', () => {
    expect(
      mergeToolActivityData({ rawInput: { path: 'src/a.ts' } }, { rawInput: {}, kind: 'read' }),
    ).toEqual({
      rawInput: { path: 'src/a.ts' },
      kind: 'read',
    });
    expect(
      mergeToolActivityData({ rawInput: { path: 'src/a.ts' } }, { rawInput: { startLine: 4 } }),
    ).toEqual({ rawInput: { startLine: 4 } });
  });

  it('recognizes computer-use REPL calls before result metadata exists', () => {
    expect(dynamicToolSurface('cua_repl.js', {})).toBe('computer');
    for (const name of ['node_repl.js', 'js']) {
      expect(dynamicToolSurface(name, { code: 'await sky.get_app_state(app);' })).toBe('computer');
      expect(dynamicToolSurface(name, { code: "const sky = await import('@oai/sky');" })).toBe(
        'computer',
      );
      expect(dynamicToolSurface(name, { code: 'await fs.readFile(path);' })).toBeUndefined();
    }
    expect(dynamicToolSurface('github.js', { code: 'await sky.click(app);' })).toBeUndefined();
  });
});

describe('commandDescription', () => {
  it('reads the description of a command as one trimmed line', () => {
    expect(commandDescription({ command: 'pnpm test', description: 'Run the tests' })).toBe(
      'Run the tests',
    );
    expect(commandDescription({ description: '  Run the\n\t tests\u2028now ' })).toBe(
      'Run the tests now',
    );
  });

  it('drops control, invisible and broken characters', () => {
    expect(
      commandDescription({ description: 'Run\u202E the\u200B \u200B te\u0007sts\uD83D' }),
    ).toBe('Run the tests');
    expect(commandDescription({ description: '\u001B[31mRed\u001B[0m' })).toBe('[31mRed[0m');
  });

  it('answers none for a call that says nothing', () => {
    for (const input of [
      undefined,
      null,
      'Run the tests',
      [{ description: 'Run the tests' }],
      {},
      { description: 4 },
      { description: ' \n\u200B ' },
    ]) {
      expect(commandDescription(input)).toBeUndefined();
    }
  });

  it('caps a long one, never inside a character', () => {
    expect(commandDescription({ description: 'a'.repeat(COMMAND_DESCRIPTION_MAX_LENGTH) })).toBe(
      'a'.repeat(COMMAND_DESCRIPTION_MAX_LENGTH),
    );
    const capped = commandDescription({ description: '😀'.repeat(300) }) ?? '';
    expect(Array.from(capped)).toHaveLength(COMMAND_DESCRIPTION_MAX_LENGTH);
    expect(capped).toBe(`${'😀'.repeat(COMMAND_DESCRIPTION_MAX_LENGTH - 1)}…`);
    expect(commandDescription({ description: `Run${' '.repeat(5000)}the tests` })).toBe('Run…');
  });

  it('takes time in proportion to a long one', () => {
    expectQuick(() => {
      commandDescription({ description: `a${' \u200B'.repeat(LONG)}b` });
    });
  });
});

describe('deriveToolActivityPresentation', () => {
  it('drops a trailing exit code from the detail', () => {
    expect(
      deriveToolActivityPresentation({
        title: 'Lookup',
        detail: 'found 3 rows \n<Exited with exit code 0>',
      }),
    ).toEqual({ summary: 'Lookup', detail: 'found 3 rows' });
    expect(
      deriveToolActivityPresentation({ title: 'Lookup', detail: '<exited with exit code 2>' }),
    ).toEqual({ summary: 'Lookup' });
    expect(
      deriveToolActivityPresentation({ title: 'Lookup', detail: 'a <exited with exit code x>' }),
    ).toEqual({ summary: 'Lookup', detail: 'a <exited with exit code x>' });
  });

  it('drops a detail that only says the title completed or started', () => {
    expect(
      deriveToolActivityPresentation({ title: 'Fetch  page', detail: 'fetch page\tCompleted' }),
    ).toEqual({ summary: 'Fetch  page' });
    expect(
      deriveToolActivityPresentation({ title: 'Fetch page', detail: 'fetch page restarted' }),
    ).toEqual({ summary: 'Fetch page', detail: 'fetch page restarted' });
  });

  it('takes time in proportion to a long detail', () => {
    const detail = `a${'\t'.repeat(LONG)}x`;
    expectQuick(() =>
      expect(deriveToolActivityPresentation({ title: 'Lookup', detail })).toEqual({
        summary: 'Lookup',
        detail,
      }),
    );
  });
});
