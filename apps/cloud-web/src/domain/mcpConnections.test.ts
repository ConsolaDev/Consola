import { describe, expect, it } from 'vitest';
import { NO_SECRETS } from './mcpActAs';
import {
  accessOf,
  actsAsNoOne,
  asksForSignIn,
  authOf,
  changesOf,
  checkMcpDraft,
  draftOf,
  editChanges,
  grantsChanged,
  headerChoiceOf,
  isSignInAddress,
  keyHeaderProblem,
  MCP_LIST_START,
  mcpConnectionChecked,
  mcpDialogClosed,
  mcpDialogKey,
  forgetsSecrets,
  isCrossed,
  maySend,
  mcpFormProblems,
  needsTrust,
  mcpReadAnswered,
  mcpReadAsked,
  fillInWords,
  newMcpDraft,
  mayAskAgain,
  MCP_SIGN_IN_RESULTS,
  mayCheck,
  offerFor,
  offerOf,
  openMcpDialog,
  readMcpSignInResult,
  signInResultFor,
  startOn,
  suggestMcpName,
  tokenTo,
  waysOf,
  withAccess,
  withAuth,
  withHeaderChoice,
  withKeyOption,
  withOwner,
} from './mcpConnections';
import type { McpConnection, McpDraft, McpList, McpRead } from './mcpConnections';
import {
  FACTORY_ADD_HINT,
  healthWords,
  messagesForMcpAnswer,
  toolsSummary,
  MCP_ASK_HINT,
  MCP_HEALTHS,
  MCPS_PLACE,
  mcpsIntro,
} from './mcpConnectionMessages';

const PLACES = ['servers', 'servers-no-relay', 'member', 'factory'] as const;

const draft: McpDraft = {
  name: 'tracker',
  displayName: 'Tracker',
  url: 'https://mcp.sprocket.example/mcp',
  header: '',
  scheme: 'bearer',
  auth: 'api_key',
  ...NO_SECRETS,
  apiKey: 'sk-sprocket-1',
  tokenHost: '',
  acceptsOtherSite: false,
  owner: { kind: 'workspace' },
  grants: [],
};

describe('checkMcpDraft', () => {
  it('accepts a clean draft', () => {
    expect(checkMcpDraft(draft, false)).toEqual({});
  });

  it('refuses http, a header Consola sets, and an empty key on a new connection', () => {
    const problems = checkMcpDraft(
      { ...draft, url: 'http://mcp.sprocket.example/mcp', header: 'Cookie', apiKey: '' },
      false,
    );
    expect(problems.url).toBe('Use an `https` address.');
    expect(problems.header).toContain('`cookie`');
    expect(problems.apiKey).toBe('Enter the API key.');
  });

  it('lets the API decide about loopback addresses', () => {
    expect(
      checkMcpDraft({ ...draft, url: 'http://127.0.0.1:3300/mcp' }, false).url,
    ).toBeUndefined();
    expect(
      checkMcpDraft({ ...draft, url: 'http://localhost:3300/mcp' }, false).url,
    ).toBeUndefined();
  });

  it('refuses a user, an IP literal and a long address', () => {
    expect(
      checkMcpDraft({ ...draft, url: 'https://me:pw@mcp.sprocket.example' }, false).url,
    ).toContain('user');
    expect(checkMcpDraft({ ...draft, url: 'https://10.0.0.5/mcp' }, false).url).toContain(
      'host name',
    );
    expect(
      checkMcpDraft({ ...draft, url: `https://mcp.sprocket.example/${'a'.repeat(2048)}` }, false)
        .url,
    ).toContain('2048');
    expect(checkMcpDraft({ ...draft, url: 'nope' }, false).url).toContain('address');
  });

  it('checks the name', () => {
    expect(checkMcpDraft({ ...draft, name: 'Tracker!' }, false).name).toContain('lowercase');
    for (const name of ['consola', 't3-code', 't3-code-direct', 'consola-tools', 't3code']) {
      expect(checkMcpDraft({ ...draft, name }, false).name).toContain(`\`${name}\``);
    }
  });

  it('refuses the headers the relay sets itself, as the API does', () => {
    for (const header of ['content-type', 'Accept', 'last-event-id', 'proxy-authorization']) {
      expect(checkMcpDraft({ ...draft, header }, false).header).toBe(
        `Consola sets \`${header.toLowerCase()}\` itself: name another header.`,
      );
    }
    expect(checkMcpDraft({ ...draft, header: 'X-Api-Key' }, false)).toEqual({});
  });

  it('refuses a key the relay could not send, as the API does', () => {
    for (const apiKey of [
      'sk-\u00a0sprocket',
      'sk-\u200bsprocket',
      'sk-sprocket\u00e9',
      'sk-\u0000a',
    ]) {
      expect(checkMcpDraft({ ...draft, apiKey }, false).apiKey).toBe(
        'A key holds letters, digits, symbols and spaces only: remove the character you pasted with it.',
      );
    }
    expect(checkMcpDraft({ ...draft, apiKey: 'sk sprocket\t1~' }, false)).toEqual({});
  });

  it('checks the key: a line break, its length, and empty only when editing', () => {
    expect(checkMcpDraft({ ...draft, apiKey: 'a\nb' }, false).apiKey).toContain('line break');
    expect(checkMcpDraft({ ...draft, apiKey: 'a'.repeat(4097) }, false).apiKey).toContain('4096');
    expect(checkMcpDraft({ ...draft, apiKey: '' }, true)).toEqual({});
  });

  it('asks for a display name', () => {
    expect(checkMcpDraft({ ...draft, displayName: '  ' }, false).displayName).toBe(
      'Give the connection a name.',
    );
  });

  it('does not check the name when editing, which cannot change it', () => {
    expect(checkMcpDraft({ ...draft, name: '' }, true).name).toBeUndefined();
  });
});

