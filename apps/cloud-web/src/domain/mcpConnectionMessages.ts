import type { ActAs, ServiceMethod } from './mcpActAs';
import type { ServiceAccountGuide } from './mcpCatalogue';
import { brandOfMcp, serviceOf } from './mcpList';
import type { AvailableMcp } from './mcpList';
import { serverKey } from './pluginServers';
import type { PluginServerState } from './pluginServers';
import { oneLine } from './plugins';
import type { McpRow } from './plugins';
import { messageForRefusal } from './refusal';
import { actsAsNoOne, headerChoiceOf } from './mcpConnections';
import type {
  CheckFailure,
  FactoryMcpConnections,
  FactoryName,
  KeyHeader,
  McpAccess,
  McpConnection,
  McpFailure,
  McpHealth,
  McpNeed,
  McpSignInResult,
  McpTools,
  NoClientSecretReason,
  NoSignInReason,
  Owner,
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

export const MCPS_TITLE = 'MCPs';
export const ADD_MCP = 'Add MCP';
export const SEARCH_MCPS = 'Search MCPs';

/** What the MCPs page says under its title. */
export function mcpsIntro(workspaceName: string): string {
  return `Servers whose tools ${workspaceName}’s agents can use.`;
}

/**
 * The title of the list of connections. It does not say Connected: one may wait for its sign-in or
 * its key, and each row says how its own stands.
 */
export const ADDED_TITLE = 'Added';

/** The title of the servers that are not added. */
export const AVAILABLE_TITLE = 'Available';

/** Over whose account a sign-in gives the agents, in the dialog. */
export const ACTS_AS_YOU = 'Agents will act as you';

/** What the Add dialog says under its title. */
export const MCP_DIALOG_INTRO = 'Agents of the factories you choose get its tools.';

/** What the page says in Added's place while nothing is, to who may add one and to who may not. */
export const NOTHING_ADDED =
  'Nothing is connected yet. Start with one below, or add your own by its address.';
export const NOTHING_ADDED_ASK =
  'Nothing is connected yet. Ask an owner or admin to connect a server.';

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
  needs_reconnect: 'Key needed',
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

/** A connection's one line: its server's host, and the factory whose own it is. */
export function connectionLine(connection: McpConnection, nameOf: (id: string) => string): string {
  const { owner, url } = connection;
  const host = hostOf(url);
  return owner.kind === 'workspace' ? host : `${host} · ${nameOf(owner.factoryId)}`;
}

/** The factories a connection is granted to, by name, each with what it may do. */
export function grantedTo(
  connection: McpConnection,
  nameOf: (id: string) => string,
): Array<{ factoryId: string; name: string; access: string }> {
  return connection.grants
    .map(({ factoryId, access }) => ({
      factoryId,
      name: nameOf(factoryId),
      access: ACCESS_WORDS[access],
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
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

/** What another address does to what a connection holds. */
export function movedWords(auth: McpConnection['auth']): string {
  switch (auth) {
    case 'oauth':
      return 'Changing it forgets its sign-in: sign in again after.';
    case 'api_key':
      return 'Changing it needs the key again.';
    case 'client_credentials':
      return 'Changing it forgets its client ID and secret: enter them again after.';
  }
}

/** What a connection holds to prove who it is. */
const HELD_WORDS: Record<McpConnection['auth'], string> = {
  oauth: 'sign-in',
  api_key: 'key',
  client_credentials: 'client ID and secret',
};

/** Remove's question, asked in place. */
export function removeQuestion(connection: McpConnection): string {
  const held = HELD_WORDS[connection.auth];
  return `Remove \`${connection.name}\`? Agents that name it lose its tools, and Consola forgets its ${held}. Nothing changes on the server.`;
}

// The dialog's words.

export const DISPLAY_NAME_HINT = 'How Consola’s pages show it.';
export const NAME_HINT = 'Under `mcpServers:` in agents’ files. It can’t change later.';
export const URL_HINT = 'The server’s remote MCP address, `https://…`.';
export const HEADER_BEARER_LABEL = 'Authorization: Bearer <key>';
export const HEADER_OTHER_LABEL = 'Another header';
export function headerNameHint(scheme: McpConnection['scheme']): string {
  return scheme === 'bearer'
    ? 'The key goes in this header, after `Bearer `.'
    : 'The key goes in this header, as it is.';
}
/** Said when someone else changed a connection while this was saved. */
export const EDIT_CROSSED =
  'Someone else changed this connection meanwhile, so nothing was saved. Any key you typed was cleared.';
/** Said when its address is not the one the form was opened with. */
export const EDIT_MOVED =
  'This connection’s address changed meanwhile, so nothing was saved. Any key you typed was cleared.';
/** Opens the form, or the question, again on the connection as it is now. */
export const SHOW_AGAIN = 'Show it again';
export const SHOWING_AGAIN = 'Reading it again…';
/** Said when it could not be read again. */
export const SHOW_AGAIN_FAILED = 'It couldn’t be read again. Try again in a moment.';

/** Under an edit's key, which another address needs again. */
export function keyEditHint(moved: boolean): string {
  return moved
    ? 'It goes to the new address. Consola never shows a key again.'
    : 'Leave it empty to keep the key it has. Consola never shows a key again.';
}
export const OWNER_HINT = 'The workspace can let any factory use it. A factory keeps it to itself.';
export const GRANTS_HINT =
  'Read gives read-only tools. Read and write adds the rest, once an agent’s file names them.';
export const OWN_ACCESS_HINT = GRANTS_HINT;
export const NO_FACTORIES_TO_GRANT = 'There’s no factory to grant it to yet.';
export const NOT_GRANTED_HINT = 'No factory may use it yet: Edit it to grant it to one.';
export const FACTORIES_UNREAD =
  'The factories couldn’t be read, so none can be granted now. Grant it later from Edit.';

/** The button that shows the fields of a server known already, and its name. */
export const CHANGE_KNOWN = 'Change';
export const CHANGE_KNOWN_LABEL = 'Change its name, address and owner';

/** Who a server known already will belong to. */
export function ownerWords(owner: Owner, name: string): string {
  return owner.kind === 'workspace' ? 'owned by the workspace' : `owned by ${oneLine(name, 60)}`;
}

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
 * What is said before the person leaves for the service: whose account the connection will use, and
 * which server will use it, by host. Never by the name shown, which anyone who edits the connection
 * chooses.
 */
export function accountUseWords({ url, signInHost }: SignInTo): string {
  return `You sign in at ${signInHost}. The server at ${hostOf(url)} then uses your account there, for every agent granted this connection.`;
}

/** The warning beside it when the two hosts are not one site; null when they are. */
export function otherSiteWarning({ url, signInHost, sameSite }: SignInTo): string | null {
  return sameSite
    ? null
    : `Careful: ${signInHost} and ${hostOf(url)} are different sites, so different people may run them. Continue only if you trust the server at ${hostOf(url)} with your account at ${signInHost}.`;
}

/** The warning where a client secret would go to another site than the server's; null where not. */
export function otherTokenSiteWarning(
  url: string,
  to: { tokenHost: string; sameSite: boolean },
): string | null {
  return to.sameSite
    ? null
    : `Careful: ${to.tokenHost} and ${hostOf(url)} are different sites, so different people may run them.`;
}

/** What the person says before a client secret goes to another site. */
export function trustWords(url: string, tokenHost: string): string {
  return `I trust ${hostOf(url)}: it will get access to what this account can reach at ${tokenHost}’s service.`;
}

/**
 * The main button where a server offers a sign-in: "Sign in with Notion", by the vendor whose host
 * the server's is, else by that host.
 */
export function signInWithLabel(url: string): string {
  return `Sign in with ${brandOfMcp(url)?.name ?? hostOf(url)}`;
}
/** Why a server could not be asked what it takes: an API key can be tried meanwhile. */
export function signInUnknownWords(why: SignInUnknown): string {
  switch (why.kind) {
    case 'invalid':
      return why.message;
    case 'relay-not-configured':
      return 'This Consola has no relay to ask servers with. Use an API key, or ask whoever runs it to set one up.';
    case 'not-configured':
      return 'MCP connections aren’t set up on this Consola: it has no `CONNECTION_SECRETS_KEY`. An API key needs it too, so ask whoever runs it.';
    case 'relay-unavailable':
      return 'Consola’s relay didn’t answer, so it couldn’t ask this server what it takes. You can use an API key.';
    case 'unavailable':
      return 'Consola Cloud didn’t answer, so it couldn’t ask this server what it takes. You can use an API key.';
    default:
      return messagesForMcpAnswer(why);
  }
}

/** The action that signs a connection in: Sign in the first time, Sign in again after. */
export function signInActionLabel(actsAs: string | null): string {
  return actsAs === null ? 'Sign in' : 'Sign in again';
}

/** Whether a sign-in that ended so is offered again, in place: another could end otherwise. */
export function mayTryAgain(result: McpSignInResult | 'unknown'): boolean {
  switch (result) {
    case 'connected':
    case 'server_refused':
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
 * was for, as the page read it since: a sign-in that worked says whether its tools were read. One
 * whose server then turned it away is not to be begun again: it would end the same. `still` is who it
 * goes on acting as (`stillActsWords`), for one that replaced nothing.
 */
export function signInResultWords(
  result: McpSignInResult | 'unknown',
  connection: ConnectionHealthFacts | null = null,
  still: string | null = null,
): string {
  switch (result) {
    case 'connected':
      if (connection === null) return 'The connection acts as you.';
      if (isRefusedSignIn(connection)) {
        return 'The server’s admin may have to allow Consola first. Once they have, press Check.';
      }
      return connection.health === 'ok'
        ? 'The connection acts as you, and its tools were read.'
        : `The connection acts as you, but its tools could not be read. ${connectionHealthWords(connection, 'servers')}`;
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
      return 'The connection was removed, or its address or who it acts as changed meanwhile, so nothing changed.';
    case 'server_refused':
      return `${still ?? NOTHING_CHANGED_SAID} The server’s admin may have to allow Consola, or give your account access, before you can use it here.`;
    case 'server_unchecked':
      return `Consola couldn’t read the server’s tools as you. ${still ?? NOTHING_CHANGED_SAID} Try again in a moment.`;
    case 'unavailable':
      return 'The relay or the service didn’t answer, and nothing changed. Try again in a moment.';
    case 'not_saved':
      return 'Consola Cloud couldn’t finish the sign-in. Start it again if this connection still needs signing in.';
    case 'not_configured':
      return 'Signing in isn’t set up on this server, so nothing changed.';
    case 'unknown':
      return 'The sign-in ended in a way this page doesn’t know. Try again if this connection still needs signing in.';
  }
}

/** Said where who a connection acts as is not known. */
const NOTHING_CHANGED_SAID = 'Nothing changed.';

/**
 * Who a connection goes on acting as, once a sign-in replaced nothing; or, where what it holds does
 * not work, what it still needs.
 */
export function stillActsWords(
  connection: ConnectionHealthFacts,
  personOf: (personId: string) => string | null | undefined,
  meId: string,
): string {
  const { auth, actsAs } = connection;
  if (needOf(connection) !== null) {
    const held = HELD_WORDS[auth];
    const need = auth === 'client_credentials' ? `${held} that work` : `${held} that works`;
    return `Nothing changed: it still needs a ${need}.`;
  }
  const name = actsAs === null ? undefined : personOf(actsAs);
  const who =
    auth === 'api_key'
      ? 'whoever its key belongs to'
      : auth === 'client_credentials'
        ? 'the service account'
        : actsAs === meId
          ? 'you'
          : typeof name === 'string'
            ? oneLine(name, 60)
            : 'the person who signed in';
  return `Nothing changed: agents still act as ${who}.`;
}

/** Whether the server turned away the sign-in a connection holds. */
export function isRefusedSignIn({ actsAs, health }: ConnectionHealthFacts): boolean {
  return actsAs !== null && health === 'needs_reconnect';
}

/** A signed-in connection's health, said for what it signs in with rather than a key. */
export function signInHealthWords(
  { health, actsAs, reconnectReason }: ConnectionHealthFacts,
  place: McpHealthPlace,
): string | null {
  const manages = place === 'servers' || place === 'servers-no-relay';
  if (actsAs === null && health !== 'needs_reconnect') {
    return manages ? 'Choose who agents act as.' : 'An owner or admin chooses who agents act as.';
  }
  if (health === 'refused') {
    return manages
      ? 'The server turned this sign-in away, does not speak MCP at this address, or listed too much to read. Press Check to try again, or Sign in again with another account; the service’s admin may have to allow Consola first.'
      : 'The server turned this sign-in away, or its tools could not be read. Ask an owner or admin to check it.';
  }
  if (health !== 'needs_reconnect') return null;
  const why =
    reconnectReason === 'person_left'
      ? 'The person this connection acted as left the workspace.'
      : 'Its sign-in ended or the server refused it.';
  if (!manages) return `${why} An owner or admin signs it in again.`;
  if (actsAs === null) return `${why} Choose who agents act as now.`;
  return `${why} Press ${signInActionLabel(actsAs)} to connect it. If the server refuses it again, its admin may have to allow Consola first.`;
}

/** A service account's health, said for its client ID and secret. */
export function serviceAccountHealthWords(
  { health, reconnectReason, serviceAccount }: ConnectionHealthFacts,
  place: McpHealthPlace,
): string | null {
  const manages = place === 'servers' || place === 'servers-no-relay';
  const again =
    place === 'factory'
      ? `An owner or admin can enter them again in ${MCPS_PLACE}.`
      : 'Ask an owner or admin to enter them again.';
  if (health === 'needs_reconnect') {
    const why =
      reconnectReason === 'credentials_refused'
        ? 'The service refused its client ID and secret, or the token they gave.'
        : 'It needs its client ID and secret again.';
    return `${why} ${manages ? `Press ${ENTER_CREDENTIALS}.` : again}`;
  }
  if (health === 'unreachable') {
    const who =
      reconnectReason === 'token_unreachable' && serviceAccount !== null
        ? `${serviceAccount.tokenHost}, where its secret goes, did not answer, so the server was not asked.`
        : 'The server did not answer.';
    const fix =
      place === 'servers'
        ? 'Press Check to try again.'
        : place === 'servers-no-relay'
          ? 'Check its address with Edit.'
          : place === 'factory'
            ? `An owner or admin can check it in ${MCPS_PLACE}.`
            : 'Ask an owner or admin to check it.';
    return `${who} ${fix}`;
  }
  if (health !== 'refused') return null;
  return manages
    ? 'The server refused this service account, does not speak MCP at this address, or listed too much to read. Check what the account may reach, then press Check.'
    : 'The server refused this service account, or its tools could not be read. Ask an owner or admin to check it.';
}

/** What the page says when a sign-in could not start, or what to do about it. */
export function signInStartWords(
  answer:
    | McpFailure
    | { kind: 'no-sign-in'; reason: NoSignInReason }
    | { kind: 'registration-refused'; reason: RegistrationRefusal }
    | { kind: 'address-changed' }
    | { kind: 'sign-in-moved' }
    | { kind: 'connection-changed' }
    | { kind: 'too-many' }
    | { kind: 'unsafe-address' },
): string {
  switch (answer.kind) {
    case 'no-sign-in':
      return signInOffWords(answer.reason, 'This server');
    case 'address-changed':
      return ADDRESS_CHANGED;
    case 'connection-changed':
      return 'Someone else changed who it acts as meanwhile, so you weren’t sent to sign in.';
    case 'sign-in-moved':
      return 'This server now signs people in somewhere else than you were told, so you weren’t sent there. Look at where, then try again.';
    case 'too-many':
      return 'You started too many sign-ins in the last ten minutes. Wait a few minutes, then try again.';
    case 'registration-refused':
      return answer.reason === 'redirect'
        ? 'The service won’t send people back to this Consola’s address, so you can’t sign in from here. Open Consola at a public https address, or use a service account.'
        : 'The service refused to register Consola as an app, so you can’t sign in. Use a service account instead.';
    case 'unsafe-address':
      return 'The service answered a sign-in page that isn’t public https, so Consola won’t send you there.';
    default:
      return messagesForMcpAnswer(answer);
  }
}

/** Said when a connection moved while the person was choosing: nothing went anywhere. */
const ADDRESS_CHANGED = 'This connection’s address changed meanwhile, so nothing was sent.';

/** Why the credentials just typed changed nothing. */
export function credentialsWords(
  answer:
    | McpFailure
    | { kind: 'check-failed'; reason: CheckFailure }
    | { kind: 'address-changed' }
    | { kind: 'connection-changed' }
    | { kind: 'token-host-moved' }
    | { kind: 'other-site' }
    | { kind: 'too-many' }
    | { kind: 'no-client-secret'; reason: NoClientSecretReason },
  { url, method, tokenHost }: { url: string; method: ServiceMethod; tokenHost: string | null },
): string {
  switch (answer.kind) {
    case 'check-failed':
      return checkFailedWords(answer.reason, hostOf(url), method, tokenHost ?? 'the service');
    case 'address-changed':
      return ADDRESS_CHANGED;
    case 'connection-changed':
      return 'Someone else changed who it acts as meanwhile, so nothing of yours was saved. What you typed was cleared.';
    case 'token-host-moved':
      return 'This server would now have the secret sent somewhere else than you were told, so it wasn’t sent, and what you typed was cleared. Look at where, then enter it again.';
    case 'other-site':
      return 'This server’s secret goes to another site, so it wasn’t sent. Say that you trust it, then try again.';
    case 'too-many':
      return 'You tried too many times in the last ten minutes. Wait a few minutes, then try again.';
    case 'no-client-secret':
      return clientSecretOffWords(answer.reason);
    default:
      return messagesForMcpAnswer(answer);
  }
}

function checkFailedWords(
  reason: CheckFailure,
  host: string,
  method: ServiceMethod,
  tokenHost: string,
): string {
  switch (reason) {
    case 'credentials_refused':
      return `${tokenHost} refused this client ID and secret. Check that you copied both whole, and the scopes.`;
    case 'token_unreachable':
      return `${tokenHost} didn’t answer. Try again in a moment.`;
    case 'unauthorized':
      return method === 'api_key'
        ? `${host} refused this key. Check that you copied all of it, and that the service lets keys in.`
        : `${host} refused this service account. Check that it may use this server.`;
    case 'refused':
      return method === 'api_key'
        ? `${host} answered, but won’t let this key in. Check what it may reach.`
        : `${host} answered, but won’t let this service account in. Check what it may reach.`;
    case 'not_mcp':
      return `${host} answered, but not as an MCP server. Check the address.`;
    case 'too_large':
      return `${host} lists more tools than Consola keeps.`;
    case 'unreachable':
      return `${host} didn’t answer. Try again in a moment.`;
  }
}

/**
 * Whether what was typed may be kept though it was not found to work: it was tried and refused, or a
 * key could not be tried. A client secret needs the relay, which asks the server where it goes.
 */
export function maySaveAnyway(answer: { kind: string }, method: ServiceMethod): boolean {
  if (answer.kind === 'check-failed') return true;
  const noRelay = answer.kind === 'relay-unavailable' || answer.kind === 'relay-not-configured';
  return noRelay && method === 'api_key';
}
export const SAVE_ANYWAY = 'Save it anyway';
/** Beside it: what it uses goes at once, though what is saved was not found to work. */
export function saveAnywayWords(
  connection: Pick<McpConnection, 'auth' | 'actsAs' | 'serviceAccount'>,
  method: ServiceMethod,
  personOf: (personId: string) => string | null | undefined,
): string {
  const works = method === 'api_key' ? 'the key works' : 'the service account works';
  const old = oldWords(connection, personOf);
  return old === null
    ? `Agents can’t use this until ${works}.`
    : `Consola forgets ${old} now, and agents can’t use this until ${works}.`;
}
/** Over why a change of who it acts as came to nothing. */
export const NOTHING_CHANGED = 'Nothing changed';

/** What a connection's health is said from. */
export type ConnectionHealthFacts = Pick<
  McpConnection,
  'auth' | 'actsAs' | 'serviceAccount' | 'health' | 'reconnectReason'
>;

/** A connection's health in words, for what it proves who it is with: a key, or a sign-in. */
export function connectionHealthWords(
  connection: ConnectionHealthFacts,
  place: McpHealthPlace,
): string {
  const own =
    connection.auth === 'oauth'
      ? signInHealthWords(connection, place)
      : connection.auth === 'client_credentials'
        ? serviceAccountHealthWords(connection, place)
        : null;
  return own ?? healthWords(connection.health, place);
}

/** What a connection's state is said from. */
export type ConnectionFacts = ConnectionHealthFacts;

/** A connection's health in a word or two, beside its row, for what it proves who it is with. */
export function connectionHealthLabel(connection: ConnectionFacts): string {
  const { auth, actsAs, health, reconnectReason } = connection;
  if (auth === 'client_credentials') {
    if (health === 'needs_reconnect' && reconnectReason === 'credentials_refused') {
      return 'Credentials refused';
    }
    return health === 'needs_reconnect' || actsAsNoOne(connection)
      ? 'Credentials needed'
      : MCP_HEALTH_LABELS[health];
  }
  if (auth === 'oauth' && actsAs === null) return 'Not signed in';
  if (auth === 'oauth' && health === 'needs_reconnect') return 'Sign in again';
  return MCP_HEALTH_LABELS[health];
}

/** The same as a title over what to do about it, beside the button whose words the label is. */
export function connectionHealthTitle(connection: ConnectionFacts): string {
  const { auth, actsAs, health } = connection;
  return auth === 'oauth' && actsAs !== null && health === 'needs_reconnect'
    ? 'Signed out'
    : connectionHealthLabel(connection);
}

/** How a connection's dot is coloured: works, waits for a person, does not work, or not known. */
export type McpTone = 'good' | 'waits' | 'bad' | 'quiet';

const HEALTH_TONES: Record<McpHealth, McpTone> = {
  ok: 'good',
  unchecked: 'quiet',
  unreachable: 'waits',
  needs_reconnect: 'waits',
  refused: 'bad',
};

/**
 * How a connection stands, beside its name: its health in a word or two, and for one that works,
 * that no factory may use it yet or that its server's tools changed.
 */
export function connectionState(
  connection: ConnectionFacts & Pick<McpConnection, 'tools' | 'grants'>,
  canManage: boolean,
): { tone: McpTone; words: string } {
  const words = connectionHealthLabel(connection);
  if (!isConnected(connection)) {
    const waits = needOf(connection) !== null;
    return { tone: waits ? 'waits' : HEALTH_TONES[connection.health], words };
  }
  if (connection.tools?.changed) return { tone: 'waits', words: `${words} · tools changed` };
  return {
    tone: 'good',
    // A member sees only the grants to the factories they see, so "none" is not theirs to say.
    words:
      canManage && connection.grants.length === 0 ? `${words} · no factory may use it yet` : words,
  };
}

/** What a person has to do before a connection works, or nothing known. */
export function needOf(connection: ConnectionFacts): McpNeed | null {
  const { auth, health } = connection;
  const waits = health === 'needs_reconnect' || actsAsNoOne(connection);
  if (!waits) return null;
  return auth === 'oauth' ? 'sign-in' : auth === 'api_key' ? 'key' : 'credentials';
}

/** The button for it: a connection nobody signed in to yet asks who agents act as first. */
export function needLabel(need: McpNeed, connection: ConnectionFacts): string {
  switch (need) {
    case 'key':
      return ENTER_KEY;
    case 'credentials':
      return ENTER_CREDENTIALS;
    case 'sign-in':
      return actsAsNoOne(connection) ? SET_UP : signInActionLabel(connection.actsAs);
  }
}

/** Whether a connection works as it was last found: only then does a page call it Connected. */
export function isConnected(connection: ConnectionFacts): boolean {
  return connectionHealthLabel(connection) === MCP_HEALTH_LABELS.ok;
}

// Who agents act as.

export const ACT_AS_QUESTION = 'Who should agents act as?';
/** Said when the form is sent with neither chosen. */
export const CHOOSE_ACT_AS = 'Choose who agents should act as.';
export const SERVICE_ACCOUNT = 'Service account';
export const SERVICE_ACCOUNT_LINE =
  'Keeps working when people leave. Reaches only what you give it.';
export const SERVICE_ACCOUNT_TAG = 'Best for shared connections';
export const YOU = 'You';
export const YOU_LINE = 'Agents act as you, with your access.';
export const USE_SERVICE_ACCOUNT = 'Use a service account';

export const METHOD_WORDS: Record<ServiceMethod, string> = {
  api_key: 'API key',
  client_credentials: 'Client ID and secret',
};
export const METHOD_LEGEND = 'How the service account connects';

/** Said under a key: a pasted key is never called a service account's. */
export const KEY_ACTS_AS = 'Agents act as whoever this key belongs to.';
export const HOW_TO_GET = 'How to get one';
export const CLIENT_ID_LABEL = 'Client ID';
export const CLIENT_SECRET_LABEL = 'Client secret';
export const API_KEY_LABEL = 'API key';
export const SCOPES_LABEL = 'Scopes';
export const SCOPES_HINT = 'Leave empty unless the service asks for them. One space between each.';

/** Where a secret goes: the one host it is sent to. */
export function whereSecretGoes(host: string): string {
  return `Sealed, and sent only to ${host}.`;
}

/** Over how a key is sent, folded away: the header it goes in, where it is not the usual one. */
export function howSentWords({ header, scheme }: KeyHeader): string {
  const named = header.trim();
  return headerChoiceOf({ header, scheme }) === 'other' && named !== ''
    ? `Sent in ${oneLine(named, 64)}`
    : 'How it is sent';
}

/** What a sentence calls a server: its vendor where the host is the vendor's, else that host. */
export function serverNameOf(url: string): string {
  const brand = brandOfMcp(url);
  if (brand !== null) return brand.name;
  try {
    return new URL(url).host;
  } catch {
    return 'This server';
  }
}

/** Why You is off, at a server whose sign-in Consola can't use. */
export function signInOffWords(reason: NoSignInReason, name: string): string {
  switch (reason) {
    case 'no_sign_in':
      return `${name} has no sign-in Consola can use.`;
    case 'resource_mismatch':
      return 'Its sign-in names another server, so Consola won’t use it.';
    case 'issuer_mismatch':
      return 'Its sign-in names another service than it points to, so Consola won’t use it.';
    case 'no_pkce':
      return 'Its sign-in doesn’t protect its codes (PKCE), so Consola won’t use it.';
    case 'unsupported':
      return 'Its sign-in isn’t one Consola can use.';
    case 'unsafe_address':
      return 'Its sign-in page isn’t at a public https address, so Consola won’t use it.';
    case 'unreachable':
      return `${name} didn’t answer, so Consola can’t tell whether you can sign in.`;
    case 'no_client':
      return 'Only apps it already knows may sign in, and Consola isn’t one of them.';
    case 'needs_public_address':
      return 'It signs in only apps at a public https address, and this Consola isn’t at one.';
  }
}

/** Why the client ID and secret are off: the server's answer, or that it could not be asked. */
export function clientSecretOffWords(why: NoClientSecretReason | 'unknown'): string {
  switch (why) {
    case 'not_offered':
    case 'no_sign_in':
      return 'This server takes no client ID and secret.';
    case 'unreachable':
      return 'This server didn’t answer, so Consola can’t tell whether it takes these.';
    case 'unknown':
      return 'Not known for this server.';
    default:
      return 'This server’s way of taking these isn’t one Consola can use safely.';
  }
}

/** Why You is off where the server could not be asked; what to do is said under the cards. */
export const SIGN_IN_NOT_KNOWN = 'Consola couldn’t ask this server whether you can sign in.';
/** On You, before there is a whole address to ask. */
export const SIGN_IN_AFTER_ADDRESS = 'Enter the address to see whether you can sign in.';
/** For a screen reader, while the server is asked. */
export const ASKING_WAYS = 'Asking the server what it takes…';
/** For a screen reader, once it answered that both can be used. */
export const BOTH_WAYS = 'You can use a service account, or sign in.';

/** The service recommends a client ID and secret. */
export function recommendsWords(name: string): string {
  return `${name} recommends this.`;
}

/** How a service account gets what it needs at a well-known service, told by the server's address. */
export function howToGetOf(url: string, method: ServiceMethod): ServiceAccountGuide | null {
  return serviceOf(url)?.serviceAccount.guides[method] ?? null;
}

/** Who keeps their access when who it acts as changes; null where none has any. */
export function accessKeptWords(
  grants: McpConnection['grants'],
  nameOf: (factoryId: string) => string,
): string | null {
  const names = grants.map(({ factoryId }) => nameOf(factoryId)).sort((a, b) => a.localeCompare(b));
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} keeps its access.`;
  if (names.length === 2) return `${names[0]} and ${names[1]} keep their access.`;
  return `All ${names.length} factories keep their access.`;
}

/** What a connection uses now, as a sentence that forgets it says; null where it uses nothing. */
function oldWords(
  connection: Pick<McpConnection, 'auth' | 'actsAs' | 'serviceAccount'>,
  personOf: (personId: string) => string | null | undefined,
): string | null {
  if (actsAsNoOne(connection)) return null;
  const { auth, actsAs } = connection;
  if (auth !== 'oauth') return `its old ${HELD_WORDS[auth]}`;
  const name = actsAs === null ? null : personOf(actsAs);
  return typeof name === 'string' ? `${oneLine(name, 60)}’s sign-in` : 'the sign-in it has';
}

/** What happens to what it used before, when it acts as `to` instead; null where it used nothing. */
export function oldCredentialWords(
  connection: Pick<McpConnection, 'auth' | 'actsAs' | 'serviceAccount'>,
  to: ActAs,
  personOf: (personId: string) => string | null | undefined,
): string | null {
  const old = oldWords(connection, personOf);
  if (old === null) return null;
  return to === 'person'
    ? `Once your sign-in works, Consola forgets ${old}.`
    : `Once this works, Consola forgets ${old}.`;
}

/** Who a connection acts as now, and how it proves it. */
export type ActsAsIdentity = {
  kind: 'person' | 'service_account' | 'key' | 'no-one';
  name: string;
  how: string;
};

export function actsAsIdentity(
  connection: Pick<
    McpConnection,
    'auth' | 'actsAs' | 'serviceAccount' | 'header' | 'scheme' | 'reconnectReason'
  >,
  personOf: (personId: string) => string | null | undefined,
): ActsAsIdentity {
  const { auth, actsAs, serviceAccount, header, scheme, reconnectReason } = connection;
  if (auth === 'api_key') {
    return { kind: 'key', name: 'Whoever its key belongs to', how: keyFact(header, scheme) };
  }
  if (auth === 'client_credentials') {
    return serviceAccount === null
      ? {
          kind: 'no-one',
          name: 'No one now',
          how: 'Consola no longer holds who it acted as.',
        }
      : {
          kind: 'service_account',
          name: 'A service account',
          how: `Its secret goes only to ${serviceAccount.tokenHost}`,
        };
  }
  if (actsAs === null) {
    return {
      kind: 'no-one',
      name: reconnectReason === 'person_left' ? 'No one now' : 'No one yet',
      how:
        reconnectReason === 'person_left'
          ? 'The person it acted as left the workspace.'
          : 'Agents can’t use it until they act as someone.',
    };
  }
  const name = personOf(actsAs);
  return {
    kind: 'person',
    name:
      name === undefined
        ? 'The person who signed in'
        : (name ?? 'Someone no longer in this workspace'),
    how: 'Their own sign-in',
  };
}

/** Said when a check could not get a service account's token. */
export function checkUnansweredWords({
  serviceAccount,
}: Pick<McpConnection, 'serviceAccount'>): string {
  const host = serviceAccount?.tokenHost ?? 'The address its token comes from';
  return `${host} didn’t answer, so the server wasn’t asked and nothing changed. Try again in a moment.`;
}

/** Why a connection that acts as someone does not work, beside the button that puts it right. */
export function needWhy(need: McpNeed, connection: ConnectionFacts): string {
  switch (need) {
    case 'sign-in':
      return 'This sign-in ended, or the server refused it. Its admin may have to allow Consola first.';
    case 'key':
      return 'Consola can no longer read its key.';
    case 'credentials':
      return connection.reconnectReason === 'credentials_refused'
        ? 'The service refused its client ID and secret, or the token they gave.'
        : 'It needs its client ID and secret again.';
  }
}

/** In a connection's drawer, over who it acts as. */
export const ACTS_AS_TITLE = 'Acts as';
export const CHANGE_ACTS_AS = 'Change';
export const SIGN_IN = 'Sign in';
/** What a member reads on a connection that acts as no one. */
export const ASK_WHO = 'Ask an owner or admin to choose who agents act as.';
/** Said once credentials that did not work were saved all the same. */
export const SAVED_ANYWAY = 'Saved. Press Check once it should work.';
/** Beside a connection that acts as a person: with the button that does it. */
export const SERVICE_ACCOUNT_STAYS = 'A service account keeps working when people leave.';
/** What a service account's client ID is, as a fact. */
export const CLIENT_ID_FACT = 'Client ID';

/** Said once who it acts as changed. */
export function actsNowWords(auth: McpConnection['auth']): string {
  switch (auth) {
    case 'oauth':
      return 'Agents now act as you.';
    case 'client_credentials':
      return 'Agents now act as the service account.';
    case 'api_key':
      return 'Agents now act as whoever the key belongs to.';
  }
}

/** The main button of the question: what pressing it does. */
export function submitWords({
  actAs,
  method,
  url,
  adding,
}: {
  actAs: ActAs | null;
  method: ServiceMethod;
  url: string;
  /** A new connection, rather than one that changes who it acts as. */
  adding: boolean;
}): string {
  if (actAs === 'person') return signInWithLabel(url);
  if (adding || actAs === null) return adding ? 'Connect' : 'Change';
  return method === 'api_key' ? 'Use this key' : 'Use this service account';
}

// The MCPs page's rows.

export const MANAGE = 'Manage';
export const ENTER_KEY = 'Enter key';
export const ENTER_CREDENTIALS = 'Enter credentials';
export const SET_UP = 'Set up';

/** Why a server a plugin names can't be connected, in a word or two; its drawer says it whole. */
export function cannotConnectLabel(
  state: Exclude<PluginServerState, { kind: 'connected' | 'connectable' }>,
): string {
  switch (state.kind) {
    case 'stdio':
      return 'Runs on a computer, not in the cloud';
    case 'sse':
      return 'Uses SSE, which Consola can’t connect to';
    case 'incomplete':
      return 'Its plugin gives no address';
    case 'address':
      return 'Its address isn’t https';
  }
}

/** "From the Jira plugin", or "From the Atlassian and Jira plugins", each once. */
export function fromPluginsWords(plugins: readonly string[]): string {
  const names = [...new Set(plugins)].map((plugin) => oneLine(plugin, 60));
  const [last] = names.slice(-1);
  if (names.length < 2) return `From the ${last ?? ''} plugin`;
  return `From the ${names.slice(0, -1).join(', ')} and ${last} plugins`;
}

/** The one line of a server that is not added: the plugins that name it, or what it is for. */
export function availableLine(mcp: AvailableMcp): string {
  return mcp.kind === 'service'
    ? mcp.service.what
    : fromPluginsWords(mcp.rows.map((row) => row.plugin));
}

/** What a server that is not added is called. */
export function availableName(mcp: AvailableMcp): string {
  return mcp.kind === 'service' ? mcp.service.name : oneLine(mcp.row.name);
}

/** What a search found, for a screen reader. */
export function mcpsFoundWords(count: number): string {
  return count === 0 ? 'No MCP found' : `${plural(count, 'MCP')} found`;
}

/** Said when a search keeps nothing. */
export function noMcpMatches(query: string): string {
  return `No MCP matches “${oneLine(query, 80)}”.`;
}

/** Said when an address names an MCP that is not there. */
export const MCP_GONE_TITLE = 'That MCP isn’t here';
export const MCP_GONE = 'It was removed, or it isn’t shared with you.';

/** Said when the connections could not be read. */
export const MCPS_UNREAD_TITLE = 'The connections couldn’t be read';

/** How a connection stands just after its server refused the person's new sign-in. */
export const REFUSED_JUST_NOW = 'Refused by the server';

const SERVER_REFUSED_TITLE = 'You signed in, but the server refused it';

/** How a sign-in the API sent the person back from ended, as its notice's title. */
export function signInResultTitle(
  result: McpSignInResult | 'unknown',
  connection: ConnectionHealthFacts | null = null,
): string {
  if (result === 'server_refused') return SERVER_REFUSED_TITLE;
  if (result === 'server_unchecked') return 'You signed in, but Consola couldn’t try it';
  if (result !== 'connected') return 'The sign-in didn’t finish';
  return connection !== null && isRefusedSignIn(connection) ? SERVER_REFUSED_TITLE : 'Signed in';
}

// One MCP, in its drawer.

export const ABOUT_TITLE = 'About';
/** Before a plugin's own words of what a server is, which are nobody else's. */
export function pluginSaysWords(plugin: string): string {
  return `The ${plugin} plugin says:`;
}
export const TOOLS_TITLE = 'Tools';
export const WHO_TITLE = 'Who may use it';
export const READ_TOOLS = 'Read-only';
export const WRITE_TOOLS = 'Can change things';
export const NO_TOOLS = 'The server lists no tools.';
export const TOOLS_AFTER_CONNECT = 'Connect to see its tools.';
export const TOOLS_AFTER_ACTS_AS = 'Its tools are read once agents can act as someone.';
export const TOOLS_NOT_READ = 'Its tools haven’t been read yet.';
export function noFactoryWords(canManage: boolean): string {
  return canManage ? NOT_GRANTED_HINT : 'None of the factories you see may use it.';
}

/** What it takes for an agent to use a connection, and a server once it is one. */
export function howAgentsUse(name: string): string {
  return `An agent uses it when its factory is listed here and its file names \`${name}\`.`;
}
export const HOW_ONCE_CONNECTED =
  'Once it is connected, an agent uses it when its factory is granted it and its file names it.';

/** "Read 4 minutes ago", for when a check read the tools. */
export function toolsReadAt(ago: string | null): string {
  return ago === null ? 'Read by the last check.' : `Read ${ago}.`;
}

/** How many tools are shown before the rest are asked for. */
export const TOOLS_SHOWN = 24;

/** Over why something pressed in the drawer came to nothing. */
export const CHECK_FAILED = 'It couldn’t be checked';
export const SIGN_IN_FAILED = 'The sign-in couldn’t start';
/** The page the person left for has not opened, some seconds after. */
export const SIGN_IN_NOT_OPENED = 'The sign-in page hasn’t opened';
export const SIGN_IN_NOT_OPENED_HINT = 'Wait a little longer, or try again.';
/** A connection just added, whose sign-in page did not open, or which the person came back from. */
export const ADDED_NOT_SIGNED_IN =
  'The sign-in didn’t finish. The connection is added, so you can sign in to it from its page.';
export const REMOVE_FAILED = 'It couldn’t be removed';

/** What to weigh before connecting a server. */
export const TRUST_TITLE = 'Before you connect';
export function trustServerWords(host: string | null): string {
  const who = host === null ? 'whoever runs it' : `whoever runs ${oneLine(host, 120)}`;
  return `Consola doesn’t run or check this server. Agents read what its tools answer, and may change things there. Connect it only if you trust ${who}.`;
}

/** Why a server can't be connected, over its reason. */
export const CANNOT_TITLE = 'Can’t be connected';
/** Over who to ask, for a member. */
export const NOT_CONNECTED_TITLE = 'Not connected yet';

function keyFact(header: string, scheme: McpConnection['scheme']): string {
  return scheme === 'bearer' && header === 'authorization'
    ? 'API key, as a Bearer token'
    : `API key, in ${oneLine(header, 80)}`;
}

/** Who agents could act as at a server that is not added. */
export const AVAILABLE_ACTS_AS = 'A service account, or a person';

/** The key a plugin says its server takes, or null where it says none. */
export function availableKeyFact(mcp: AvailableMcp): string | null {
  if (mcp.kind === 'service') return null;
  const key = serverKey(mcp.row);
  switch (key.kind) {
    case 'header':
      return keyFact(key.header, key.scheme);
    case 'many':
      return `API keys, in ${key.headers.map((header) => oneLine(header, 60)).join(', ')}`;
    case 'unsaid':
      return null;
  }
}

/** How a server is reached, as a fact. */
export const TRANSPORT_WORDS: Record<McpRow['transport'], string> = {
  http: 'HTTP',
  sse: 'SSE',
  stdio: 'A program',
  incomplete: 'Not said',
};
