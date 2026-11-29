import type { RuntimeMode } from '@consola/conversation';
import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import type { SessionHostSpec } from '../core/sessionHostSpec.ts';
import { openAgentRun } from './agentRun.ts';
import type { AgentRunHandle } from './agentRun.ts';
import { makeAgentRunMcp } from './agentRunMcp.ts';
import type { AgentRunMcp } from './agentRunMcp.ts';
import { ThreadRuntime } from '../../runtime/threadRuntime.ts';
import type { ThreadHandle, ThreadRuntimeError } from '../../runtime/threadRuntime.ts';

/** An agent run's handle, with its MCP credentials' port and tokens (`agentRunMcp.ts`). */
export type AgentRunSession = AgentRunHandle & Pick<AgentRunMcp, 'setPort' | 'threadForToken'>;

/**
 * A session as the session host runs it: the core's handle, and its agent run, if it is one,
 * whose dispatched agents are the handle's children.
 */
export type SessionHandle = ThreadHandle & {
  /**
   * A session started as an agent run (`SessionHostSpec.agentRun`): its dispatched agents, its
   * tools over MCP and its report (`agentRun.ts`). Null for every other session.
   */
  readonly agentRun: AgentRunSession | null;
};

/**
 * The one exception to `HOST_RUNTIME_MODE`: an agent run's threads, which nobody watches or
 * approves, open in `full-access`. It runs only in a sandbox, which is its boundary
 * (`session/bin.ts` refuses `--agent-run` with `--dev`).
 */
export const AGENT_RUN_RUNTIME_MODE: RuntimeMode = 'full-access';

const open = (
  spec: SessionHostSpec,
  agentRunMcp: boolean,
): Effect.Effect<SessionHandle, ThreadRuntimeError, ThreadRuntime | Scope.Scope> =>
  Effect.gen(function* () {
    const runtime = yield* ThreadRuntime;
    const run = spec.agentRun;
    if (run === undefined) {
      const handle = yield* runtime.open(spec);
      const session: SessionHandle = { ...handle, agentRun: null };
      return session;
    }
    // An agent run's provider sessions get the host's `/mcp` server; every other keeps none.
    const mcp = agentRunMcp ? yield* makeAgentRunMcp : undefined;
    const { handle, added } = yield* runtime.openWith(spec, {
      runtimeMode: AGENT_RUN_RUNTIME_MODE,
      ...(mcp === undefined ? {} : { mcp: mcp.layer }),
      open: (thread) =>
        openAgentRun({
          sessionId: thread.sessionId,
          threadId: thread.threadId,
          projectId: thread.projectId,
          run,
          defaultModel: thread.modelSelection,
          orchestrator: thread.orchestrator,
          providers: thread.providers,
          commandOutput: thread.commandOutput,
        }).pipe(
          Effect.map(
            (agentRun): AgentRunSession => ({
              ...agentRun,
              // With the MCP stand-in (a replay's), no credential is ever issued or found.
              setPort: mcp?.setPort ?? (() => Effect.void),
              threadForToken: mcp?.threadForToken ?? (() => null),
            }),
          ),
        ),
    });
    const session: SessionHandle = { ...handle, agentRun: added };
    return session;
  });

/**
 * Opens the session host's session on the thread runtime in the caller's scope: the core's
 * session, and for an agent run its run, added to it (`ThreadRuntime.openWith`).
 */
export const openSession = (spec: SessionHostSpec) => open(spec, true);

/**
 * `openSession`, for tests only: `agentRunMcp: false` keeps the MCP stand-in for an agent run, as
 * for any other session, since a recorded fixture holds no MCP server in its first frame, so a
 * replay of an agent run must start without one.
 */
export const openSessionForTests = (
  spec: SessionHostSpec,
  seam: { readonly agentRunMcp?: boolean },
) => open(spec, seam.agentRunMcp ?? true);
