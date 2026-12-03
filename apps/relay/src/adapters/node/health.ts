import type { Handler } from './server.js';

/** Where both doors answer load balancers' and kubelets' probes. */
export const HEALTH_PATH = '/healthz';

const answered = (status: number, value: unknown, more: Record<string, string> = {}): Response =>
  Response.json(value, { status, headers: { 'cache-control': 'no-store', ...more } });

/**
 * `door`, with the health check in front of it: the same on both doors (`AGENTS.md`, "The health
 * check"). `GET /healthz` is answered here, with no token: 200 `{"ok":true}`, or 503
 * `{"ok":false}` once the relay is `stopping`, when the doors still listen but open no new
 * session. Any other method there is a 405. None of it reads a body, calls anything or logs, and
 * the door never sees it. Every other path is the door's.
 */
export function withHealth(door: Handler, stopping: () => boolean): Handler {
  return async (request) => {
    if (new URL(request.url).pathname !== HEALTH_PATH) return door(request);
    if (request.method !== 'GET') {
      return answered(405, { error: 'method_not_allowed' }, { allow: 'GET' });
    }
    return stopping() ? answered(503, { ok: false }) : answered(200, { ok: true });
  };
}
