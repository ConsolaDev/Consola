/**
 * A command's output folded as a terminal shows it: t3's `shared/terminalOutput.ts`, copied, so
 * a client folds a command row's frames by the very rules its host folds them by. Two edits: the
 * width of an East Asian wide or fullwidth character comes from the ranges below, not from the
 * `get-east-asian-width` package (this package depends on the wire, harness-core, the harnesses
 * and `effect` alone), and the live window's local is `liveWindow`, not `window` (the boundary
 * test reads a local named after a global as that global).
 */

/*
 * get-east-asian-width 1.6.0, whose wide and fullwidth ranges are inlined below.
 * Its licence, kept as it requires:
 *
 * MIT License
 *
 * Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software
 * and associated documentation files (the "Software"), to deal in the Software without
 * restriction, including without limitation the rights to use, copy, modify, merge, publish,
 * distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
 * Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or
 * substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
 * BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 * DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
// `get-east-asian-width` 1.6.0's fullwidth and wide ranges (MIT, Sindre Sorhus; notice above), inclusive
// `[start, end]` pairs: `eastAsianWidth` is 2 for a code point in either and 1 otherwise, as that
// package answers with `ambiguousAsWide` off.
const FULLWIDTH_RANGES = [12_288, 12_288, 65_281, 65_376, 65_504, 65_510];
const WIDE_RANGES = [
  4352, 4447, 8986, 8987, 9001, 9002, 9193, 9196, 9200, 9200, 9203, 9203, 9725, 9726, 9748, 9749,
  9776, 9783, 9800, 9811, 9855, 9855, 9866, 9871, 9875, 9875, 9889, 9889, 9898, 9899, 9917, 9918,
  9924, 9925, 9934, 9934, 9940, 9940, 9962, 9962, 9970, 9971, 9973, 9973, 9978, 9978, 9981, 9981,
  9989, 9989, 9994, 9995, 10_024, 10_024, 10_060, 10_060, 10_062, 10_062, 10_067, 10_069, 10_071,
  10_071, 10_133, 10_135, 10_160, 10_160, 10_175, 10_175, 11_035, 11_036, 11_088, 11_088, 11_093,
  11_093, 11_904, 11_929, 11_931, 12_019, 12_032, 12_245, 12_272, 12_287, 12_289, 12_350, 12_353,
  12_438, 12_441, 12_543, 12_549, 12_591, 12_593, 12_686, 12_688, 12_773, 12_783, 12_830, 12_832,
  12_871, 12_880, 42_124, 42_128, 42_182, 43_360, 43_388, 44_032, 55_203, 63_744, 64_255, 65_040,
  65_049, 65_072, 65_106, 65_108, 65_126, 65_128, 65_131, 94_176, 94_180, 94_192, 94_198, 94_208,
  101_589, 101_631, 101_662, 101_760, 101_874, 110_576, 110_579, 110_581, 110_587, 110_589, 110_590,
  110_592, 110_882, 110_898, 110_898, 110_928, 110_930, 110_933, 110_933, 110_948, 110_951, 110_960,
  111_355, 119_552, 119_638, 119_648, 119_670, 126_980, 126_980, 127_183, 127_183, 127_374, 127_374,
  127_377, 127_386, 127_488, 127_490, 127_504, 127_547, 127_552, 127_560, 127_568, 127_569, 127_584,
  127_589, 127_744, 127_776, 127_789, 127_797, 127_799, 127_868, 127_870, 127_891, 127_904, 127_946,
  127_951, 127_955, 127_968, 127_984, 127_988, 127_988, 127_992, 128_062, 128_064, 128_064, 128_066,
  128_252, 128_255, 128_317, 128_331, 128_334, 128_336, 128_359, 128_378, 128_378, 128_405, 128_406,
  128_420, 128_420, 128_507, 128_591, 128_640, 128_709, 128_716, 128_716, 128_720, 128_722, 128_725,
  128_728, 128_732, 128_735, 128_747, 128_748, 128_756, 128_764, 128_992, 129_003, 129_008, 129_008,
  129_292, 129_338, 129_340, 129_349, 129_351, 129_535, 129_648, 129_660, 129_664, 129_674, 129_678,
  129_734, 129_736, 129_736, 129_741, 129_756, 129_759, 129_770, 129_775, 129_784, 131_072, 196_605,
  196_608, 262_141,
];

function inRanges(ranges: readonly number[], codePoint: number): boolean {
  let low = 0;
  let high = Math.floor(ranges.length / 2) - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const index = mid * 2;
    if (codePoint < ranges[index]!) high = mid - 1;
    else if (codePoint > ranges[index + 1]!) low = mid + 1;
    else return true;
  }
  return false;
}

function eastAsianWidth(codePoint: number): 1 | 2 {
  return inRanges(FULLWIDTH_RANGES, codePoint) || inRanges(WIDE_RANGES, codePoint) ? 2 : 1;
}

/** Server/client folds must agree: only the last LIVE_LINES are cursor-addressable, with no wrapping.
 * SGR resets at line boundaries for safe tail cuts; unfinished escapes carry through pending. */
export interface TerminalOutputState {
  /** Fixed lines followed by the live window; contains only SGR escapes. */
  readonly text: string;
  readonly truncated: boolean;
  /** An unfinished escape sequence or high surrogate awaiting the next chunk. */
  readonly pending: string;
  readonly screen: TerminalScreen;
}

