// @effect-diagnostics nodeBuiltinImport:off - A test's stand-in server is read from a file.
/**
 * A replay of an MCP app, for tests only (42.42, CON-210). Recorded CLIs predate MCP Apps, so a
 * replay stands in for the MCP server its recording reached: t3's `claude_mcp_tool_presentation`
 * fixture, whose Claude calls a claude.ai connector's tools, replayed with the init frame's MCP
 * app capabilities added (`withMcpAppCapabilities`) and the CLI's own MCP connection answered by
 * a server of the test's (`replayMcpAnswers`, over `ClaudeReplayMcp`): its tools and their
 * `_meta` (a tool naming a `ui://` document is an app), its documents, and what each tool call
 * answers. Everything else is the production path: Claude's adapter reads the document
 * (`captureClaudeMcpApp`), the orchestration saves it (`McpAppSnapshot`), and an app's call goes
 * through `McpAppRequests` back to this server.
 *
 * `testing/replaySession.ts` reads the server from the JSON file `CONSOLA_TEST_MCP_APP` names.
 */
import { readFileSync } from 'node:fs';
import { claudeMcpToolName, MCP_APP_MIME_TYPE } from '@consola/conversation/mcpApp';
import type { ClaudeReplayMcp } from '@consola/harness-claude/testing';
import * as Effect from 'effect/Effect';
import type { ReplayTranscript } from './replay.ts';

/** The fixture whose recorded Claude calls an MCP server's tools. */
export const MCP_APP_REPLAY_FIXTURE = 'claude_mcp_tool_presentation';

/**
 * The claude.ai connector the fixture's Claude calls, as a stand-in: its scrape names a `ui://`
 * document, so the scrape is drawn as an app, with the policy it declares; its map is read-only,
 * its crawl writes, and one tool is the model's alone. `document` is the scrape's document.
 */
export const replayScrapeApp = (
  document = '<!doctype html><html><body>Sprocket scrape</body></html>',
): ReplayMcpApp => ({
  server: 'claude.ai Firecrawl',
  tools: [
    { name: 'firecrawl_scrape', _meta: { ui: { resourceUri: 'ui://firecrawl/scrape.html' } } },
    { name: 'firecrawl_map', annotations: { readOnly: true } },
    { name: 'firecrawl_crawl' },
    { name: 'firecrawl_agent_only', _meta: { ui: { visibility: ['model'] } } },
  ],
  documents: { 'ui://firecrawl/scrape.html': document },
  policies: {
    'ui://firecrawl/scrape.html': { connectDomains: ['https://catalog-portal.sprocket.example'] },
  },
  results: { firecrawl_map: { content: [{ type: 'text', text: 'mapped' }] } },
});

/** What the CLI says it can do for MCP Apps; without them Claude's adapter draws no app. */
const MCP_APP_CAPABILITIES = [
  'mcp_tool_ui_meta_v1',
  'mcp_read_resource_v1',
  'mcp_call_result_not_for_model_v1',
];

/** A stand-in MCP server: its tools (as the CLI lists them), documents and answers. */
export interface ReplayMcpApp {
  readonly server: string;
  readonly tools: ReadonlyArray<{
    readonly name: string;
    readonly annotations?: { readonly readOnly?: boolean; readonly destructive?: boolean };
    readonly _meta?: Readonly<Record<string, unknown>>;
  }>;
  /** Each document by its `ui://` address. */
  readonly documents: Readonly<Record<string, string>>;
  /**
   * The content security policy a document declares (its `_meta.ui.csp`, t3's `McpAppCsp`), by
   * its `ui://` address; none when left out.
   */
  readonly policies?: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  /** What each tool answers an app's call with (MCP's `CallToolResult`), by its name. */
  readonly results: Readonly<Record<string, unknown>>;
}

export const readReplayMcpApp = (file: string): ReplayMcpApp =>
  JSON.parse(readFileSync(file, 'utf8')) as ReplayMcpApp;

const isInitFrame = (frame: unknown): frame is Record<string, unknown> =>
  typeof frame === 'object' &&
  frame !== null &&
  'type' in frame &&
  frame.type === 'system' &&
  'subtype' in frame &&
  frame.subtype === 'init';

/** `transcript`, its CLI saying it can draw MCP apps, as a CLI that supports them says. */
export const withMcpAppCapabilities = (transcript: ReplayTranscript): ReplayTranscript => ({
  ...transcript,
  entries: transcript.entries.map((entry) =>
    entry.type === 'emit_inbound' && isInitFrame(entry.frame)
      ? { ...entry, frame: { ...entry.frame, capabilities: MCP_APP_CAPABILITIES } }
      : entry,
  ),
});

/**
 * The CLI's MCP connection, answered by `app`: its status, its documents, and each tool call
 * (named as Claude names it, `mcp__<server>__<tool>`) with its tool's result, which also says
 * what was called, so a test reads the call back through the app.
 */
export const replayMcpAnswers = (app: ReplayMcpApp): ClaudeReplayMcp => ({
  mcpServerStatus: Effect.succeed([
    {
      name: app.server,
      status: 'connected',
      tools: app.tools.map((tool) => ({ ...tool })),
    },
  ] as unknown as Effect.Success<NonNullable<ClaudeReplayMcp['mcpServerStatus']>>),
  readMcpResource: ({ server, uri }) => {
    const html = server === app.server ? app.documents[uri] : undefined;
    return html === undefined
      ? Effect.die(`The replay's ${server} has no document at ${uri}.`)
      : Effect.succeed({
          contents: [
            {
              uri,
              mimeType: MCP_APP_MIME_TYPE,
              text: html,
              ...(app.policies?.[uri] === undefined
                ? {}
                : { _meta: { ui: { csp: app.policies[uri] } } }),
            },
          ],
        });
  },
  callMcpTool: ({ tool, arguments: args }) => {
    const name = app.tools.find(
      (candidate) => claudeMcpToolName(app.server, candidate.name) === tool,
    )?.name;
    const result = name === undefined ? undefined : app.results[name];
    if (result === undefined) {
      return Effect.succeed({
        content: [{ type: 'text', text: `The replay's server has no answer for ${tool}.` }],
        isError: true,
      });
    }
    return Effect.succeed({
      ...(result as Record<string, unknown>),
      structuredContent: { called: tool, arguments: args },
    });
  },
  listPermissionRules: Effect.succeed([]),
});
