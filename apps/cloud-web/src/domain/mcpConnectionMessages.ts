import { messageForRefusal } from './refusal';
import type {
  FactoryMcpConnections,
  FactoryName,
  McpAccess,
  McpConnection,
  McpFailure,
  McpHealth,
  McpSignInResult,
  McpTools,
  NoSignInReason,
  RegistrationRefusal,
  SignInTo,
  SignInUnknown,
} from './mcpConnections';

/*
 * What the pages say of MCP connections: Customize › MCPs and a factory's section. Plain,
 * short sentences, as the other pages say theirs.
 */

/** Where MCP servers are checked, edited, granted and removed, as a sentence names the page. */
export const MCPS_PLACE = 'Customize › MCPs';

/** What the MCPs page says under its title. */
export function mcpsIntro(workspaceName: string): string {
  return `The remote servers whose tools ${workspaceName}’s agents may use, each granted to the factories that need it.`;
}

/**
 * The title of the list of connections. It does not say Connected: one may wait for its sign-in or
 * its key, and each row says how its own stands.
 */
export const ADDED_TITLE = 'Added';

/** What an MCP connection is for. */
export const MCP_PURPOSE =
  'An MCP connection gives a factory’s agents the tools of a remote server. You sign in to it or give an API key, which Consola keeps sealed and never shows again.';

