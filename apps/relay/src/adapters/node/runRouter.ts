import { isSessionProxyPath } from '../../domain/sessionProxy.js';
import type { Handler } from './server.js';

/**
 * Dispatches run-door requests (after `/healthz`) between MCP (`/mcp/*`) and the session
 * credential proxy (`/model/*`, `/git/*`, `/api/v3/*`, `/api/graphql`). Anything else is 404.
 */
export function createRunRouter(options: { mcp: Handler; sessionProxy: Handler }): Handler {
  return async (request: Request): Promise<Response> => {
    const pathname = new URL(request.url).pathname;
    if (pathname.startsWith('/mcp/')) return options.mcp(request);
    if (isSessionProxyPath(pathname)) return options.sessionProxy(request);
    return new Response('Not found.', {
      status: 404,
      headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' },
    });
  };
}