describe('the words', () => {
  it('summarises tools', () => {
    expect(toolsSummary([])).toBe('No tools');
    expect(toolsSummary([{ name: 'a', readOnly: true }])).toBe('1 tool (1 read)');
    expect(toolsSummary([{ name: 'a', readOnly: false }])).toBe('1 tool (1 write)');
    const names = [
      ...Array.from({ length: 8 }, (_, i) => ({ name: `r${i}`, readOnly: true })),
      ...Array.from({ length: 4 }, (_, i) => ({ name: `w${i}`, readOnly: false })),
    ];
    expect(toolsSummary(names)).toBe('12 tools (8 read, 4 write)');
  });

  it('says every health, in a sentence, in every place', () => {
    for (const health of MCP_HEALTHS) {
      for (const place of PLACES) expect(healthWords(health, place)).toMatch(/\.$/);
    }
  });

  it('names all three causes of a refusal and what to check', () => {
    const words = healthWords('refused', 'servers');
    expect(words).toContain('refused the connection');
    expect(words).toContain('does not speak MCP at this address');
    expect(words).toContain('answered with too much to read');
    expect(words).toContain('address and key');
  });

  it('offers Check only where the reader has one', () => {
    for (const health of ['unchecked', 'unreachable', 'refused'] as const) {
      expect(healthWords(health, 'servers')).toMatch(/press Check/i);
      for (const place of ['servers-no-relay', 'member', 'factory'] as const) {
        expect(healthWords(health, place)).not.toMatch(/press Check/i);
      }
    }
    expect(healthWords('unchecked', 'servers-no-relay')).toContain('no relay');
    expect(healthWords('unreachable', 'servers-no-relay')).toContain('Edit');
  });

  it('tells a member to ask, and the factory page to go to Customize › MCPs', () => {
    expect(MCPS_PLACE).toBe('Customize › MCPs');
    for (const health of ['unchecked', 'unreachable', 'refused', 'needs_reconnect'] as const) {
      expect(healthWords(health, 'member')).toContain('Ask an owner or admin');
      expect(healthWords(health, 'member')).not.toMatch(/Edit|Check/);
      expect(healthWords(health, 'factory')).toContain(MCPS_PLACE);
      expect(healthWords(health, 'factory')).not.toContain('Settings');
    }
    expect(healthWords('needs_reconnect', 'servers')).toContain('Edit the connection');
    expect(FACTORY_ADD_HINT).toContain(MCPS_PLACE);
  });

  it('opens the MCPs page on the workspace by name', () => {
    expect(mcpsIntro('Sprocket')).toContain('Sprocket');
  });

  it('says a connected server the same everywhere', () => {
    const [first, ...rest] = PLACES.map((place) => healthWords('ok', place));
    for (const words of rest) expect(words).toBe(first);
  });

  it('words each error answer', () => {
    expect(messagesForMcpAnswer({ kind: 'not-allowed' })).toContain('owners and admins');
    expect(messagesForMcpAnswer({ kind: 'relay-not-configured' })).toContain('relay');
    expect(messagesForMcpAnswer({ kind: 'relay-unavailable' })).toContain('Try again');
    expect(messagesForMcpAnswer({ kind: 'not-configured' })).toContain('CONNECTION_SECRETS_KEY');
    expect(messagesForMcpAnswer({ kind: 'name-taken' })).toContain('name');
    expect(messagesForMcpAnswer({ kind: 'not-found' })).toContain('gone');
    expect(messagesForMcpAnswer({ kind: 'switched' })).toContain('Reload');
    expect(MCP_ASK_HINT).toBe('Ask an owner or admin to connect a server.');
  });
});

describe('changesOf', () => {
  const connection: McpConnection = {
    connectionId: 'c-1',
    name: 'tracker',
    displayName: 'Tracker',
    url: 'https://mcp.sprocket.example/mcp',
    header: 'authorization',
    scheme: 'bearer',
    auth: 'api_key',
    actsAs: null,
    serviceAccount: null,
    credentialVersion: 3,
    owner: { kind: 'workspace' },
    health: 'ok',
    reconnectReason: null,
    tools: null,
    grants: [],
  };
  const form: McpDraft = { ...draft, apiKey: '' };

  it('is empty for an unchanged form', () => {
    expect(changesOf(connection, form)).toEqual({});
  });

  it('names only what changed', () => {
    expect(changesOf(connection, { ...form, displayName: 'Tickets' })).toEqual({
      displayName: 'Tickets',
    });
    expect(changesOf(connection, { ...form, header: 'X-Api-Key' })).toEqual({
      header: 'x-api-key',
    });
    expect(changesOf(connection, { ...form, apiKey: 'sk-new' })).toEqual({ apiKey: 'sk-new' });
    expect(
      changesOf({ ...connection, header: 'x-api-key' }, { ...form, header: 'x-api-key' }),
    ).toEqual({});
  });
});

