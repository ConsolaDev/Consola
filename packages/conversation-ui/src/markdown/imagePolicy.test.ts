import { describe, expect, it } from 'vite-plus/test';

import {
  allowedSrcset,
  attachmentPreviewAllowed,
  imageHost,
  imageSourceAllowed,
  makeImagePolicy,
  NO_IMAGES,
  simpleSrcset,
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

const ok = 'https://assets.sprocket.test';
const evil = 'https://evil.sprocket.test';

describe('simpleSrcset', () => {
  it('reads a list of URLs, each with one width or density descriptor or none', () => {
    expect(simpleSrcset('a.png 1x, b.png 2x,c.png')).toEqual([
      { url: 'a.png', descriptor: '1x' },
      { url: 'b.png', descriptor: '2x' },
      { url: 'c.png' },
    ]);
    expect(simpleSrcset(`${ok}/a.png 100w, ${ok}/b.png 1.5x`)).toEqual([
      { url: `${ok}/a.png`, descriptor: '100w' },
      { url: `${ok}/b.png`, descriptor: '1.5x' },
    ]);
  });

  it('takes any run of ASCII whitespace, newlines included, around a word', () => {
    expect(simpleSrcset(`  ${ok}/a.png \n 100w ,\n\t${ok}/b.png\f\r200w  `)).toEqual([
      { url: `${ok}/a.png`, descriptor: '100w' },
      { url: `${ok}/b.png`, descriptor: '200w' },
    ]);
  });

  it('reads a long run of spaces at once (no pattern that backtracks over it)', () => {
    const spaces = ' \t'.repeat(50_000);
    expect(simpleSrcset(`${spaces}${ok}/a.png${spaces}!`)).toBeNull();
    expect(simpleSrcset(`${spaces}${ok}/a.png${spaces}2x${spaces}`)).toEqual([
      { url: `${ok}/a.png`, descriptor: '2x' },
    ]);
  });

  it('refuses a parenthesis anywhere: HTML and a depth count read them apart', () => {
    for (const srcset of [
      `a.png (x), ${evil}/x.png 1x`,
      `${ok}/a.png (x), ${evil}/x.png 1x`,
      // Nested: a depth count reads one candidate; HTML's first ")" closes both, so it reads
      // the refused image as a candidate of its own.
      `${ok}/a.png ((x), ${evil}/x.png, ${ok}/b.png 2x)`,
      `${ok}/a.png (((x))), ${evil}/x.png 1x`,
      // Unbalanced, either way.
      `${ok}/a.png ), ${evil}/x.png 1x`,
      `${ok}/a.png (, ${evil}/x.png 1x`,
      `${ok}/a.png 1x (, ${evil}/x.png 1x)`,
      // In a descriptor, or in a URL.
      `${ok}/a.png 1x(2x)`,
      `${ok}/a.png (1x)`,
      `${ok}/a(1).png 1x`,
      `${ok}/a.png) 1x`,
    ]) {
      expect(simpleSrcset(srcset), srcset).toBeNull();
    }
  });

  it('refuses a candidate with more than one descriptor, or one HTML would not read as one', () => {
    for (const srcset of [
      `${ok}/a.png 1x 2x`,
      `${ok}/a.png 100w 2x`,
      `${ok}/a.png 2X`,
      `${ok}/a.png 100W`,
      `${ok}/a.png 1.x`,
      `${ok}/a.png .5x`,
      `${ok}/a.png -1x`,
      `${ok}/a.png 1e2x`,
      `${ok}/a.png 100h`,
      `${ok}/a.png x`,
    ]) {
      expect(simpleSrcset(srcset), srcset).toBeNull();
    }
  });

  it('refuses an empty candidate', () => {
    for (const srcset of ['', ' ', ',', `${ok}/a.png 1x,`, `,${ok}/a.png 1x`, `${ok}/a.png,,b`]) {
      expect(simpleSrcset(srcset), JSON.stringify(srcset)).toBeNull();
    }
  });

  it('refuses a space HTML does not split on, and a control character', () => {
    for (const srcset of [
      `${ok}/a.png 1x`,
      ` ${ok}/a.png 1x`,
      `${ok}/a.png 1x`,
      `${ok}/a\u0001.png 1x`,
      `${ok}/a\u007f.png 1x`,
      `${ok}/a.png\u0085 1x`,
    ]) {
      expect(simpleSrcset(srcset), JSON.stringify(srcset)).toBeNull();
    }
  });
});

describe('allowedSrcset', () => {
  it('keeps a simple list of allowed images, written out again as it was read', () => {
    expect(allowedSrcset(policy, `${ok}/a.png 1x, ${ok}/b.png 2x`)).toBe(
      `${ok}/a.png 1x, ${ok}/b.png 2x`,
    );
    expect(allowedSrcset(policy, `  ${ok}/a.png\n\n100w,${ok}/b.png\t 200w  `)).toBe(
      `${ok}/a.png 100w, ${ok}/b.png 200w`,
    );
    // Two URLs with only a comma between them: HTML would read one URL, so it reads two.
    expect(allowedSrcset(policy, `${ok}/a.png,${ok}/b.png`)).toBe(`${ok}/a.png, ${ok}/b.png`);
    // Each address as it was parsed.
    expect(allowedSrcset(policy, 'HTTPS://Assets.Sprocket.test/a.png 2x')).toBe(`${ok}/a.png 2x`);
  });

  it('refuses the whole srcset when any image in it is not allowed', () => {
    for (const srcset of [
      `${ok}/a.png 1x, ${evil}/b.png 2x`,
      `${ok}/a.png,${evil}/b.png`,
      `${evil}/a.png`,
      // A credential, a relative address, one not written out in full.
      `https://someone@assets.sprocket.test/a.png 1x`,
      '/a.png 1x',
      'https:/assets.sprocket.test/a.png 1x',
    ]) {
      expect(allowedSrcset(policy, srcset), srcset).toBeNull();
    }
  });

  it('refuses a URL that holds a comma, a data: URL among them', () => {
    // Read as a simple list, the comma cuts each in two, and the second half is no address.
    expect(allowedSrcset(policy, `${ok}/a,b.png 1x, ${ok}/c.png 2x`)).toBeNull();
    expect(allowedSrcset(policy, 'data:image/png;base64,iVBORw0KGgo= 1x')).toBeNull();
    expect(
      allowedSrcset(policy, `${ok}/a.png 1x, data:image/png;base64,iVBORw0KGgo= 2x`),
    ).toBeNull();
  });

  it('refuses every parenthesis trick, whatever its images', () => {
    expect(allowedSrcset(policy, `${ok}/a.png ((x), ${evil}/x.png, ${ok}/b.png 2x)`)).toBeNull();
    expect(allowedSrcset(policy, `${ok}/a.png ((x), ${ok}/b.png, ${ok}/c.png 2x)`)).toBeNull();
    expect(allowedSrcset(policy, `${ok}/a.png (x), ${evil}/x.png 1x`)).toBeNull();
  });

  it('allows nothing by default', () => {
    expect(allowedSrcset(NO_IMAGES, `${ok}/a.png 1x`)).toBeNull();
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
