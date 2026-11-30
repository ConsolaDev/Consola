// @effect-diagnostics nodeBuiltinImport:off globalFetch:off - A test's stand-in server is read from a file; a replay's CLI reaches the real one as a CLI does, with fetch.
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
import {
  CONSOLA_APP_RESOURCES,
  CONSOLA_APP_TOOLS,
  readConsolaAppResource,
  SHOW_CHANGES_TOOL,
  showChangesAnswer,
  writeArtifactAnswer,
} from '../core/consolaApps.ts';
import type { CheckoutChanges, WRITE_ARTIFACT_TOOL } from '../core/consolaApps.ts';
import { callToolResult } from '../core/mcpProtocol.ts';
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

/**
 * Consola's own app tools in a replay (42.47, CON-215): the fixture's two recorded calls (its
 * scrape, then its map) become calls of Consola's app tools on Consola's server (`t3-code`, as t3's
 * adapters register it), with the answers Consola's own code makes of what the test hands in
 * (`showChangesAnswer` of a checkout's changes, `writeArtifactAnswer` of an artifact's
 * arguments), and the CLI's MCP connection answers for that server with Consola's real listings
 * and documents (`CONSOLA_APP_TOOLS`, `readConsolaAppResource`). So Claude's adapter captures a
 * `t3-code` tool's app, the orchestration saves Consola's document, and a view draws it with the
 * tool's real result. `testing/replayMachine.ts` reads the calls from the JSON file
 * `CONSOLA_TEST_CONSOLA_APP` names (`{ "calls": [...] }`).
 */
export type ConsolaAppReplayCall =
  | { readonly tool: typeof SHOW_CHANGES_TOOL; readonly changes: CheckoutChanges }
  | { readonly tool: typeof WRITE_ARTIFACT_TOOL; readonly arguments: Record<string, unknown> };

/** The fixture's recorded tools, in the order its Claude calls them, which the calls replace. */
const RECORDED_TOOLS = [
  'mcp__claude_ai_Firecrawl__firecrawl_scrape',
  'mcp__claude_ai_Firecrawl__firecrawl_map',
] as const;

/** The name t3's adapters give Consola's server, and so the one Claude calls its tools by. */
export const CONSOLA_REPLAY_SERVER = 't3-code';

export const readConsolaAppReplayCalls = (file: string): readonly ConsolaAppReplayCall[] =>
  (JSON.parse(readFileSync(file, 'utf8')) as { calls: ConsolaAppReplayCall[] }).calls;

