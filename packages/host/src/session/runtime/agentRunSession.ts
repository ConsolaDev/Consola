import type { RuntimeMode } from '@consola/conversation';
import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import type { SessionSpec } from '../../core/sessionSpec.ts';
import type { SessionHostSpec } from '../core/sessionHostSpec.ts';
import { relayServersOf } from '../core/agentRun.ts';
import { openAgentRun } from './agentRun.ts';
import type { AgentRunHandle } from './agentRun.ts';
import {
  AGENT_RUN_CAPABILITIES,
  consolaToolServer,
  makeConsolaMcp,
  SESSION_CAPABILITIES,
} from '../../runtime/consolaMcp.ts';
import type { ConsolaMcp, McpToolServer } from '../../runtime/consolaMcp.ts';
import { ThreadRuntime } from '../../runtime/threadRuntime.ts';
import type { ThreadHandle, ThreadRuntimeError } from '../../runtime/threadRuntime.ts';
import { sandboxLinkTools } from './sandboxLinks.ts';
import type { SandboxLinkRequester } from './sandboxLinks.ts';

/** An agent run's handle (`agentRun.ts`). */
export type AgentRunSession = AgentRunHandle;

/** Consola's MCP server for a session's threads (`/mcp`, `adapters/mcpHttp.ts`), and its port's setter. */
export type SessionMcp = {
  readonly server: McpToolServer;
  readonly setPort: ConsolaMcp['setPort'];
};

/**
 * A session as the session host runs it: the core's handle, its agent run, if it is one, whose
 * dispatched agents are the handle's children, and Consola's MCP server, if it has one.
 */
export type SessionHandle = ThreadHandle & {
  /**
   * A session started as an agent run (`SessionHostSpec.agentRun`): its dispatched agents, its
   * tools over MCP and its report (`agentRun.ts`). Null for every other session.
   */
  readonly agentRun: AgentRunSession | null;
  /**
   * Consola's MCP server its threads' CLIs reach at `/mcp` (Consola's app tools, and an agent run's
   * tools beside them), or null for a session whose harness is given none (`CONSOLA_APP_HARNESSES`)
   * or a replay's, which keeps the stand-in.
   */
  readonly mcp: SessionMcp | null;
};

/**
 * The one exception to `HOST_RUNTIME_MODE`: an agent run's threads, which nobody watches or
 * approves, open in `full-access`. It runs only in a sandbox, which is its boundary
 * (`session/bin.ts` refuses `--agent-run` with `--dev`).
 */
export const AGENT_RUN_RUNTIME_MODE: RuntimeMode = 'full-access';

/**
 * The harnesses an interactive session gives Consola's MCP server: the two whose adapters draw an
 * MCP app (Claude's and Codex's). An agent run gives it whatever its harness, for its tools.
 */
export const CONSOLA_APP_HARNESSES: ReadonlySet<SessionSpec['harness']> = new Set([
  'claude',
  'codex',
]);

/**
 * Which of a session's threads get Consola's MCP server (an agent run's, and every other's), and
 * how an interactive session asks its runner for a sandbox link (42.49, CON-217): with `links`,
 * its server lists `consola_sandbox_link` beside the apps. An agent run's never does: no person
 * owns its links.
 */
type McpChoice = {
  readonly agentRunMcp: boolean;
  readonly consolaApps: boolean;
  readonly links?: SandboxLinkRequester | undefined;
};

const open = (
  spec: SessionHostSpec,
  choice: McpChoice,
): Effect.Effect<SessionHandle, ThreadRuntimeError, ThreadRuntime | Scope.Scope> =>
  Effect.gen(function* () {
    const runtime = yield* ThreadRuntime;
    const run = spec.agentRun;
    // Every thread of a session is in the session's folder: its own and an agent run's agents'.
    const folderOf = () => spec.cwd;
    if (run === undefined) {
      if (!choice.consolaApps || !CONSOLA_APP_HARNESSES.has(spec.harness)) {
        const handle = yield* runtime.open(spec);
        const session: SessionHandle = { ...handle, agentRun: null, mcp: null };
        return session;
      }
      const mcp = yield* makeConsolaMcp(SESSION_CAPABILITIES);
      const { handle } = yield* runtime.openWith(spec, {
        mcp: mcp.layer,
        open: () => Effect.succeed(null),
      });
      const session: SessionHandle = {
        ...handle,
        agentRun: null,
        mcp: {
          server: consolaToolServer({
            mcp,
            folderOf,
            ...(choice.links === undefined ? {} : { extra: sandboxLinkTools(choice.links) }),
          }),
          setPort: mcp.setPort,
        },
      };
      return session;
    }
    // Which agent each thread of the run is: the session's own (whose id is the session's) is the
    // orchestrator's, and each dispatched thread is named before it is made, so every thread's
    // first credential carries its agent's servers. A thread named nowhere gets none.
    const agentOfThread = new Map<string, string>([[spec.sessionId, run.agent]]);
    // An agent run's provider sessions get the host's `/mcp` server with its tools, and each its
    // agent's own MCP servers through the relay (`relayServersOf`), with no other server to load.
    const mcp = choice.agentRunMcp
      ? yield* makeConsolaMcp(AGENT_RUN_CAPABILITIES, {
          serversOf: (threadId) => relayServersOf(run.relay, agentOfThread.get(threadId)),
        })
      : undefined;
    const { handle, added } = yield* runtime.openWith(spec, {
      runtimeMode: AGENT_RUN_RUNTIME_MODE,
      ...(mcp === undefined ? {} : { mcp: mcp.layer }),
      open: (thread) => {
        agentOfThread.set(thread.threadId, run.agent);
        return openAgentRun({
          sessionId: thread.sessionId,
          threadId: thread.threadId,
          projectId: thread.projectId,
          run,
          defaultModel: thread.modelSelection,
          orchestrator: thread.orchestrator,
          providers: thread.providers,
          onAgentThread: (threadId, agent) => {
            agentOfThread.set(threadId, agent);
          },
        });
      },
    });
    const session: SessionHandle = {
      ...handle,
      agentRun: added,
      mcp:
        mcp === undefined
          ? null
          : {
              server: consolaToolServer({
                mcp,
                folderOf,
                extra: { tools: added.tools, callTool: added.callTool },
              }),
              setPort: mcp.setPort,
            },
    };
    return session;
  });

/**
 * Opens the session host's session on the thread runtime in the caller's scope: the core's
 * session, with Consola's MCP server for its threads, and for an agent run its run, added to it
 * (`ThreadRuntime.openWith`). `consolaApps: false` gives a session that is no agent run no MCP
 * server (`testing/replaySession.ts`: a recorded fixture holds no MCP server in its first frame);
 * an agent run always has one, for its tools.
 */
export const openSession = (
  spec: SessionHostSpec,
  options?: {
    readonly consolaApps?: boolean;
    readonly links?: SandboxLinkRequester | undefined;
  },
) =>
  open(spec, {
    agentRunMcp: true,
    consolaApps: options?.consolaApps ?? true,
    links: options?.links,
  });

/**
 * `openSession`, for tests only: `agentRunMcp: false` keeps the MCP stand-in for an agent run too,
 * as a replay of one opened here must start without an MCP server its recording lacks.
 */
export const openSessionForTests = (
  spec: SessionHostSpec,
  seam: {
    readonly agentRunMcp?: boolean;
    readonly consolaApps?: boolean;
    readonly links?: SandboxLinkRequester;
  },
) =>
  open(spec, {
    agentRunMcp: seam.agentRunMcp ?? true,
    consolaApps: seam.consolaApps ?? true,
    links: seam.links,
  });
