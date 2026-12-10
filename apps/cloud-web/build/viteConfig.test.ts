/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FRAME_REFUSAL_HEADERS } from '../src/domain/contentSecurity';
import viteConfig from '../vite.config';

const ROOT = join(import.meta.dirname, '..');

describe('the page as Vite serves it', () => {
  it('refuses to be framed, from the dev server and the preview alike', () => {
    const config = viteConfig as {
      server?: { headers?: unknown };
      preview?: { headers?: unknown };
    };
    expect(config.server?.headers).toEqual(FRAME_REFUSAL_HEADERS);
    expect(config.preview?.headers).toEqual(FRAME_REFUSAL_HEADERS);
  });

  it('declares its SVG and ICO favicons, both present in public/', () => {
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
    const icoTag = '<link rel="icon" href="/favicon.ico" sizes="32x32" />';
    const svgTag = '<link rel="icon" href="/icon.svg" type="image/svg+xml" />';
    expect(html).toContain(icoTag);
    expect(html).toContain(svgTag);
    // The scalable SVG comes after the fixed-size ICO so modern browsers prefer the SVG.
    expect(html.indexOf(icoTag)).toBeLessThan(html.indexOf(svgTag));

    const svg = readFileSync(join(ROOT, 'public', 'icon.svg'), 'utf8');
    expect(svg).toContain('<svg ');
    expect(svg).toContain('<title>Consola</title>');

    const ico = readFileSync(join(ROOT, 'public', 'favicon.ico'));
    // Standard ICO header: reserved=0, type=1 (icon), count>=1.
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBeGreaterThanOrEqual(1);
  });
});
