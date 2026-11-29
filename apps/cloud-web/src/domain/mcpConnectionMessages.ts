import { messageForRefusal } from './refusal';
import type { McpFailure, McpHealth, McpTools } from './mcpConnections';

/*
 * What the pages say of MCP connections: Settings › Connections and a factory's section. Plain,
 * short sentences, as the other pages say theirs.
 */

/** What an MCP connection is for. */
export const MCP_PURPOSE =
  'An MCP connection gives a factory’s agents the tools of a remote server, using an API key Consola keeps sealed and never shows again.';

/** What an owner or admin reads while nothing is connected. */
export const MCP_ADD_HINT =
  'Connect a server by its address and API key, then grant it to the factories that may use it.';

/** What a member who may not connect one reads. */
export const MCP_ASK_HINT = 'Ask an owner or admin to connect a server.';

export const MCP_HEALTHS: readonly McpHealth[] = [
  'unchecked',
  'ok',
  'unreachable',
  'refused',
  'needs_reconnect',
];

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** "12 tools (8 read, 4 write)", for the tools a check read. */
export function toolsSummary(names: McpTools['names']): string {
  if (names.length === 0) return 'No tools';
  const read = names.filter((tool) => tool.readOnly).length;
  const write = names.length - read;
  const parts = [read > 0 ? `${read} read` : null, write > 0 ? `${write} write` : null];
  return `${plural(names.length, 'tool')} (${parts.filter((part) => part !== null).join(', ')})`;
}

const HEALTH_WORDS: Record<McpHealth, string> = {
  unchecked: 'Not checked yet. Press Check to read the server’s tools.',
  ok: 'Connected: the server answered and its tools were read.',
  unreachable: 'The server did not answer. Check its address, then press Check.',
  refused: 'The server refused the key. Edit the connection with a new key, then press Check.',
  needs_reconnect: 'The key no longer opens. Edit the connection and enter it again.',
};

/** One sentence for a connection's health, saying what to do. */
export function healthWords(health: McpHealth): string {
  return HEALTH_WORDS[health];
}

/** What a page says when a call for connections came to nothing. */
export function messagesForMcpAnswer(answer: McpFailure): string {
  switch (answer.kind) {
    case 'not-allowed':
      return 'Only this workspace’s owners and admins can change its MCP connections.';
    case 'not-found':
      return 'This connection or factory is gone, or now belongs to a team you’re not in. Reload to see what is there.';
    case 'not-configured':
      return 'MCP connections aren’t set up on this server yet. Whoever runs it adds `CONNECTION_SECRETS_KEY`, the key Consola seals API keys with.';
    case 'relay-not-configured':
      return 'This server has no relay to read tools with, so nothing can be checked. Whoever runs it sets one up.';
    case 'relay-unavailable':
      return 'The relay didn’t answer, and nothing changed. Try again in a moment.';
    case 'name-taken':
      return 'A connection with that name already exists here. Choose another name.';
    case 'switched':
    case 'signed-out':
    case 'unavailable':
      return messageForRefusal(answer);
  }
}