describe('the dialog’s form', () => {
  const connection: McpConnection = {
    connectionId: 'c-1',
    name: 'tracker',
    displayName: 'Tracker',
    url: 'https://mcp.sprocket.example/mcp',
    header: 'authorization',
    scheme: 'bearer',
    auth: 'api_key',
    actsAs: null,
    serviceAccount: null,
    credentialVersion: 3,
    owner: { kind: 'workspace' },
    health: 'ok',
    reconnectReason: null,
    tools: null,
    grants: [{ factoryId: 'f-desk', access: 'read' }],
  };

  it('starts a workspace connection granted to none, and a factory’s own with read', () => {
    expect(newMcpDraft({ kind: 'workspace' })).toMatchObject({
      name: '',
      apiKey: '',
      header: '',
      scheme: 'bearer',
      auth: 'api_key',
      owner: { kind: 'workspace' },
      grants: [],
    });
    expect(newMcpDraft({ kind: 'factory', factoryId: 'f-desk' }).grants).toEqual([
      { factoryId: 'f-desk', access: 'read' },
    ]);
  });

  it('starts an edit from the connection, with no key, and changes nothing by itself', () => {
    const form = draftOf(connection);
    expect(form).toMatchObject({ name: 'tracker', apiKey: '', header: '' });
    expect(form.grants).toEqual(connection.grants);
    expect(form.grants).not.toBe(connection.grants);
    expect(changesOf(connection, form)).toEqual({});
    const raw = { ...connection, header: 'x-api-key', scheme: 'raw' as const };
    expect(changesOf(raw, draftOf(raw))).toEqual({});
    const rawAuthorization = { ...connection, scheme: 'raw' as const };
    expect(draftOf(rawAuthorization).header).toBe('authorization');
    expect(changesOf(rawAuthorization, draftOf(rawAuthorization))).toEqual({});
  });

  it('suggests a name for files from the name shown', () => {
    expect(suggestMcpName('Linear')).toBe('linear');
    expect(suggestMcpName('  Sprocket Tracker (EU) ')).toBe('sprocket-tracker-eu');
    expect(suggestMcpName('Café Ops')).toBe('cafe-ops');
    expect(suggestMcpName('42 Docs')).toBe('docs');
    expect(suggestMcpName('Consola')).toBe('');
    expect(suggestMcpName('T3 Code')).toBe('');
    expect(suggestMcpName('Consola Tools')).toBe('');
    expect(suggestMcpName('')).toBe('');
    expect(suggestMcpName('a'.repeat(80))).toHaveLength(64);
  });

  it('reads and sets how the key is sent', () => {
    const form = newMcpDraft({ kind: 'workspace' });
    expect(headerChoiceOf(form)).toBe('bearer');
    const other = withHeaderChoice(form, 'other');
    expect(other).toMatchObject({ header: '', scheme: 'raw' });
    expect(headerChoiceOf(other)).toBe('other');
    expect(headerChoiceOf({ ...form, header: 'x-api-key' })).toBe('other');
    expect(withHeaderChoice({ ...other, header: 'x-api-key' }, 'bearer')).toMatchObject({
      header: '',
      scheme: 'bearer',
    });
    expect(withHeaderChoice({ ...other, header: 'x-api-key' }, 'other').header).toBe('x-api-key');
  });

  it('asks for the header’s name when the key goes in another', () => {
    const form = { ...newMcpDraft({ kind: 'workspace' }), ...draft };
    expect(mcpFormProblems(withHeaderChoice(form, 'other'), false).header).toContain('header');
    expect(
      mcpFormProblems({ ...withHeaderChoice(form, 'other'), header: 'x-api-key' }, false),
    ).toEqual({});
    expect(mcpFormProblems(form, false)).toEqual({});
  });

  it('takes the header a service’s keys go in, unless one was named', () => {
    const option = { header: 'x-sprocket-key', scheme: 'raw', known: null } as const;
    const blank = { header: '', scheme: 'bearer' } as const;
    expect(withKeyOption(blank, option)).toEqual({ header: 'x-sprocket-key', scheme: 'raw' });
    const named = { header: 'x-api-key', scheme: 'raw' } as const;
    expect(withKeyOption(named, option)).toBe(named);
    expect(withKeyOption(blank, { ...option, header: 'authorization', scheme: 'bearer' })).toBe(
      blank,
    );
    expect(keyHeaderProblem({ header: '', scheme: 'raw' })).toMatch(/Name the header/);
    expect(keyHeaderProblem(blank)).toBeNull();
    expect(keyHeaderProblem({ header: 'cookie', scheme: 'raw' })).toMatch(/Consola sets/);
  });

  it('changes the owner with its grants', () => {
    const form = withAccess(newMcpDraft({ kind: 'workspace' }), 'f-desk', 'write');
    expect(form.grants).toEqual([{ factoryId: 'f-desk', access: 'write' }]);
    const own = withOwner(form, { kind: 'factory', factoryId: 'f-call' });
    expect(own.grants).toEqual([{ factoryId: 'f-call', access: 'read' }]);
    expect(withOwner(own, { kind: 'workspace' }).grants).toEqual([]);
  });

  it('grants, changes and takes back a factory’s access', () => {
    let form = newMcpDraft({ kind: 'workspace' });
    form = withAccess(form, 'f-desk', 'read');
    form = withAccess(form, 'f-call', 'write');
    expect(accessOf(form.grants, 'f-desk')).toBe('read');
    expect(accessOf(form.grants, 'f-none')).toBeNull();
    form = withAccess(form, 'f-desk', 'write');
    expect(form.grants).toEqual([
      { factoryId: 'f-desk', access: 'write' },
      { factoryId: 'f-call', access: 'write' },
    ]);
    form = withAccess(form, 'f-call', null);
    expect(form.grants).toEqual([{ factoryId: 'f-desk', access: 'write' }]);
  });

  it('tells grants that changed from grants in another order', () => {
    const a = [
      { factoryId: 'f-desk', access: 'read' as const },
      { factoryId: 'f-call', access: 'write' as const },
    ];
    expect(grantsChanged(a, [...a].reverse())).toBe(false);
    expect(grantsChanged(a, a.slice(1))).toBe(true);
    expect(grantsChanged(a, [{ ...a[0], access: 'write' }, a[1]])).toBe(true);
  });

  it('says whether an edit would change anything', () => {
    const form = draftOf(connection);
    expect(editChanges(connection, form)).toBe(false);
    expect(editChanges(connection, { ...form, apiKey: 'sk-new' })).toBe(true);
    expect(editChanges(connection, withAccess(form, 'f-desk', 'write'))).toBe(true);
  });
});

