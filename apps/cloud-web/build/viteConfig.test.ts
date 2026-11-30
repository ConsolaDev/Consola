import { describe, expect, it } from 'vitest';
import { FRAME_REFUSAL_HEADERS } from '../src/domain/contentSecurity';
import viteConfig from '../vite.config';

describe('the page as Vite serves it', () => {
  it('refuses to be framed, from the dev server and the preview alike', () => {
    const config = viteConfig as {
      server?: { headers?: unknown };
      preview?: { headers?: unknown };
    };
    expect(config.server?.headers).toEqual(FRAME_REFUSAL_HEADERS);
    expect(config.preview?.headers).toEqual(FRAME_REFUSAL_HEADERS);
  });
});
