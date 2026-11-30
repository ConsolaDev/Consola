import { SANDBOX_LINK_TOOL } from '@consola/conversation/sandboxLink';
import * as Effect from 'effect/Effect';
import { toolError } from '../../core/mcpProtocol.ts';
import type { ExtraTools } from '../../runtime/consolaMcp.ts';
import {
  decideSandboxLink,
  readSandboxLinkAsk,
  SANDBOX_LINK_TOOL_LISTING,
  sandboxLinkAnswer,
  sandboxLinkRefusal,
} from '../core/sandboxLink.ts';

/**
 * How a session asks its runner for a link (42.49, CON-217): the port its host serves on, once it
 * listens, and the `sandbox-link` line the runner reads (`session/bin.ts` prints it).
 */
export type SandboxLinkRequester = {
  readonly hostPort: () => number | null;
  readonly ask: (port: number) => Effect.Effect<void>;
};

/**
 * `consola_sandbox_link` as a program's tool beside Consola's apps (`consolaToolServer`'s
 * `extra`), for one session: it keeps the ports asked for, so a port is asked for once and no
 * more than the session may have (`decideSandboxLink`), and the runner hears the rest.
 */
export const sandboxLinkTools = (requester: SandboxLinkRequester): ExtraTools => {
  const linked = new Set<number>();
  return {
    tools: [SANDBOX_LINK_TOOL_LISTING],
    callTool: (_caller, name, args) =>
      Effect.suspend(() => {
        if (name !== SANDBOX_LINK_TOOL) {
          return Effect.succeed(toolError(`There is no tool ${name.slice(0, 64)} here.`));
        }
        const ask = readSandboxLinkAsk(args);
        if (!ask.ok) return Effect.succeed(sandboxLinkRefusal(ask.error));
        const decision = decideSandboxLink({ hostPort: requester.hostPort(), linked }, ask.port);
        switch (decision.kind) {
          case 'refuse':
            return Effect.succeed(sandboxLinkRefusal(decision.text));
          case 'linked-already':
            return Effect.succeed(sandboxLinkAnswer(ask.port, true));
          case 'ask-runner':
            // Held before the line is written, so a second call meanwhile is answered as one.
            linked.add(ask.port);
            return requester.ask(ask.port).pipe(Effect.as(sandboxLinkAnswer(ask.port, false)));
        }
      }),
  };
};
