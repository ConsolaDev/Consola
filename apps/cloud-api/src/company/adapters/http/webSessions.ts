import type { OpenAPIHono } from '@hono/zod-openapi';
import { startWebSession } from '../../application/webSessions.js';
import type { WebSessionPorts } from '../../application/webSessions.js';
import { behindCaller } from './caller.js';
import type { CallerCheck } from './caller.js';
import { postFactorySession } from './contract.js';

/**
 * A person's session with a factory, started from the web app with their first message for the
 * factory's orchestrator, behind the caller check. The body is `{ text }`, whose shape the
 * contract checks and whose rules `checkRequestText` does. Nothing here logs the text, the title
 * or the session's answer.
 */
export function webSessionRoutes(
  app: OpenAPIHono,
  deps: { caller: CallerCheck; ports: WebSessionPorts },
): void {
  const { caller, ports } = deps;

  app.openapi(behindCaller(caller, postFactorySession), async (c) => {
    const { factoryId } = c.req.valid('param');
    const { text } = c.req.valid('json');
    const answer = await startWebSession(ports, c.var.caller, factoryId, text);
    switch (answer.kind) {
      case 'ok':
        return c.json(answer.session, 201);
      case 'invalid_text':
        return c.json({ error: 'invalid_text', problem: answer.problem } as const, 400);
      case 'repository_not_offered':
      case 'harness_not_offered':
        return c.json({ error: answer.kind }, 400);
      case 'factory_not_found':
        return c.json({ error: 'factory_not_found' } as const, 404);
      case 'no_orchestrator':
      case 'agent_run_invalid':
        return c.json({ error: answer.kind }, 409);
      case 'connections_unresolved':
        return c.json({ error: 'connections_unresolved', message: answer.message } as const, 409);
      case 'no_model_key':
        return c.json({ error: 'no_model_key', harness: answer.harness } as const, 409);
      case 'no_runner':
      case 'plugins_unread':
      case 'github_unavailable':
      case 'not_saved':
        return c.json({ error: answer.kind }, 503);
    }
  });
}
