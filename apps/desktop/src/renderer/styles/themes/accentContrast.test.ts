import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * What sits on the blue accent is near-black, never white: white scores 2 to 3:1 there, under the
 * 4.5:1 that small text needs. And the keyboard's outline stays visible on each theme's page.
 */

const RENDERER = join(__dirname, '../..');
const THEMES = ['dark', 'light'] as const;
const theme = (name: string) => readFileSync(join(__dirname, `${name}.css`), 'utf8');

/** Radix's solid cyan, at rest and hovered, in each theme. */
const RADIX_FILLS = { dark: ['#00a2c7', '#23afd0'], light: ['#00a2c7', '#0797b9'] } as const;

type Rgb = readonly [number, number, number];

function rgb(value: string): Rgb {
  const hex = /^#([0-9a-f]{6})$/i.exec(value)?.[1];
  const parts =
    hex === undefined
      ? value.match(/\d+/g)?.map(Number)
      : [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  const [r, g, b] = parts ?? [];
  if (r === undefined || g === undefined || b === undefined) throw new Error(`No colour: ${value}`);
  return [r, g, b];
}

function luminance(colour: Rgb): number {
  const [r, g, b] = colour.map((part) => {
    const c = part / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function contrast(one: string, other: string): number {
  const a = luminance(rgb(one));
  const b = luminance(rgb(other));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** A custom property's value in a stylesheet. */
function token(css: string, name: string): string {
  const value = new RegExp(`${name}:\\s*([^;]+);`).exec(css)?.[1];
  if (value === undefined) throw new Error(`No ${name}`);
  return value.trim();
}

/** Every stylesheet of the renderer, by its path. */
function stylesheets(folder: string): Array<{ path: string; css: string }> {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.css'))
    .map((path) => ({
      path,
      css: readFileSync(join(folder, path), 'utf8').replaceAll(/\/\*[\s\S]*?\*\//g, ''),
    }));
}

describe.each(THEMES)('the %s theme', (name) => {
  const css = theme(name);
  const onAccent = token(css, '--color-accent-text');

  it.each([token(css, '--color-accent'), token(css, '--color-accent-hover'), ...RADIX_FILLS[name]])(
    'reads on the accent fill %s',
    (fill) => {
      expect(contrast(onAccent, fill)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('outlines what the keyboard is on', () => {
    const outline = token(css, '--color-focus');
    for (const page of ['--color-bg-primary', '--color-bg-secondary', '--color-bg-sidebar']) {
      expect(contrast(outline, token(css, page))).toBeGreaterThanOrEqual(3);
    }
  });
});

it('reads as accent text on its own tint in the light theme', () => {
  const text = token(theme('radix'), '--cyan-11');
  for (const tint of ['#def7f9', '#caf1f6']) {
    expect(contrast(text, tint)).toBeGreaterThanOrEqual(4.5);
  }
});

it('gives Radix the same rule', () => {
  expect(token(theme('radix'), '--cyan-contrast')).toBe('var(--color-accent-text)');
});

it('paints nothing white on the accent', () => {
  const white: string[] = [];
  for (const { path, css } of stylesheets(RENDERER)) {
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (
        /background(-color)?:\s*var\(--(color-accent(-hover)?|accent-(9|10))\)/.test(body ?? '') &&
        /(^|[;\s])color:\s*(white|#fff(fff)?)\b/i.test(body ?? '')
      ) {
        white.push(`${path}: ${selector?.trim()}`);
      }
    }
  }
  expect(white).toEqual([]);
});
