import { describe, expect, it } from '@effect/vitest';
import { mcpToolPresentation } from './mcpToolPresentation.ts';
import { expectQuick, LONG } from '../testing/quick.ts';

describe('mcpToolPresentation', () => {
  it.each([
    'javascript:alert(1)',
    'file:///tmp/logo.png',
    'not a URL',
    'https://example.com/' + 'x'.repeat(4096),
  ])('ignores an invalid logo %s', (iconUrl) => {
    expect(
      mcpToolPresentation({
        serverName: 'weather',
        toolName: 'get_weather',
        iconUrl,
        title: 'x'.repeat(161),
      }),
    ).toEqual({
      title: 'get weather',
      toolSource: { key: 'mcp:weather', name: 'weather', kind: 'integration' },
    });
  });

  it('reads the server and tool of a qualified name, at its first `__`', () => {
    expect(mcpToolPresentation({ toolName: 'mcp__catalog_portal__list__items' })).toEqual({
      title: 'list items',
      toolSource: { key: 'mcp:catalog_portal', name: 'catalog portal', kind: 'integration' },
    });
  });

  it('takes time in proportion to a long name that does not split', () => {
    const toolName = `mcp__a__${'a__a'.repeat(LONG)}\n`;
    expectQuick(() => mcpToolPresentation({ toolName }));
  });
});