describe('the list a page shows', () => {
  const tracker: McpConnection = {
    connectionId: 'c-1',
    name: 'tracker',
    displayName: 'Tracker',
    url: 'https://mcp.sprocket.example/mcp',
    header: 'authorization',
    scheme: 'bearer',
    auth: 'api_key',
    actsAs: null,
    serviceAccount: null,
    credentialVersion: 3,
    owner: { kind: 'workspace' },
    health: 'unchecked',
    reconnectReason: null,
    tools: null,
    grants: [],
  };
  const docs: McpConnection = {
    ...tracker,
    connectionId: 'c-2',
    name: 'docs',
    displayName: 'Docs',
  };
  const factories = [{ id: 'f-desk', name: 'Support Desk' }];
  const listed = (...connections: McpConnection[]): McpRead => ({
    answer: {
      kind: 'loaded',
      connections: { canManage: true, relayConfigured: true, connections },
    },
    factories,
  });
  const unavailable: McpRead = { answer: { kind: 'unavailable' }, factories: null };
  const rows = (list: McpList) =>
    list.shown?.answer.kind === 'loaded'
      ? list.shown.answer.connections.connections.map((c) => `${c.displayName}:${c.health}`)
      : list.shown?.answer.kind;

  /** The list once a first read answered `read`. */
  function loadedWith(read: McpRead): McpList {
    const first = mcpReadAsked(MCP_LIST_START);
    return mcpReadAnswered(first.list, first.asked, read, false);
  }

  it('shows only the latest read asked', () => {
    let list = loadedWith(listed(tracker));
    const a = mcpReadAsked(list);
    const b = mcpReadAsked(a.list);
    list = mcpReadAnswered(b.list, b.asked, listed(tracker, docs), true);
    list = mcpReadAnswered(list, a.asked, listed(), true);
    expect(rows(list)).toEqual(['Tracker:unchecked', 'Docs:unchecked']);
  });

  it('keeps an edit and a check that cross: a read in flight never undoes the check', () => {
    // An edit was saved (its read is in flight), then Check answered before that read did.
    let list = loadedWith(listed(tracker, docs));
    const afterEdit = mcpReadAsked(list);
    const checked = mcpConnectionChecked(afterEdit.list, { ...tracker, health: 'ok' });
    expect(rows(checked.list)).toEqual(['Tracker:ok', 'Docs:unchecked']);
    expect(checked.asked).not.toBe(afterEdit.asked);
    // The edit's read, sent before the check, answers with the edit and the old health: dropped.
    list = mcpReadAnswered(
      checked.list,
      afterEdit.asked,
      listed(tracker, { ...docs, displayName: 'Manuals' }),
      true,
    );
    expect(rows(list)).toEqual(['Tracker:ok', 'Docs:unchecked']);
    // The read the check asked for shows both.
    list = mcpReadAnswered(
      list,
      checked.asked,
      listed({ ...tracker, health: 'ok' }, { ...docs, displayName: 'Manuals' }),
      true,
    );
    expect(rows(list)).toEqual(['Tracker:ok', 'Manuals:unchecked']);
  });

  it('keeps the list a quiet read could not refresh, and says it may be out of date', () => {
    const shown = loadedWith(listed(tracker));
    const quiet = mcpReadAsked(shown);
    const list = mcpReadAnswered(quiet.list, quiet.asked, unavailable, true);
    expect(rows(list)).toEqual(['Tracker:unchecked']);
    expect(list.shown?.stale).toBe(true);
    const again = mcpReadAsked(list);
    const fresh = mcpReadAnswered(again.list, again.asked, listed(tracker, docs), true);
    expect(fresh.shown?.stale).toBe(false);
    expect(rows(fresh)).toEqual(['Tracker:unchecked', 'Docs:unchecked']);
  });

  it('shows what a read the person asked for answered, and any refusal but a moment’s outage', () => {
    const shown = loadedWith(listed(tracker));
    const loud = mcpReadAsked(shown);
    expect(rows(mcpReadAnswered(loud.list, loud.asked, unavailable, false))).toBe('unavailable');
    const quiet = mcpReadAsked(shown);
    expect(
      rows(
        mcpReadAnswered(
          quiet.list,
          quiet.asked,
          { answer: { kind: 'switched' }, factories: null },
          true,
        ),
      ),
    ).toBe('switched');
  });

  it('keeps the factories’ names when a quiet read could not read them again', () => {
    const shown = loadedWith(listed(tracker));
    const quiet = mcpReadAsked(shown);
    const list = mcpReadAnswered(
      quiet.list,
      quiet.asked,
      { ...listed(tracker), factories: null },
      true,
    );
    expect(list.shown?.factories).toEqual(factories);
  });
});

