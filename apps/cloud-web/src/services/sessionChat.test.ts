/// <reference types="node" />
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { describe, expect, it } from 'vitest';
import type { CloudSessionPass, PassAnswer } from '../domain/cloudSession';
import { messageForPassAnswer } from '../domain/cloudSessionMessages';
import { messageForRefusal } from '../domain/refusal';
import type { ChatConnection } from '../domain/sessionChat';
import {
  CHAT_HOST_LABEL,
  connectionOf,
  openSessionChat,
  openStoredSessionChat,
  passProviderOf,
  providerOf,
  recordSourceOf,
  selectionToSend,
} from './sessionChat';
import type { SessionChat, SessionChatView } from './sessionChat';

/*
 * The chat's service: where its passes come from, where its record is read, how its connection
 * is said, the models it offers, and a chat opened for real, in Node (its `WebSocket`, `fetch`
 * and `crypto`), against addresses the client refuses or cannot reach, so no host is needed.
 */

const ACME = { id: 'ws-acme' };
const SESSION_ID = '0b9d4c4e-6f1a-4c9e-9d1e-3a2b1c0d9e8f';

const issued = (pass: string): PassAnswer => ({
  kind: 'issued',
  pass: { pass, hostUrl: 'https://sessions.sprocket.test', via: 'host', expiresAt: 1_795_000_300 },
});

/** What a provider's next answer came to: a pass, or the failure's tag, reason and words. */
const nextOf = async (
  provider: Effect.Effect<string, { _tag: string; reason: string; detail: string }>,
) => {
  const exit = await Effect.runPromiseExit(provider);
  if (Exit.isSuccess(exit)) return { pass: exit.value };
  const failure = exit.cause.reasons.find((reason) => reason._tag === 'Fail');
  if (failure?._tag !== 'Fail') throw new Error('The provider died.');
  const { _tag, reason, detail } = failure.error;
  return { failed: _tag, reason, detail };
};

describe('the pass provider', () => {
  it('hands over the pass the page holds once, then asks the API for each next one', async () => {
    const asked: string[] = [];
    const provider = passProviderOf(
      'pass-first',
      async () => {
        asked.push('ask');
        return issued(`pass-${asked.length + 1}`);
      },
      { mayRenew: () => true, onNoPass: () => {} },
    );
    expect(await nextOf(provider)).toEqual({ pass: 'pass-first' });
    expect(asked).toEqual([]);
    expect(await nextOf(provider)).toEqual({ pass: 'pass-2' });
    expect(await nextOf(provider)).toEqual({ pass: 'pass-3' });
    expect(asked).toEqual(['ask', 'ask']);
  });

  it('asks for none once the session no longer runs, and has the page read it', async () => {
    let asked = 0;
    let readNow = 0;
    const provider = passProviderOf(
      'pass-first',
      async () => {
        asked += 1;
        return issued('pass-2');
      },
      { mayRenew: () => false, onNoPass: () => (readNow += 1) },
    );
    await nextOf(provider);
    expect(await nextOf(provider)).toEqual({
      failed: 'ConnectionTransientError',
      reason: 'session-pending',
      detail: messageForPassAnswer({ kind: 'not-found' }),
    });
    expect(asked).toBe(0);
    expect(readNow).toBe(1);
  });

  it.each([
    [{ kind: 'not-found' }, 'ConnectionTransientError', 'session-pending', 1],
    [{ kind: 'no-runner' }, 'ConnectionTransientError', 'remote-unavailable', 0],
    [{ kind: 'unavailable' }, 'ConnectionTransientError', 'remote-unavailable', 0],
    [{ kind: 'signed-out' }, 'ConnectionBlockedError', 'authentication', 0],
    [{ kind: 'switched' }, 'ConnectionBlockedError', 'permission', 0],
  ] as const)(
    'an answer of %o fails the attempt as %s (%s)',
    async (answer, tag, reason, reads) => {
      let readNow = 0;
      const provider = passProviderOf('pass-first', async () => answer, {
        mayRenew: () => true,
        onNoPass: () => (readNow += 1),
      });
      await nextOf(provider);
      expect(await nextOf(provider)).toEqual({
        failed: tag,
        reason,
        detail: messageForPassAnswer(answer),
      });
      expect(readNow).toBe(reads);
    },
  );

  it('fails an ask that throws as the API out, to be tried again', async () => {
    const provider = passProviderOf('pass-first', () => Promise.reject(new Error('network down')), {
      mayRenew: () => true,
      onNoPass: () => {},
    });
    await nextOf(provider);
    expect(await nextOf(provider)).toMatchObject({
      failed: 'ConnectionTransientError',
      reason: 'remote-unavailable',
    });
  });
});

