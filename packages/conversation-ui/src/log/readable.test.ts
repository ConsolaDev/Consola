import { describe, expect, it } from 'vite-plus/test';

import { readable } from './readable.ts';

const PAGES = { light: [249, 249, 250], dark: [25, 26, 29] } as const;
const numbers = (colour: string) => (colour.match(/\d+/g) ?? []).map(Number);
function ratio(one: readonly number[], other: readonly number[]): number {
  const luminance = (colour: readonly number[]) => {
    const [red = 0, green = 0, blue = 0] = colour.map((each) => {
      const part = each / 255;
      return part <= 0.0405 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [light = 0, dark = 0] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

describe('a program’s colour', () => {
  it.each(['light', 'dark'] as const)(
    'reads on the page, dimmed or not, in the %s',
    (appearance) => {
      for (let red = 0; red <= 255; red += 51) {
        for (let green = 0; green <= 255; green += 51) {
          for (let blue = 0; blue <= 255; blue += 51) {
            for (const dim of [false, true]) {
              const drawn = readable(`rgb(${red},${green},${blue})`, { appearance, dim });
              expect(ratio(numbers(drawn), PAGES[appearance])).toBeGreaterThanOrEqual(4.5);
            }
          }
        }
      }
    },
  );

  it('reads on a background of the program’s own', () => {
    for (const background of ['#ffff00', '#0000ff', '#777777', '#24292f']) {
      const behind = [1, 3, 5].map((at) => Number.parseInt(background.slice(at, at + 2), 16));
      const drawn = readable('#777777', { appearance: 'light', background });
      expect(ratio(numbers(drawn), behind)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('stays as it is where it reads, and is dimmed where that reads too', () => {
    expect(readable('#24292f', { appearance: 'light' })).toBe('rgb(36, 41, 47)');
    expect(readable('#24292f', { appearance: 'light', dim: true })).not.toBe('rgb(36, 41, 47)');
    expect(readable('tomato', { appearance: 'light' })).toBe('tomato');
  });
});
