import { messageForRefusal } from './refusal';
import type {
  FactoryMcpConnections,
  FactoryName,
  McpAccess,
  McpConnection,
  McpFailure,
  McpHealth,
  McpTools,
} from './mcpConnections';

/*
 * What the pages say of MCP connections: Customize › MCP servers and a factory's section. Plain,
 * short sentences, as the other pages say theirs.
 */

/** Where MCP servers are checked, edited, granted and removed, as a sentence names the page. */
export const MCP_SERVERS_PLACE = 'Customize › MCP servers';

/** What the MCP servers page says under its title. */
export function mcpServersIntro(workspaceName: string): string {
  return `The remote servers whose tools ${workspaceName}’s agents may use, each granted to the factories that need it.`;
}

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

/**
 * Where a health is read, which decides the fix its sentence offers: the MCP servers page for an
 * owner or admin on a server with a relay (`servers`) or without one (`servers-no-relay`, where
 * Check is off), the same page for a member, who can only ask, or a factory's page, which has no
 * Check or Edit and points at the MCP servers page.
 */
export type McpHealthPlace = 'servers' | 'servers-no-relay' | 'member' | 'factory';

const HEALTH_FACTS: Record<McpHealth, string> = {
  unchecked: 'Not checked yet.',
  ok: 'Connected: the server answered and its tools were read.',
  unreachable: 'The server did not answer.',
  // The API says `refused` for a refused key, a server that does not speak MCP and an answer too large.
  refused:
    'The server refused the connection, does not speak MCP at this address, or answered with too much to read.',
  needs_reconnect: 'Consola can no longer read this connection’s key.',
};

const HEALTH_FIXES: Record<Exclude<McpHealth, 'ok'>, Record<McpHealthPlace, string>> = {
  unchecked: {
    servers: 'Press Check to read the server’s tools.',
    'servers-no-relay': 'This server has no relay to read tools with.',
    member: 'Ask an owner or admin to check it.',
    factory: `An owner or admin can check it in ${MCP_SERVERS_PLACE}.`,
  },
  unreachable: {
    servers: 'Check its address, then press Check.',
    'servers-no-relay': 'Check its address with Edit.',
    member: 'Ask an owner or admin to check its address.',
    factory: `An owner or admin can check its address in ${MCP_SERVERS_PLACE}.`,
  },
  refused: {
    servers: 'Check its address and key, then press Check.',
    'servers-no-relay': 'Check its address and key with Edit.',
    member: 'Ask an owner or admin to check its address and key.',
    factory: `An owner or admin can check its address and key in ${MCP_SERVERS_PLACE}.`,
  },
  needs_reconnect: {
    servers: 'Edit the connection and enter the key again.',
    'servers-no-relay': 'Edit the connection and enter the key again.',
    member: 'Ask an owner or admin to enter the key again.',
    factory: `An owner or admin can enter the key again in ${MCP_SERVERS_PLACE}.`,
  },
};