type Seen = { method: string; url: string; workspace: string | null };

/** The record route's source, over a stand-in `fetch` that answers `answer` and records each call. */
function recordSource(answer: () => Response) {
  const seen: Seen[] = [];
  const source = recordSourceOf(ACME, SESSION_ID, {
    baseUrl: 'http://web.test',
    fetch: async (request) => {
      seen.push({
        method: request.method,
        url: request.url,
        workspace: request.headers.get('x-consola-workspace'),
      });
      return answer();
    },
  });
  return { source, seen };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the record source', () => {
  it('reads the record route in the workspace the page shows, and hands the answer in as it is', async () => {
    const sealed = {
      state: 'sealed',
      sealedBy: 'runner',
      refusal: null,
      record: { format: 'consola.conversation-record' },
      droppedAppDocuments: [],
    };
    const { source, seen } = recordSource(() => json(200, sealed));
    expect(await Effect.runPromise(source.read)).toEqual(sealed);
    expect(seen).toEqual([
      {
        method: 'GET',
        url: `http://web.test/api/cloud-sessions/${SESSION_ID}/record`,
        workspace: 'ws-acme',
      },
    ]);
  });

  it.each([
    [
      'signed out',
      () => json(401, { error: 'signed_out' }),
      messageForRefusal({ kind: 'signed-out' }),
    ],
    [
      'another workspace',
      () => json(409, { error: 'workspace_switched' }),
      messageForRefusal({ kind: 'switched' }),
    ],
    [
      'the API out',
      () => json(502, { error: 'bad_gateway' }),
      messageForRefusal({ kind: 'unavailable' }),
    ],
    [
      'no answer',
      () => {
        throw new TypeError('fetch failed');
      },
      messageForRefusal({ kind: 'unavailable' }),
    ],
  ])('fails a read that got no record (%s) in the page’s words', async (_name, answer, words) => {
    const { source } = recordSource(answer);
    const exit = await Effect.runPromiseExit(source.read);
    expect(Exit.isFailure(exit)).toBe(true);
    const failure = Exit.isFailure(exit)
      ? exit.cause.reasons.find((reason) => reason._tag === 'Fail')
      : undefined;
    expect(failure?._tag === 'Fail' && failure.error).toMatchObject({
      _tag: 'ConversationRecordReadError',
      message: words,
    });
  });
});

describe('the connection, as the page says it', () => {
  const state = (phase: string, lastFailure: unknown = null) =>
    ({
      desired: true,
      network: 'unknown',
      phase,
      stage: null,
      attempt: 1,
      generation: 1,
      lastFailure,
      retryAt: null,
    }) as unknown as Parameters<typeof connectionOf>[0];
  const failure = { message: 'This session did not respond during connection setup.' };

  it.each([
    ['connecting', null, { kind: 'connecting' }],
    ['connected', failure, { kind: 'connected' }],
    ['backoff', failure, { kind: 'retrying', words: failure.message }],
    ['connecting', failure, { kind: 'retrying', words: failure.message }],
    ['blocked', failure, { kind: 'blocked', words: failure.message }],
    ['blocked', {}, { kind: 'blocked', words: 'The session couldn’t be reached.' }],
  ] as const)('%s, after %o, is %o', (phase, lastFailure, expected) => {
    expect(connectionOf(state(phase, lastFailure))).toEqual(expected);
  });
});

