import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RunRecord } from '@consola/factory-spec';
import type { StepToolSpec } from '@consola/automation-engine';
import type { Labs } from '../../shared/labs';
import type { Workspace } from '../../shared/workspace';
import { browserRefusal } from '../browser/browserToolAccess';
import type { AppBrowserAccess } from '../browser/browserToolAccess';
import { agentContext } from '../tools/Tool';
import type { ToolRegistry, ToolResult } from '../tools/Tool';
import { mcpToolName } from './names';
import { asToolResult } from './toolResult';

export interface SessionServerDeps {
  registry: Pick<ToolRegistry, 'list' | 'invoke'>;
  /** Where an agent's destructive call waits for a person (AutomationService.requestApproval). */
  approvals: {
    request(
      toolName: string,
      args: unknown,
      sessionId: string,
    ): Promise<{ preview: ToolResult; run: RunRecord | null }>;
  };
  /** Adds the group tools; called only for conductors. */
  conductorTools: { addTo(server: McpServer, conductorSessionId: string): void };
  /** A step session's outputs and documents (`stepToolSpecs`); none for any other session. */
  stepTools(sessionId: string): StepToolSpec[];
  /** Adds the in-app browser tools; called only when `browserRefusal` allows the session. */
  browserTools: { addTo(server: McpServer, sessionId: string): void };
  getWorkspaces(): Workspace[];
  /** The app's preferences: its agent access, which a workspace follows unless it answers itself. */
  preferences(): AppBrowserAccess;
  /** This computer's labs: whether it shows Automations, where some tools' answers wait. */
  labs: Pick<Labs, 'automations'>;
}

/**
 * Whether an agent may be offered a tool on a computer that hides
 * Automations: not one of its own, and not a destructive one, whose
 * approval waits in its dashboard where nobody would see it.
 */
export function offeredWithLabs(
  tool: { partOfAutomations?: boolean; destructive?: boolean },
  labs: Pick<Labs, 'automations'>,
): boolean {
  return labs.automations || !(tool.partOfAutomations || tool.destructive);
}

/** Told to the agent on every destructive tool, so it knows to hand the decision over. */
const APPROVAL_NOTE =
  ' Nothing is removed when you call this: Consola shows the plan to the person, and it runs only once ' +
  'they approve it there. The result is the plan waiting for them.';

function describeFor(tool: { description: string; destructive?: boolean }): string {
  return tool.destructive ? tool.description + APPROVAL_NOTE : tool.description;
}

/**
 * The MCP server one session sees, built fresh for each connection.
 *
 * Every session gets the Consola tools, acting on its own workspace and never
 * on itself; a conductor also gets its group tools, a session that may use
 * its workspace's browser gets the browser tools, and a step of a run its
 * step tools. The session id comes from the endpoint the connection
 * arrived on (SessionMcpHost), and the caller is re-resolved on every call,
 * so a deleted or moved session loses its authority immediately.
 *
 * An agent never runs a destructive tool itself, whatever its CLI's
 * permission settings: the call becomes a plan waiting for the person in
 * the Automations dashboard, and runs only when they approve it there.
 */
export function buildSessionServer(sessionId: string, deps: SessionServerDeps): McpServer {
  const server = new McpServer({ name: 'consola', version: '1.0.0' });

  // A session's kind and tool policy are fixed for its lifetime, so
  // deciding per connection is enough.
  const workspace = deps
    .getWorkspaces()
    .find((candidate) => candidate.sessions.some((session) => session.id === sessionId));
  const caller = workspace?.sessions.find((session) => session.id === sessionId);
  // A session with a policy — one an automation started, a write step's
  // included (slice 3-B) — gets only tools that change nothing: no deletes,
  // and no run_automation, since a run never starts another run. Whatever
  // its item's text talks it into, it has no hands here.
  const readOnly = caller?.toolPolicy !== undefined;

  for (const tool of deps.registry.list()) {
    if (readOnly && (tool.mutating || tool.fullToolsOnly)) continue;
    if (!offeredWithLabs(tool, deps.labs)) continue;
    server.registerTool(
      mcpToolName(tool.name),
      {
        description: describeFor(tool),
        inputSchema: tool.input,
        // How the CLI should treat it when asking the person: a
        // listing is safe to allow; a cleanup deletes things.
        annotations: {
          readOnlyHint: !tool.mutating,
          destructiveHint: tool.destructive ?? false,
          openWorldHint: false,
        },
      },
      (args: unknown) =>
        asToolResult(async () => {
          if (tool.destructive) {
            return awaitingApproval(await deps.approvals.request(tool.name, args, sessionId));
          }
          const context = agentContext(sessionId, deps.getWorkspaces());
          return flatten(await deps.registry.invoke(tool.name, args, context));
        }),
    );
  }

  if (caller?.kind === 'conductor' && !readOnly) deps.conductorTools.addTo(server, sessionId);
  // Browser access, unlike the kind, can be turned off later, in the workspace
  // or in the app: the tools ask again on every call.
  if (browserRefusal(workspace, caller, deps.preferences()) === null) {
    deps.browserTools.addTo(server, sessionId);
  }

  // Even for a read-only session: a step's outputs and documents reach
  // Consola only through these, scoped by its provenance, never its args.
  for (const spec of deps.stepTools(sessionId)) {
    server.registerTool(
      mcpToolName(spec.name),
      {
        description: spec.description,
        inputSchema: spec.inputSchema,
        annotations: spec.annotations,
      },
      (args: unknown) => {
        const { text, isError } = spec.handle(args);
        return { content: [{ type: 'text' as const, text }], isError };
      },
    );
  }

  return server;
}

/** What an agent learns of its destructive call: the plan, and that the person decides. */
function awaitingApproval({ preview, run }: { preview: ToolResult; run: RunRecord | null }) {
  if (!run) return flatten(preview); // Nothing to do, so nothing to approve.
  return {
    ...flatten({
      ...preview,
      summary: `${preview.summary} Waiting for the person to approve it in Consola; nothing has changed yet.`,
    }),
    runId: run.id,
    status: run.status,
  };
}

/** The result's own summary wins over any `summary` its data carries. */
function flatten(result: ToolResult): Record<string, unknown> {
  return isRecord(result.data)
    ? { ...result.data, summary: result.summary }
    : { summary: result.summary, data: result.data };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