/** Canonical SGR parameters; empty means default style. */
interface Run {
  readonly pen: string;
  readonly text: string;
}
type Line = readonly Run[];

interface TerminalScreen {
  /** Scrolled-out lines, each ending in newline, as head + tail. Only the tail grows, so a cut
   * usually slices the head instead of copying all scrollback on every chunk. */
  readonly settled: readonly [head: string, tail: string];
  /** Never empty. */
  readonly lines: readonly Line[];
  readonly row: number;
  readonly col: number;
  readonly pen: string;
  readonly saved: { readonly row: number; readonly col: number; readonly pen?: string } | null;
}

export const EMPTY_TERMINAL_OUTPUT: TerminalOutputState = {
  text: '',
  truncated: false,
  pending: '',
  screen: { settled: ['', ''], lines: [[]], row: 0, col: 0, pen: '', saved: null },
};

/** Default command tail, in UTF-16 code units. */
export const TERMINAL_OUTPUT_TAIL_CHARS = 64 * 1024;

const LIVE_LINES = 64;

const MAX_PENDING_ESCAPE = 64;

const ESC = '\u001b';

function sgr(pen: string): string {
  return pen === '' ? `${ESC}[0m` : `${ESC}[0;${pen}m`;
}

// Lines stay immutable after a feed, so their measured lengths can be cached.
const lineLengths = new WeakMap<Line, number>();

function lineLength(line: Line): number {
  const cached = lineLengths.get(line);
  if (cached !== undefined) return cached;
  let length = 0;
  for (const run of line) length += run.text.length;
  lineLengths.set(line, length);
  return length;
}

const lineWidths = new WeakMap<Line, number>();
const ZERO_WIDTH = /[\p{Mark}\p{Default_Ignorable_Code_Point}]/u;
const ASCII = /^[\x00-\x7f]*$/u;

function characterWidth(character: string): number {
  return ZERO_WIDTH.test(character) ? 0 : eastAsianWidth(character.codePointAt(0)!);
}

function textWidth(text: string): number {
  if (ASCII.test(text)) return text.length;
  let width = 0;
  for (const character of text) width += characterWidth(character);
  return width;
}

function lineWidth(line: Line): number {
  const cached = lineWidths.get(line);
  if (cached !== undefined) return cached;
  let width = 0;
  for (const run of line) width += textWidth(run.text);
  lineWidths.set(line, width);
  return width;
}

// Strip oldest styles to bound work on color-per-character output.
const MAX_LINE_RUNS = 2048;

function sliceLine(line: Line, start: number, end: number): Run[] {
  const out: Run[] = [];
  let col = 0;
  let base = 0;
  let baseEnd = 0;
  for (const run of line) {
    if (ASCII.test(run.text)) {
      const runEnd = col + run.text.length;
      if (runEnd > start && col < end) {
        pushRun(out, {
          pen: run.pen,
          text: run.text.slice(Math.max(0, start - col), Math.min(run.text.length, end - col)),
        });
      }
      base = runEnd - 1;
      baseEnd = runEnd;
      col = runEnd;
      continue;
    }
    let text = '';
    for (const character of run.text) {
      const width = characterWidth(character);
      if (width > 0) {
        base = col;
        baseEnd = col + width;
      }
      if (width === 0) {
        if (base >= start && base < end && baseEnd <= end) text += character;
      } else if (col < end && col + width > start) {
        // Overwriting either half of a wide glyph clears that glyph's other cell.
        text +=
          col >= start && col + width <= end
            ? character
            : ' '.repeat(Math.min(end, col + width) - Math.max(start, col));
      }
      col += width;
    }
    pushRun(out, { pen: run.pen, text });
  }
  return out;
}

function pushRun(runs: Run[], run: Run): void {
  if (run.text.length === 0) return;
  const last = runs.at(-1);
  if (last !== undefined && last.pen === run.pen) {
    runs[runs.length - 1] = { pen: last.pen, text: last.text + run.text };
  } else {
    runs.push(run);
  }
}

/** Mutates only lines owned by this feed. */
function trimLineStart(runs: Run[], count: number): number {
  const width = lineWidth(runs);
  const length = lineLength(runs);
  let removedWidth = 0;
  let removedUnits = 0;
  let dropped = 0;
  let remaining = count;
  while (dropped < runs.length) {
    const run = runs[dropped]!;
    let cut = Math.min(remaining, run.text.length);
    // A retained tail must start at a complete character, with no detached marks.
    while (cut < run.text.length) {
      const code = run.text.charCodeAt(cut);
      const character = String.fromCodePoint(run.text.codePointAt(cut)!);
      if (!(code >= 0xdc_00 && code <= 0xdf_ff) && characterWidth(character) !== 0) break;
      cut += character.length;
    }
    removedWidth += textWidth(run.text.slice(0, cut));
    removedUnits += cut;
    remaining = Math.max(0, remaining - cut);
    if (cut < run.text.length) {
      runs[dropped] = { pen: run.pen, text: run.text.slice(cut) };
      break;
    }
    dropped += 1;
  }
  if (dropped > 0) runs.splice(0, dropped);
  lineLengths.set(runs, length - removedUnits);
  lineWidths.set(runs, width - removedWidth);
  return removedWidth;
}

