/**
 * The little of MCP the host's `/mcp` endpoint speaks (JSON-RPC 2.0 over MCP's Streamable HTTP, as
 * a stateless server): `initialize`, `ping`, `tools/list`, `tools/call`, `resources/list` and
 * `resources/read` (an app's `ui://` document, which the CLI reads for its harness: Consola's own
 * apps, `consolaApps.ts`); notifications and replies are heard and not answered, and every other
 * method is refused. Pure: what a message asks, and the replies. `adapters/mcpHttp.ts` reads the
 * request and answers it.
 */

/** One tool as `tools/list` lists it. */
export type ToolListing = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly properties: Readonly<
      Record<
        string,
        | { readonly type: 'string'; readonly description: string }
        | { readonly type: 'boolean'; readonly description: string }
        | {
            readonly type: 'integer';
            readonly description: string;
            readonly minimum?: number;
            readonly maximum?: number;
          }
      >
    >;
    readonly required: readonly string[];
  };
  /** How a client should treat a call (MCP's tool annotations). */
  readonly annotations?: {
    readonly title?: string;
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
    readonly openWorldHint?: boolean;
  };
  /** The tool's `_meta`: an app's `ui` (its `ui://` document, and who may call the tool). */
  readonly _meta?: Readonly<Record<string, unknown>>;
};

/**
 * A tool's answer: a JSON value the model reads as text (and a client as structured content), a
 * text of its own beside structured content (the model reads the text; an app the structure), or
 * an error in words.
 */
export type ToolAnswer =
  | { readonly isError: false; readonly value: Readonly<Record<string, unknown>> }
  | {
      readonly isError: false;
      readonly text: string;
      readonly structured: Readonly<Record<string, unknown>>;
    }
  | { readonly isError: true; readonly text: string };

export const toolError = (text: string): ToolAnswer => ({ isError: true, text });
export const toolValue = (value: Readonly<Record<string, unknown>>): ToolAnswer => ({
  isError: false,
  value,
});

/** One resource as `resources/list` lists it. */
export type ResourceListing = {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
};

/** A resource's contents as `resources/read` answers them: one text, with its `_meta`. */
export type ResourceContents = {
  readonly uri: string;
  readonly mimeType: string;
  readonly text: string;
  readonly _meta?: Readonly<Record<string, unknown>>;
};

/** The protocol versions it speaks, newest first; a client asking for another gets the newest. */
export const MCP_PROTOCOL_VERSIONS: readonly string[] = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
];

/** The server's name and version, in `initialize`'s answer. */
export const MCP_SERVER_INFO = { name: 'consola', version: '1.0.0' } as const;

export type JsonRpcId = string | number;

/** What one JSON-RPC message asks. */
export type McpRequest =
  | { readonly kind: 'initialize'; readonly id: JsonRpcId; readonly protocolVersion: string }
  | { readonly kind: 'ping'; readonly id: JsonRpcId }
  | { readonly kind: 'list-tools'; readonly id: JsonRpcId }
  | {
      readonly kind: 'call-tool';
      readonly id: JsonRpcId;
      readonly name: string;
      readonly arguments: unknown;
    }
  | { readonly kind: 'list-resources'; readonly id: JsonRpcId }
  | { readonly kind: 'list-resource-templates'; readonly id: JsonRpcId }
  | { readonly kind: 'read-resource'; readonly id: JsonRpcId; readonly uri: string }
  /** A notification, or a reply to nothing this server asked: nothing to answer. */
  | { readonly kind: 'quiet' }
  | { readonly kind: 'unknown-method'; readonly id: JsonRpcId; readonly method: string }
  | { readonly kind: 'invalid'; readonly id: JsonRpcId | null; readonly problem: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isId = (value: unknown): value is JsonRpcId =>
  typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));

