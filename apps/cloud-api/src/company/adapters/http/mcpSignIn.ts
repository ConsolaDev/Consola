import type { OpenAPIHono } from '@hono/zod-openapi';
import { SignInNotKept } from '../../application/mcpSignIn.js';
import type { McpSignIn, SignInEnd } from '../../application/mcpSignIn.js';
import type { MembershipReader } from '../../application/ports.js';
import { clientMetadataDocument, metadataDocumentAddress } from '../../domain/mcpSignIn.js';
import { requireCaller } from './caller.js';
import type { WhoIsAsking } from './caller.js';
import { describeFailure } from './relay.js';
import {
  getMcpClientMetadata,
  getMcpSignInCallback,
  postMcpSignIn,
  postMcpSignInOptions,
} from './mcpConnectionsContract.js';

/** Every route `registerMcpSignInRoutes` registers, in the order it registers them. */
export const MCP_SIGN_IN_ROUTES = [
  postMcpSignInOptions,
  postMcpSignIn,
  getMcpSignInCallback,
  getMcpClientMetadata,
];

/**
 * The web app's MCPs page (Customize › MCPs), which the callback sends the person back to, at the
 * connection they signed in to where it may be named.
 */
export const MCPS_PAGE = '#/mcps';
const mcpsPageAt = ({ connectionId }: SignInEnd): string =>
  connectionId === null ? MCPS_PAGE : `${MCPS_PAGE}/${encodeURIComponent(connectionId)}`;

export type McpSignInRouteDeps = {
  whoIsAsking: WhoIsAsking;
  membership: MembershipReader;
  signIn: McpSignIn;
  /** The web app's origin, the only place the callback ever sends a browser. */
  publicUrl: string;
  /** Hears a callback that could not be finished, in one line that holds nothing it was sent. */
  report: (line: string) => void;
};

const NOT_ALLOWED = { error: 'not_allowed' } as const;
const NOT_CONFIGURED = { error: 'connections_not_configured' } as const;
const RELAY_NOT_CONFIGURED = { error: 'relay_not_configured' } as const;
const RELAY_UNAVAILABLE = { error: 'relay_unavailable' } as const;

/**
 * Registers the routes of signing in to an MCP server (CON-270). The two that change something
 * take `requireCaller` and sit behind the origin check, like every change; the callback reads the
 * session itself (`whoIsAsking`), and the metadata document takes none. Every answer says
 * `Cache-Control: no-store` but the document's, which services may keep for an hour.
 */
export function registerMcpSignInRoutes(app: OpenAPIHono, deps: McpSignInRouteDeps): void {
  const { whoIsAsking, membership, signIn, publicUrl, report } = deps;
  const caller = requireCaller({ whoIsAsking, membership });
  const origin = new URL(publicUrl).origin;

  app.openapi({ ...postMcpSignInOptions, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await signIn.options(c.var.caller, c.req.valid('json').url);
    switch (answer.kind) {
      case 'options':
        return c.json(
          answer.offered
            ? {
                offered: true as const,
                signInHost: answer.signInHost,
                sameSite: answer.sameSite,
                clientCredentials: answer.clientCredentials,
                apiKey: answer.apiKey,
              }
            : {
                offered: false as const,
                reason: answer.reason,
                clientCredentials: answer.clientCredentials,
                apiKey: answer.apiKey,
              },
          200,
        );
      case 'invalid':
        return c.json({ error: 'invalid_address', message: answer.message } as const, 400);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'not-configured':
        return c.json(NOT_CONFIGURED, 503);
      case 'relay-not-configured':
        return c.json(RELAY_NOT_CONFIGURED, 503);
      case 'relay-unavailable':
        return c.json(RELAY_UNAVAILABLE, 503);
    }
  });

  app.openapi({ ...postMcpSignIn, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await signIn.start(
      c.var.caller,
      c.req.valid('param').connectionId,
      c.req.valid('json'),
    );
    switch (answer.kind) {
      case 'started':
        return c.json({ url: answer.url }, 200);
      case 'address-changed':
        return c.json({ error: 'address_changed' } as const, 409);
      case 'connection-changed':
        return c.json({ error: 'connection_changed' } as const, 409);
      case 'sign-in-moved':
        return c.json({ error: 'sign_in_moved' } as const, 409);
      case 'too-many':
        return c.json({ error: 'too_many_sign_ins' } as const, 429);
      case 'no-sign-in':
        return c.json({ error: 'no_sign_in', reason: answer.reason } as const, 409);
      case 'registration-refused':
        return c.json({ error: 'registration_refused', reason: answer.reason } as const, 409);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'not-found':
        return c.json({ error: 'connection_not_found' } as const, 404);
      case 'not-configured':
        return c.json(NOT_CONFIGURED, 503);
      case 'relay-not-configured':
        return c.json(RELAY_NOT_CONFIGURED, 503);
      case 'relay-unavailable':
        return c.json(RELAY_UNAVAILABLE, 503);
    }
  });

  app.openapi(getMcpSignInCallback, async (c) => {
    // The address carried a code and a state: neither goes on in a Referer, and nothing of the
    // request goes into where the browser is sent, which is the app's own page alone, at the
    // connection the app's own record of the sign-in names.
    const back = (ended: SignInEnd) => {
      c.header('cache-control', 'no-store');
      c.header('referrer-policy', 'no-referrer');
      return c.redirect(`${origin}/?mcp=${ended.result}${mcpsPageAt(ended)}`, 302);
    };
    const query = (name: string) => c.req.query(name);
    const [code, state, iss, error] = ['code', 'state', 'iss', 'error'].map(query);
    try {
      const signedIn = await whoIsAsking(c.req.raw.headers);
      return back(
        await signIn.finish(
          signedIn === null ? null : { personId: signedIn.personId, sessionId: signedIn.sessionId },
          {
            ...(code === undefined ? {} : { code }),
            ...(state === undefined ? {} : { state }),
            ...(iss === undefined ? {} : { iss }),
            ...(error === undefined ? {} : { error }),
          },
        ),
      );
    } catch (failure) {
      // A person sent back by a service reads a page that says so, never a bare 500.
      const kept = failure instanceof SignInNotKept ? failure : null;
      const why = describeFailure(kept === null ? failure : kept.cause);
      report(`A sign-in to an MCP server could not be finished (${why}).`);
      return back({ result: 'not_saved', connectionId: kept?.connectionId ?? null });
    }
  });

  app.openapi(getMcpClientMetadata, (c) => {
    if (metadataDocumentAddress(publicUrl) === null) {
      c.header('cache-control', 'no-store');
      return c.json({ error: 'not_found' } as const, 404);
    }
    c.header('cache-control', 'public, max-age=3600');
    return c.json(clientMetadataDocument(publicUrl), 200);
  });
}
