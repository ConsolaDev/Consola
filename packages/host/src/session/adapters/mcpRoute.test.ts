// @effect-diagnostics nodeBuiltinImport:off - A test key for the server's pass check.
import { generateKeyPairSync } from 'node:crypto';
import { ThreadId } from '@consola/conversation';
import * as Effect from 'effect/Effect';
import { describe, expect, it } from 'vite-plus/test';
import { MCP_PATH } from '../../adapters/mcpHttp.ts';
import { CONSOLA_APP_TOOLS } from '../../core/consolaApps.ts';
import { consolaToolServer } from '../../runtime/consolaMcp.ts';
import { AGENT_RUN_TOOLS } from '../core/agentRunTools.ts';
import type { SessionHandle } from '../runtime/agentRunSession.ts';
import { listenSessionHost } from './sessionServer.ts';

const TOKEN = 'a-token-for-the-sprocket-orchestrator';
const ORCHESTRATOR = ThreadId.make('session-sprocket-run');
const listTools = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

/** `tools/list` to a listening host's `/mcp`, over the network (fetch names the host it reaches). */
const sendListTools = (port: number, headers: Record<string, string>) =>
  // @effect-diagnostics-next-line globalFetch:off - a request over the network to the host's port.
  fetch(`http://127.0.0.1:${port}${MCP_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(listTools),
  });

describe('the session host’s /mcp route', () => {
  const publicKeyPem = generateKeyPairSync('ed25519')
    .publicKey.export({ type: 'spki', format: 'pem' })
    .toString();
  const bearer = { authorization: `Bearer ${TOKEN}` };

  it("serves Consola's server, with an agent run's tools beside the apps, and is a 404 for a session with none", () =>
    Effect.gen(function* () {
      let port = 0;
      const serverOf = (extra: boolean) =>
        consolaToolServer({
          mcp: {
            threadForToken: (token) => (token === TOKEN ? ORCHESTRATOR : null),
            expectedHost: () => `127.0.0.1:${port}`,
          },
          folderOf: () => null,
          ...(extra
            ? {
                extra: {
                  tools: AGENT_RUN_TOOLS,
                  callTool: () => Effect.die('not called'),
                },
              }
            : {}),
        });
      const serving = (runtime: Partial<SessionHandle>) =>
        listenSessionHost({
          port: 0,
          host: '127.0.0.1',
          sessionId: ORCHESTRATOR,
          publicKeyPem,
          runtime: runtime as SessionHandle,
        });
      const run = yield* serving({
        agentRun: {} as SessionHandle['agentRun'],
        mcp: { server: serverOf(true), setPort: () => Effect.void },
      });
      port = run.port;
      const listed = yield* Effect.promise(() => sendListTools(run.port, bearer));
      expect(listed.status).toBe(200);
      expect(listed.headers.get('access-control-allow-origin')).toBeNull();
      const body = (yield* Effect.promise(() => listed.json())) as {
        result: { tools: unknown[] };
      };
      expect(body.result.tools).toHaveLength(CONSOLA_APP_TOOLS.length + AGENT_RUN_TOOLS.length);
      expect((yield* Effect.promise(() => sendListTools(run.port, {}))).status).toBe(401);
      expect(
        (yield* Effect.promise(() =>
          sendListTools(run.port, { ...bearer, origin: 'https://sprocket.example' }),
        )).status,
      ).toBe(403);

      const interactive = yield* serving({
        agentRun: null,
        mcp: { server: serverOf(false), setPort: () => Effect.void },
      });
      port = interactive.port;
      const apps = yield* Effect.promise(() => sendListTools(interactive.port, bearer));
      const appsBody = (yield* Effect.promise(() => apps.json())) as {
        result: { tools: unknown[] };
      };
      expect(appsBody.result.tools).toEqual(CONSOLA_APP_TOOLS);

      const plain = yield* serving({ agentRun: null, mcp: null });
      expect((yield* Effect.promise(() => sendListTools(plain.port, bearer))).status).toBe(404);
    }).pipe(Effect.scoped, Effect.runPromise));
});