describe('the models on offer', () => {
  const effort = {
    optionDescriptors: [
      {
        id: 'effort',
        label: 'Effort',
        type: 'select',
        options: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High', isDefault: true },
        ],
      },
      { id: 'fastMode', label: 'Fast', type: 'boolean' },
    ],
  };
  const model = (slug: string, name: string, capabilities: unknown = null) => ({
    slug,
    name,
    isCustom: false,
    capabilities,
  });
  const providers = [
    {
      instanceId: 'claude',
      models: [model('claude-opus', 'Claude Opus', effort), model('claude-haiku', 'Claude Haiku')],
    },
    { instanceId: 'codex', models: [model('gpt-codex', 'GPT Codex')] },
    { instanceId: 'pi', models: [] },
  ] as unknown as Parameters<typeof providerOf>[0];
  const claude = providerOf(providers, 'claude');

  it('are the thread’s own provider’s, since a session keeps its harness', () => {
    expect(claude?.instanceId).toBe('claude');
    expect(claude?.models.map((each) => each.slug)).toEqual(['claude-opus', 'claude-haiku']);
  });

  it('are none before the thread is loaded, or for a provider the host does not list, or one with no models', () => {
    expect(providerOf(providers, undefined)).toBeNull();
    expect(providerOf(providers, 'cursor')).toBeNull();
    expect(providerOf(providers, 'pi')).toBeNull();
  });

  const pick = (model: string, options?: Array<{ id: string; value: string | boolean }>) =>
    ({ instanceId: 'claude', model, ...(options ? { options } : {}) }) as Parameters<
      typeof selectionToSend
    >[1];

  it('send a pick of the thread’s own provider with the thinking level its model offers', () => {
    expect(
      selectionToSend(
        claude,
        pick('claude-opus', [
          { id: 'effort', value: 'low' },
          { id: 'fastMode', value: true },
        ]),
      ),
    ).toEqual({
      instanceId: 'claude',
      model: 'claude-opus',
      options: [
        { id: 'effort', value: 'low' },
        { id: 'fastMode', value: true },
      ],
    });
  });

  it('drop a level the model does not offer, or a value it does not take', () => {
    expect(selectionToSend(claude, pick('claude-haiku', [{ id: 'effort', value: 'low' }]))).toEqual(
      { instanceId: 'claude', model: 'claude-haiku' },
    );
    expect(
      selectionToSend(
        claude,
        pick('claude-opus', [
          { id: 'effort', value: 'max' },
          { id: 'fastMode', value: 'yes' },
        ]),
      ),
    ).toEqual({ instanceId: 'claude', model: 'claude-opus' });
  });

  it('send nothing for another provider’s model, a model not listed, or before the provider is known', () => {
    expect(
      selectionToSend(claude, { ...pick('gpt-codex'), instanceId: 'codex' } as Parameters<
        typeof selectionToSend
      >[1]),
    ).toBeUndefined();
    expect(selectionToSend(claude, pick('claude-gone'))).toBeUndefined();
    expect(selectionToSend(null, pick('claude-opus'))).toBeUndefined();
  });
});

/** The chat's view once `holds` says so, waited for up to a few seconds. */
function viewWhere(chat: SessionChat, holds: (view: SessionChatView) => boolean) {
  return new Promise<SessionChatView>((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`The chat's view never came: ${JSON.stringify(chat.view().connection)}`));
    }, 8000);
    const check = () => {
      if (!holds(chat.view())) return;
      clearTimeout(timer);
      stop();
      resolve(chat.view());
    };
    const stop = chat.subscribe(check);
    check();
  });
}

/**
 * A chat opened at `hostUrl`, which its first pass says leads `via` the gateway or to the host's
 * own, whose API answers every pass `answer` and counts the asks.
 */
function chatAt(
  hostUrl: string,
  via: CloudSessionPass['via'],
  answer: () => Response = () => json(404, { error: 'not_found' }),
) {
  const asked: string[] = [];
  const first: CloudSessionPass = { pass: 'pass-first', hostUrl, via, expiresAt: 1_795_000_300 };
  const chat = openSessionChat(ACME, SESSION_ID, {
    first,
    mayRenew: () => true,
    onNoPass: () => {},
    api: {
      baseUrl: 'http://web.test',
      fetch: async (request) => {
        asked.push(new URL(request.url).pathname);
        return answer();
      },
    },
  });
  return { chat, asked };
}

const blocked = (view: SessionChatView) => view.connection.kind === 'blocked';

