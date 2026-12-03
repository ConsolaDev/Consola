import { describe, expect, it } from 'vitest';
import { SignInOutput } from './signInWords';

function wordsOf(...chunks: string[]): string {
  const output = new SignInOutput();
  for (const chunk of chunks) output.add(chunk);
  return output.lastWords();
}

describe('what a sign-in printed last', () => {
  it('is the last line with words in it', () => {
    expect(wordsOf('Opening browser to sign in…\n', 'Login failed: access denied\n\n')).toBe(
      'Login failed: access denied',
    );
  });

  it('holds no address, whatever its scheme and however it arrived', () => {
    const link = 'https://claude.ai/oauth/authorize?code=true&state=SECRETSTATE';
    expect(wordsOf(`Login failed. Visit ${link} again\n`)).toBe('Login failed. Visit again');
    expect(wordsOf('Login failed at https://claude.ai/oauth/auth', 'orize?state=SECRETSTATE')).toBe(
      'Login failed at',
    );
    expect(wordsOf('Callback claude-cli://done?code=SECRETSTATE failed')).toBe('Callback failed');
  });

  it('passes over a line that was only an address, or only its label', () => {
    expect(
      wordsOf(
        "Login failed\nIf the browser didn't open, visit: https://claude.ai/x?state=SECRET\n",
      ),
    ).toBe('Login failed');
  });

  it('takes out a long token, and the start of a line its tail was cut in', () => {
    expect(wordsOf(`Wrong code ${'a'.repeat(40)}, try again`)).toBe('Wrong code try again');
    const cut = wordsOf(`https://claude.ai/${'x'.repeat(6_000)}`, ` ${'y '.repeat(2_000)}SECRET`);
    expect(cut).toBe('');
  });

  it('is one line with no control character, and not endless', () => {
    expect(wordsOf('\u001b[31mLogin\tfailed\u001b[0m\u0007')).toBe('Login failed');
    expect(wordsOf('no '.repeat(500)).length).toBeLessThanOrEqual(201);
  });

  it('is nothing when nothing was said', () => {
    expect(wordsOf()).toBe('');
    expect(wordsOf('\n \n')).toBe('');
  });
});
