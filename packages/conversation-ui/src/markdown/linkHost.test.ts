import { describe, expect, it } from 'vite-plus/test';

import { linkHostHint } from './linkHost.ts';

describe('linkHostHint', () => {
  it("names the link's host unless its text is an address on that host", () => {
    expect(linkHostHint('the run', 'https://ci.sprocket.test/runs/42')).toBe('ci.sprocket.test');
    expect(
      linkHostHint('https://ci.sprocket.test/runs', 'https://ci.sprocket.test/runs/42'),
    ).toBeNull();
  });

  it('parses the text, never searches it', () => {
    expect(linkHostHint('https://github.com/?evil.test', 'https://evil.test')).toBe('evil.test');
    expect(linkHostHint('evil.test.github.com', 'https://evil.test')).toBe('evil.test');
    expect(linkHostHint('https://evil.test.github.com/', 'https://evil.test')).toBe('evil.test');
  });

  it('names nothing for an address that is not written out in full', () => {
    expect(linkHostHint('x', 'https:/evil.test/x')).toBeNull();
    expect(linkHostHint('x', '/settings')).toBeNull();
  });
});