describe('a chat opened for real', () => {
  it('refuses an address that would carry the pass in clear, asking the API for none', async () => {
    const { chat, asked } = chatAt('http://sessions.sprocket.test', 'host');
    try {
      const view = await viewWhere(chat, blocked);
      const { connection } = view as { connection: Extract<ChatConnection, { kind: 'blocked' }> };
      expect(connection.words).toContain(CHAT_HOST_LABEL);
      expect(connection.words).not.toContain('sprocket.test');
      expect(view.conversation).toMatchObject({ phase: 'live' });
      expect(asked).toEqual([]);
    } finally {
      chat.close();
    }
  });

  it("refuses the session gateway's address for another session before any pass is sent", async () => {
    const other = '7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
    const { chat, asked } = chatAt(
      `https://${other}-0123456789abcdef0123.sessions.sprocket.test`,
      'gateway',
    );
    try {
      await viewWhere(chat, blocked);
      expect(asked).toEqual([]);
    } finally {
      chat.close();
    }
  });

  // The page never reads the gateway from the address: an answer that says `gateway` for an
  // address that does not name this session is refused, whatever the address looks like.
  it.each([
    ['a sandbox’s own', 'https://49999-i2k4m6p8r0t2v4x6z8b0.e2b.test'],
    [
      'this session’s, with a tag of another length',
      `https://${SESSION_ID}-0123.sessions.sprocket.test`,
    ],
    ['this session’s id with no tag', `https://${SESSION_ID}.sessions.sprocket.test`],
  ])(
    'refuses an address the pass says is the gateway’s that is %s, before any pass is sent',
    async (_, hostUrl) => {
      const { chat, asked } = chatAt(hostUrl, 'gateway');
      try {
        const view = await viewWhere(chat, blocked);
        const { connection } = view as { connection: Extract<ChatConnection, { kind: 'blocked' }> };
        expect(connection.words).not.toContain('sprocket.test');
        expect(connection.words).not.toContain('e2b.test');
        expect(asked).toEqual([]);
      } finally {
        chat.close();
      }
    },
  );

  it('says a host it cannot reach, and tries again by itself', async () => {
    const { chat } = chatAt('http://127.0.0.1:9', 'host');
    try {
      const view = await viewWhere(chat, (next) => next.connection.kind === 'retrying');
      expect(view.connection).toMatchObject({ kind: 'retrying' });
    } finally {
      chat.close();
    }
  });

  it('refuses a command it cannot send, and is quiet once closed', async () => {
    const { chat } = chatAt('http://sessions.sprocket.test', 'host');
    await viewWhere(chat, blocked);
    let changes = 0;
    chat.subscribe(() => (changes += 1));
    chat.close();
    chat.retry();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(changes).toBe(0);
    await expect(
      chat.runCommand({ type: 'interrupt' } as unknown as Parameters<SessionChat['runCommand']>[0]),
    ).rejects.toBeDefined();
    // Nor does an MCP app's command go anywhere once the chat is closed.
    await expect(
      chat.runAppCommand({
        type: 'tool-info',
        input: { name: 'show_dashboard' },
      } as unknown as Parameters<SessionChat['runAppCommand']>[0]),
    ).rejects.toThrow('The chat was closed.');
  });

  it('reads an opened row over the conversation, and nothing once it is closed', async () => {
    const { chat } = chatAt('http://127.0.0.1:9', 'host');
    const { itemSource, workspaceRoot } = await viewWhere(
      chat,
      (next) => next.connection.kind === 'retrying',
    );
    // The host's config has not come: no output is followed as it runs, no folder is known.
    expect(itemSource).not.toBeNull();
    expect(itemSource?.commandOutput).toBeUndefined();
    expect(workspaceRoot).toBeNull();
    const waiting = itemSource?.item(ROW);
    chat.close();
    await expect(waiting).rejects.toBeDefined();
    await expect(itemSource?.item(ROW)).rejects.toHaveProperty('message', 'The chat was closed.');
  });
});

/*
 * A session's record as cloud-api hands it over once sealed: the envelope's frame around a short
 * thread's stored events, as the wire's JSON writes them (`@consola/conversation`'s
 * `encodeConversationRecordEvent`, the runner's stand-in record's events). This app's tests import
 * no workspace package, so the record is spelled out here.
 */
const at = (minute: number) => `2026-11-29T09:0${minute}:00.000Z`;
const RECORD_TITLE = 'Sprocket catalog routes';
const RECORD_NOTICE = 'There are three routes: /, /items and /cart.';