function writeLine(line: Line, col: number, text: string, pen: string): Line {
  const length = lineWidth(line);
  if (col === length) {
    const runs = line.slice();
    pushRun(runs, { pen, text });
    lineWidths.set(runs, length + textWidth(text));
    lineLengths.set(runs, lineLength(line) + text.length);
    return runs;
  }
  const runs: Run[] = [];
  for (const run of sliceLine(line, 0, Math.min(col, length))) pushRun(runs, run);
  if (col > length) pushRun(runs, { pen: '', text: ' '.repeat(col - length) });
  pushRun(runs, { pen, text });
  for (const run of sliceLine(line, col + textWidth(text), length)) pushRun(runs, run);
  return runs;
}

/** Erase in line: 0 cursor to end, 1 start to cursor, 2 whole line. */
function eraseLine(line: Line, col: number, mode: number): Line {
  const length = lineWidth(line);
  if (mode === 0) return sliceLine(line, 0, col);
  if (mode === 1) {
    const runs: Run[] = [];
    pushRun(runs, { pen: '', text: ' '.repeat(Math.min(col + 1, length)) });
    for (const run of sliceLine(line, col + 1, length)) pushRun(runs, run);
    return runs;
  }
  return mode === 2 ? [] : line;
}

function serializeLine(line: Line): string {
  let out = '';
  let current = '';
  for (const run of line) {
    if (run.pen !== current) {
      out += sgr(run.pen);
      current = run.pen;
    }
    out += run.text;
  }
  return current === '' ? out : out + sgr('');
}

interface Attributes {
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  inverse: boolean;
  fg: string;
  bg: string;
}

function parsePen(pen: string): Attributes {
  const attributes: Attributes = {
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    strike: false,
    inverse: false,
    fg: '',
    bg: '',
  };
  if (pen !== '') applySgr(attributes, pen.split(';').map(Number));
  return attributes;
}

function formatPen(attributes: Attributes): string {
  const parts: string[] = [];
  if (attributes.bold) parts.push('1');
  if (attributes.dim) parts.push('2');
  if (attributes.italic) parts.push('3');
  if (attributes.underline) parts.push('4');
  if (attributes.inverse) parts.push('7');
  if (attributes.strike) parts.push('9');
  if (attributes.fg !== '') parts.push(attributes.fg);
  if (attributes.bg !== '') parts.push(attributes.bg);
  return parts.join(';');
}

/** Reads 5;n or 2;r;g;b colors; returns the code and next index. */
function extendedColor(
  code: number,
  params: readonly number[],
  index: number,
): [string | undefined, number] {
  const mode = params[index + 1];
  if (mode === 5) {
    const value = params[index + 2];
    return value === undefined || value > 255
      ? [undefined, index + 3]
      : [`${code};5;${value}`, index + 3];
  }
  if (mode === 2) {
    const [r, g, b] = [params[index + 2], params[index + 3], params[index + 4]];
    if (r === undefined || g === undefined || b === undefined) return [undefined, index + 5];
    return [`${code};2;${r & 255};${g & 255};${b & 255}`, index + 5];
  }
  return [undefined, index + 2];
}

function applySgr(attributes: Attributes, params: readonly number[]): void {
  if (params.length === 0) params = [0];
  for (let index = 0; index < params.length; ) {
    const code = params[index]!;
    if (code === 0 || Number.isNaN(code)) {
      Object.assign(attributes, parsePen(''));
    } else if (code === 1) attributes.bold = true;
    else if (code === 2) attributes.dim = true;
    else if (code === 3) attributes.italic = true;
    else if (code === 4) attributes.underline = true;
    else if (code === 7) attributes.inverse = true;
    else if (code === 9) attributes.strike = true;
    else if (code === 22) attributes.bold = attributes.dim = false;
    else if (code === 23) attributes.italic = false;
    else if (code === 24) attributes.underline = false;
    else if (code === 27) attributes.inverse = false;
    else if (code === 29) attributes.strike = false;
    else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) attributes.fg = String(code);
    else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) {
      attributes.bg = String(code);
    } else if (code === 39) attributes.fg = '';
    else if (code === 49) attributes.bg = '';
    else if (code === 38 || code === 48 || code === 58) {
      // 58 (underline colour) is consumed but not kept: nothing renders it.
      const [color, next] = extendedColor(code, params, index);
      if (color !== undefined && code !== 58) attributes[code === 38 ? 'fg' : 'bg'] = color;
      index = next;
      continue;
    }
    index += 1;
  }
}

const STRING_SEQUENCE_INTRODUCERS = new Set([']', 'P', 'X', '_', '^']);

