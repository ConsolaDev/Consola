/**
 * What every request the gateway forwards needs, whether to a session's host or a sandbox link's
 * port: its body, bounded, and the place it goes, kept at the target's origin.
 */

/** The body of `request`, or null when it is over `max` bytes; none for a method with no body. */
export async function boundedBody(
  request: Request,
  max: number,
): Promise<ArrayBuffer | null | undefined> {
  if (request.method === 'GET' || request.method === 'HEAD') return undefined;
  const declared = Number(request.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > max) return null;
  const reader = request.body?.getReader();
  if (reader === undefined) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body.buffer;
}

/**
 * `path` (with its query) at the target's origin, joined as text so a path that starts with `//`
 * never names another host, and checked to stay at that origin.
 */
export function atHost(hostUrl: string, path: string): string | null {
  const target = `${hostUrl}${path}`;
  try {
    return new URL(target).origin === new URL(hostUrl).origin ? target : null;
  } catch {
    return null;
  }
}
