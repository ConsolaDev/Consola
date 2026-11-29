import type { WorkspaceRole } from '../../shared/workspaceRole.js';

const NAME_MAX = 40;

/** A name for a subject line: no control characters, trimmed, at most 40 characters. */
function cut(name: string): string {
  const clean = name.replaceAll(/\p{Cc}/gu, '').trim();
  const chars = Array.from(clean);
  return chars.length > NAME_MAX ? `${chars.slice(0, NAME_MAX - 1).join('')}…` : clean;
}

/** Text made safe to place in an email's HTML. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const ROLE_WORDS: Record<WorkspaceRole, string> = {
  member: 'a member',
  admin: 'an admin',
  owner: 'an owner',
};

/** The words of an invitation email: subject, plain text and html. Pure; sending is elsewhere. */
export function invitationEmail(input: {
  senderName: string;
  workspaceName: string;
  role: WorkspaceRole;
  link: string;
  expiresAt: Date;
  webHost: string;
}): { subject: string; text: string; html: string } {
  const sender = cut(input.senderName);
  const workspace = cut(input.workspaceName);
  const date = input.expiresAt.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const intro = `${sender} invited you to join ${workspace} on Consola as ${ROLE_WORDS[input.role]}.`;
  const expires = `This invite expires on ${date}.`;
  const ignore = `If you weren't expecting this, you can ignore it. Consola never asks for a password; you join by signing in at ${input.webHost}.`;

  const text = [intro, `Join ${workspace}: ${input.link}`, expires, ignore].join('\n\n');

  const p = 'margin:0 0 16px;font-size:15px;line-height:1.5;color:#1a1a1a;';
  const button =
    'display:inline-block;padding:10px 18px;border-radius:6px;background:#1a1a1a;color:#ffffff;text-decoration:none;font-weight:600;';
  const html = [
    '<div style="font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Helvetica,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;">',
    `<p style="${p}">${escapeHtml(intro)}</p>`,
    `<p style="${p}"><a href="${escapeHtml(input.link)}" style="${button}">Join ${escapeHtml(workspace)}</a></p>`,
    `<p style="${p}">${escapeHtml(expires)}</p>`,
    `<p style="${p}color:#666666;font-size:13px;">${escapeHtml(ignore)}</p>`,
    '</div>',
  ].join('\n');

  return { subject: `${sender} invited you to ${workspace} on Consola`, text, html };
}