describe('an address with parts left to fill in', () => {
  const filled = {
    ...newMcpDraft({ kind: 'workspace' }),
    name: 'tracker',
    displayName: 'Tracker',
    apiKey: 'sk-1',
  };

  it('is refused, saying which, until none is left', () => {
    const url = (address: string) => checkMcpDraft({ ...filled, url: address }, false).url;
    expect(url('https://api.${REGION}.sprocket.example/mcp')).toBe(
      'Replace `${REGION}` with your own value.',
    );
    expect(url('https://${HOST}/mcp?team=${TEAM}')).toBe(
      'Replace `${HOST}` and `${TEAM}` with your own values.',
    );
    expect(url('https://sprocket.example/${TEAM')).toBe('Finish the part that starts with `${`.');
    expect(url('https://api.eu2.sprocket.example/mcp')).toBeUndefined();
    expect(fillInWords('https://api.eu2.sprocket.example/mcp')).toBeNull();
    // An edit is held to it too.
    expect(checkMcpDraft({ ...filled, url: 'https://${HOST}/mcp' }, true).url).toBeDefined();
  });

  it('starts the form with what a plugin says, and never with a key', () => {
    const draft = newMcpDraft(
      { kind: 'workspace' },
      {
        id: 'i-1 tracker',
        draft: {
          displayName: 'Tracker',
          name: 'tracker',
          url: 'https://${HOST}/mcp',
          header: 'x-api-key',
          scheme: 'raw',
        },
        template: 'https://${HOST}/mcp',
        keyHint: null,
        notes: [],
      },
    );
    expect(draft).toMatchObject({
      displayName: 'Tracker',
      url: 'https://${HOST}/mcp',
      header: 'x-api-key',
      scheme: 'raw',
      apiKey: '',
      grants: [],
    });
  });
});

describe('mcpDialogKey', () => {
  it('mounts a fresh dialog for each Add and each connection edited', () => {
    expect(mcpDialogKey({ kind: 'add' })).toBe('add');
    expect(mcpDialogKey({ kind: 'add', owner: { kind: 'factory', factoryId: 'f-1' } })).toBe(
      'add:f-1',
    );
    expect(mcpDialogKey({ kind: 'add', start: { id: 'i-1 tracker' } })).toBe('add:i-1 tracker');
    expect(mcpDialogKey({ kind: 'edit', connection: { connectionId: 'c-1' } })).toBe('edit:c-1');
    expect(mcpDialogKey({ kind: 'edit', connection: { connectionId: 'c-2' } })).not.toBe(
      mcpDialogKey({ kind: 'edit', connection: { connectionId: 'c-1' } }),
    );
  });
});

/**
 * A native `<dialog>` as the HTML standard has it: `close()` of an open dialog queues its `close`
 * event as a task, so the event arrives after the script that closed it, and whatever that script
 * did next, has run.
 */
function fakeDialog() {
  const tasks: Array<() => void> = [];
  const dialog = {
    open: false,
    onclose: (): void => undefined,
    showModal() {
      dialog.open = true;
    },
    close() {
      if (!dialog.open) return;
      dialog.open = false;
      tasks.push(() => dialog.onclose());
    },
    /** Runs the queued tasks, as the browser does once the script ends. */
    settle() {
      for (let task = tasks.shift(); task; task = tasks.shift()) task();
    },
  };
  return dialog;
}

