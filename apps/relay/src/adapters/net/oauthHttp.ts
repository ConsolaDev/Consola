import type { OAuthAnswer, OAuthHttp } from '../../application/ports.js';
import { Refused } from '../../domain/refused.js';

/**
 * The requests of a sign-in over the guard (`application/oauth.ts`): every one goes through the
 * relay's one `guarded` fetch (https, public addresses, no redirect), and is held to a sign-in's
 * own size and time, tighter than a tool call's: `maxBytes` of its answer (a metadata document,
 * a registration or tokens are a few hundred bytes) and `timeoutMs` from its start to its last
 * byte. A body past its size, or one that is no JSON, reads as none; a request the guard
 * refused says why (`refused`), any other failure says nothing. Nothing here logs, and no error a
 * server's answer made leaves it.
 */
export function oauthHttp(
  guarded: typeof fetch,
  options: { maxBytes: number; timeoutMs: number },
): OAuthHttp {
  return async (request, signal) => {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]);
    let response: Response;
    try {
      response = await guarded(request.url, {
        method: request.method,
        headers: request.headers,
        ...(request.body === undefined ? {} : { body: request.body }),
        signal: bounded,
      });
    } catch (error) {
      return { kind: 'unreachable', refused: error instanceof Refused ? error.reason : null };
    }
    const wwwAuthenticate = response.headers.get('www-authenticate');
    if (!request.readBody) {
      await response.body?.cancel().catch(() => undefined);
      return { kind: 'answered', status: response.status, wwwAuthenticate, json: undefined };
    }
    const text = await cappedText(response, options.maxBytes);
    if (text.kind !== 'text') {
      return { kind: 'unreachable', refused: text.kind === 'too_large' ? 'too_large' : null };
    }
    let json: unknown;
    try {
      json = JSON.parse(text.text);
    } catch {
      json = undefined;
    }
    const answer: OAuthAnswer = {
      kind: 'answered',
      status: response.status,
      wwwAuthenticate,
      json,
    };
    return answer;
  };
}

type Text = { kind: 'text'; text: string } | { kind: 'too_large' | 'broken' };

/** An answer's body as text, read up to `max` bytes, counted as they arrive. */
async function cappedText(response: Response, max: number): Promise<Text> {
  const reader = response.body?.getReader();
  if (reader === undefined) return { kind: 'text', text: '' };
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) return { kind: 'text', text: text + decoder.decode() };
      size += step.value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => undefined);
        return { kind: 'too_large' };
      }
      text += decoder.decode(step.value, { stream: true });
    }
  } catch (error) {
    return error instanceof Refused && error.reason === 'too_large'
      ? { kind: 'too_large' }
      : { kind: 'broken' };
  }
}
