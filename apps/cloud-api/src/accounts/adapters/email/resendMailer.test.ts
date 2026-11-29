import { describe, expect, it } from 'vitest';
import { createResendMailer } from './resendMailer.js';

const KEY = 're_sprocket_secret_key_0123456789';
const message = {
  to: 'casey@sprocket.example',
  subject: 'Join Sprocket',
  text: 'Join us',
  html: '<p>Join us</p>',
  idempotencyKey: 'invite-1',
};

describe('createResendMailer', () => {
  it('posts the message to Resend with the key and the idempotency key', async () => {
    const seen: Request[] = [];
    const mailer = createResendMailer(
      { apiKey: KEY, from: 'Sprocket <hi@sprocket.example>' },
      {
        send: async (request) => {
          seen.push(request);
          return new Response('{}', { status: 200 });
        },
      },
    );
    expect(await mailer.send(message)).toBe('sent');
    const [request] = seen;
    expect(request?.url).toBe('https://api.resend.com/emails');
    expect(request?.method).toBe('POST');
    expect(request?.headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(request?.headers.get('idempotency-key')).toBe('invite-1');
    expect(request?.headers.get('content-type')).toBe('application/json');
    expect(await request?.json()).toEqual({
      from: 'Sprocket <hi@sprocket.example>',
      to: ['casey@sprocket.example'],
      subject: 'Join Sprocket',
      text: 'Join us',
      html: '<p>Join us</p>',
    });
  });

  it('says failed for a refusal', async () => {
    const mailer = createResendMailer(
      { apiKey: KEY, from: 'a@b.example' },
      { send: async () => new Response('{}', { status: 422 }) },
    );
    expect(await mailer.send(message)).toBe('failed');
  });

  it('says failed when the request throws', async () => {
    const mailer = createResendMailer(
      { apiKey: KEY, from: 'a@b.example' },
      {
        send: async () => {
          throw new Error(`down ${KEY}`);
        },
      },
    );
    expect(await mailer.send(message)).toBe('failed');
  });

  it('says failed when nothing answers within the timeout', async () => {
    const mailer = createResendMailer(
      { apiKey: KEY, from: 'a@b.example' },
      { send: () => new Promise<Response>(() => {}), timeoutMs: 20 },
    );
    expect(await mailer.send(message)).toBe('failed');
  });

  it('aborts the request that outlives the timeout', async () => {
    const seen: Request[] = [];
    const mailer = createResendMailer(
      { apiKey: KEY, from: 'a@b.example' },
      {
        send: (request) => {
          seen.push(request);
          return new Promise<Response>((_resolve, reject) => {
            request.signal.addEventListener('abort', () => reject(new Error('aborted')));
          });
        },
        timeoutMs: 20,
      },
    );
    expect(await mailer.send(message)).toBe('failed');
    expect(seen[0]?.signal.aborted).toBe(true);
  });

  it('cancels the body of an answer without reading it', async () => {
    let cancelled = false;
    const body = new ReadableStream({
      cancel() {
        cancelled = true;
      },
    });
    const mailer = createResendMailer(
      { apiKey: KEY, from: 'a@b.example' },
      { send: async () => new Response(body, { status: 200 }) },
    );
    expect(await mailer.send(message)).toBe('sent');
    expect(cancelled).toBe(true);
  });
});
