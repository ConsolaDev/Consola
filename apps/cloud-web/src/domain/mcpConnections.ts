import { MCP_SERVER_NAME_PATTERN } from '@consola/factory-spec';
import type { components, paths } from './apiContract';
import { keyProblem, NO_SECRETS, secretProblems } from './mcpActAs';
import type { ActAs, Secrets, ServiceMethod, Ways } from './mcpActAs';
import { hasPlaceholder, placeholdersIn } from './placeholders';
import type { Refusal } from './refusal';

/**
 * MCP connections as the web app sees them (CON-228): the remote servers an owner or admin
 * connects by address and API key, for the workspace or for one factory. The API is the authority
 * on every rule here and never answers a key. The page keeps its own copy of the draft's rules, to
 * say what is wrong before sending, and leaves the API to decide what it cannot know (whether a
 * loopback address is allowed on this server).
 */

/**
 * The MCPs page, a page of the dashboard listed by Customize (`#/mcps`): where the workspace's
 * MCP connections are added, checked, edited, granted and removed. An id never changes once a link
 * may hold it.
 */
export const MCPS_SECTION_ID = 'mcps';

export type McpConnection = components['schemas']['McpConnection'];
export type McpConnections = components['schemas']['McpConnections'];
export type FactoryMcpConnections = components['schemas']['FactoryMcpConnections'];
export type McpGrant = components['schemas']['McpGrant'];
export type McpOwner = components['schemas']['McpOwner'];

/** Whose a connection is: the whole workspace, or one factory. */
export type Owner = McpOwner;
export type McpHealth = McpConnection['health'];
export type McpAccess = McpGrant['access'];
export type McpScheme = McpConnection['scheme'];
/**
 * How a connection proves who it is, and so who it acts as: an API key, a service account's client
 * ID and secret, or a person's sign-in at the service.
 */
export type McpAuth = McpConnection['auth'];
/** The ways a server may be connected, as the API answered them. */
export type McpSignInOptions = components['schemas']['McpSignInOptions'];
/** Why a server offers no sign-in Consola can use. */
export type NoSignInReason = Extract<McpSignInOptions, { offered: false }>['reason'];
/** Whether a server takes a service account's client ID and secret, and where the secret goes. */
export type ClientSecretOption = McpSignInOptions['clientCredentials'];
/** Why a server takes no client ID and secret. */
export type NoClientSecretReason = Extract<ClientSecretOption, { offered: false }>['reason'];
/** What is known of an API key at a server: the header it goes in, and whose it is. */
export type KeyOption = McpSignInOptions['apiKey'];
/** Why credentials just typed could not be used, so that nothing was changed. */
export type CheckFailure = Extract<
  paths['/api/mcp-connections/{connectionId}/credentials']['put']['responses'][409]['content']['application/json'],
  { error: 'check_failed' }
>['reason'];
/** Why a service would not register Consola: where it would send people back, or anything else. */
export type RegistrationRefusal = 'redirect' | 'other';
export type McpTools = NonNullable<McpConnection['tools']>;

/**
 * Whose account a sign-in is to, and which server will use it: what a person is shown before they
 * leave for the service. `sameSite` is the API's word on whether the two hosts are one site.
 */
export type SignInTo = { url: string; signInHost: string; sameSite: boolean };

/**
 * What the Add and Edit dialog holds. A blank `header` means the API's default. Only an API key
 * takes a header: a sign-in's and a service account's token goes as `Authorization: Bearer`. A
 * client secret goes to `tokenHost` alone, the host the person was shown.
 */
export type McpDraft = Secrets & {
  name: string;
  displayName: string;
  url: string;
  header: string;
  scheme: McpScheme;
  auth: McpAuth;
  tokenHost: string;
  /** The person's word that `tokenHost` may have the secret though it is another site. */
  acceptsOtherSite: boolean;
  owner: Owner;
  grants: Array<{ factoryId: string; access: McpAccess }>;
};