/** Reads one JSON-RPC message (already parsed from JSON). Never throws. */
export function readMcpMessage(message: unknown): McpRequest {
  if (!isRecord(message) || message.jsonrpc !== '2.0') {
    return { kind: 'invalid', id: null, problem: 'Invalid Request' };
  }
  const { id, method, params } = message;
  if (typeof method !== 'string') {
    // A reply (to a request this server never makes) or nothing: either way, not answered.
    return 'result' in message || 'error' in message
      ? { kind: 'quiet' }
      : { kind: 'invalid', id: isId(id) ? id : null, problem: 'Invalid Request' };
  }
  if (id === undefined) return { kind: 'quiet' };
  if (!isId(id)) return { kind: 'invalid', id: null, problem: 'Invalid Request' };
  switch (method) {
    case 'initialize': {
      const asked = isRecord(params) ? params.protocolVersion : undefined;
      const version =
        typeof asked === 'string' && MCP_PROTOCOL_VERSIONS.includes(asked)
          ? asked
          : (MCP_PROTOCOL_VERSIONS[0] as string);
      return { kind: 'initialize', id, protocolVersion: version };
    }
    case 'ping':
      return { kind: 'ping', id };
    case 'tools/list':
      return { kind: 'list-tools', id };
    case 'tools/call': {
      const name = isRecord(params) ? params.name : undefined;
      if (typeof name !== 'string') return { kind: 'invalid', id, problem: 'Invalid params' };
      return {
        kind: 'call-tool',
        id,
        name,
        arguments: isRecord(params) ? (params.arguments ?? {}) : {},
      };
    }
    case 'resources/list':
      return { kind: 'list-resources', id };
    case 'resources/templates/list':
      return { kind: 'list-resource-templates', id };
    case 'resources/read': {
      const uri = isRecord(params) ? params.uri : undefined;
      if (typeof uri !== 'string') return { kind: 'invalid', id, problem: 'Invalid params' };
      return { kind: 'read-resource', id, uri };
    }
    default:
      return { kind: 'unknown-method', id, method };
  }
}

const result = (id: JsonRpcId, value: unknown) => ({ jsonrpc: '2.0' as const, id, result: value });

const ERROR_CODES: Readonly<Record<string, number>> = {
  'Parse error': -32_700,
  'Invalid Request': -32_600,
  'Invalid params': -32_602,
};

/** JSON-RPC's codes: -32700 parse error, -32600 invalid request, -32602 invalid params. */
export const mcpError = (id: JsonRpcId | null, problem: string, code?: number) => ({
  jsonrpc: '2.0' as const,
  id,
  error: { code: code ?? ERROR_CODES[problem] ?? -32_600, message: problem },
});

export const initializeResult = (id: JsonRpcId, protocolVersion: string) =>
  result(id, {
    protocolVersion,
    capabilities: {
      tools: { listChanged: false },
      resources: { listChanged: false, subscribe: false },
    },
    serverInfo: MCP_SERVER_INFO,
  });

export const pingResult = (id: JsonRpcId) => result(id, {});

export const listToolsResult = (id: JsonRpcId, tools: readonly ToolListing[]) =>
  result(id, { tools });

export const listResourcesResult = (id: JsonRpcId, resources: readonly ResourceListing[]) =>
  result(id, { resources });

/** No resource is made from a template: the list is empty, rather than a refusal. */
export const listResourceTemplatesResult = (id: JsonRpcId) => result(id, { resourceTemplates: [] });

/** A resource read: its contents, or MCP's "resource not found" (-32002) for any other address. */
export const readResourceResult = (
  id: JsonRpcId,
  uri: string,
  contents: ResourceContents | null,
) =>
  contents === null
    ? mcpError(id, `Resource not found: ${uri.slice(0, 128)}`, -32_002)
    : result(id, { contents: [contents] });

/**
 * A tool's answer as MCP carries it: its JSON as text (and as structured content), its own text
 * beside structured content, or an error.
 */
export const callToolResult = (id: JsonRpcId, answer: ToolAnswer) => {
  if (answer.isError) {
    return result(id, { content: [{ type: 'text', text: answer.text }], isError: true });
  }
  if ('value' in answer) {
    return result(id, {
      content: [{ type: 'text', text: JSON.stringify(answer.value, null, 2) }],
      structuredContent: answer.value,
      isError: false,
    });
  }
  return result(id, {
    content: [{ type: 'text', text: answer.text }],
    structuredContent: answer.structured,
    isError: false,
  });
};

export const unknownMethod = (id: JsonRpcId, method: string) =>
  mcpError(id, `Method not found: ${method.slice(0, 64)}`, -32_601);