/** Length of a complete escape sequence whose introducer follows `index`, or -1 if unfinished. */
function escapeLength(input: string, index: number): number {
  const next = input[index + 1];
  if (next === undefined) return -1;
  // A second ESC restarts the sequence.
  if (next === ESC) return 1;
  if (next === '[') {
    for (let cursor = index + 2; cursor < input.length; cursor += 1) {
      const code = input.charCodeAt(cursor);
      // Like xterm.js, a new ESC cancels an unfinished CSI so the next sequence parses intact.
      if (code === 0x1b) return cursor - index;
      // CAN and SUB cancel the CSI and are consumed.
      if (code === 0x18 || code === 0x1a) return cursor - index + 1;
      if (code >= 0x40 && code <= 0x7e) return cursor - index + 1;
      // Like xterm.js, a non-ASCII code point aborts the CSI and is consumed, both halves of a surrogate pair.
      if (code >= 0x80) {
        if (code >= 0xd8_00 && code <= 0xdb_ff) {
          if (cursor + 1 >= input.length) return -1;
          const low = input.charCodeAt(cursor + 1);
          if (low >= 0xdc_00 && low <= 0xdf_ff) return cursor - index + 2;
        }
        return cursor - index + 1;
      }
    }
    return -1;
  }
  if (STRING_SEQUENCE_INTRODUCERS.has(next)) {
    // ST (and BEL for OSC) ends string sequences; also stop at newlines so stray binary introducers cannot hide later output.
    for (let cursor = index + 2; cursor < input.length; cursor += 1) {
      if (next === ']' && input[cursor] === '\u0007') return cursor - index + 1;
      if (input[cursor] === '\u0018' || input[cursor] === '\u001a') return cursor - index + 1;
      if (input[cursor] === '\n') return cursor - index;
      // Like xterm.js, an ESC that does not start ST ends the string and begins the next sequence.
      if (input[cursor] === ESC) {
        if (cursor + 1 >= input.length) return -1;
        return input[cursor + 1] === '\\' ? cursor - index + 2 : cursor - index;
      }
    }
    return -1;
  }
  // ECMA-35: any intermediate bytes (0x20-0x2F, e.g. charset designations, DECALN) precede one final byte.
  let cursor = index + 1;
  while (
    cursor < input.length &&
    input.charCodeAt(cursor) >= 0x20 &&
    input.charCodeAt(cursor) <= 0x2f
  ) {
    cursor += 1;
  }
  if (cursor >= input.length) return -1;
  // After intermediates, a control or ESC is not a final byte; end before it so it is still processed.
  const final = input.charCodeAt(cursor);
  if (cursor > index + 1 && (final < 0x30 || final > 0x7e)) return cursor - index;
  if (final >= 0xd8_00 && final <= 0xdb_ff) {
    if (cursor + 1 >= input.length) return -1;
    const low = input.charCodeAt(cursor + 1);
    if (low >= 0xdc_00 && low <= 0xdf_ff) return cursor - index + 2;
  }
  return cursor - index + 1;
}

const penTransitions = new Map<string, string>();

// Colon color sub-parameters carry an optional color-space id absent from the semicolon form.
function csiParams(params: string): number[] {
  const numbers: number[] = [];
  // After a semicolon-form 38/48/58 the next part is its mode, then that many
  // colour values; tracking them keeps a value from being read as a code.
  let pending: 'code' | 'mode' | number = 'code';
  for (const part of params.split(';')) {
    const sub = part.split(':').map(Number);
    const head = sub[0]!;
    if (typeof pending === 'number') {
      numbers.push(head);
      pending = pending > 1 ? pending - 1 : 'code';
      continue;
    }
    if (pending === 'mode') {
      pending = 'code';
      if (sub.length === 1) {
        numbers.push(head);
        if (head === 5 || head === 2) pending = head === 5 ? 1 : 3;
        continue;
      }
      // xterm also takes the mode's fields after colons (`38;2:255:0:0`).
      if (head === 2 && sub.length >= 5) sub.splice(1, 1);
      numbers.push(...sub.slice(0, head === 5 ? 2 : head === 2 ? 4 : 1));
      continue;
    }
    if (sub.length === 1) {
      numbers.push(head);
      if (head === 38 || head === 48 || head === 58) pending = 'mode';
      continue;
    }
    if (head !== 38 && head !== 48 && head !== 58) {
      // Other sub-parameters pick a style variant (`4:3` curly underline); keep
      // only the head, except that `4:0` turns underline off.
      numbers.push(head === 4 && sub[1] === 0 ? 24 : head);
      continue;
    }
    if (sub[1] === 2 && sub.length >= 6) sub.splice(2, 1);
    // The group is one parameter, so fields past its mode's length must not
    // leak out as SGR codes of their own. Indexed colour has no colour-space id.
    numbers.push(...sub.slice(0, sub[1] === 5 ? 3 : sub[1] === 2 ? 5 : 2));
  }
  return numbers;
}

class Terminal {
  settledHead: string;
  settledTail: string;
  lines: Line[];
  row: number;
  col: number;
  pen: string;
  saved: { row: number; col: number; pen?: string } | null;
  /** Output was discarded on purpose (scrollback cleared or window over budget). */
  dropped = false;
  readonly maxChars: number;
  /** Lines created during this feed, which it may extend in place. */
  private readonly owned = new WeakSet<Line>();

  constructor(screen: TerminalScreen, maxChars: number) {
    this.maxChars = maxChars;
    [this.settledHead, this.settledTail] = screen.settled;
    this.lines = screen.lines.slice();
    this.row = screen.row;
    this.col = screen.col;
    this.pen = screen.pen;
    this.saved = screen.saved;
  }

  write(text: string): void {
    let line = this.lines[this.row]!;
    const length = lineWidth(line);
    const width = textWidth(text);
    if (this.col === length && this.owned.has(line)) {
      const units = lineLength(line);
      pushRun(line as Run[], { pen: this.pen, text });
      lineWidths.set(line, length + width);
      lineLengths.set(line, units + text.length);
    } else {
      line = writeLine(line, this.col, text, this.pen);
      this.owned.add(line);
    }
    this.col += width;
    if (line.length > MAX_LINE_RUNS) {
      // Flatten old runs so later trimming stays cheap.
      const keep = line.length - MAX_LINE_RUNS / 8;
      const plain = line
        .slice(0, keep)
        .map((run) => run.text)
        .join('');
      const columns = lineWidth(line);
      const units = lineLength(line);
      line = [{ pen: '', text: plain }, ...line.slice(keep)];
      lineWidths.set(line, columns);
      lineLengths.set(line, units);
      this.owned.add(line);
    }
    // The output budget is UTF-16 units; cursor positions are terminal columns.
    const current = lineLength(line);
    if (current > this.maxChars) {
      const removed = trimLineStart(line as Run[], current - this.maxChars);
      this.dropped = true;
      this.col = Math.max(0, this.col - removed);
      if (this.saved !== null && this.saved.row === this.row) {
        this.saved = { ...this.saved, col: Math.max(0, this.saved.col - removed) };
      }
    }
    this.lines[this.row] = line;
  }

