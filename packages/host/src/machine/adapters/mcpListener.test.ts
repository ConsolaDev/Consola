// @effect-diagnostics nodeBuiltinImport:off - A real checkout, and the listener reached over the network.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProviderInstanceId, ThreadId } from '@consola/conversation';
import * as McpSessionRegistry from '@consola/orchestration/mcp/McpSessionRegistry.ts';
import * as Effect from 'effect/Effect';
import { describe, expect, it } from 'vite-plus/test';
import { MCP_PATH } from '../../adapters/mcpHttp.ts';
import {
  consolaToolServer,
  makeConsolaMcp,
  SESSION_CAPABILITIES,
} from '../../runtime/consolaMcp.ts';
import { statusAnswer, WORKTREE_STATUS_TOOL, WORKTREE_TOOLS } from '../../core/worktrees.ts';
import { listenMachineMcp, MACHINE_MCP_HOST } from './mcpListener.ts';

const SESSION = ThreadId.make('session-sprocket-catalog');

/** A tool call's result, read from the listener's answer. */
const resultOf = (text: string) =>
  (JSON.parse(text) as { result: { isError: boolean; structuredContent: Record<string, unknown> } })
    .result;

/** A raw POST to the listener, with exactly the headers given (Node's `http` adds `Host`). */
const post = (
  port: number,
  path: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<{ status: number; text: string; headers: Record<string, unknown> }> =>
  new Promise((resolve, reject) => {
    const sent = request(
      {
        host: MACHINE_MCP_HOST,
        port,
        path,
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          text += chunk;
        });
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, text, headers: response.headers }),
        );
      },
    );
    sent.on('error', reject);
    sent.end(JSON.stringify(body));
  });

describe('the machine host’s MCP port', () => {
  it('serves Consola’s app tools on loopback for a token’s session, and nothing else', () =>
    Effect.gen(function* () {
      const cwd = mkdtempSync(join(tmpdir(), 'consola-machine-mcp-'));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => rmSync(cwd, { recursive: true, force: true })),
      );
      execFileSync('git', ['init', '--quiet'], { cwd });
      writeFileSync(join(cwd, 'catalog.ts'), 'export const items = [];\n');

      const mcp = yield* makeConsolaMcp(SESSION_CAPABILITIES);
      // A credential as t3's provider sessions ask for one, once the port is known.
      const listening = yield* listenMachineMcp(
        consolaToolServer({
          mcp,
          folderOf: (threadId) => (threadId === SESSION ? cwd : null),
        }),
      );
      yield* mcp.setPort(listening.port);
      const registry = yield* McpSessionRegistry.McpSessionRegistry.pipe(Effect.provide(mcp.layer));
      const issued = yield* registry.issue({
        threadId: SESSION,
        providerInstanceId: ProviderInstanceId.make('harness-claude'),
      });
      expect(issued.config.endpoint).toBe(`http://127.0.0.1:${listening.port}${MCP_PATH}`);
      expect(issued.config.capabilities).toEqual(SESSION_CAPABILITIES);
      const bearer = { authorization: issued.config.authorizationHeader };

      const changes = yield* Effect.promise(() =>
        post(
          listening.port,
          MCP_PATH,
          { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'consola_show_changes' } },
          bearer,
        ),
      );
      expect(changes.status).toBe(200);
      expect(changes.headers['access-control-allow-origin']).toBeUndefined();
      const result = resultOf(changes.text);
      expect(result.isError).toBe(false);
      expect(result.structuredContent.base).toBe('no commit');
      expect(result.structuredContent.untracked).toEqual(['catalog.ts']);

      // No token, a page's request, another host name: refused before anything is read.
      expect(
        (yield* Effect.promise(() =>
          post(listening.port, MCP_PATH, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, {}),
        )).status,
      ).toBe(401);
      expect(
        (yield* Effect.promise(() =>
          post(
            listening.port,
            MCP_PATH,
            { jsonrpc: '2.0', id: 2, method: 'tools/list' },
            { ...bearer, origin: 'http://localhost:5173' },
          ),
        )).status,
      ).toBe(403);
      expect(
        (yield* Effect.promise(() =>
          post(
            listening.port,
            MCP_PATH,
            { jsonrpc: '2.0', id: 2, method: 'tools/list' },
            { ...bearer, host: `sprocket.example:${listening.port}` },
          ),
        )).status,
      ).toBe(403);
      // Every other path is none of its business.
      for (const path of ['/', '/ws', '/machine/sessions', '/.well-known/consola/environment']) {
        expect((yield* Effect.promise(() => post(listening.port, path, {}, bearer))).status).toBe(
          404,
        );
      }
      // A revoked thread's token reaches nothing.
      yield* registry.revokeThread(SESSION);
      expect(
        (yield* Effect.promise(() =>
          post(listening.port, MCP_PATH, { jsonrpc: '2.0', id: 3, method: 'tools/list' }, bearer),
        )).status,
      ).toBe(401);
    }).pipe(Effect.scoped, Effect.runPromise));

  it('serves the worktree tools beside the apps, each call answered for its token’s session', () =>
    Effect.gen(function* () {
      const mcp = yield* makeConsolaMcp(SESSION_CAPABILITIES);
      const callers: string[] = [];
      // As `machine/bin.ts` hands them in: the host's worktree tools, for the calling thread.
      const listening = yield* listenMachineMcp(
        consolaToolServer({
          mcp,
          folderOf: () => null,
          extra: {
            tools: WORKTREE_TOOLS,
            callTool: (caller, name) =>
              Effect.sync(() => {
                callers.push(`${caller} ${name}`);
                return statusAnswer({
                  projectRoot: '/src/catalog-portal',
                  worktreePath: '/w/catalog-portal-1a2b3c4d',
                  branch: 'consola/fix-the-sprocket',
                });
              }),
          },
        }),
      );
      yield* mcp.setPort(listening.port);
      const registry = yield* McpSessionRegistry.McpSessionRegistry.pipe(Effect.provide(mcp.layer));
      const issued = yield* registry.issue({
        threadId: SESSION,
        providerInstanceId: ProviderInstanceId.make('harness-claude'),
      });
      const bearer = { authorization: issued.config.authorizationHeader };

      const listed = yield* Effect.promise(() =>
        post(listening.port, MCP_PATH, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, bearer),
      );
      const names = (
        JSON.parse(listed.text) as { result: { tools: Array<{ name: string }> } }
      ).result.tools.map((tool) => tool.name);
      expect(names).toEqual([
        'consola_show_changes',
        'consola_write_artifact',
        'consola_worktree_handoff',
        'consola_worktree_status',
        'consola_worktree_list',
      ]);
      const status = yield* Effect.promise(() =>
        post(
          listening.port,
          MCP_PATH,
          { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: WORKTREE_STATUS_TOOL } },
          bearer,
        ),
      );
      expect(status.status).toBe(200);
      expect(resultOf(status.text)).toMatchObject({
        isError: false,
        structuredContent: { folder: '/w/catalog-portal-1a2b3c4d', inWorktree: true },
      });
      expect(callers).toEqual([`${SESSION} ${WORKTREE_STATUS_TOOL}`]);
    }).pipe(Effect.scoped, Effect.runPromise));
});