/** What an edit may change. Anything left out, or a key left empty, stays as it is. */
export type McpChange = Partial<
  Pick<McpDraft, 'displayName' | 'url' | 'header' | 'scheme' | 'apiKey'>
>;

export type McpProblems = Partial<Record<keyof McpDraft | 'form', string>>;

/** Every way a call for connections comes to nothing but the caller's refusals. */
export type McpFailure =
  | Refusal
  | { kind: 'not-allowed' }
  | { kind: 'not-found' }
  | { kind: 'not-configured' }
  | { kind: 'relay-not-configured' }
  | { kind: 'relay-unavailable' }
  | { kind: 'name-taken' };

const MAX_URL_CHARS = 2048;
const MAX_DISPLAY_NAME_CHARS = 100;
const HEADER_PATTERN = /^[a-z0-9-]{1,64}$/;
const IPV4_PATTERN = /^\d{1,3}(\.\d{1,3}){3}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);
/** The headers the relay sets itself (`apps/relay`'s `isCredentialHeaders`), as the API's rules. */
const OWN_HEADERS = new Set([
  'host',
  'content-length',
  'content-type',
  'accept',
  'cookie',
  'connection',
  'transfer-encoding',
  'mcp-session-id',
  'mcp-protocol-version',
  'last-event-id',
]);

/** "Replace `${REGION}` with your own value.", for an address a plugin left parts of to fill in. */
export function fillInWords(url: string): string | null {
  if (!hasPlaceholder(url)) return null;
  const names = placeholdersIn(url).map((name) => `\`\${${name}}\``);
  if (names.length === 0) return 'Finish the part that starts with `${`.';
  if (names.length === 1) return `Replace ${names[0]} with your own value.`;
  return `Replace ${names.slice(0, -1).join(', ')} and ${names.at(-1)} with your own values.`;
}

function urlProblem(url: string): string | null {
  const unfilled = fillInWords(url);
  if (unfilled !== null) return unfilled;
  if (url.length > MAX_URL_CHARS) return `Use an address of at most ${MAX_URL_CHARS} characters.`;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'Enter the server’s address, like `https://mcp.example.com/mcp`.';
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return 'Leave the user and password out of the address; the key goes in its own field.';
  }
  const host = parsed.hostname;
  const loopback = LOOPBACK_HOSTS.has(host);
  if (parsed.protocol === 'http:') return loopback ? null : 'Use an `https` address.';
  if (parsed.protocol !== 'https:') return 'Use an `https` address.';
  if ((host.startsWith('[') || IPV4_PATTERN.test(host)) && !loopback) {
    return 'Use the server’s host name, not an IP address.';
  }
  return null;
}

function headerProblem(header: string): string | null {
  const lower = header.toLowerCase();
  if (!HEADER_PATTERN.test(lower)) {
    return 'Use letters, digits and dashes only, at most 64 characters.';
  }
  if (OWN_HEADERS.has(lower) || lower.startsWith('proxy-')) {
    return `Consola sets \`${lower}\` itself: name another header.`;
  }
  return null;
}

/**
 * Whether a name is one of Consola's own servers', which no connection may take: the API's rule
 * (`@consola/runner-protocol`'s `isOwnServerName`, which this app may not import), the API's word
 * deciding.
 */
export function isOwnServerName(name: string): boolean {
  return (
    ['consola', 't3-code', 't3code'].includes(name) ||
    name.startsWith('consola-') ||
    name.startsWith('t3-code-')
  );
}

/**
 * What is wrong with a draft, by field, as the API's rules would say. A connection's name stays
 * once added, so an edit does not check it, and an edit's key may be empty: it keeps the key.
 */