  newline(): void {
    this.row += 1;
    this.col = 0;
    if (this.row === this.lines.length) this.lines.push([]);
    while (this.lines.length > LIVE_LINES) this.scrollOut();
  }

  scrollOut(): number {
    const line = this.lines.shift()!;
    this.settle(line);
    this.row -= 1;
    if (this.saved !== null) this.saved = { ...this.saved, row: Math.max(0, this.saved.row - 1) };
    return lineLength(line);
  }

  settle(line: Line): void {
    this.settledTail += `${serializeLine(line)}\n`;
    if (this.settledHead.length + this.settledTail.length > 2 * this.maxChars) {
      [this.settledHead, this.settledTail = ''] = terminalOutputTailParts(
        [this.settledHead, this.settledTail],
        this.maxChars,
      ).parts;
      this.dropped = true;
    }
  }

  moveTo(row: number, col: number): void {
    this.row = Math.max(0, Math.min(this.lines.length - 1, row));
    // A huge column (ESC[999999999C) would otherwise pad a line past any string limit.
    this.col = Math.max(0, Math.min(2 * TERMINAL_OUTPUT_TAIL_CHARS, col));
  }

  csi(params: string, final: string): void {
    if (!/^[\d;:]*$/u.test(params) || (final !== 'm' && params.includes(':'))) return;
    if (final === 'm') {
      const key = `${this.pen}|${params}`;
      let pen = penTransitions.get(key);
      if (pen === undefined) {
        const attributes = parsePen(this.pen);
        applySgr(attributes, params === '' ? [] : csiParams(params));
        pen = formatPen(attributes);
        if (penTransitions.size >= 512) penTransitions.clear();
        penTransitions.set(key, pen);
      }
      this.pen = pen;
      return;
    }
    const numbers = params === '' ? [] : csiParams(params);
    const count = Math.max(1, numbers[0] || 1);
    switch (final) {
      case 'A':
        this.moveTo(this.row - count, this.col);
        return;
      case 'B':
        this.moveTo(this.row + count, this.col);
        return;
      case 'C':
        this.moveTo(this.row, this.col + count);
        return;
      case 'D':
        this.moveTo(this.row, this.col - count);
        return;
      case 'E':
        this.moveTo(this.row + count, 0);
        return;
      case 'F':
        this.moveTo(this.row - count, 0);
        return;
      case 'G':
        this.moveTo(this.row, count - 1);
        return;
      case 'H':
      case 'f':
        // Rows count from the top of the window: there is no fixed screen height.
        this.moveTo(count - 1, Math.max(1, numbers[1] || 1) - 1);
        return;
      case 'K':
        this.lines[this.row] = eraseLine(this.lines[this.row]!, this.col, numbers[0] ?? 0);
        return;
      case 'J': {
        const mode = numbers[0] ?? 0;
        if (mode === 0) {
          this.lines[this.row] = eraseLine(this.lines[this.row]!, this.col, 0);
          this.lines.length = this.row + 1;
        } else if (mode === 1) {
          for (let row = 0; row < this.row; row += 1) this.lines[row] = [];
          this.lines[this.row] = eraseLine(this.lines[this.row]!, this.col, 1);
        } else if (mode === 3) {
          if (this.settledHead !== '' || this.settledTail !== '') this.dropped = true;
          this.settledHead = '';
          this.settledTail = '';
        } else if (mode === 2) {
          this.lines = [[]];
          this.row = 0;
          this.col = 0;
        }
        return;
      }
      case 's':
        this.saved = { row: this.row, col: this.col };
        return;
      case 'u':
        if (this.saved !== null) this.moveTo(this.saved.row, this.saved.col);
        return;
      default:
    }
  }

  escape(sequence: string): void {
    if (sequence[1] === '[') {
      this.csi(sequence.slice(2, -1), sequence.at(-1)!);
    } else if (sequence === `${ESC}7`) {
      this.saved = { row: this.row, col: this.col, pen: this.pen };
    } else if (sequence === `${ESC}8`) {
      if (this.saved !== null) {
        this.moveTo(this.saved.row, this.saved.col);
        if (this.saved.pen !== undefined) this.pen = this.saved.pen;
      }
    } else if (sequence === `${ESC}M`) {
      this.moveTo(this.row - 1, this.col);
    }
  }

  private control(code: number): boolean {
    if (code === 0x0a) this.newline();
    else if (code === 0x0d) this.col = 0;
    else if (code === 0x08) this.col = Math.max(0, this.col - 1);
    else return code === 0x07; // BEL has no screen effect.
    return true;
  }