describe('the MCP dialog opening and closing', () => {
  // The page's state, as Connections and a factory's section keep it, with the dialog's `close`
  // event wired as `McpConnectionDialog` wires it.
  function mounted() {
    const page = { open: true };
    const dialog = fakeDialog();
    dialog.onclose = () => {
      if (mcpDialogClosed(dialog)) page.open = false;
    };
    return { page, dialog };
  }

  it('stays open when its effect runs, is cleaned up and runs again, as StrictMode does', () => {
    const { page, dialog } = mounted();
    const cleanup = openMcpDialog(dialog);
    cleanup();
    openMcpDialog(dialog);
    dialog.settle();
    expect(dialog.open).toBe(true);
    expect(page.open).toBe(true);
  });

  it('gives the keyboard to the field it is told of, once it is open', () => {
    const { dialog } = mounted();
    const focused: boolean[] = [];
    openMcpDialog(dialog, { focus: () => focused.push(dialog.open) });
    expect(focused).toEqual([true]);
  });

  it('closes the page state when the browser closes it, as a second Escape mid-save does', () => {
    const { page, dialog } = mounted();
    openMcpDialog(dialog);
    dialog.settle();
    dialog.close();
    dialog.settle();
    expect(page.open).toBe(false);
  });
});

const others = {
  clientSecret: { offered: true, tokenHost: 'auth.sprocket.example', sameSite: false },
  apiKey: { header: 'authorization', scheme: 'bearer', known: null },
} as const;
const closed = { ...others, clientSecret: { offered: false, reason: 'not_offered' } } as const;

describe('what a server takes, from how its address stands', () => {
  const url = 'https://mcp.sprocket.example/mcp';
  const offered = { kind: 'offered', url, signInHost: 'a.example', sameSite: true } as const;

  it('is each way on its own', () => {
    const both = waysOf({ ...offered, ...others });
    expect([both.signIn.kind, both.clientSecret.kind]).toEqual(['yes', 'yes']);
    const sign = waysOf({ ...offered, ...closed });
    expect([sign.signIn.kind, sign.clientSecret.kind]).toEqual(['yes', 'no']);
    const account = waysOf({ kind: 'not-offered', url, reason: 'no_sign_in', ...others });
    expect([account.signIn.kind, account.clientSecret.kind]).toEqual(['no', 'yes']);
  });

  it('is not known before it answered, and neither where it could not be asked', () => {
    for (const offer of [{ kind: 'unasked' }, { kind: 'asking', url }] as const) {
      expect(waysOf(offer).signIn.kind).toBe('asking');
    }
    const unknown = { kind: 'unknown', url, why: { kind: 'relay-unavailable' } } as const;
    expect(waysOf(unknown)).toEqual({ signIn: { kind: 'no' }, clientSecret: { kind: 'no' } });
  });

  it('names where a client secret would go, only where the server takes one', () => {
    expect(tokenTo({ ...offered, ...others })).toEqual({
      tokenHost: 'auth.sprocket.example',
      sameSite: false,
    });
    expect(tokenTo({ ...offered, ...closed })).toBeNull();
    expect(tokenTo({ kind: 'asking', url })).toBeNull();
  });
});

describe('a key and another address', () => {
  const held: McpDraft = { ...draft, apiKey: '' };

  it('asks for the key again, which the new address was never given', () => {
    const moved = { ...held, url: 'https://mcp.catalog-portal.example/mcp' };
    expect(mcpFormProblems(moved, true, held.url).apiKey).toMatch(/Enter the key again/);
    expect(mcpFormProblems({ ...moved, apiKey: 'sk-2' }, true, held.url)).toEqual({});
    expect(mcpFormProblems(held, true, held.url)).toEqual({});
    // A sign-in or a service account has no key to give again: the API forgets what it holds.
    expect(mcpFormProblems({ ...moved, auth: 'oauth' }, true, held.url)).toEqual({});
  });
});

describe('a connection someone else changed meanwhile', () => {
  it('lets go of every secret typed, and shows itself again before anything more is sent', () => {
    for (const kind of ['connection-changed', 'address-changed']) {
      expect(isCrossed({ kind })).toBe(true);
      expect(forgetsSecrets({ kind })).toBe(true);
    }
  });

  it('lets go of a secret that would now go to another host', () => {
    expect(forgetsSecrets({ kind: 'token-host-moved' })).toBe(true);
    expect(isCrossed({ kind: 'token-host-moved' })).toBe(false);
  });

  it('keeps what was typed where nothing moved, to try again', () => {
    for (const kind of ['check-failed', 'other-site', 'relay-unavailable', 'too-many', 'invalid']) {
      expect(forgetsSecrets({ kind })).toBe(false);
      expect(isCrossed({ kind })).toBe(false);
    }
  });
});