export function checkMcpDraft(draft: McpDraft, editing: boolean): McpProblems {
  const problems: McpProblems = {};
  if (!editing) {
    if (!MCP_SERVER_NAME_PATTERN.test(draft.name)) {
      problems.name =
        'Use lowercase letters, digits and dashes, starting with a letter, e.g. slack.';
    } else if (isOwnServerName(draft.name)) {
      problems.name = `\`${draft.name}\` is Consola’s own tools; name this server something else.`;
    }
  }
  const display = draft.displayName.trim();
  if (display === '') problems.displayName = 'Give the connection a name.';
  else if (display.length > MAX_DISPLAY_NAME_CHARS) {
    problems.displayName = `Use a name of at most ${MAX_DISPLAY_NAME_CHARS} characters.`;
  }
  const url = urlProblem(draft.url);
  if (url !== null) problems.url = url;
  // A connection that signs in takes no key and no header: the form shows neither. Nor does an edit
  // of a service account: its credentials are changed where who it acts as is.
  if (draft.auth === 'oauth' || (editing && draft.auth === 'client_credentials')) return problems;
  if (draft.auth === 'client_credentials') {
    return { ...problems, ...secretProblems('client_credentials', draft) };
  }
  if (draft.header.trim() !== '') {
    const header = headerProblem(draft.header.trim());
    if (header !== null) problems.header = header;
  }
  const key = editing
    ? keyProblem(draft.apiKey)
    : (secretProblems('api_key', draft).apiKey ?? null);
  if (key !== null) problems.apiKey = key;
  return problems;
}

/**
 * What an edit changes: the draft's fields that differ from the connection, and a key only when
 * one was typed. A blank header means the API's default, `authorization`. An empty change is
 * sent as nothing, so the page cannot make the API check the server again by accident.
 */
export function changesOf(connection: McpConnection, draft: McpDraft): McpChange {
  const change: McpChange = {};
  if (draft.displayName.trim() !== connection.displayName) {
    change.displayName = draft.displayName.trim();
  }
  if (draft.url !== connection.url) change.url = draft.url;
  // A header and a key are an API key's alone: an edit of any other changes neither.
  if (connection.auth !== 'api_key') return change;
  const header = draft.header.trim().toLowerCase() || 'authorization';
  if (header !== connection.header) change.header = header;
  if (draft.scheme !== connection.scheme) change.scheme = draft.scheme;
  if (draft.apiKey !== '') change.apiKey = draft.apiKey;
  return change;
}

/** A factory as the pages name it: its id and its name. */
export type FactoryName = { id: string; name: string };

/**
 * What a new connection's form starts with when something else says where the server is, such as a
 * plugin: its name, address and how its key is sent (never the key), and what the dialog says of
 * it: lines under its title (`notes`), and what the key is (`keyHint`). `template` is the address
 * as the plugin writes it, which the person's is held to. `id` tells one start from another.
 */
export type McpStart = {
  id: string;
  draft: Pick<McpDraft, 'displayName' | 'name' | 'url' | 'header' | 'scheme'>;
  template: string | null;
  keyHint: string | null;
  notes: string[];
};

/** A new connection's form: nothing typed, the key in `Authorization: Bearer`, read for its own. */
export function newMcpDraft(owner: Owner, start?: McpStart): McpDraft {
  return {
    name: '',
    displayName: '',
    url: '',
    header: '',
    scheme: 'bearer',
    auth: 'api_key',
    ...NO_SECRETS,
    tokenHost: '',
    acceptsOtherSite: false,
    owner,
    grants: owner.kind === 'factory' ? [{ factoryId: owner.factoryId, access: 'read' }] : [],
    ...start?.draft,
  };
}

/**
 * The form an edit starts from: the connection as it is, with no key (an empty key keeps it) and
 * the default header left blank, so `changesOf` finds nothing until the person changes something.
 */
