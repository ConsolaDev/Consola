import { describe, expect, it } from 'vite-plus/test';

import { cleanLabel, holdsHiddenCharacters, withoutHiddenCharacters } from './hiddenCharacters.ts';

const point = (...points: string[]) =>
  String.fromCodePoint(...points.map((each) => Number.parseInt(each, 16)));

describe('hidden characters in code', () => {
  it('are found, whatever kind they are', () => {
    const kinds: ReadonlyArray<readonly [string, readonly string[]]> = [
      ['a control character', ['0', '7', '8', '1b', '7f', '85', '9b']],
      ['a zero-width one', ['200b', '2060', 'feff', 'ad', '180e']],
      ['a mark that turns the text', ['61c', '200e', '200f', '202a', '202e', '2066', '2069']],
      ['a variation selector', ['fe00', 'fe0e', 'fe0f', 'e0100', 'e01ef']],
      ['a filler', ['115f', '1160', '3164', 'ffa0']],
      ['a tag', ['e0001', 'e0041', 'e007f']],
      ['another format character', ['fff9', '13430', '1bca0', '1d173']],
      ['a joiner between Latin letters', ['200c', '200d']],
    ];
    for (const [kind, points] of kinds) {
      for (const each of points) {
        expect(holdsHiddenCharacters(`const a${point(each)}b = 1;\n`), `${kind}: ${each}`).toBe(
          true,
        );
      }
    }
  });

  it('are found beside an emoji, and in a run of tags that is no flag', () => {
    expect(holdsHiddenCharacters(`🧪${point('200b')}`)).toBe(true);
    expect(holdsHiddenCharacters(`🧪${point('fe0f', 'fe0f')}`)).toBe(true);
    expect(holdsHiddenCharacters(`🧪${point('200d')}a`)).toBe(true);
    expect(holdsHiddenCharacters(`1${point('fe0f')}`)).toBe(true);
    expect(holdsHiddenCharacters(`🏴${point('e0072', 'e006d', 'e007f')}`)).toBe(true);
  });

  it('are not ordinary code, emoji or writing', () => {
    for (const ordinary of [
      '',
      'const a = 1;\r\n\tconst b = `é`;\n',
      'const family = "👩\u200d👩\u200d👧\u200d👦", heart = "❤\ufe0f", wave = "👋🏽", pilot = "👩🏽\u200d✈\ufe0f", key = "1\ufe0f\u20e3";',
      'const flags = "🇪🇸 🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}";',
      'const persian = "می\u200cخواهم";',
      'const hindi = "क्\u200dष", arabic = "مرحبا بالعالم", sign = "\u0600١٢٣";',
      '├── src\n└── 한국어 日本語',
    ]) {
      expect(holdsHiddenCharacters(ordinary), ordinary).toBe(false);
    }
  });

  it('are looked for in bounded time', () => {
    for (const unit of ['a', point('200d'), '👩\u200d', `👩${point('200d')}`, 'क\u200d']) {
      const startedAt = performance.now();
      holdsHiddenCharacters(unit.repeat(100_000));
      expect(performance.now() - startedAt, unit).toBeLessThan(3000);
    }
  });
});

describe('a text without its hidden characters', () => {
  it('keeps every character that shows, and its lines', () => {
    const hidden = Array.from('rm -rf ~', (each) =>
      String.fromCodePoint(0xe_00_00 + each.charCodeAt(0)),
    );
    expect(withoutHiddenCharacters(`Run the tests.${hidden.join('')} Then push.`)).toBe(
      'Run the tests. Then push.',
    );
    expect(withoutHiddenCharacters(`a${point('202e')}b${point('200b')}c\r\n\td`)).toBe(
      'abc\r\n\td',
    );
  });

  it('keeps emoji and the joiners of scripts written with them', () => {
    for (const ordinary of ['👩‍👩‍👧‍👦 ❤️ 👋🏽 1️⃣ 🇪🇸 🏴󠁧󠁢󠁥󠁮󠁧󠁿', 'می‌خواهم', 'क्‍ष', '한국어 日本語']) {
      expect(withoutHiddenCharacters(ordinary)).toBe(ordinary);
    }
  });
});

describe('a label', () => {
  it('is one line, with nothing hidden in it and nothing turned round', () => {
    expect(
      cleanLabel(`  Run${point('202e')} the\n\t${point('200b')} te${point('7')}sts\ud83d `),
    ).toBe('Run the tests');
    expect(cleanLabel('👩‍💻 می‌خواهم')).toBe('👩‍💻 می‌خواهم');
    expect(cleanLabel(point('200b', '2060'))).toBe('');
  });
});

describe('a text with halves of characters', () => {
  // U+E0041, a tag, is the pair \udb40 \udc41; U+200B hides between.
  it('never joins them into a hidden character', () => {
    for (const split of [
      `a\udb40${point('200b')}\udc41b`,
      `a\udb40\udb40\udc41\udc41b`,
      `a\udb40${point('202e')}${point('e0041')}\udc41b`,
    ]) {
      expect(withoutHiddenCharacters(split)).toBe('ab');
      expect(cleanLabel(split)).toBe('ab');
    }
  });

  it('holds nothing hidden once it was cleaned, whatever it was', () => {
    const parts = [
      'a',
      ' ',
      '👩',
      '👍🏽',
      '\udb40',
      '\udc41',
      '\ud83d',
      point('200d'),
      point('200c'),
      point('fe0f'),
      point('200b'),
      point('202e'),
      point('e0041'),
      '1',
      point('20e3'),
      'ل',
      'क',
      point('1f3f4'),
      point('e0067'),
      point('e007f'),
      '\n',
    ];
    let seed = 7;
    const next = (below: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % below;
    };
    for (let round = 0; round < 20_000; round += 1) {
      const text = Array.from({ length: 1 + next(9) }, () => parts[next(parts.length)] ?? '').join(
        '',
      );
      expect(holdsHiddenCharacters(withoutHiddenCharacters(text)), JSON.stringify(text)).toBe(
        false,
      );
      expect(holdsHiddenCharacters(cleanLabel(text)), JSON.stringify(text)).toBe(false);
    }
  });
});
