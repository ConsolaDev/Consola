import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * What sits on the blue accent is near-black, never white: white scores 2 to 3:1 there, under the
 * 4.5:1 that small text needs. Yellow text reads on each theme's page, and the keyboard's outline
 * stays visible there.
 */

const UI = import.meta.dirname;
const css = readFileSync(join(UI, 'styles.css'), 'utf8');
// The light scheme is the root's and `[data-theme="light"]`'s, the dark one `[data-theme="dark"]`'s.
const [light = '', dark = ''] = css.split('[data-theme="dark"] {');
/** Radix's solid cyan, at rest and hovered, in each scheme. */
const SCHEMES = [
  { name: 'light', css: light, fills: ['#00a2c7', '#0797b9'] },
  { name: 'dark', css: dark, fills: ['#00a2c7', '#23afd0'] },
];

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

describe.each(SCHEMES)('the $name scheme', ({ css: scheme, fills }) => {
  it('reads on every cyan fill', () => {
    for (const fill of [token(scheme, '--cyan'), token(scheme, '--cyan-hover'), ...fills]) {
      expect(contrast(token(scheme, '--on-cyan'), fill)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('reads yellow text on every page', () => {
    for (const page of ['--bg', '--bg-sidebar', '--bg-pop']) {
      expect(contrast(token(scheme, '--warning-text'), token(scheme, page))).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  it('outlines what the keyboard is on', () => {
    for (const page of ['--bg', '--bg-sidebar', '--bg-pop']) {
      expect(contrast(token(scheme, '--cyan-text'), token(scheme, page))).toBeGreaterThanOrEqual(3);
    }
  });
});

it('reads as accent text on its own tint in the light scheme', () => {
  const text = token(css, '--cyan-11');
  for (const tint of ['#def7f9', '#caf1f6']) {
    expect(contrast(text, tint)).toBeGreaterThanOrEqual(4.5);
  }
});

it('gives Radix the same rules', () => {
  expect(token(css, '--cyan-contrast')).toBe('var(--on-cyan)');
  expect(token(css, '--focus-ring')).toBe('var(--cyan-text)');
});

it('paints nothing white on the accent', () => {
  const white: string[] = [];
  for (const path of readdirSync(UI, { encoding: 'utf8' }).filter((name) =>
    name.endsWith('.css'),
  )) {
    const rules = readFileSync(join(UI, path), 'utf8').replaceAll(/\/\*[\s\S]*?\*\//g, '');
    for (const [, selector, body] of rules.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (
        /background(-color)?:\s*var\(--(cyan(-hover)?|accent-(9|10))\)/.test(body ?? '') &&
        /(^|[;\s])color:\s*(white|#fff(fff)?)\b/i.test(body ?? '')
      ) {
        white.push(`${path}: ${selector?.trim()}`);
      }
    }
  }
  expect(white).toEqual([]);
});
