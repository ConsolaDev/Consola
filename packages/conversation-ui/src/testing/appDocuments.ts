// @effect-diagnostics nodeBuiltinImport:off - The tests' document server is a Node server on loopback.
/**
 * The browser tests' server of MCP app documents (run by the global setup, in Node), standing in
 * for desktop main's protocol (42.43) and the session gateway's app origin (42.45): on loopback,
 * an origin other than the test page's, each document answered as every such server answers it
 * (`mcpAppDocumentResponse`: the bridge's bootstraps, the sandbox and the tool's policy as
 * headers).
 *
 * - `/doc/<id>`: a test's own app, registered before its page loads it (`register`, through the
 *   config's `appDocument` command: `appDocumentRegistry.ts`), its policy written in as the
 *   orchestration writes it (`injectMcpAppCsp`). The server chooses the id, and makes the answer
 *   as the app is registered, so nothing of a request's address becomes a document.
 * - `/saved/<attachment id>`: a document the replay host's orchestration saved, read from its
 *   state folder (`userdata/attachments/<id>.html`), as it saved it.
 * - `/held`: a resource that never answers, so a document that loads it holds its own load open.
 *
 * Every address it answered is recorded (`requests`).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import { join } from 'node:path';
import {
  injectMcpAppCsp,
  mcpAppDocumentResponse,
  readMcpAppCsp,
} from '@consola/conversation/mcpApp';
import type { McpAppDocumentResponse } from '@consola/conversation/mcpApp';
import type { AppDocument, AppDocumentRegistry } from './appDocumentRegistry.ts';

const ATTACHMENT_ID = /^[a-zA-Z0-9_-]{1,200}$/;
/** Where a registered document is served, before its id. */
const REGISTERED = '/doc/';
/** Where the document bootstrap listens for its document leaving (`injectMcpAppDocumentBootstrap`). */
const LEAVE_NOTICE = 'window.addEventListener("pagehide",';

/** `document` as the server answers it. */
function answerFor(document: AppDocument): McpAppDocumentResponse {
  if (typeof document.html !== 'string') throw new Error('An app document is its HTML, a string.');
  const csp = document.csp === undefined ? undefined : readMcpAppCsp(document.csp);
  const answer = mcpAppDocumentResponse({ html: injectMcpAppCsp(document.html, csp), csp });
  if (document.leaveNotice !== 'off') return answer;
  if (!answer.body.includes(LEAVE_NOTICE)) {
    // Nothing to take out: the test that asked would prove nothing.
    throw new Error('The document bootstrap no longer listens for its document leaving.');
  }
  return {
    ...answer,
    body: answer.body.replace(LEAVE_NOTICE, 'window.addEventListener("no-leave-notice",'),
  };
}

/** The document the replay host's orchestration saved in `savedIn` as `id`, if there is one. */
function savedAnswer(savedIn: string, id: string): McpAppDocumentResponse | undefined {
  if (!ATTACHMENT_ID.test(id)) return undefined;
  let html: string;
  try {
    html = readFileSync(join(savedIn, 'userdata', 'attachments', `${id}.html`), 'utf8');
  } catch {
    return undefined;
  }
  return mcpAppDocumentResponse({ html, csp: undefined });
}

export interface AppDocumentServer extends AppDocumentRegistry {
  /** `http://127.0.0.1:<port>`. */
  readonly origin: string;
  readonly requests: string[];
  readonly close: () => Promise<void>;
}

/** Starts the server; `savedIn` is the replay host's state folder. */
export function startAppDocumentServer(savedIn: string): Promise<AppDocumentServer> {
  const requests: string[] = [];
  const held = new Set<ServerResponse>();
  const registered = new Map<string, McpAppDocumentResponse>();
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    requests.push(url.pathname);
    if (url.pathname === '/held') {
      held.add(response);
      return;
    }
    let answer: McpAppDocumentResponse | undefined;
    if (url.pathname.startsWith(REGISTERED)) {
      answer = registered.get(url.pathname.slice(REGISTERED.length));
    } else if (url.pathname.startsWith('/saved/')) {
      answer = savedAnswer(savedIn, url.pathname.slice('/saved/'.length));
    }
    if (answer === undefined) {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('No such document.');
      return;
    }
    response.writeHead(200, answer.headers);
    response.end(answer.body);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address !== 'object') {
        reject(new Error('The app document server has no port.'));
        return;
      }
      const origin = `http://127.0.0.1:${address.port}`;
      resolve({
        origin,
        requests,
        register: (document) => {
          const id = randomUUID();
          registered.set(id, answerFor(document));
          return `${origin}${REGISTERED}${id}`;
        },
        close: () => {
          for (const response of held) response.destroy();
          return new Promise<void>((done) => server.close(() => done()));
        },
      });
    });
  });
}