/** What an owner or admin reads while nothing is connected. */
export const MCP_ADD_HINT =
  'Connect a server by its address, with a sign-in or an API key, then grant it to the factories that may use it.';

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
 * Where a health is read, which decides the fix its sentence offers: the MCPs page for an
 * owner or admin on a server with a relay (`servers`) or without one (`servers-no-relay`, where
 * Check is off), the same page for a member, who can only ask, or a factory's page, which has no
 * Check or Edit and points at the MCPs page.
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
    factory: `An owner or admin can check it in ${MCPS_PLACE}.`,
  },
  unreachable: {
    servers: 'Check its address, then press Check.',
    'servers-no-relay': 'Check its address with Edit.',
    member: 'Ask an owner or admin to check its address.',
    factory: `An owner or admin can check its address in ${MCPS_PLACE}.`,
  },
  refused: {
    servers: 'Check its address and key, then press Check.',
    'servers-no-relay': 'Check its address and key with Edit.',
    member: 'Ask an owner or admin to check its address and key.',
    factory: `An owner or admin can check its address and key in ${MCPS_PLACE}.`,
  },
  needs_reconnect: {
    servers: 'Edit the connection and enter the key again.',
    'servers-no-relay': 'Edit the connection and enter the key again.',
    member: 'Ask an owner or admin to enter the key again.',
    factory: `An owner or admin can enter the key again in ${MCPS_PLACE}.`,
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
      return 'MCP connections aren’t set up on this server yet. Whoever runs it adds `CONNECTION_SECRETS_KEY`, the key Consola seals API keys and sign-ins with.';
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
  const held = connection.auth === 'oauth' ? 'sign-in' : 'key';
  return `Remove \`${connection.name}\`? Agents that name it lose its tools, and Consola forgets its ${held}. Nothing changes on the server.`;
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
export const FACTORY_ADD_HINT = `Add a server of its own here, or grant it one of the workspace’s in ${MCPS_PLACE}.`;

/** The factory section's link to the MCPs page, for an owner or admin. */
export const CHECK_EDIT_GRANT = `Check, edit and grant in ${MCPS_PLACE}`;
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

// Signing in (CON-270).

/** A server's host, as its address names it. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * What the dialog and Sign in again say before the person leaves for the service: whose account the
 * connection will use, and which server will use it, by host. Never by the name shown, which
 * anyone who edits the connection chooses.
 */
export function accountUseWords({ url, signInHost }: SignInTo): string {
  return `Your account at ${signInHost} will be used by the server at ${hostOf(url)}. Every run of the agents granted this connection will act as you there. A service account is better for something several people use.`;
}

/** The warning beside it when the two hosts are not one site; null when they are. */
export function otherSiteWarning({ url, signInHost, sameSite }: SignInTo): string | null {
  return sameSite
    ? null
    : `Careful: ${signInHost} and ${hostOf(url)} are different sites, so different people may run them. Continue only if you trust the server at ${hostOf(url)} with your account at ${signInHost}.`;
}

/** The choices of how a connection proves who it is, as the dialog labels them. */
export function signInLabel(signInHost: string): string {
  return `Sign in at ${signInHost}`;
}
export const API_KEY_LABEL = 'API key';

/** What the dialog says while it asks whether the address offers a sign-in. */
export const ASKING_SIGN_IN = 'Asking the server how it is signed in to…';

/** Why an address offers no sign-in Consola can use, so an API key is the way. */
export function noSignInWords(reason: NoSignInReason): string {
  switch (reason) {
    case 'no_sign_in':
      return 'This server asks for no sign-in: connect it with an API key.';
    case 'resource_mismatch':
      return 'This server’s sign-in names another server, so Consola won’t sign in there. Use an API key.';
    case 'issuer_mismatch':
      return 'This server’s sign-in names another service than the one it points to, so Consola won’t sign in there. Use an API key.';
    case 'no_pkce':
      return 'This server’s sign-in doesn’t protect its codes (PKCE), so Consola won’t use it. Use an API key.';
    case 'unsupported':
      return 'This server’s sign-in isn’t one Consola can use. Use an API key.';
    case 'unsafe_address':
      return 'This server’s sign-in sends people to an address that isn’t public https, so Consola won’t use it. Use an API key.';
    case 'unreachable':
      return 'This server didn’t answer, so Consola can’t tell how it is signed in to. Check the address, or use an API key.';
    case 'no_client':
      return 'This server’s service only lets apps it already knows sign in, and Consola isn’t one of them. Use an API key.';
    case 'needs_public_address':
      return 'This server’s service only lets apps at a public https address sign in, and this Consola isn’t at one. Open Consola at its public address, or use an API key.';
  }
}

/** Why a server could not be asked how it is signed in to: an API key is the way meanwhile. */
export function signInUnknownWords(why: SignInUnknown): string {
  switch (why.kind) {
    case 'invalid':
      return why.message;
    case 'relay-not-configured':
      return 'Signing in isn’t set up on this Consola: it has no relay. Use an API key, or ask whoever runs it.';
    case 'not-configured':
      return 'Signing in isn’t set up on this Consola: it has no `CONNECTION_SECRETS_KEY`. An API key needs it too, so ask whoever runs it.';
    case 'relay-unavailable':
      return 'Consola’s relay didn’t answer, so the server couldn’t be asked how to sign in. Try again, or use an API key.';
    case 'unavailable':
      return 'Consola Cloud didn’t answer, so the server couldn’t be asked how to sign in. Try again, or use an API key.';
    default:
      return messagesForMcpAnswer(why);
  }
}

/**
 * Who a signed-in connection acts as: a member by name, one who left (`nameOf` answers null), the
 * person who signed in while the members are not read (`undefined`), or no one yet.
 */
export function actsAsWords(
  actsAs: string | null,
  nameOf: (personId: string) => string | null | undefined,
): string {
  if (actsAs === null) return 'Not signed in yet.';
  const name = nameOf(actsAs);
  if (name === undefined) return 'Acts as the person who signed in.';
  return name === null ? 'Acts as someone no longer in this workspace.' : `Acts as ${name}.`;
}

/** The action that signs a connection in: Sign in the first time, Sign in again after. */
export function signInActionLabel(actsAs: string | null): string {
  return actsAs === null ? 'Sign in' : 'Sign in again';
}

/** Whether a sign-in that ended so is offered again, in place: another could end otherwise. */
export function mayTryAgain(result: McpSignInResult | 'unknown'): boolean {
  switch (result) {
    case 'connected':
    case 'not_allowed':
    case 'not_configured':
    case 'signed_out':
      return false;
    default:
      return true;
  }
}

/**
 * How a sign-in ended, as the page says once it is sent back (`?mcp=`). `connection` is the one it
 * was for, as the page read it since: a sign-in that worked says whether its tools were read.
 */
export function signInResultWords(
  result: McpSignInResult | 'unknown',
  connection: ConnectionHealthFacts | null = null,
): string {
  switch (result) {
    case 'connected':
      if (connection === null) return 'Signed in. The connection acts as you.';
      return connection.health === 'ok'
        ? 'Signed in. The connection acts as you, and its tools were read.'
        : `Signed in, but its tools could not be read. ${connectionHealthWords(connection, 'servers')}`;
    case 'denied':
      return 'The sign-in was cancelled at the service, and nothing changed.';
    case 'refused':
      return 'The service refused the sign-in, and nothing changed. Try again.';
    case 'bad_state':
      return 'This sign-in wasn’t started here, or was finished already, so nothing changed. Start it again from its connection.';
    case 'expired':
      return 'The sign-in took too long, and nothing changed. Start it again.';
    case 'signed_out':
      return 'You were signed out of Consola, so the sign-in couldn’t finish. Sign in, then start it again.';
    case 'not_allowed':
      return 'Only this workspace’s owners and admins can sign a connection in, so nothing changed.';
    case 'issuer_mismatch':
      return 'The service that answered wasn’t the one the sign-in began with, so Consola refused it and nothing changed.';
    case 'connection_changed':
      return 'The connection was removed or moved to another address meanwhile, so nothing changed.';
    case 'unavailable':
      return 'The relay or the service didn’t answer, and nothing changed. Try again in a moment.';
    case 'not_saved':
      return 'Consola Cloud couldn’t finish the sign-in. Check the connection below, and start it again if it still needs signing in.';
    case 'not_configured':
      return 'Signing in isn’t set up on this server, so nothing changed.';
    case 'unknown':
      return 'The sign-in ended in a way this page doesn’t know. Check the connection.';
  }
}

/** A signed-in connection's health, said for what it signs in with rather than a key. */
export function signInHealthWords(
  { health, actsAs, reconnectReason }: ConnectionHealthFacts,
  place: McpHealthPlace,
): string | null {
  if (actsAs === null && health !== 'needs_reconnect') {
    return place === 'servers' || place === 'servers-no-relay'
      ? 'Not signed in yet: press Sign in to connect it.'
      : 'Not signed in yet: an owner or admin signs it in.';
  }
  const manages = place === 'servers' || place === 'servers-no-relay';
  if (health === 'refused') {
    return manages
      ? 'The server turned this sign-in away, does not speak MCP at this address, or listed too much to read. Press Check to try again, or Sign in again with another account; the service’s admin may have to allow Consola first.'
      : 'The server turned this sign-in away, or its tools could not be read. Ask an owner or admin to check it.';
  }
  if (health !== 'needs_reconnect') return null;
  const why =
    reconnectReason === 'person_left'
      ? 'The person this connection acted as left the workspace.'
      : 'Its sign-in ended or the service refused it.';
  return manages
    ? `${why} Press ${signInActionLabel(actsAs)} to connect it.`
    : `${why} An owner or admin signs it in again.`;
}

/** What the page says when a sign-in could not start, or what to do about it. */
export function signInStartWords(
  answer:
    | McpFailure
    | { kind: 'no-sign-in'; reason: NoSignInReason }
    | { kind: 'not-oauth' }
    | { kind: 'registration-refused'; reason: RegistrationRefusal }
    | { kind: 'address-changed' }
    | { kind: 'sign-in-moved' }
    | { kind: 'too-many' }
    | { kind: 'not-offered'; reason: NoSignInReason }
    | { kind: 'invalid'; message: string }
    | { kind: 'unsafe-address' },
): string {
  switch (answer.kind) {
    case 'no-sign-in':
    case 'not-offered':
      return noSignInWords(answer.reason);
    case 'invalid':
      return answer.message;
    case 'address-changed':
      return 'This connection’s address changed meanwhile, so you weren’t sent anywhere. Look at its address now, then try again.';
    case 'sign-in-moved':
      return 'This server now signs people in somewhere else than you were told, so you weren’t sent there. Try again to see where.';
    case 'too-many':
      return 'You started too many sign-ins in the last ten minutes. Wait a few minutes, then try again.';
    case 'not-oauth':
      return 'This connection uses an API key. Remove it and add it again to sign in instead.';
    case 'registration-refused':
      return answer.reason === 'redirect'
        ? 'The service won’t send people back to this Consola’s address, so the sign-in can’t start. Some services take only a public https address. Open Consola at its public address, or remove this connection and add it again with an API key.'
        : 'The service refused to register Consola as an app, so the sign-in can’t start. Remove this connection and add it again with an API key.';
    case 'unsafe-address':
      return 'The service answered a sign-in page that isn’t public https, so Consola won’t send you there.';
    default:
      return messagesForMcpAnswer(answer);
  }
}

/** What a connection's health is said from. */
export type ConnectionHealthFacts = Pick<
  McpConnection,
  'auth' | 'actsAs' | 'health' | 'reconnectReason'
>;

/** A connection's health in words, for what it proves who it is with: a key, or a sign-in. */
export function connectionHealthWords(
  connection: ConnectionHealthFacts,
  place: McpHealthPlace,
): string {
  return (
    (connection.auth === 'oauth' ? signInHealthWords(connection, place) : null) ??
    healthWords(connection.health, place)
  );
}

/** A connection's health in a word or two, beside its row, for a key or a sign-in. */
export function connectionHealthLabel(
  connection: Pick<McpConnection, 'auth' | 'actsAs' | 'health'>,
): string {
  const { auth, actsAs, health } = connection;
  if (auth === 'oauth' && health === 'needs_reconnect') return 'Sign in again';
  if (auth === 'oauth' && actsAs === null) return 'Not signed in';
  return MCP_HEALTH_LABELS[health];
}

/** Whether a connection works as it was last found: only then does a page call it Connected. */
export function isConnected(
  connection: Pick<McpConnection, 'auth' | 'actsAs' | 'health'>,
): boolean {
  return connectionHealthLabel(connection) === MCP_HEALTH_LABELS.ok;
}