export function draftOf(connection: McpConnection): McpDraft {
  const bearer = connection.header === 'authorization' && connection.scheme === 'bearer';
  return {
    name: connection.name,
    displayName: connection.displayName,
    url: connection.url,
    header: bearer ? '' : connection.header,
    scheme: connection.scheme,
    auth: connection.auth,
    ...NO_SECRETS,
    tokenHost: '',
    acceptsOtherSite: false,
    owner: connection.owner,
    grants: connection.grants.map((grant) => ({ ...grant })),
  };
}

const NAME_MAX = 64;

/**
 * A name for files, from the name shown: lowercase words joined by dashes, starting with a letter,
 * at most 64 characters, as `MCP_SERVER_NAME_PATTERN` takes it; nothing when there is none to make
 * (or only `consola`, which is Consola's own).
 */
export function suggestMcpName(displayName: string): string {
  const name = displayName
    .toLowerCase()
    .normalize('NFKD')
    .replaceAll(/\p{M}/gu, '')
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '')
    .join('-')
    .replace(/^[^a-z]+/, '')
    .slice(0, NAME_MAX)
    .replace(/-+$/, '');
  return isOwnServerName(name) ? '' : name;
}

/** The header a key goes in, blank for the API's default, and how. */
export type KeyHeader = Pick<McpDraft, 'header' | 'scheme'>;

/** How the key is sent: `Authorization: Bearer <key>`, or in another header. */
export type HeaderChoice = 'bearer' | 'other';

export function headerChoiceOf(draft: KeyHeader): HeaderChoice {
  const header = draft.header.trim().toLowerCase();
  return (header === '' || header === 'authorization') && draft.scheme === 'bearer'
    ? 'bearer'
    : 'other';
}

/**
 * The form with the key sent another way. Bearer is the API's default header; another header
 * carries the key as it is, under the name the person types (kept when it is already that).
 */
export function withHeaderChoice<Held extends KeyHeader>(draft: Held, choice: HeaderChoice): Held {
  if (choice === 'bearer') return { ...draft, header: '', scheme: 'bearer' };
  if (headerChoiceOf(draft) === 'other') return draft;
  return { ...draft, header: '', scheme: 'raw' };
}

/** What is wrong with how a key is sent: the API's rules, and a header to name. */
export function keyHeaderProblem(held: KeyHeader): string | null {
  const header = held.header.trim();
  if (header !== '') return headerProblem(header);
  return headerChoiceOf(held) === 'other'
    ? 'Name the header the key goes in, like `x-api-key`.'
    : null;
}

/** The header the service's own keys go in, where it is known and the person named none. */
export function withKeyOption<Held extends KeyHeader>(held: Held, option: KeyOption): Held {
  const usual = option.header === 'authorization' && option.scheme === 'bearer';
  if (usual || held.header !== '' || held.scheme !== 'bearer') return held;
  return { ...held, header: option.header, scheme: option.scheme };
}

/**
 * What the dialog says is wrong before sending: the API's rules (`checkMcpDraft`), and a header
 * to name when the key goes in another one.
 * `was` is an edit's address as it stands: another one needs the key again, which it was never given.
 */
export function mcpFormProblems(draft: McpDraft, editing: boolean, was?: string): McpProblems {
  const problems = checkMcpDraft(draft, editing);
  if (was !== undefined && draft.auth === 'api_key' && draft.apiKey === '' && draft.url !== was) {
    problems.apiKey = 'Enter the key again: the address changed.';
  }
  const header = draft.auth === 'api_key' ? keyHeaderProblem(draft) : null;
  return header === null || problems.header ? problems : { ...problems, header };
}

/** The form with another owner: a workspace connection is granted to none, a factory's own reads. */
export function withOwner(draft: McpDraft, owner: Owner): McpDraft {
  if (owner.kind === 'workspace') return { ...draft, owner, grants: [] };
  return { ...draft, owner, grants: [{ factoryId: owner.factoryId, access: 'read' }] };
}

