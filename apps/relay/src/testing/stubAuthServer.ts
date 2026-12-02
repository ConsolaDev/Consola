import { createServer } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A stub of a protected MCP server and its authorization server, for tests, on loopback over
 * `http` (the relay goes there only with `allowLoopback`): sprocket's tracker, made up. Its MCP
 * address answers 401 naming its protected resource metadata; its issuer has a path
 * (`/sprocket-auth`), serves its metadata where MCP asks first, registers clients, exchanges codes
 * and refresh tokens, and revokes. Each answer can be replaced by its path (`answers`), and every
 * request is recorded.
 */

export type StubAnswer = {
  status: number;
  headers?: Record<string, string>;
  /** Sent as JSON; a string is sent as it is. */
  body?: unknown;
};

export type StubRequest = {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
};

export type StubAuthServer = {
  /** `http://127.0.0.1:<port>`. */
  origin: string;
  /** The MCP server's address. */
  url: string;
  /** The issuer: the origin with `/sprocket-auth`. */
  issuer: string;
  /** Answers by path, replacing the stub's own. */
  answers: Map<string, StubAnswer>;
  requests: StubRequest[];
  close(): Promise<void>;
};

const ISSUER_PATH = '/sprocket-auth';

export async function startStubAuthServer(): Promise<StubAuthServer> {
  const answers = new Map<string, StubAnswer>();
  const requests: StubRequest[] = [];
  let origin = '';
  let tokens = 0;

  const own = (method: string, path: string): StubAnswer => {
    const issuer = `${origin}${ISSUER_PATH}`;
    if (method === 'POST' && path === '/mcp') {
      return {
        status: 401,
        headers: {
          'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="tickets:read"`,
        },
      };
    }
    if (path === '/.well-known/oauth-protected-resource/mcp') {
      return {
        status: 200,
        body: { resource: `${origin}/mcp`, authorization_servers: [issuer] },
      };
    }
    if (path === `/.well-known/oauth-authorization-server${ISSUER_PATH}`) {
      return {
        status: 200,
        body: {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          registration_endpoint: `${issuer}/register`,
          revocation_endpoint: `${issuer}/revoke`,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'],
          authorization_response_iss_parameter_supported: true,
          scopes_supported: ['tickets:read', 'offline_access'],
        },
      };
    }
    if (method === 'POST' && path === `${ISSUER_PATH}/register`) {
      return {
        status: 201,
        body: { client_id: 'client-sprocket-1', token_endpoint_auth_method: 'none' },
      };
    }
    if (method === 'POST' && path === `${ISSUER_PATH}/token`) {
      tokens += 1;
      return {
        status: 200,
        body: {
          access_token: `at-sprocket-${tokens}`,
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: `rt-sprocket-${tokens}`,
        },
      };
    }
    if (method === 'POST' && path === `${ISSUER_PATH}/revoke`) return { status: 200 };
    return { status: 404 };
  };

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const method = request.method ?? 'GET';
      const path = (request.url ?? '/').split('?')[0] ?? '/';
      requests.push({
        method,
        path,
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      const answer = answers.get(path) ?? own(method, path);
      const body =
        answer.body === undefined
          ? ''
          : typeof answer.body === 'string'
            ? answer.body
            : JSON.stringify(answer.body);
      response.writeHead(answer.status, {
        ...(answer.body === undefined || typeof answer.body === 'string'
          ? {}
          : { 'content-type': 'application/json' }),
        ...answer.headers,
      });
      response.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    url: `${origin}/mcp`,
    issuer: `${origin}${ISSUER_PATH}`,
    answers,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