  /** Applies `input`; returns the unfinished escape left at its end. */
  feed(input: string): string {
    let printable = 0;
    const flush = (end: number) => {
      if (end > printable) this.write(input.slice(printable, end));
    };
    for (let index = 0; index < input.length; index += 1) {
      const code = input.charCodeAt(index);
      if (code === 0x09 || (code >= 0x20 && code !== 0x7f && (code < 0x80 || code > 0x9f))) {
        continue;
      }
      flush(index);
      printable = index + 1;
      if (code === 0x1b) {
        let start = index + 1;
        while (this.control(input.charCodeAt(start))) start += 1;
        const length = escapeLength(input, start - 1);
        const end = length === -1 ? -1 : start - 1 + length;
        let sequence = ESC + input.slice(start, end === -1 ? input.length : end);
        if (sequence[1] === '[') {
          // Apply controls now and leave them out of the CSI, including any pending fragment.
          sequence = sequence.replaceAll(/[\u0007\b\n\r]/gu, (control) => {
            this.control(control.charCodeAt(0));
            return '';
          });
        }
        if (end === -1) {
          if (sequence.length <= MAX_PENDING_ESCAPE) return sequence;
          // Retain the introducer and possible ST prefix so long string payloads stay hidden until termination.
          if (STRING_SEQUENCE_INTRODUCERS.has(sequence[1]!)) {
            return sequence.slice(0, 2) + (sequence.endsWith(ESC) ? ESC : '');
          }
          return '';
        }
        this.escape(sequence);
        index = end - 1;
        printable = end;
      } else {
        this.control(code);
      }
    }
    const last = input.charCodeAt(input.length - 1);
    if (last >= 0xd8_00 && last <= 0xdb_ff) {
      flush(input.length - 1);
      return input.slice(-1);
    }
    flush(input.length);
    return '';
  }
}

/** The active style at `index` of `text` and where a cut there may safely start. */
function styleAt(text: string, index: number): { readonly start: number; readonly prefix: string } {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  let prefix = '';
  let cursor = lineStart;
  while (cursor < index) {
    const found = text.indexOf(`${ESC}[`, cursor);
    if (found === -1 || found >= index) break;
    const end = text.indexOf('m', found);
    if (end === -1) break;
    if (end >= index) return { start: end + 1, prefix: text.slice(found, end + 1) };
    prefix = text.slice(found, end + 1);
    cursor = end + 1;
  }
  return { start: index, prefix: prefix === sgr('') ? '' : prefix };
}

/** Keeps the last `maxChars`, preferring to start on a fresh line. */
export function terminalOutputTail(
  text: string,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  let start = text.length - maxChars;
  if (text[start - 1] === '\n') return { text: text.slice(start), truncated: true };
  const newline = text.indexOf('\n', start);
  // Drop the partial first line unless that would discard most of the tail.
  if (newline !== -1 && newline - start < maxChars / 4) {
    return { text: text.slice(newline + 1), truncated: true };
  }
  // Cutting inside a line: never split an escape, keep the colour in force, and skip
  // zero-width marks and lone low surrogates left without their base character.
  const style = styleAt(text, start);
  let prefix = style.prefix;
  start = style.start;
  while (start < text.length) {
    if (text.startsWith(`${ESC}[`, start)) {
      const end = text.indexOf('m', start + 2);
      if (end === -1) break;
      const seq = text.slice(start, end + 1);
      prefix = seq === sgr('') ? '' : seq;
      start = end + 1;
      continue;
    }
    const code = text.charCodeAt(start);
    const character = String.fromCodePoint(text.codePointAt(start)!);
    if (!(code >= 0xdc_00 && code <= 0xdf_ff) && characterWidth(character) !== 0) break;
    start += character.length;
  }
  return { text: start < text.length ? prefix + text.slice(start) : '', truncated: true };
}

/**
 * terminalOutputTail of the parts' concatenation, kept as parts. V8 copies a concatenated string
 * the first time it is searched or sliced, so a newline cut slices only the part it lands in.
 */
function terminalOutputTailParts(
  parts: readonly [string, ...string[]],
  maxChars: number,
): { readonly parts: readonly [string, ...string[]]; readonly truncated: boolean } {
  let total = 0;
  for (const part of parts) total += part.length;
  if (total <= maxChars) return { parts, truncated: false };
  const start = total - maxChars;
  let previousEndedWithNewline = false;
  let offset = 0;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (offset + part.length > start) {
      const localStart = start - offset;
      if (
        localStart >= 0 &&
        (localStart === 0 ? previousEndedWithNewline : part[localStart - 1] === '\n')
      ) {
        return { parts: [part.slice(localStart), ...parts.slice(index + 1)], truncated: true };
      }
      const newline = part.indexOf('\n', Math.max(0, localStart));
      if (newline !== -1) {
        if (offset + newline - start >= maxChars / 4) break;
        return { parts: [part.slice(newline + 1), ...parts.slice(index + 1)], truncated: true };
      }
    }
    if (part.length > 0) previousEndedWithNewline = part.endsWith('\n');
    offset += part.length;
  }
  return { parts: [terminalOutputTail(parts.join(''), maxChars).text], truncated: true };
}