/** The access a factory has in `grants`, or null when it has none. */
export function accessOf(grants: McpDraft['grants'], factoryId: string): McpAccess | null {
  return grants.find((grant) => grant.factoryId === factoryId)?.access ?? null;
}

/** The form with a factory's access set, in its place, or taken back (`null`). */
export function withAccess(draft: McpDraft, factoryId: string, access: McpAccess | null): McpDraft {
  const held = draft.grants.some((grant) => grant.factoryId === factoryId);
  const grants =
    access === null
      ? draft.grants.filter((grant) => grant.factoryId !== factoryId)
      : held
        ? draft.grants.map((grant) =>
            grant.factoryId === factoryId ? { factoryId, access } : grant,
          )
        : [...draft.grants, { factoryId, access }];
  return { ...draft, grants };
}

/** Whether two sets of grants differ, whatever their order. */
export function grantsChanged(before: McpDraft['grants'], after: McpDraft['grants']): boolean {
  if (before.length !== after.length) return true;
  return before.some((grant) => accessOf(after, grant.factoryId) !== grant.access);
}

/** Whether saving the edit form would change the connection or who may use it. */
export function editChanges(connection: McpConnection, draft: McpDraft): boolean {
  return (
    Object.keys(changesOf(connection, draft)).length > 0 ||
    grantsChanged(connection.grants, draft.grants)
  );
}

/** What a read of the MCPs page answers: the connections, and the factories. */
export type McpRead = {
  answer:
    | { kind: 'loaded'; connections: McpConnections }
    | Exclude<McpFailure, { kind: 'name-taken' }>;
  /** The factories the person sees, which name connections and grants; null when not read. */
  factories: FactoryName[] | null;
};

/**
 * What the page shows: the last read it showed, `stale` when a later quiet read did not answer and
 * the list stayed, and the number of the latest read asked, the only one whose answer is shown.
 */
export type McpList = {
  shown: (McpRead & { stale: boolean }) | null;
  asked: number;
};

export const MCP_LIST_START: McpList = { shown: null, asked: 0 };

/** A read just asked: the list that waits for it, and its number, to answer it with. */
export type McpReadAsked = { list: McpList; asked: number };

/** A read is asked: from now on only its answer is shown, and any read asked before is dropped. */
export function mcpReadAsked(list: McpList): McpReadAsked {
  const asked = list.asked + 1;
  return { list: { ...list, asked }, asked };
}

/**
 * A read answered. It is shown only when it is the latest asked. A quiet read (the page's own,
 * after a change) that found Consola Cloud not answering keeps the list shown, marked `stale`,
 * and the factories' names it could not read again, so a moment's outage never empties the page;
 * a read the person asked for shows what it found.
 */
export function mcpReadAnswered(
  list: McpList,
  asked: number,
  read: McpRead,
  quiet: boolean,
): McpList {
  if (asked !== list.asked) return list;
  const { shown } = list;
  if (quiet && shown?.answer.kind === 'loaded') {
    if (read.answer.kind === 'unavailable') return { ...list, shown: { ...shown, stale: true } };
    if (read.answer.kind === 'loaded' && read.factories === null) {
      return { ...list, shown: { ...read, factories: shown.factories, stale: false } };
    }
  }
  return { ...list, shown: { ...read, stale: false } };
}

/**
 * A connection a Check answered, put in its place at once. A read in flight may have been
 * answered before the check, so it is dropped, and the caller runs the read asked here, which
 * shows the check and anything changed meanwhile (an edit just saved).
 */
export function mcpConnectionChecked(list: McpList, connection: McpConnection): McpReadAsked {
  const { shown } = list;
  const patched: McpList =
    shown?.answer.kind === 'loaded'
      ? {
          ...list,
          shown: {
            ...shown,
            answer: {
              kind: 'loaded',
              connections: {
                ...shown.answer.connections,
                connections: shown.answer.connections.connections.map((c) =>
                  c.connectionId === connection.connectionId ? connection : c,
                ),
              },
            },
          },
        }
      : list;
  return mcpReadAsked(patched);
}