describe('a client secret that goes to another site', () => {
  const url = 'https://mcp.sprocket.example/mcp';
  const own = { url, tokenHost: 'auth.sprocket.example', sameSite: true };
  const elsewhere = { url, tokenHost: 'login.catalog-portal.example', sameSite: false };
  const word = { url, tokenHost: elsewhere.tokenHost };

  it('is asked about only there', () => {
    expect(needsTrust('client_credentials', elsewhere)).toBe(true);
    expect(needsTrust('client_credentials', own)).toBe(false);
    expect(needsTrust('api_key', elsewhere)).toBe(false);
    expect(needsTrust('client_credentials', null)).toBe(false);
  });

  it('is sent nowhere before the person’s word, however it is sent', () => {
    expect(maySend('client_credentials', elsewhere, null)).toBe(false);
    expect(maySend('client_credentials', elsewhere, word)).toBe(true);
    expect(maySend('client_credentials', own, null)).toBe(true);
  });

  it('takes a word only for the very server and host it was given for', () => {
    const otherHost = { ...word, tokenHost: 'login.sprocket.example' };
    const otherServer = { ...word, url: 'https://mcp.sprocket.example/other' };
    expect(maySend('client_credentials', elsewhere, otherHost)).toBe(false);
    expect(maySend('client_credentials', elsewhere, otherServer)).toBe(false);
  });

  it('is sent nowhere while it is not known where it would go', () => {
    expect(maySend('client_credentials', null, word)).toBe(false);
  });

  it('is nothing a key waits for: it goes to the server itself', () => {
    expect(maySend('api_key', null, null)).toBe(true);
    expect(maySend('api_key', elsewhere, null)).toBe(true);
  });
});

describe('a connection that acts as a service account', () => {
  const account: McpDraft = {
    ...draft,
    auth: 'client_credentials',
    apiKey: '',
    clientId: 'client-1',
    clientSecret: 'cs-1',
  };

  it('asks for its ID and secret as it is added, and for no key', () => {
    expect(checkMcpDraft(account, false)).toEqual({});
    expect(checkMcpDraft({ ...account, clientSecret: '' }, false)).toEqual({
      clientSecret: 'Enter the client secret.',
    });
  });

  it('keeps them in an edit, which has no field for them', () => {
    const none = { ...account, clientId: '', clientSecret: '' };
    expect(checkMcpDraft(none, true)).toEqual({});
  });

  it('is chosen by the person, with the way it connects', () => {
    expect(authOf('person', 'client_credentials')).toBe('oauth');
    expect(authOf('service_account', 'client_credentials')).toBe('client_credentials');
    expect(authOf('service_account', 'api_key')).toBe('api_key');
  });

  it('opens the question on what it waits for, and on no answer where it acts as no one', () => {
    const none = { actsAs: null, serviceAccount: null };
    expect(startOn('credentials', { ...none, auth: 'client_credentials' })).toEqual({
      actAs: 'service_account',
      method: 'client_credentials',
    });
    expect(startOn('key', { ...none, auth: 'api_key' }).method).toBe('api_key');
    expect(startOn('sign-in', { ...none, auth: 'oauth' }).actAs).toBeNull();
    expect(startOn('sign-in', { ...none, auth: 'oauth', actsAs: 'p-1' }).actAs).toBe('person');
  });

  it('lets go of every secret typed once the person signs in instead', () => {
    const typed = { ...account, apiKey: 'sk-1', scope: 'read:me' };
    expect(withAuth(typed, 'oauth')).toMatchObject(NO_SECRETS);
  });
});