export function appendTerminalOutput(
  state: TerminalOutputState,
  chunk: string,
  maxChars: number = TERMINAL_OUTPUT_TAIL_CHARS,
): TerminalOutputState {
  const input = state.pending + chunk;
  if (input.length === 0) return state;
  const terminal = new Terminal(state.screen, maxChars);
  const pending = terminal.feed(input);
  let truncated = state.truncated;
  let windowChars = terminal.lines.reduce((total, line) => total + lineLength(line), 0);
  while (windowChars > maxChars && terminal.row > 0) windowChars -= terminal.scrollOut();
  // Lines below a cursor that moved up can't scroll out; they keep only their ends.
  if (windowChars > maxChars) {
    let budget = maxChars;
    for (let row = 0; row <= terminal.row; row += 1) budget -= lineLength(terminal.lines[row]!);
    for (let row = terminal.row + 1; row < terminal.lines.length; row += 1) {
      const line = terminal.lines[row]!;
      const length = lineLength(line);
      const keep = Math.max(0, Math.min(length, budget));
      if (keep < length) {
        truncated = true;
        const runs = line.slice();
        const removed = trimLineStart(runs, length - keep);
        terminal.lines[row] = runs;
        if (terminal.saved !== null && terminal.saved.row === row) {
          terminal.saved = {
            ...terminal.saved,
            col: Math.max(0, terminal.saved.col - removed),
          };
        }
      }
      budget -= lineLength(terminal.lines[row]!);
    }
  }
  if (terminal.dropped) truncated = true;
  const settled = terminalOutputTailParts([terminal.settledHead, terminal.settledTail], maxChars);
  const liveWindow = terminal.lines.map(serializeLine).join('\n');
  const tail = terminalOutputTailParts([...settled.parts, liveWindow], maxChars);
  return {
    text: tail.parts.reduce((text, part) => text + part, ''),
    truncated: truncated || settled.truncated || tail.truncated,
    pending,
    screen: {
      settled: [settled.parts[0], settled.parts[1] ?? ''],
      lines: terminal.lines,
      row: terminal.row,
      col: terminal.col,
      pen: terminal.pen,
      saved: terminal.saved,
    },
  };
}

/** Rebuilds state from empty, including cursor/style/pending escapes, so later raw chunks fold identically. */
export function terminalOutputResumeText(state: TerminalOutputState): string {
  const { screen } = state;
  const lastRow = screen.lines.length - 1;
  // A full live window can hide retained scrollback from the display tail until the next redraw.
  let replay = screen.settled.join('');
  if (replay !== '' && lastRow < LIVE_LINES - 1) {
    // Scroll the history out with blank rows, then clear them before replaying the live window.
    replay += '\n'.repeat(LIVE_LINES - 1) + `${ESC}[2J`;
  }
  replay += screen.lines.map(serializeLine).join('\n');
  const up = (row: number) => lastRow - row;
  const goTo = (row: number, col: number) =>
    (up(row) > 0 ? `${ESC}[${up(row)}A` : '') + `${ESC}[${col + 1}G`;
  let suffix = '';
  let pen = '';
  if (screen.saved !== null) {
    const save = screen.saved.pen === undefined ? `${ESC}[s` : `${ESC}7`;
    if (screen.saved.pen !== undefined && screen.saved.pen !== '') {
      suffix += sgr(screen.saved.pen);
      pen = screen.saved.pen;
    }
    if (screen.saved.row > lastRow) {
      const extra = screen.saved.row - lastRow;
      suffix +=
        '\n'.repeat(extra) +
        `${ESC}[${screen.saved.col + 1}G${save}` +
        `${ESC}[${extra}A${ESC}[${lineWidth(screen.lines[lastRow]!) + 2}G${ESC}[J`;
    } else {
      suffix += `${goTo(screen.saved.row, screen.saved.col)}${save}`;
      if (up(screen.saved.row) > 0) suffix += `${ESC}[${up(screen.saved.row)}B`;
    }
  }
  if (
    screen.saved !== null ||
    screen.row < lastRow ||
    screen.col !== lineWidth(screen.lines[screen.row]!)
  ) {
    suffix += goTo(screen.row, screen.col);
  }
  if (screen.pen !== pen) suffix += sgr(screen.pen);
  return replay + suffix + state.pending;
}

export function normalizeTerminalOutput(
  text: string,
  maxChars: number = TERMINAL_OUTPUT_TAIL_CHARS,
): { readonly text: string; readonly truncated: boolean } {
  const state = appendTerminalOutput(EMPTY_TERMINAL_OUTPUT, text, maxChars);
  return { text: state.text, truncated: state.truncated };
}

export interface TerminalSpan {
  readonly text: string;
  readonly style: TerminalSpanStyle | null;
}

export interface TerminalSpanStyle {
  /** CSS colours, already resolved against the palette. */
  readonly color?: string;
  readonly backgroundColor?: string;
  readonly fontWeight?: '600';
  readonly opacity?: number;
  readonly fontStyle?: 'italic';
  readonly textDecorationLine?: 'underline' | 'line-through' | 'underline line-through';
}

export const TERMINAL_PALETTES = {
  dark: [
    '#3b4048',
    '#f47067',
    '#57ab5a',
    '#c69026',
    '#539bf5',
    '#b083f0',
    '#39c5cf',
    '#adbac7',
    '#768390',
    '#ff938a',
    '#6bc46d',
    '#daaa3f',
    '#6cb6ff',
    '#dcbdfb',
    '#56d4dd',
    '#cdd9e5',
  ],
  light: [
    '#24292f',
    '#cf222e',
    '#116329',
    '#7d4e00',
    '#0550ae',
    '#8250df',
    '#1b7c83',
    '#6e7781',
    '#57606a',
    '#a40e26',
    '#1a7f37',
    '#633c01',
    '#0969da',
    '#6639ba',
    '#3192aa',
    '#8c959f',
  ],
} as const;

