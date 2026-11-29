import { describe, expect, it } from 'vite-plus/test';

import {
  attachmentPreviewAllowed,
  imageHost,
  imageSourceAllowed,
  makeImagePolicy,
  NO_IMAGES,
  srcsetAllowed,
  srcsetUrls,
} from './imagePolicy.ts';

const policy = makeImagePolicy(['https://assets.sprocket.test/', 'http://127.0.0.1:4173/path']);

describe('makeImagePolicy', () => {
  it('keeps each http or https origin, without its path, and nothing else', () => {
    expect([
      ...makeImagePolicy([
        'https://assets.sprocket.test/images/',
        'http://127.0.0.1:4173',
        'data:image/png;base64,AAAA',
        'ftp://files.sprocket.test',
        'assets.sprocket.test',
        '',
      ]).origins,
    ]).toEqual(['https://assets.sprocket.test', 'http://127.0.0.1:4173']);
  });
});

describe('imageSourceAllowed', () => {
  it('allows an image on an allowed origin', () => {
    expect(imageSourceAllowed(policy, 'https://assets.sprocket.test/logo.png')).toBe(true);
    expect(imageSourceAllowed(policy, 'http://127.0.0.1:4173/any/where.png?x=1')).toBe(true);
  });

  it('refuses every other origin, scheme, port and host spelling', () => {
    for (const src of [
      'https://evil.sprocket.test/logo.png',
      'http://assets.sprocket.test/logo.png',
      'https://assets.sprocket.test:8443/logo.png',
      'http://localhost:4173/logo.png',
      'https://assets.sprocket.test.evil.test/logo.png',
      '//assets.sprocket.test/logo.png',
      '/logo.png',
      'logo.png',
      'data:image/png;base64,AAAA',
      'blob:https://assets.sprocket.test/0b0c',
      'javascript:alert(1)',
      'https://user:pass@assets.sprocket.test/logo.png',
    ]) {
      expect(imageSourceAllowed(policy, src), src).toBe(false);
    }
  });

  it('refuses an address not written out in full, which a page reads against its own', () => {
    // Parsed with no base these read as the allowed host; a page resolves them against its own
    // address, so they would reach the page's origin, with its cookies.
    for (const src of [
      'https:/assets.sprocket.test/../api/x',
      'https:assets.sprocket.test/logo.png',
      'http:/127.0.0.1:4173/logo.png',
      String.raw`https:\\assets.sprocket.test/logo.png`,
      ' \u0001https://assets.sprocket.test/logo.png',
    ]) {
      expect(imageSourceAllowed(policy, src), src).toBe(false);
      expect(imageHost(src), src).toBeNull();
    }
    expect(imageSourceAllowed(policy, ' HTTPS://assets.sprocket.test/logo.png ')).toBe(true);
  });

  it('allows nothing by default', () => {
    expect(imageSourceAllowed(NO_IMAGES, 'https://assets.sprocket.test/logo.png')).toBe(false);
  });
});

describe('srcsetUrls', () => {
  it('reads each candidate URL, past its descriptors', () => {
    expect(srcsetUrls('a.png 1x, b.png 2x,c.png')).toEqual(['a.png', 'b.png', 'c.png']);
    expect(srcsetUrls('  https://x.test/a.png 100w,\n https://x.test/b.png  200w  ')).toEqual([
      'https://x.test/a.png',
      'https://x.test/b.png',
    ]);
  });

  it('keeps a comma inside a URL, as HTML does', () => {
    expect(srcsetUrls('https://x.test/a,b.png 1x, https://y.test/c.png 2x')).toEqual([
      'https://x.test/a,b.png',
      'https://y.test/c.png',
    ]);
  });

  it('reads a URL that ends the candidate with its comma', () => {
    expect(srcsetUrls('https://x.test/a.png,https://y.test/b.png')).toEqual([
      'https://x.test/a.png,https://y.test/b.png',
    ]);
    expect(srcsetUrls('https://x.test/a.png, https://y.test/b.png')).toEqual([
      'https://x.test/a.png',
      'https://y.test/b.png',
    ]);
  });
});

describe('srcsetAllowed', () => {
  it('allows a srcset only when every image in it is allowed', () => {
    expect(
      srcsetAllowed(
        policy,
        'https://assets.sprocket.test/a.png 1x, https://assets.sprocket.test/b.png 2x',
      ),
    ).toBe(true);
    expect(
      srcsetAllowed(
        policy,
        'https://assets.sprocket.test/a.png 1x, https://evil.sprocket.test/b.png 2x',
      ),
    ).toBe(false);
    expect(srcsetAllowed(policy, '')).toBe(false);
  });
});

describe('attachmentPreviewAllowed', () => {
  it("allows the page's own blob URLs and raster data URLs only", () => {
    expect(attachmentPreviewAllowed('blob:http://127.0.0.1:5173/0b0c')).toBe(true);
    expect(attachmentPreviewAllowed('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(attachmentPreviewAllowed('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(attachmentPreviewAllowed('data:text/html;base64,PGgxPg==')).toBe(false);
    expect(attachmentPreviewAllowed('https://assets.sprocket.test/a.png')).toBe(false);
  });
});

describe('imageHost', () => {
  it('names the host of a web address, and nothing else', () => {
    expect(imageHost('https://evil.sprocket.test:8443/x.png')).toBe('evil.sprocket.test:8443');
    expect(imageHost('data:image/png;base64,AAAA')).toBeNull();
    expect(imageHost('/x.png')).toBeNull();
  });
});
