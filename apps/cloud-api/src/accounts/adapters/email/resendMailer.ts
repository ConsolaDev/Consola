import type { InvitationMailer } from '../../application/ports.js';

const RESEND_EMAILS_URL = 'https://api.resend.com/emails';
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Sends each message through Resend's HTTP API. The answer is only whether it was accepted: any
 * non-2xx status, a throw or no answer within `timeoutMs` is `failed`, and nothing is logged or
 * thrown, since an error could carry the key.
 */
export function createResendMailer(
  settings: { apiKey: string; from: string },
  options: { send?: (request: Request) => Promise<Response>; timeoutMs?: number } = {},
): InvitationMailer {
  const send = options.send ?? ((request: Request) => fetch(request));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    async send(message) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const request = new Request(RESEND_EMAILS_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${settings.apiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': message.idempotencyKey,
          },
          body: JSON.stringify({
            from: settings.from,
            to: [message.to],
            subject: message.subject,
            text: message.text,
            html: message.html,
          }),
        });
        const timeout = new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), timeoutMs);
        });
        const answer = await Promise.race([send(request), timeout]);
        return answer !== 'timeout' && answer.ok ? 'sent' : 'failed';
      } catch {
        return 'failed';
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