describe('a connection that signs in (CON-270)', () => {
  it('takes no key and no header, and an edit changes neither', () => {
    const draft = withAuth(
      {
        ...newMcpDraft({ kind: 'workspace' }),
        name: 'notion',
        displayName: 'Notion',
        url: 'https://mcp.notion.com/mcp',
        apiKey: 'typed',
        header: 'x-key',
        scheme: 'raw',
      },
      'oauth',
    );
    expect(draft).toMatchObject({ auth: 'oauth', apiKey: '', header: '', scheme: 'bearer' });
    expect(checkMcpDraft(draft, false)).toEqual({});
    expect(withAuth(draft, 'api_key').auth).toBe('api_key');
  });

  it('puts back the header a plugin names when a key is chosen after a sign-in', () => {
    const start = {
      id: 'i-1 tracker',
      draft: {
        displayName: 'Tracker',
        name: 'tracker',
        url: 'https://mcp.sprocket.example/mcp',
        header: 'x-tracker-key',
        scheme: 'raw' as const,
      },
      template: 'https://mcp.sprocket.example/mcp',
      keyHint: null,
      notes: [],
    };
    const opened = newMcpDraft({ kind: 'workspace' }, start);
    const signsIn = withAuth(opened, 'oauth', start);
    expect(signsIn).toMatchObject({ auth: 'oauth', header: '', scheme: 'bearer' });
    expect(withAuth(signsIn, 'api_key', start)).toMatchObject({
      auth: 'api_key',
      header: 'x-tracker-key',
      scheme: 'raw',
    });
    // A header the person typed is theirs: choosing the key again changes nothing.
    const typed = { ...opened, header: 'x-other' };
    expect(withAuth(typed, 'api_key', start).header).toBe('x-other');
  });

  it('may be checked once someone signed in to it, and always with a key', () => {
    const none = { actsAs: null, serviceAccount: null };
    expect(mayCheck({ ...none, auth: 'oauth' })).toBe(false);
    expect(mayCheck({ ...none, auth: 'oauth', actsAs: 'p-1' })).toBe(true);
    expect(mayCheck({ ...none, auth: 'api_key' })).toBe(true);
  });

  it('may be checked as a service account while it has its credentials', () => {
    const serviceAccount = { clientId: 'id', tokenHost: 'auth.sprocket.example', scope: null };
    const acting = { auth: 'client_credentials', actsAs: null } as const;
    expect(mayCheck({ ...acting, serviceAccount })).toBe(true);
    expect(mayCheck({ ...acting, serviceAccount: null })).toBe(false);
    expect(actsAsNoOne({ ...acting, serviceAccount })).toBe(false);
    expect(actsAsNoOne({ ...acting, serviceAccount: null })).toBe(true);
    expect(actsAsNoOne({ auth: 'oauth', actsAs: null, serviceAccount: null })).toBe(true);
    expect(actsAsNoOne({ auth: 'api_key', actsAs: null, serviceAccount: null })).toBe(false);
  });

  it('reads an answer to how a server is signed in to, for the address it was asked of', () => {
    const url = 'https://mcp.sprocket.example/mcp';
    const offered = {
      kind: 'offered',
      signInHost: 'auth.sprocket.example',
      sameSite: true,
    } as const;
    expect(offerOf(url, { ...offered, ...others })).toEqual({ ...offered, ...others, url });
    const slow = offerOf(url, { kind: 'not-offered', reason: 'unreachable', ...others });
    expect(slow).toEqual({ kind: 'not-offered', url, reason: 'unreachable', ...others });
    const down = offerOf(url, { kind: 'relay-unavailable' });
    expect(down).toEqual({ kind: 'unknown', url, why: { kind: 'relay-unavailable' } });
    // Asked again, it may answer otherwise; a server that takes keys alone will not.
    expect([slow, down].map(mayAskAgain)).toEqual([true, true]);
    expect(
      mayAskAgain(offerOf(url, { kind: 'not-offered', reason: 'no_sign_in', ...others })),
    ).toBe(false);
    expect(mayAskAgain({ kind: 'unasked' })).toBe(false);
  });

  it('asks about a sign-in only for a whole address, and keeps an answer for its own address alone', () => {
    expect(asksForSignIn('https://mcp.notion.com/mcp')).toBe(true);
    for (const half of ['', 'https://', 'mcp.notion', 'http://mcp.notion.com/mcp']) {
      expect(asksForSignIn(half)).toBe(false);
    }
    const offered = {
      kind: 'offered',
      url: 'https://a.example/mcp',
      signInHost: 'auth.a.example',
      sameSite: true,
      ...others,
    } as const;
    expect(offerFor(offered, 'https://a.example/mcp')).toBe(offered);
    expect(offerFor(offered, 'https://b.example/mcp')).toEqual({ kind: 'unasked' });
  });

  it('reads how a sign-in ended, a result it does not know as unknown', () => {
    expect(readMcpSignInResult('connected')).toBe('connected');
    expect(readMcpSignInResult('issuer_mismatch')).toBe('issuer_mismatch');
    expect(readMcpSignInResult('<script>')).toBe('unknown');
    expect(readMcpSignInResult(null)).toBeNull();
  });

  it('believes an address that says a sign-in worked only over the person’s own connection', () => {
    const own = { auth: 'oauth' as const, actsAs: 'person-ada' };
    expect(signInResultFor('connected', own, 'person-ada')).toBe('connected');
    // Anyone may write the address: it may name a connection that is not there, a key's, one nobody
    // signed in to, or one that acts as someone else.
    expect(signInResultFor('connected', null, 'person-ada')).toBeNull();
    expect(signInResultFor('connected', { ...own, auth: 'api_key' }, 'person-ada')).toBeNull();
    expect(signInResultFor('connected', { ...own, actsAs: null }, 'person-ada')).toBeNull();
    expect(signInResultFor('connected', own, 'person-eli')).toBeNull();
  });

  it('says how any other sign-in ended wherever the person was sent', () => {
    for (const result of MCP_SIGN_IN_RESULTS.filter((each) => each !== 'connected')) {
      expect(signInResultFor(result, null, 'person-ada')).toBe(result);
    }
    expect(signInResultFor('unknown', null, 'person-ada')).toBe('unknown');
    expect(signInResultFor(null, null, 'person-ada')).toBeNull();
  });

  it('goes only to an https sign-in page, or loopback in development', () => {
    expect(isSignInAddress('https://auth.notion.com/authorize?x=1')).toBe(true);
    expect(isSignInAddress('http://localhost:4000/authorize')).toBe(true);
    for (const refused of [
      'http://auth.example/authorize',
      'javascript:alert(1)',
      'https://u:p@a.example/',
      'nope',
    ]) {
      expect(isSignInAddress(refused)).toBe(false);
    }
  });
});
