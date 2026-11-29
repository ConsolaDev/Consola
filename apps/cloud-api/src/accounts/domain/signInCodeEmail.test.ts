import { describe, expect, it } from 'vitest';
import { signInCodeEmail } from './signInCodeEmail.js';

describe('signInCodeEmail', () => {
  const mail = signInCodeEmail({ code: '482915', webHost: 'app.example' });

  it('leads the subject with the code, so a notification shows it', () => {
    expect(mail.subject).toBe('482915 is your Consola Cloud sign-in code');
  });

  it('says where to enter it, for how long, and that it can be ignored', () => {
    expect(mail.text).toBe(
      [
        'Your Consola Cloud sign-in code is 482915.',
        'Enter it on the sign-in page at app.example. It works once, for 10 minutes.',
        "If you didn't ask for it, you can ignore this email: nobody can sign in without the code.",
      ].join('\n\n'),
    );
  });

  it('sets the code apart in the html, and escapes what it shows', () => {
    expect(mail.html).toContain('>482915</p>');
    expect(mail.html).toContain('didn&#39;t ask for it');
    expect(signInCodeEmail({ code: '1<2', webHost: 'a.example' }).html).toContain('1&lt;2');
  });
});