const threadShell = (title: string, minute: number) => ({
  createdBy: 'user',
  creationSource: 'web',
  id: SESSION_ID,
  projectId: 'project-catalog-portal',
  title,
  providerInstanceId: 'claude',
  modelSelection: { instanceId: 'claude', model: 'claude-sonnet-4-5' },
  runtimeMode: 'full-access',
  interactionMode: 'default',
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: SESSION_ID },
  forkedFrom: null,
  createdAt: at(0),
  updatedAt: at(minute),
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

const RECORD_EVENTS = [
  {
    sequence: 2,
    commandId: 'command:thread-create',
    event: {
      id: 'event-2',
      type: 'thread.created',
      threadId: SESSION_ID,
      occurredAt: at(0),
      payload: threadShell('Sprocket catalog', 0),
    },
  },
  {
    sequence: 5,
    commandId: null,
    event: {
      id: 'event-5',
      type: 'turn-item.updated',
      threadId: SESSION_ID,
      occurredAt: at(2),
      payload: {
        id: 'item-notice',
        type: 'system_notice',
        threadId: SESSION_ID,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: 'completed',
        title: null,
        startedAt: null,
        completedAt: null,
        updatedAt: at(2),
        message: RECORD_NOTICE,
      },
    },
  },
  {
    sequence: 6,
    commandId: 'command:thread-rename',
    event: {
      id: 'event-6',
      type: 'thread.metadata-updated',
      threadId: SESSION_ID,
      occurredAt: at(3),
      payload: threadShell(RECORD_TITLE, 3),
    },
  },
];

/** The route's answer for a sealed record of the thread above, whole unless `cutOff` says. */
const sealedAnswer = (cutOff: string | null = null) => ({
  state: 'sealed',
  sealedBy: 'runner',
  refusal: null,
  record: {
    format: 'consola.conversation-record',
    version: 1,
    threadId: SESSION_ID,
    startedAt: at(0),
    events: RECORD_EVENTS,
    appDocuments: [],
    endedAt: at(4),
    cutOff,
  },
  droppedAppDocuments: [],
});

/** The API as a session's page reaches it: the record route answers `record`, a pass none. */
function sessionApi(record: () => Response) {
  const asked: string[] = [];
  const api = {
    baseUrl: 'http://web.test',
    fetch: async (request: Request) => {
      const path = new URL(request.url).pathname;
      asked.push(path);
      return path.endsWith('/record') ? record() : json(404, { error: 'not_found' });
    },
  };
  const passes = () => asked.filter((path) => path.endsWith('/pass')).length;
  const reads = () => asked.filter((path) => path.endsWith('/record')).length;
  return { api, passes, reads };
}

const stored = (view: SessionChatView) => view.conversation?.phase === 'stored';
const recordKind = (kind: string) => (view: SessionChatView) =>
  view.conversation?.record.kind === kind;

/** The title of the thread a view shows, and whether it shows the record's notice. */
const shownThread = (view: SessionChatView) => {
  const projection = view.conversation?.stream.projection ?? null;
  return {
    title: projection?.thread.title ?? null,
    notice: JSON.stringify(projection).includes(RECORD_NOTICE),
  };
};

/** A stop, the one command the tests send: the conversation refuses it once ended. */
const STOP = { type: 'interrupt' } as unknown as Parameters<SessionChat['runCommand']>[0];
/** An MCP app's question of its tool, which an ended conversation refuses as it refuses a stop. */
const TOOL_INFO = {
  type: 'tool-info',
  input: { name: 'show_dashboard' },
} as unknown as Parameters<SessionChat['runAppCommand']>[0];

/** A row of the session's thread, as a view names it. */
const ROW = { threadId: SESSION_ID, itemId: 'item-command' } as unknown as Parameters<
  NonNullable<SessionChatView['itemSource']>['item']
>[0];

/** A minute and a half ago, in the API's epoch seconds. */
const endedJustNow = () => Math.floor(Date.now() / 1000) - 90;
/** A day ago, in the API's epoch seconds: the client's grace has long passed. */
const endedLongAgo = () => Math.floor(Date.now() / 1000) - 86_400;

describe('a session that ends while its chat is open', () => {
  it('lets its host go, asks no pass again, and shows the conversation from its sealed record', async () => {
    const { api, passes, reads } = sessionApi(() => json(200, sealedAnswer()));
    const chat = openSessionChat(ACME, SESSION_ID, {
      first: {
        pass: 'pass-first',
        hostUrl: 'http://127.0.0.1:9',
        via: 'host',
        expiresAt: 1_795_000_300,
      },
      mayRenew: () => true,
      onNoPass: () => {},
      api,
    });
    try {
      // While it runs, the host is the source and the record is never read.
      await viewWhere(chat, (next) => next.connection.kind === 'retrying');
      expect(chat.view().conversation).toMatchObject({
        phase: 'live',
        record: { kind: 'not-read' },
      });
      expect(chat.view().record).toBeNull();
      expect(reads()).toBe(0);
      expect(chat.view().itemSource).not.toBeNull();

      chat.ended();
      chat.ended();
      expect(chat.view().connection).toEqual({ kind: 'none' });
      // Its rows read nothing any more: they say their output was not kept.
      expect(chat.view().itemSource).toBeNull();
      const passesAtTheEnd = passes();
      const view = await viewWhere(chat, stored);
      expect(view.conversation).toMatchObject({
        phase: 'stored',
        thread: null,
        projectionFrom: 'record',
        record: { kind: 'sealed', sealedBy: 'runner', cutOff: null },
      });
      expect(shownThread(view)).toEqual({ title: RECORD_TITLE, notice: true });
      expect(view.record).toBeNull();
      expect(view.connection).toEqual({ kind: 'none' });
      expect(reads()).toBe(1);
      expect(passes()).toBe(passesAtTheEnd);

      // And it takes no message, nor an app's command, in the conversation's own words.
      await expect(chat.runCommand(STOP)).rejects.toMatchObject({ _tag: 'ConversationEndedError' });
      await expect(chat.runAppCommand(TOOL_INFO)).rejects.toMatchObject({
        _tag: 'ConversationEndedError',
      });
    } finally {
      chat.close();
    }
  });

  it('tries the host no more once ended, past the backoff it would have retried after', async () => {
    // A host that answers every attempt with a 503, so the client backs off and tries again:
    // each attempt reads its descriptor first, which is what is counted.
    const attempts: number[] = [];
    const host = createServer((request, response) => {
      if (request.url?.startsWith('/.well-known/')) attempts.push(Date.now());
      response.writeHead(503).end();
    });
    await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve));
    const { port } = host.address() as AddressInfo;
    const { api, passes } = sessionApi(() => json(200, { state: 'copying' }));
    const chat = openSessionChat(ACME, SESSION_ID, {
      first: {
        pass: 'pass-first',
        hostUrl: `http://127.0.0.1:${port}`,
        via: 'host',
        expiresAt: 1_795_000_300,
      },
      mayRenew: () => true,
      onNoPass: () => {},
      api,
    });
    try {
      // The first attempt failed, and the next waits out its backoff (1 to 2 s after the first
      // failure, `RETRY_BASE_DELAY_MS`): the session ends meanwhile.
      await viewWhere(chat, (next) => next.connection.kind === 'retrying');
      expect(attempts).toHaveLength(1);
      chat.ended();
      const passesAtTheEnd = passes();

      // Well past that backoff (and the next one's start), nothing has tried the host again, nor
      // asked for a pass, and Try again on the connection does nothing.
      await new Promise((resolve) => setTimeout(resolve, 2500));
      chat.retry();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(attempts).toHaveLength(1);
      expect(passes()).toBe(passesAtTheEnd);
      expect(chat.view().connection).toEqual({ kind: 'none' });
    } finally {
      chat.close();
      await new Promise((resolve) => host.close(resolve));
    }
  }, 30_000);
});

