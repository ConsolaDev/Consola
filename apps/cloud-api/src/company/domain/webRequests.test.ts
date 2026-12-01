import { describe, expect, it } from 'vitest';
import { checkRequestText, WEB_REQUEST_TEXT_MAX } from './webRequests.js';

describe('checkRequestText', () => {
  it('takes the message trimmed, its lines kept', () => {
    expect(checkRequestText('  Price the catalog.\n\nIn euros.\n ')).toEqual({
      ok: true,
      value: 'Price the catalog.\n\nIn euros.',
    });
  });

  it('refuses nothing but blanks', () => {
    expect(checkRequestText(' \n\t ')).toEqual({ ok: false, problem: 'empty' });
    expect(checkRequestText('')).toEqual({ ok: false, problem: 'empty' });
  });

  it('counts characters as a person does, once trimmed', () => {
    expect(checkRequestText(`  ${'a'.repeat(WEB_REQUEST_TEXT_MAX)}  `)).toMatchObject({ ok: true });
    expect(checkRequestText('😀'.repeat(WEB_REQUEST_TEXT_MAX))).toMatchObject({ ok: true });
    expect(checkRequestText('a'.repeat(WEB_REQUEST_TEXT_MAX + 1))).toEqual({
      ok: false,
      problem: 'too_long',
    });
  });

  it('refuses what no database text holds', () => {
    expect(checkRequestText('Price\u0000it')).toEqual({ ok: false, problem: 'invalid' });
    expect(checkRequestText('Price \uD800 it')).toEqual({ ok: false, problem: 'invalid' });
    expect(checkRequestText('Price \uDC00 it')).toEqual({ ok: false, problem: 'invalid' });
  });
});
