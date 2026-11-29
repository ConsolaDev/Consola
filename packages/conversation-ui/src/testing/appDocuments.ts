// @effect-diagnostics nodeBuiltinImport:off - The tests' document server is a Node server on loopback.
/**
 * The browser tests' server of MCP app documents (run by the global setup, in Node), standing in
 * for desktop main's protocol (42.43) and the session gateway's app origin (42.45): on loopback,
 * an origin other than the test page's, each document answered as every such server answers it
 * (`mcpAppDocumentResponse`: the bridge's bootstraps, the sandbox and the tool's policy as
 * headers).
 *
 * - `/inline/<base64url of the HTML>?csp=<base64url of the policy's JSON>`: a test's own app, its
 *   policy written in as the orchestration writes it (`injectMcpAppCsp`).
 * - `/saved/<attachment id>`: a document the replay host's orchestration saved, read from its
 *   state folder (`userdata/attachments/<id>.html`), as it saved it.
 * - `/held`: a resource that never answers, so a document that loads it holds its own load open.
 * - `leaveNotice=off` on a document's address: served without its bootstrap's notice that it left
 *   its page, standing in for a notice that never arrives, so only the frame's check after a load
 *   can stop the app.
 *
 * Every address it answered is recorded (`requests`).
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import { join } from 'node:path';
import {
  injectMcpAppCsp,
  mcpAppDocumentResponse,
  readMcpAppCsp,
} from '@consola/conversation/mcpApp';
import type { McpAppCsp } from '@consola/conversation/mcpApp';

const ATTACHMENT_ID = /^[a-zA-Z0-9_-]{1,200}$/;
/** Where the document bootstrap listens for its document leaving (`injectMcpAppDocumentBootstrap`). */
const LEAVE_NOTICE = 'window.addEventListener("pagehide",';

const fromBase64Url = (text: string) => Buffer.from(text, 'base64url').toString('utf8');

export interface AppDocumentServer {
  /** `http://127.0.0.1:<port>`. */
  readonly origin: string;
  readonly requests: string[];
  readonly close: () => Promise<void>;
}

/** Starts the server; `savedIn` is the replay host's state folder. */
export function startAppDocumentServer(savedIn: string): Promise<AppDocumentServer> {
  const requests: string[] = [];
  const held = new Set<ServerResponse>();
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    requests.push(url.pathname);
    if (url.pathname === '/held') {
      held.add(response);
      return;
    }
    let html: string | undefined;
    let csp: McpAppCsp | undefined;
    if (url.pathname.startsWith('/inline/')) {
      const policy = url.searchParams.get('csp');
      csp = policy === null ? undefined : readMcpAppCsp(JSON.parse(fromBase64Url(policy)));
      html = injectMcpAppCsp(fromBase64Url(url.pathname.slice('/inline/'.length)), csp);
    } else if (url.pathname.startsWith('/saved/')) {
      const id = url.pathname.slice('/saved/'.length);
      if (ATTACHMENT_ID.test(id)) {
        try {
          html = readFileSync(join(savedIn, 'userdata', 'attachments', `${id}.html`), 'utf8');
        } catch {
          html = undefined;
        }
      }
    }
    if (html === undefined) {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('No such document.');
      return;
    }
    const answer = mcpAppDocumentResponse({ html, csp });
    const withoutNotice = url.searchParams.get('leaveNotice') === 'off';
    if (withoutNotice && !answer.body.includes(LEAVE_NOTICE)) {
      // Nothing to take out: the test that asked would prove nothing.
      response.writeHead(500, { 'content-type': 'text/plain' });
      response.end('The document bootstrap no longer listens for its document leaving.');
      return;
    }
    response.writeHead(200, answer.headers);
    response.end(
      withoutNotice
        ? answer.body.replace(LEAVE_NOTICE, 'window.addEventListener("no-leave-notice",')
        : answer.body,
    );
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address !== 'object') {
        reject(new Error('The app document server has no port.'));
        return;
      }
      resolve({
        origin: `http://127.0.0.1:${address.port}`,
        requests,
        close: () => {
          for (const response of held) response.destroy();
          return new Promise<void>((done) => server.close(() => done()));
        },
      });
    });
  });
}
