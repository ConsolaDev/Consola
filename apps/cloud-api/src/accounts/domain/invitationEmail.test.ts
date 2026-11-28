import { describe, expect, it } from 'vitest';
import { invitationEmail } from './invitationEmail.js';

const input = {
  senderName: 'Cleo',
  workspaceName: 'Sprocket',
  role: 'member' as const,
  link: 'https://app.example/invite/abc',
  expiresAt: new Date('2026-12-05T23:30:00Z'),
  webHost: 'app.example',
};

describe('invitationEmail', () => {
  it('says it in the subject and text', () => {
    const mail = invitationEmail(input);
    expect(mail.subject).toBe('Cleo invited you to Sprocket on Consola');
    expect(mail.text).toBe(
      [
        'Cleo invited you to join Sprocket on Consola as a member.',
        'Join Sprocket: https://app.example/invite/abc',
        'This invite expires on 5 December 2026.',
        "If you weren't expecting this, you can ignore it. Consola never asks for a password; you join by signing in with Google at app.example.",
      ].join('\n\n'),
    );
  });
  it('uses the right article', () => {
    expect(invitationEmail({ ...input, role: 'admin' }).text).toContain('as an admin.');
    expect(invitationEmail({ ...input, role: 'owner' }).text).toContain('as an owner.');
    expect(invitationEmail(input).text).toContain('as a member.');
  });
  it('cuts long names at 40 characters with an ellipsis', () => {
    const mail = invitationEmail({ ...input, senderName: 'x'.repeat(50) });
    expect(mail.subject).toBe(`${'x'.repeat(39)}… invited you to Sprocket on Consola`);
    expect(invitationEmail({ ...input, senderName: 'y'.repeat(40) }).subject).toContain(
      'y'.repeat(40),
    );
  });
  it('strips control characters', () => {
    const mail = invitationEmail({ ...input, senderName: 'Cl\neo\u0007' });
    expect(mail.subject).toBe('Cleo invited you to Sprocket on Consola');
    expect(mail.text).toContain('Cleo invited you to join');
  });
  it('escapes names in html and leaves text alone', () => {
    const mail = invitationEmail({ ...input, workspaceName: `<script>"a"&'b'` });
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('&lt;script&gt;&quot;a&quot;&amp;&#39;b&#39;');
    expect(mail.text).toContain('<script>');
  });
  it('puts the link in a button', () => {
    const mail = invitationEmail(input);
    expect(mail.html).toContain('href="https://app.example/invite/abc"');
    expect(mail.html).toContain('5 December 2026');
  });
});