describe("an ended session's chat, from its record alone", () => {
  it('draws the conversation from the record, with no host and no pass', async () => {
    const { api, passes, reads } = sessionApi(() => json(200, sealedAnswer()));
    const chat = openStoredSessionChat(ACME, SESSION_ID, { endedAt: endedJustNow(), api });
    try {
      expect(chat.view().connection).toEqual({ kind: 'none' });
      const view = await viewWhere(chat, stored);
      expect(view.conversation).toMatchObject({
        phase: 'stored',
        thread: null,
        projectionFrom: 'record',
        record: { kind: 'sealed', cutOff: null, startedAt: at(0), endedAt: at(4) },
      });
      expect(shownThread(view)).toEqual({ title: RECORD_TITLE, notice: true });
      expect(view.record).toBeNull();
      // No host lists its models, so nothing is offered, though the record says what it ran on.
      expect(view.provider).toBeNull();
      expect(view.threadModel).toEqual({ instanceId: 'claude', model: 'claude-sonnet-4-5' });
      expect(view.runtimeMode).toBe('full-access');
      // The record keeps no output, so an opened row reads nothing and says so.
      expect(view.itemSource).toBeNull();
      expect(view.workspaceRoot).toBeNull();
      // How the run ran is read from the record's thread, which has no turn here.
      expect(view.facts).toMatchObject({ turns: 0, ranOn: [], tokens: null });
      expect({ passes: passes(), reads: reads() }).toEqual({ passes: 0, reads: 1 });
      expect(
        chat.modelSelection(view.threadModel as NonNullable<SessionChatView['threadModel']>),
      ).toBeUndefined();
      await expect(chat.runCommand(STOP)).rejects.toMatchObject({ _tag: 'ConversationEndedError' });
      // An app's command too: the stored chat runs it through the same conversation.
      await expect(chat.runAppCommand(TOOL_INFO)).rejects.toMatchObject({
        _tag: 'ConversationEndedError',
      });
    } finally {
      chat.close();
    }
  });

  it('says a record cut off may end early, and still draws what it holds', async () => {
    const { api } = sessionApi(() => json(200, sealedAnswer('unfinished')));
    const chat = openStoredSessionChat(ACME, SESSION_ID, { endedAt: endedJustNow(), api });
    try {
      const view = await viewWhere(chat, stored);
      expect(shownThread(view)).toEqual({ title: RECORD_TITLE, notice: true });
      expect(view.record).toEqual({
        tone: 'note',
        words: 'This conversation may end early: the session stopped before it was saved in full.',
        retry: false,
        detail: null,
      });
    } finally {
      chat.close();
    }
  });

  it('says it saves the conversation while the record is not sealed yet', async () => {
    const { api, reads } = sessionApi(() => json(200, { state: 'copying' }));
    const chat = openStoredSessionChat(ACME, SESSION_ID, { endedAt: endedJustNow(), api });
    try {
      const view = await viewWhere(
        chat,
        (next) => next.conversation?.record.kind === 'waiting' && reads() > 0,
      );
      await viewWhere(chat, (next) => next.record?.words === 'Saving this session’s conversation…');
      expect(view.conversation).toMatchObject({ phase: 'ended', projectionFrom: null });
    } finally {
      chat.close();
    }
  });

  it('says a session with no record has none, and reads again on Try again', async () => {
    const { api, reads } = sessionApi(() => json(200, { state: 'none' }));
    const chat = openStoredSessionChat(ACME, SESSION_ID, { endedAt: endedLongAgo(), api });
    try {
      const view = await viewWhere(chat, recordKind('never-kept'));
      expect(view.record).toEqual({
        tone: 'problem',
        words: 'This session’s conversation was not kept.',
        retry: true,
        detail: null,
      });
      expect(view.conversation?.stream.projection).toBeNull();
      expect(reads()).toBe(1);

      // Past the grace the reads stop; Try again reads once more.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(reads()).toBe(1);
      chat.readRecordNow();
      await new Promise<void>((resolve, reject) => {
        const started = Date.now();
        const check = () =>
          reads() === 2
            ? resolve()
            : Date.now() - started > 5000
              ? reject(new Error('Try again read nothing.'))
              : setTimeout(check, 20);
        check();
      });
    } finally {
      chat.close();
    }
  });

  it('says a record Consola could not put together cannot be read, naming the field', async () => {
    const { api } = sessionApi(() =>
      json(200, { state: 'unreadable', reason: 'batch 3 is missing' }),
    );
    const chat = openStoredSessionChat(ACME, SESSION_ID, { endedAt: endedJustNow(), api });
    try {
      const view = await viewWhere(chat, recordKind('unreadable'));
      expect(view.record).toEqual({
        tone: 'problem',
        words: 'This session’s conversation was kept, but can’t be read.',
        retry: false,
        detail: 'batch 3 is missing',
      });
    } finally {
      chat.close();
    }
  });

  it('says a read that gets no answer past the grace in the page’s words, with Try again', async () => {
    const { api } = sessionApi(() => json(401, { error: 'signed_out' }));
    const chat = openStoredSessionChat(ACME, SESSION_ID, { endedAt: endedLongAgo(), api });
    try {
      const view = await viewWhere(chat, recordKind('unavailable'));
      expect(view.record).toEqual({
        tone: 'problem',
        words: messageForRefusal({ kind: 'signed-out' }),
        retry: true,
        detail: null,
      });
    } finally {
      chat.close();
    }
  });

  it('is quiet once closed', async () => {
    const { api, reads } = sessionApi(() => json(200, { state: 'copying' }));
    const chat = openStoredSessionChat(ACME, SESSION_ID, { endedAt: endedJustNow(), api });
    await viewWhere(chat, () => reads() > 0);
    let changes = 0;
    chat.subscribe(() => (changes += 1));
    chat.close();
    chat.readRecordNow();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(changes).toBe(0);
  });
});