/**
 * The key a dialog is mounted under: a connection's own for Edit, `add` (or the owner it adds
 * for, or what it starts with) for Add, so a new open always mounts a fresh dialog and never
 * reuses a closed one's state.
 */
export function mcpDialogKey(
  mode:
    | {
        kind: 'add';
        owner?: { kind: 'workspace' } | { kind: 'factory'; factoryId: string };
        start?: { id: string };
        service?: string;
      }
    | { kind: 'edit'; connection: { connectionId: string } },
): string {
  if (mode.kind === 'edit') return `edit:${mode.connection.connectionId}`;
  if (mode.start !== undefined) return `add:${mode.start.id}`;
  if (mode.service !== undefined) return `add:service:${mode.service}`;
  return mode.owner?.kind === 'factory' ? `add:${mode.owner.factoryId}` : 'add';
}

/** What the MCP dialog needs of its native `<dialog>`. */
export type ModalDialog = { readonly open: boolean; showModal(): void; close(): void };

/**
 * Opens the dialog, modal, as it mounts, and answers what closes it as it unmounts: the setup and
 * the cleanup of the dialog's effect. `first` is the field that takes the keyboard: a field's own
 * `autoFocus` comes before the dialog opens, when nothing in it can be focused, so the browser would
 * give the keyboard to the first control, Close.
 */
export function openMcpDialog(
  dialog: ModalDialog,
  first: { focus(): void } | null = null,
): () => void {
  if (!dialog.open) dialog.showModal();
  first?.focus();
  return () => dialog.close();
}

/**
 * Whether the dialog's `close` event closes the page's state: only while the dialog is still
 * closed as the event arrives. `close()` queues the event, so the one its own cleanup sends, when
 * React runs the effect, cleans it up and runs it again (StrictMode, in development, and a hot
 * reload), arrives once `openMcpDialog` has opened it again, and must not unmount it. One the
 * browser sends (a second Escape mid-save) arrives with the dialog closed.
 */
export function mcpDialogClosed(dialog: { readonly open: boolean }): boolean {
  return !dialog.open;
}

/**
 * Whether a draft's address is worth asking the API about a sign-in: a whole address the page
 * would send (`checkMcpDraft`'s rule for it), so a half-typed one asks nothing.
 */
export function asksForSignIn(url: string): boolean {
  return url !== '' && urlProblem(url) === null;
}

/** What a server answered of the ways beside a sign-in. */
export type OtherWays = { clientSecret: ClientSecretOption; apiKey: KeyOption };

/**
 * How an address stands in the question of who agents act as: not asked (no whole address yet),
 * being asked, a sign-in offered (with the host of the service's page) or not (and why), each with
 * what it answered of a service account, or not known (the API did not answer, or has no relay,
 * `why`): then an API key can be tried, saying why, and it may be asked again (`mayAskAgain`).
 */
export type SignInOffer =
  | { kind: 'unasked' }
  | { kind: 'asking'; url: string }
  | ({ kind: 'offered' } & SignInTo & OtherWays)
  | ({ kind: 'not-offered'; url: string; reason: NoSignInReason } & OtherWays)
  | { kind: 'unknown'; url: string; why: SignInUnknown };

/** Why a server could not be asked how it is signed in to. */
export type SignInUnknown = McpFailure | { kind: 'invalid'; message: string };

/** What the API answered to how the server at `url` is signed in to, as the dialog holds it. */
export function offerOf(
  url: string,
  answer:
    | ({ kind: 'offered'; signInHost: string; sameSite: boolean } & OtherWays)
    | ({ kind: 'not-offered'; reason: NoSignInReason } & OtherWays)
    | SignInUnknown,
): SignInOffer {
  switch (answer.kind) {
    case 'offered':
    case 'not-offered':
      return { ...answer, url };
    default:
      return { kind: 'unknown', url, why: answer };
  }
}