/** One sentence for a connection's health, with a fix the reader can do where they read it. */
export function healthWords(health: McpHealth, place: McpHealthPlace): string {
  if (health === 'ok') return HEALTH_FACTS.ok;
  return `${HEALTH_FACTS[health]} ${HEALTH_FIXES[health][place]}`;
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

/** A connection's health in a word or two, beside its row. */
export const MCP_HEALTH_LABELS: Record<McpHealth, string> = {
  unchecked: 'Not checked',
  ok: 'Connected',
  unreachable: 'Not answering',
  refused: 'Refused',
  needs_reconnect: 'Needs its key again',
};

/** What a grant lets a factory do, in words. */
export const ACCESS_WORDS: Record<McpAccess, string> = {
  read: 'read',
  write: 'read and write',
};

/** The factories by name, for the page's words. One the page has not read is "a factory". */
export function factoryNamer(factories: readonly FactoryName[] | null): (id: string) => string {
  const names = new Map((factories ?? []).map((factory) => [factory.id, factory.name]));
  return (id) => names.get(id) ?? 'a factory';
}

/** "MCP · workspace · 12 tools (8 read, 4 write)", or "MCP · Support Desk" before tools are read. */
export function connectionMeta(connection: McpConnection, nameOf: (id: string) => string): string {
  const { owner, tools } = connection;
  return [
    'MCP',
    owner.kind === 'workspace' ? 'workspace' : nameOf(owner.factoryId),
    tools === null ? null : toolsSummary(tools.names),
  ]
    .filter((part) => part !== null)
    .join(' · ');
}

/** "Granted to: On-Call (read and write), Support Desk (read)", by name. */
export function grantsWords(connection: McpConnection, nameOf: (id: string) => string): string {
  if (connection.grants.length === 0) return 'Granted to no factory yet.';
  const named = connection.grants
    .map((grant) => ({ name: nameOf(grant.factoryId), access: grant.access }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return `Granted to: ${named.map(({ name, access }) => `${name} (${ACCESS_WORDS[access]})`).join(', ')}`;
}

/** The warning on a connection whose server listed other tools since an admin checked it. */
export const TOOLS_CHANGED = 'The server’s tools changed since they were checked.';

/** Beside a list a quiet read could not refresh. */
export const MCP_LIST_STALE = 'Consola Cloud didn’t answer, so this list may be out of date.';

/** Why Check cannot be pressed on a server with no relay. */
export const NO_RELAY_FOR_CHECK =
  'Check needs a relay to read tools with, and this server has none yet. Whoever runs it sets one up.';

/** What the relay read, said after a connection is added, changed or checked. */
export function toolsReadWords(names: McpTools['names']): string {
  if (names.length === 0) return 'The relay read no tools: the server lists none.';
  return `The relay read ${toolsSummary(names)}.`;
}

/** Remove's question, asked in place. */
export function removeQuestion(connection: McpConnection): string {
  return `Remove \`${connection.name}\`? Agents that name it lose its tools, and Consola forgets its key. Nothing changes on the server.`;
}

// The dialog's words.

export const DISPLAY_NAME_HINT = 'How Consola’s pages show it, like Linear.';
export const NAME_HINT =
  'What agents’ files call it, under `mcpServers:`. It can’t change once the server is added.';
export const URL_HINT = 'The server’s remote MCP address, `https://…`.';
export const HEADER_BEARER_LABEL = 'Authorization: Bearer <key>';
export const HEADER_OTHER_LABEL = 'Another header';
export function headerNameHint(scheme: McpConnection['scheme']): string {
  return scheme === 'bearer'
    ? 'The key goes in this header, after `Bearer `.'
    : 'The key goes in this header, as it is.';
}
export const KEY_ADD_HINT = 'Consola seals it and never shows it again.';
export const KEY_EDIT_HINT =
  'Leave it empty to keep the key it has. Consola never shows a key again.';
export const OWNER_HINT =
  'A workspace connection is granted to the factories that may use it. A factory’s own is only that factory’s.';
export const GRANTS_HINT =
  'None may use it until granted. Read gives the tools the server marks read-only; Read and write also the tools that change things, when an agent’s file names them.';
export const OWN_ACCESS_HINT =
  'Read gives the tools the server marks read-only; Read and write also the tools that change things, when an agent’s file names them.';
export const NO_FACTORIES_TO_GRANT = 'There’s no factory to grant it to yet.';
export const NOT_GRANTED_HINT = 'No factory may use it yet: Edit it to grant it to one.';
export const FACTORIES_UNREAD =
  'The factories couldn’t be read, so none can be granted now. Grant it later from Edit.';

/** When an edit was saved but its grants were not. */
export function grantsNotSaved(message: string): string {
  return `The connection was saved, but not who may use it. ${message}`;
}

// A factory's section.

export const FACTORY_MCP_PURPOSE =
  'The MCP servers this factory’s agents may use: its own, and the workspace’s granted to it.';
export const NO_FACTORY_CONNECTIONS = 'No MCP server is connected for this factory.';
export const FACTORY_ADD_HINT = `Add a server of its own here, or grant it one of the workspace’s in ${MCP_SERVERS_PLACE}.`;

/** The factory section's link to the MCP servers page, for an owner or admin. */
export const CHECK_EDIT_GRANT = `Check, edit and grant in ${MCP_SERVERS_PLACE}`;
export const NO_AGENT_SERVERS = 'No agent in this factory’s files names an MCP server.';
export const SHARED_SANDBOX_NOTE =
  'A run’s agents share one sandbox for now, so each can reach the servers any of them names.';

type FactoryConnection = FactoryMcpConnections['connections'][number];
type AgentServer = FactoryMcpConnections['agents'][number]['servers'][number];

/** "The workspace’s · may read and write · 12 tools (8 read, 4 write)". */
export function factoryConnectionMeta(connection: FactoryConnection): string {
  return [
    connection.owner.kind === 'factory' ? 'This factory’s own' : 'The workspace’s',
    `may ${ACCESS_WORDS[connection.access]}`,
    connection.tools === null ? null : toolsSummary(connection.tools.names),
  ]
    .filter((part) => part !== null)
    .join(' · ');
}

/** Why a workspace connection the factory's own of the same name overrides is not used. */
export function shadowedWords(name: string): string {
  return `Not used: this factory has its own \`${name}\`.`;
}

/** What one of an agent's servers gives it: the tools a run may call, or that it has none. */
export function agentServerWords(server: AgentServer): string {
  if (server.connectionId === null) return 'Not connected';
  if (server.tools.length === 0) return 'No tools';
  return `${plural(server.tools.length, 'tool')}: ${server.tools.join(', ')}`;
}
