/**
 * A program's own colours, kept readable: one too close to what is behind it is moved towards
 * black or white until its words stand out 4.5 to 1. Pure.
 */

type Rgb = readonly [red: number, green: number, blue: number];

const LEAST = 4.5;
/** How much of a dimmed colour is left, where that still reads. */
const DIMMED = 0.65;
const STEP = 0.05;
const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];
/** What output is drawn on, a shade stronger than the panel is in either appearance. */
const PAGE = { light: [242, 242, 244], dark: [31, 32, 35] } satisfies Record<string, Rgb>;

function parse(colour: string): Rgb | null {
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/iu.exec(colour);
  if (hex !== null) {
    const [, red = '', green = '', blue = ''] = hex;
    return [Number.parseInt(red, 16), Number.parseInt(green, 16), Number.parseInt(blue, 16)];
  }
  const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/u.exec(colour);
  return rgb === null ? null : [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
}

const part = (value: number): number => {
  const scaled = value / 255;
  return scaled <= 0.0405 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
};

const luminance = ([red, green, blue]: Rgb): number =>
  0.2126 * part(red) + 0.7152 * part(green) + 0.0722 * part(blue);

function contrast(one: Rgb, other: Rgb): number {
  const [first, second] = [luminance(one), luminance(other)];
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

const mix = (from: Rgb, to: Rgb, amount: number): Rgb => {
  const at = (index: 0 | 1 | 2) => Math.round(from[index] + (to[index] - from[index]) * amount);
  return [at(0), at(1), at(2)];
};

const kept = new Map<string, string>();
const COLOURS_KEPT = 2000;

/** `colour` as it reads on `background`, or on the page in `appearance`; dimmed as far as it may. */
export function readable(
  colour: string,
  options: {
    readonly appearance: 'light' | 'dark';
    readonly background?: string | undefined;
    readonly dim?: boolean | undefined;
  },
): string {
  const { appearance, background, dim = false } = options;
  const key = `${colour} ${appearance} ${background ?? ''} ${dim}`;
  const before = kept.get(key);
  if (before !== undefined) return before;
  const own = parse(colour);
  if (own === null) return colour;
  const behind = (background === undefined ? null : parse(background)) ?? PAGE[appearance];
  const away = luminance(behind) > 0.18 ? BLACK : WHITE;
  let drawn = dim ? mix(behind, own, DIMMED) : own;
  for (let step = 1; contrast(drawn, behind) < LEAST && step * STEP <= 1; step += 1) {
    // A dimmed colour comes back to itself first, then goes on as any other.
    drawn =
      dim && step * STEP <= 1 - DIMMED
        ? mix(behind, own, DIMMED + step * STEP)
        : mix(own, away, step * STEP);
  }
  const words = `rgb(${drawn.join(', ')})`;
  if (kept.size >= COLOURS_KEPT) kept.clear();
  kept.set(key, words);
  return words;
}