/** What a server takes beside an API key, from how its address stands. */
export function waysOf(offer: SignInOffer): Ways {
  switch (offer.kind) {
    case 'unasked':
    case 'asking':
      return { signIn: { kind: 'asking' }, clientSecret: { kind: 'asking' } };
    case 'unknown':
      return { signIn: { kind: 'no' }, clientSecret: { kind: 'no' } };
    case 'offered':
    case 'not-offered':
      return {
        signIn: { kind: offer.kind === 'offered' ? 'yes' : 'no' },
        clientSecret: { kind: offer.clientSecret.offered ? 'yes' : 'no' },
      };
  }
}

/** Where a client secret would go and whether that is the server's own site; null where it can't. */
export function tokenTo(offer: SignInOffer): { tokenHost: string; sameSite: boolean } | null {
  if (offer.kind !== 'offered' && offer.kind !== 'not-offered') return null;
  const { clientSecret } = offer;
  return clientSecret.offered
    ? { tokenHost: clientSecret.tokenHost, sameSite: clientSecret.sameSite }
    : null;
}

/** Whether asking the server again could answer otherwise: it, or the relay, did not answer. */
export function mayAskAgain(offer: SignInOffer): boolean {
  return (
    offer.kind === 'unknown' || (offer.kind === 'not-offered' && offer.reason === 'unreachable')
  );
}

/** The offer for the address the draft holds now: an answer for another address is none. */
export function offerFor(offer: SignInOffer, url: string): SignInOffer {
  return offer.kind !== 'unasked' && offer.url === url ? offer : { kind: 'unasked' };
}

/**
 * The form with who it acts as chosen. Signing in drops every secret typed and the header a key went
 * in, so nothing of them is sent or kept. Choosing a key after a sign-in puts back the header a
 * plugin says its key goes in (`start`).
 */
export function withAuth(draft: McpDraft, auth: McpAuth, start?: McpStart): McpDraft {
  if (auth === 'oauth') return { ...draft, ...NO_SECRETS, auth, header: '', scheme: 'bearer' };
  if (draft.auth !== 'oauth' || start === undefined) return { ...draft, auth };
  return { ...draft, auth, header: start.draft.header, scheme: start.draft.scheme };
}

/**
 * Whether the connection is not the one the form was opened on: its address, or who it acts as, was
 * changed meanwhile. Nothing more is sent from that form: it is shown again, as the connection is now.
 */
export function isCrossed({ kind }: { kind: string }): boolean {
  return kind === 'connection-changed' || kind === 'address-changed';
}

/** Whether an answer lets go of the secrets typed: they would go somewhere the person was not shown. */
export function forgetsSecrets(answer: { kind: string }): boolean {
  return isCrossed(answer) || answer.kind === 'token-host-moved';
}

/** Where a client secret would go: to `tokenHost`, for the server at `url`. */
export type SecretTo = { url: string; tokenHost: string; sameSite: boolean };

/** The person's word that a secret may go to another site: for this server and this host alone. */
export type TrustedSite = Pick<SecretTo, 'url' | 'tokenHost'>;

/** Whether the person has to say that a client secret may go to another site than the server's. */
export function needsTrust(method: ServiceMethod, to: Pick<SecretTo, 'sameSite'> | null): boolean {
  return method === 'client_credentials' && to !== null && !to.sameSite;
}

/**
 * Whether what was typed may be sent, by any button: a key always, to the server itself; a client
 * secret only where it is known to go, and to another site only on the person's word for that very
 * server and host.
 */
export function maySend(
  method: ServiceMethod,
  to: SecretTo | null,
  trusted: TrustedSite | null,
): boolean {
  if (method === 'api_key') return true;
  if (to === null) return false;
  if (!needsTrust(method, to)) return true;
  return trusted !== null && trusted.url === to.url && trusted.tokenHost === to.tokenHost;
}