type ToolResultShape = {
  readonly content: ReadonlyArray<{ readonly type: string; readonly text: string }>;
  readonly structuredContent?: unknown;
  readonly isError: boolean;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What a recorded call becomes: Consola's tool, its arguments and its answer as MCP carries it. */
const replacementOf = (call: ConsolaAppReplayCall) => {
  const answer =
    call.tool === SHOW_CHANGES_TOOL
      ? showChangesAnswer(call.changes)
      : writeArtifactAnswer(call.arguments);
  const result = (callToolResult(0, answer) as { readonly result: ToolResultShape }).result;
  return {
    name: claudeMcpToolName(CONSOLA_REPLAY_SERVER, call.tool),
    input: call.tool === SHOW_CHANGES_TOOL ? {} : call.arguments,
    result,
    text: result.content.map((block) => block.text).join('\n'),
  };
};

type Replacement = ReturnType<typeof replacementOf>;

/** `transcript` with its recorded calls made Consola's `calls`, in order. */
const withConsolaCalls = (
  transcript: ReplayTranscript,
  calls: readonly ConsolaAppReplayCall[],
): ReplayTranscript => {
  const byRecorded = new Map<string, Replacement>();
  calls.forEach((call, index) => {
    const recorded = RECORDED_TOOLS[index];
    if (recorded !== undefined) byRecorded.set(recorded, replacementOf(call));
  });
  const byToolUse = new Map<string, Replacement>();
  const streaming = new Map<number, { readonly input: string; sent: boolean }>();
  const replaceToolUse = (block: unknown): unknown => {
    if (!isObject(block) || block.type !== 'tool_use') return block;
    const replacement = byRecorded.get(String(block.name));
    return replacement === undefined
      ? block
      : { ...block, name: replacement.name, input: replacement.input };
  };
  const answeredBy = (block: unknown): Replacement | undefined =>
    isObject(block) && block.type === 'tool_result'
      ? byToolUse.get(String(block.tool_use_id))
      : undefined;
  const entries = transcript.entries.map((entry) => {
    if (entry.type !== 'emit_inbound' || !isObject(entry.frame)) return entry;
    const frame = entry.frame;
    const event = isObject(frame.event) ? frame.event : undefined;
    if (frame.type === 'stream_event' && event !== undefined) {
      const index = typeof event.index === 'number' ? event.index : -1;
      const block = isObject(event.content_block) ? event.content_block : undefined;
      if (event.type === 'content_block_start' && block?.type === 'tool_use') {
        const replacement = byRecorded.get(String(block.name));
        if (replacement === undefined) return entry;
        byToolUse.set(String(block.id), replacement);
        streaming.set(index, { input: JSON.stringify(replacement.input), sent: false });
        const started = { ...block, name: replacement.name };
        return { ...entry, frame: { ...frame, event: { ...event, content_block: started } } };
      }
      const delta = isObject(event.delta) ? event.delta : undefined;
      const stream = streaming.get(index);
      if (event.type === 'content_block_delta' && delta?.type === 'input_json_delta' && stream) {
        // The whole input in the block's first delta, nothing in the rest.
        const partial = stream.sent ? '' : stream.input;
        stream.sent = true;
        const replaced = { ...delta, partial_json: partial };
        return { ...entry, frame: { ...frame, event: { ...event, delta: replaced } } };
      }
      if (event.type === 'content_block_stop') streaming.delete(index);
      return entry;
    }
    const message = isObject(frame.message) ? frame.message : undefined;
    if (message === undefined || !Array.isArray(message.content)) return entry;
    const blocks: readonly unknown[] = message.content;
    if (frame.type === 'assistant') {
      const content = blocks.map(replaceToolUse);
      return { ...entry, frame: { ...frame, message: { ...message, content } } };
    }
    const answered = frame.type === 'user' ? blocks.map(answeredBy).find(Boolean) : undefined;
    if (answered === undefined) return entry;
    const content = blocks.map((block) =>
      answeredBy(block) === undefined
        ? block
        : {
            ...(block as Record<string, unknown>),
            content: answered.text,
            ...(answered.result.isError ? { is_error: true } : {}),
          },
    );
    const toolUseResult = {
      content: answered.text,
      ...(answered.result.structuredContent === undefined
        ? {}
        : { structuredContent: answered.result.structuredContent }),
    };
    return {
      ...entry,
      frame: { ...frame, message: { ...message, content }, tool_use_result: toolUseResult },
    };
  });
  return { ...transcript, entries };
};

/**
 * Consola's server as the replay's CLI reaches it, and the fixture's recording with its calls
 * made Consola's: `rewrite` takes the fixture's transcript (its CLI already saying it draws apps,
 * `withMcpAppCapabilities`).
 */
export const replayConsolaApps = (
  calls: readonly ConsolaAppReplayCall[],
): {
  readonly app: ReplayMcpApp;
  readonly rewrite: (transcript: ReplayTranscript) => ReplayTranscript;
} => ({
  app: {
    server: CONSOLA_REPLAY_SERVER,
    tools: CONSOLA_APP_TOOLS.map((tool) => ({
      name: tool.name,
      ...(tool._meta === undefined ? {} : { _meta: tool._meta }),
    })),
    documents: Object.fromEntries(
      CONSOLA_APP_RESOURCES.map((resource) => [
        resource.uri,
        readConsolaAppResource(resource.uri)?.text ?? '',
      ]),
    ),
    results: {},
  },
  rewrite: (transcript) => withConsolaCalls(transcript, calls),
});

/** The tool pattern Claude's adapter pre-approves Consola's server's tools with, once it has one. */
const CONSOLA_TOOLS_ALLOWED = `mcp__${CONSOLA_REPLAY_SERVER}__*`;

/**
 * `transcript` as its CLI is opened once the thread has Consola's real server: the recorded open
 * pre-approves the server's tools too, as Claude's adapter does for a session with one.
 */
export const withConsolaServerAllowed = (transcript: ReplayTranscript): ReplayTranscript => ({
  ...transcript,
  entries: transcript.entries.map((entry) => {
    if (entry.type !== 'expect_outbound' || !isObject(entry.frame)) return entry;
    const frame = entry.frame;
    if (frame.type !== 'query.open' || !isObject(frame.options)) return entry;
    const allowed: readonly unknown[] = Array.isArray(frame.options.allowedTools)
      ? (frame.options.allowedTools as readonly unknown[])
      : [];
    const options = { ...frame.options, allowedTools: [...allowed, CONSOLA_TOOLS_ALLOWED] };
    return { ...entry, frame: { ...frame, options } };
  }),
});

type ConsolaEndpoint = { readonly url: string; readonly authorization: string };

/** One JSON-RPC request to Consola's `/mcp`, as a CLI sends it: its result, or a thrown error. */
async function askConsolaServer(
  endpoint: ConsolaEndpoint | undefined,
  id: number,
  method: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (endpoint === undefined) {
    throw new Error(`Claude's adapter handed the replay's CLI no ${CONSOLA_REPLAY_SERVER}.`);
  }
  const response = await fetch(endpoint.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: endpoint.authorization },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  if (response.status !== 200) {
    throw new Error(`Consola's server answered ${method} with ${response.status}.`);
  }
  const answer = (await response.json()) as { readonly result?: unknown; readonly error?: unknown };
  if (!isObject(answer.result)) {
    throw new Error(`Consola's server answered ${method} with ${JSON.stringify(answer.error)}.`);
  }
  return answer.result;
}

/**
 * The replay's CLI reaching Consola's real server (a test's replay with `consolaApps` on): its MCP
 * connection is the endpoint and bearer header Claude's adapter hands it (`connect`), and every
 * request goes there over HTTP, so the listings, the documents an app is drawn from and any
 * call are the host's own `/mcp`'s, behind its token, `Host` and `Origin` checks.
 */
export const forwardToConsolaServer = (): ClaudeReplayMcp => {
  let endpoint: ConsolaEndpoint | undefined;
  let id = 0;
  const ask = (method: string, params: Record<string, unknown> = {}) =>
    Effect.promise(() => {
      id += 1;
      return askConsolaServer(endpoint, id, method, params);
    });
  return {
    connect: (servers) => {
      const server = servers?.[CONSOLA_REPLAY_SERVER];
      if (server === undefined || !('url' in server)) return;
      const headers: Record<string, string> = 'headers' in server ? (server.headers ?? {}) : {};
      endpoint = { url: server.url, authorization: headers.Authorization ?? '' };
    },
    mcpServerStatus: ask('tools/list').pipe(
      Effect.map((result) => {
        const tools = Array.isArray(result.tools) ? result.tools.filter(isObject) : [];
        return [
          {
            name: CONSOLA_REPLAY_SERVER,
            status: 'connected',
            tools: tools.map((tool) => ({
              name: tool.name,
              ...(tool._meta === undefined ? {} : { _meta: tool._meta }),
            })),
          },
        ] as unknown as Effect.Success<NonNullable<ClaudeReplayMcp['mcpServerStatus']>>;
      }),
    ),
    readMcpResource: ({ uri }) =>
      ask('resources/read', { uri }).pipe(
        Effect.map((result) => ({
          contents: Array.isArray(result.contents) ? result.contents : [],
        })),
      ),
    callMcpTool: ({ tool, arguments: args }) =>
      ask('tools/call', {
        name: tool.slice(`mcp__${CONSOLA_REPLAY_SERVER}__`.length),
        arguments: args,
      }),
    listPermissionRules: Effect.succeed([]),
  };
};
