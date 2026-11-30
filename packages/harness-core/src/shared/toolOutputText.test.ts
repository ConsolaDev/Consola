import { describe, expect, it } from 'vite-plus/test';

import { formatToolValue } from './toolOutputText.ts';
import { expectQuick, LONG } from '../testing/quick.ts';

describe('formatToolValue', () => {
  it('keeps JSON as written when a number in it would change', () => {
    for (const text of [
      '{"id":9007199254740993}',
      '{"big":1e999}',
      '{"tiny":1e-400}',
      '{"a":"x"}\n{"id":-9007199254740993}',
    ]) {
      expect(formatToolValue(text), text).toBe(text);
    }
  });

  it('pretty-prints JSON whose only such numbers are inside strings', () => {
    expect(formatToolValue(String.raw`{"note":"9007199254740993 \"1e999\" \\","n":1}`)).toBe(
      JSON.stringify({ note: '9007199254740993 "1e999" \\', n: 1 }, null, 2),
    );
    expect(formatToolValue('{"a":"1e999"}\n{"b":2}')).toBe(
      '{\n  "a": "1e999"\n}\n\n{\n  "b": 2\n}',
    );
  });

  it('takes time in proportion to a long string full of escaped quotes', () => {
    const text = `{"s":"${String.raw`\"`.repeat(LONG)}","n":9007199254740993}`;
    expectQuick(() => expect(formatToolValue(text)).toBe(text));
  });
});