/** How a connection proves who it is, for who it acts as. */
export function authOf(actAs: ActAs, method: ServiceMethod): McpAuth {
  return actAs === 'person' ? 'oauth' : method;
}

/** Whether a check could read anything: not while a connection has nothing to prove who it is with. */
export function mayCheck({
  auth,
  actsAs,
  serviceAccount,
}: Pick<McpConnection, 'auth' | 'actsAs' | 'serviceAccount'>): boolean {
  if (auth === 'client_credentials') return serviceAccount !== null;
  return auth !== 'oauth' || actsAs !== null;
}

/**
 * Whether a connection acts as no one: nobody signed in yet, the person who did left, or its address
 * changed, which forgets a service account's credentials.
 */
export function actsAsNoOne({
  auth,
  actsAs,
  serviceAccount,
}: Pick<McpConnection, 'auth' | 'actsAs' | 'serviceAccount'>): boolean {
  if (auth === 'client_credentials') return serviceAccount === null;
  return auth === 'oauth' && actsAs === null;
}

/** What the question of who agents act as opens on: an answer already, or none. */
export type ActsAsStart = { actAs: ActAs | null; method: ServiceMethod | null };

/** What a person has to do before a connection works. */
export type McpNeed = 'sign-in' | 'key' | 'credentials';

/** What the question opens on for what a connection waits for; acting as no one, on no answer. */
export function startOn(
  need: McpNeed,
  connection: Pick<McpConnection, 'auth' | 'actsAs' | 'serviceAccount'>,
): ActsAsStart {
  switch (need) {
    case 'key':
      return { actAs: 'service_account', method: 'api_key' };
    case 'credentials':
      return { actAs: 'service_account', method: 'client_credentials' };
    case 'sign-in':
      return { actAs: actsAsNoOne(connection) ? null : 'person', method: null };
  }
}

/**
 * How a sign-in's callback ended, as the API sends the page back with it (`?mcp=<result>`): the
 * API's `MCP_SIGN_IN_RESULTS` (`mcpSignIn.ts`, listed in the callback's contract description).
 */
export const MCP_SIGN_IN_RESULTS = [
  'connected',
  'denied',
  'refused',
  'bad_state',
  'expired',
  'signed_out',
  'not_allowed',
  'issuer_mismatch',
  'connection_changed',
  'server_refused',
  'server_unchecked',
  'unavailable',
  'not_saved',
  'not_configured',
] as const;
export type McpSignInResult = (typeof MCP_SIGN_IN_RESULTS)[number];

/**
 * What `?mcp=` said, read once: a result the API names, `unknown` for one this build does not
 * know (never shown raw), or null when the page was not sent back from a sign-in.
 */
export function readMcpSignInResult(value: string | null): McpSignInResult | 'unknown' | null {
  if (value === null) return null;
  return MCP_SIGN_IN_RESULTS.find((result) => result === value) ?? 'unknown';
}

/**
 * What the page says of how a sign-in ended, over `connection`, the one its address names (null for
 * none). Anyone may write an address that says one worked, so that is believed only over a
 * connection that signs in and acts as the person looking.
 */
export function signInResultFor(
  result: McpSignInResult | 'unknown' | null,
  connection: Pick<McpConnection, 'auth' | 'actsAs'> | null,
  personId: string,
): McpSignInResult | 'unknown' | null {
  if (result !== 'connected') return result;
  const theirs = connection?.auth === 'oauth' && connection.actsAs === personId;
  return theirs ? result : null;
}

/**
 * Whether the page may send the browser to a sign-in page the API answered: https, or `http` on
 * this machine's loopback (development), never anything else. The API checked it already; the page
 * holds to it too.
 */
export function isSignInAddress(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.username !== '' || parsed.password !== '') return false;
  if (parsed.protocol === 'https:') return true;
  return parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname);
}
