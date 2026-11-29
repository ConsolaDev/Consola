import { escapeHtml } from './invitationEmail.js';
import { SIGN_IN_CODE_MINUTES } from './signInMethods.js';

/**
 * The words of a sign-in code's email: subject, plain text and html. The code leads the subject,
 * so it can be read from the notification alone. It says what to do with the code, how long it
 * works, and that nobody gets in without it, so an email nobody asked for can be ignored. Pure;
 * sending is elsewhere.
 */
export function signInCodeEmail(input: { code: string; webHost: string }) {
  const { code, webHost } = input;
  const intro = `Your Consola Cloud sign-in code is ${code}.`;
  const use = `Enter it on the sign-in page at ${webHost}. It works once, for ${SIGN_IN_CODE_MINUTES} minutes.`;
  const ignore =
    "If you didn't ask for it, you can ignore this email: nobody can sign in without the code.";

  const text = [intro, use, ignore].join('\n\n');

  const p = 'margin:0 0 16px;font-size:15px;line-height:1.5;color:#1a1a1a;';
  const codeStyle =
    'margin:0 0 16px;padding:14px 18px;border-radius:8px;background:#f3f3f3;color:#111111;' +
    "font-family:'JetBrains Mono',ui-monospace,Menlo,Consolas,monospace;font-size:28px;" +
    'font-weight:600;letter-spacing:8px;';
  const html = [
    '<div style="font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Helvetica,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;">',
    `<p style="${p}">Your Consola Cloud sign-in code:</p>`,
    `<p style="${codeStyle}">${escapeHtml(code)}</p>`,
    `<p style="${p}">${escapeHtml(use)}</p>`,
    `<p style="${p}color:#666666;font-size:13px;">${escapeHtml(ignore)}</p>`,
    '</div>',
  ].join('\n');

  return { subject: `${code} is your Consola Cloud sign-in code`, text, html };
}
