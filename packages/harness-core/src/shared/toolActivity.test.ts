import { describe, expect, it } from 'vite-plus/test';

import {
  classifyToolActivity,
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