function xtermColor(index: number, palette: readonly string[]): string {
  if (index < 16) return palette[index]!;
  if (index >= 232) {
    const level = 8 + (index - 232) * 10;
    return `rgb(${level},${level},${level})`;
  }
  const cube = index - 16;
  const channel = (value: number) => (value === 0 ? 0 : 55 + value * 40);
  return `rgb(${channel(Math.floor(cube / 36))},${channel(Math.floor(cube / 6) % 6)},${channel(cube % 6)})`;
}

function resolveColor(code: string, base: number, palette: readonly string[]): string | undefined {
  const parts = code.split(';').map(Number);
  const head = parts[0]!;
  if (head === base + 8) {
    if (parts[1] === 5) return xtermColor(parts[2]!, palette);
    return `rgb(${parts[2]},${parts[3]},${parts[4]})`;
  }
  if (head >= base && head <= base + 7) return palette[head - base];
  if (head >= base + 60 && head <= base + 67) return palette[head - base - 52];
  return undefined;
}

type Rgb = readonly [number, number, number];

function parseCssColor(color: string): Rgb | undefined {
  if (color.startsWith('#') && color.length === 7) {
    return [1, 3, 5].map((offset) =>
      Number.parseInt(color.slice(offset, offset + 2), 16),
    ) as unknown as Rgb;
  }
  const match = /^rgb\((\d+),(\d+),(\d+)\)$/u.exec(color);
  return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])];
}

function luminance([r, g, b]: Rgb): number {
  const channel = (value: number) => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const [first, second] = [luminance(a), luminance(b)];
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function spanStyle(pen: string, palette: readonly string[]): TerminalSpanStyle | null {
  if (pen === '') return null;
  const attributes = parsePen(pen);
  let color = attributes.fg === '' ? undefined : resolveColor(attributes.fg, 30, palette);
  let backgroundColor = attributes.bg === '' ? undefined : resolveColor(attributes.bg, 40, palette);
  if (attributes.inverse) {
    [color, backgroundColor] = [backgroundColor, color ?? palette[7]];
  }
  // Badges like "PASS" on green assume a terminal's own palette; keep their text readable.
  if (backgroundColor !== undefined) {
    const background = parseCssColor(backgroundColor);
    const foreground = color === undefined ? undefined : parseCssColor(color);
    if (
      background !== undefined &&
      (foreground === undefined || contrastRatio(foreground, background) < 3)
    ) {
      color = luminance(background) > 0.3 ? '#1f2328' : '#ffffff';
    }
  }
  const textDecorationLine = attributes.underline
    ? attributes.strike
      ? 'underline line-through'
      : 'underline'
    : attributes.strike
      ? 'line-through'
      : undefined;
  return {
    ...(color === undefined ? {} : { color }),
    ...(backgroundColor === undefined ? {} : { backgroundColor }),
    ...(attributes.bold ? { fontWeight: '600' } : {}),
    ...(attributes.dim ? { opacity: 0.65 } : {}),
    ...(attributes.italic ? { fontStyle: 'italic' } : {}),
    ...(textDecorationLine === undefined ? {} : { textDecorationLine }),
  };
}

/** Caps styled spans at maxSpans, then emits one plain remainder to bound DOM/native nodes. */
export function terminalOutputSpans(
  text: string,
  palette: readonly string[],
  maxSpans = 2000,
): readonly TerminalSpan[] {
  const spans: TerminalSpan[] = [];
  const styles = new Map<string, TerminalSpanStyle | null>();
  let pen = '';
  let cursor = 0;
  const push = (end: number) => {
    if (end <= cursor) return;
    let style = styles.get(pen);
    if (style === undefined) {
      style = spanStyle(pen, palette);
      styles.set(pen, style);
    }
    spans.push({ text: text.slice(cursor, end), style });
  };
  while (cursor < text.length) {
    const escape = text.indexOf(`${ESC}[`, cursor);
    if (escape === -1 || spans.length >= maxSpans) break;
    push(escape);
    const end = text.indexOf('m', escape);
    if (end === -1) break;
    const params = text.slice(escape + 2, end);
    pen = params === '0' ? '' : params.replace(/^0;/u, '');
    cursor = end + 1;
  }
  if (cursor < text.length) {
    if (spans.length >= maxSpans) {
      spans.push({ text: terminalOutputPlainText(text.slice(cursor)), style: null });
    } else {
      push(text.length);
    }
  }
  return spans;
}

const SGR_PATTERN = new RegExp(`${ESC}\\[[0-9;:]*m`, 'gu');

export function terminalOutputPlainText(text: string): string {
  return text.replaceAll(SGR_PATTERN, '');
}

// tqdm redraws a progress bar after a carriage return; JupyterLab shows only what the last
// redraws leave on the line. Walking the frames from the last keeps this linear.
function lastFrame(line: string): string {
  const frames = line.split('\r');
  let row = frames.pop()!;
  if (frames.length === 0) return row;
  let width = textWidth(row);
  for (const frame of frames.reverse()) {
    const frameWidth = textWidth(frame);
    if (frameWidth <= width) continue;
    row += sliceLine([{ pen: '', text: frame }], width, frameWidth)[0]?.text ?? '';
    width = frameWidth;
  }
  return row;
}

export function terminalOutputCollapseRedraws(text: string): string {
  return /\r(?!\n)/.test(text)
    ? text.replaceAll('\r\n', '\n').split('\n').map(lastFrame).join('\n')
    : text;
}
